import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  authenticateCredentials,
  createSessionForUser,
  hashPassword,
  needsInitialAdminSetup,
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
  type UserRole,
} from './auth.ts';
import {
  DATEX_FEED_SOURCES,
  ingestDatexXmlPayload,
  isB2bCredentialsConfigured,
  pollHcB2bFeed,
} from './collector.ts';
import {
  decodeLaneRole,
  formatDirectionLabel,
  formatLaneDisplayLabel,
  normalizeDirectionValue,
  normalizeLaneValue,
  parseCounterMetadata,
  type ParsedCounterMetadata,
} from './counterMetadata.ts';
import type { DatexSourceFeed } from './datex.ts';
import {
  createTemporaryBackupFile,
  db,
  exportSeedSnapshot,
  restoreDatabaseFromFile,
} from './db.ts';
import { ensureSubDatabasesPopulated, getEtlTelemetry, runEtlPipeline } from './etl.ts';

type IntervalKey = '15m_3h' | '1h_24h' | '1d_7d' | '1d_15d';
type AnchorMode = 'now' | 'latest';
type SpeedClassId = 'drop50' | 'drop35' | 'drop20' | 'drop10' | 'ok' | 'unknown';
type TrendDirection = 'up' | 'down' | 'stable' | 'insufficient';

interface IntervalConfig {
  bucketSize: number;
  bucketCount: number;
  windowSec: number;
  aggTable: 'agg_15m' | 'agg_1h' | 'agg_1d';
}

const INTERVAL_CONFIGS: Record<IntervalKey, IntervalConfig> = {
  '15m_3h': { bucketSize: 900, bucketCount: 12, windowSec: 3 * 3600, aggTable: 'agg_15m' },
  '1h_24h': { bucketSize: 3600, bucketCount: 24, windowSec: 24 * 3600, aggTable: 'agg_1h' },
  '1d_7d': { bucketSize: 86400, bucketCount: 7, windowSec: 7 * 86400, aggTable: 'agg_1d' },
  '1d_15d': { bucketSize: 86400, bucketCount: 15, windowSec: 15 * 86400, aggTable: 'agg_1d' },
};

function parseInterval(raw: unknown): IntervalKey {
  if (raw === '15m_3h' || raw === '1h_24h' || raw === '1d_7d' || raw === '1d_15d') {
    return raw;
  }
  return '15m_3h';
}

function parseAnchor(raw: unknown): AnchorMode {
  return raw === 'latest' ? 'latest' : 'now';
}

function parseRefEpoch(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

function getWindowBounds(
  interval: IntervalKey,
  anchor: AnchorMode,
  refEpoch: number | null = null
): {
  startEpoch: number;
  endEpoch: number;
  endBucketStart: number;
  bucketSize: number;
  bucketCount: number;
  latestDbEpoch: number | null;
} {
  const cfg = INTERVAL_CONFIGS[interval];
  const maxRow = db
    .prepare(
      `SELECT MAX(latest_ep) AS max_epoch FROM (
         SELECT MAX(recorded_epoch) AS latest_ep FROM measurements
         UNION ALL
         SELECT MAX(bucket_epoch) AS latest_ep FROM agg_15m
       )`
    )
    .get() as { max_epoch: number | null };
  const latestDbEpoch = maxRow.max_epoch ?? null;

  const nowEpoch = Math.floor(Date.now() / 1000);
  const anchorEpoch =
    refEpoch !== null
      ? refEpoch
      : anchor === 'latest' && latestDbEpoch !== null
        ? latestDbEpoch
        : nowEpoch;
  const endBucketStart = Math.floor(anchorEpoch / cfg.bucketSize) * cfg.bucketSize;
  const startEpoch = endBucketStart - (cfg.bucketCount - 1) * cfg.bucketSize;
  const endEpoch = endBucketStart + cfg.bucketSize - 1;

  return {
    startEpoch,
    endEpoch,
    endBucketStart,
    bucketSize: cfg.bucketSize,
    bucketCount: cfg.bucketCount,
    latestDbEpoch,
  };
}

function formatBucketLabel(epochSec: number, interval: IntervalKey): string {
  const d = new Date(epochSec * 1000);
  if (interval === '1d_15d' || interval === '1d_7d') {
    return d.toLocaleDateString('hr-HR', {
      day: '2-digit',
      month: '2-digit',
      timeZone: 'Europe/Zagreb',
    });
  }
  return d.toLocaleTimeString('hr-HR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Zagreb',
  });
}

function estimateBucketVolume(avgFlow: number | null, interval: IntervalKey): number | null {
  if (avgFlow === null) return null;
  if (interval === '15m_3h') return Math.round(avgFlow / 4);
  if (interval === '1h_24h') return Math.round(avgFlow);
  return Math.round(avgFlow * 24);
}

function classifySpeedVsV85Backend(
  speed: number | null,
  p85Speed: number | null
): { speedDropPct: number | null; speedClass: SpeedClassId } {
  if (
    speed === null ||
    !Number.isFinite(speed) ||
    speed <= 0 ||
    speed > 250 ||
    p85Speed === null ||
    !Number.isFinite(p85Speed) ||
    p85Speed <= 0
  ) {
    return { speedDropPct: null, speedClass: 'unknown' };
  }

  const dropPct = Math.round(((p85Speed - speed) / p85Speed) * 1000) / 10;
  if (dropPct >= 50) return { speedDropPct: dropPct, speedClass: 'drop50' };
  if (dropPct >= 35) return { speedDropPct: dropPct, speedClass: 'drop35' };
  if (dropPct >= 20) return { speedDropPct: dropPct, speedClass: 'drop20' };
  if (dropPct >= 10) return { speedDropPct: dropPct, speedClass: 'drop10' };
  return { speedDropPct: dropPct, speedClass: 'ok' };
}

function computeDirectionFromPct(trendPct: number | null): TrendDirection {
  if (trendPct === null) return 'insufficient';
  if (trendPct >= 5) return 'up';
  if (trendPct <= -5) return 'down';
  return 'stable';
}

function directionSortRank(dir: string): number {
  if (dir === '1' || dir === 'aligned') return 0;
  if (dir === '2' || dir === 'opposite') return 1;
  return 2;
}

function laneSortRank(lane: string): number {
  if (lane === 'total') return 999;
  const n = Number.parseInt(lane, 10);
  return Number.isFinite(n) ? n : 500;
}

interface CounterRow {
  counter_id: string;
  direction: string;
  lane: string;
  source_counter_id: string | null;
  base_counter_id: string | null;
  location_id: string | null;
  source_feed: string | null;
  road_name: string | null;
  title: string;
  site_name: string | null;
  description: string;
  direction_label: string | null;
  lane_label: string | null;
  longitude: number;
  latitude: number;
  refresh_rate_ms: number | null;
  last_seen_at: string;
  latest_flow: number | null;
  latest_speed: number | null;
  latest_headway: number | null;
  latest_occupancy: number | null;
}

function channelKey(counterId: string, direction: string, lane: string): string {
  return `${counterId}::${direction}::${lane}`;
}

function parseSourceFilter(raw: unknown): DatexSourceFeed | null {
  if (raw === 'hac_traffic_data' || raw === 'hc_counters_datex' || raw === 'datex_import') {
    return raw;
  }
  return null;
}

function formatSourceOperator(sourceFeed: string | null | undefined): string {
  if (sourceFeed === 'hac_traffic_data') return 'HAC';
  if (sourceFeed === 'hc_counters_datex') return 'HC';
  if (sourceFeed === 'datex_import') return 'DATEX II uvoz';
  return 'HC';
}

function metaFromRow(row: CounterRow): ParsedCounterMetadata {
  return parseCounterMetadata(row.source_counter_id || row.counter_id, {
    locationId: row.location_id,
    baseCounterId: row.base_counter_id || row.counter_id,
    direction: row.direction,
    lane: row.lane,
    directionLabel: row.direction_label,
    laneLabel: row.lane_label,
  });
}

interface AggBucketRow {
  counter_id: string;
  direction: string;
  lane: string;
  bucket_epoch: number;
  avg_flow: number;
  avg_speed: number | null;
  avg_headway: number | null;
  avg_occupancy: number | null;
  estimated_volume: number;
  sample_count: number;
}

interface CounterStatRow {
  entity_key: string;
  entity_type: 'counter' | 'direction' | 'location';
  p85_speed_kmh: number | null;
}

interface SeriesBucket {
  bucketStartIso: string;
  label: string;
  avgFlow: number | null;
  minFlow: number | null;
  maxFlow: number | null;
  avgSpeed: number | null;
  avgHeadway: number | null;
  avgOccupancy: number | null;
  estimatedVolume: number | null;
  sampleCount: number;
}

function loadP85Maps(): {
  p85ByLane: Map<string, number | null>;
  p85ByDirection: Map<string, number | null>;
  p85ByLocation: Map<string, number | null>;
} {
  const rows = db
    .prepare('SELECT entity_key, entity_type, p85_speed_kmh FROM counter_stats')
    .all() as CounterStatRow[];

  const p85ByLane = new Map<string, number | null>();
  const p85ByDirection = new Map<string, number | null>();
  const p85ByLocation = new Map<string, number | null>();

  for (const r of rows) {
    if (r.entity_type === 'location' && r.entity_key.startsWith('LOC::')) {
      p85ByLocation.set(r.entity_key.slice(5), r.p85_speed_kmh);
    } else if (r.entity_type === 'direction' && r.entity_key.startsWith('DIR::')) {
      p85ByDirection.set(r.entity_key.slice(5), r.p85_speed_kmh);
    } else if (r.entity_type === 'counter') {
      const key = r.entity_key.startsWith('LANE::') ? r.entity_key.slice(6) : r.entity_key;
      p85ByLane.set(key, r.p85_speed_kmh);
    }
  }
  return { p85ByLane, p85ByDirection, p85ByLocation };
}

function buildLaneSeriesFromAgg(
  aggRows: AggBucketRow[],
  interval: IntervalKey,
  startEpoch: number,
  windowSec: number,
  bucketSize: number,
  bucketCount: number
): {
  intervalAvgFlow: number | null;
  intervalAvgSpeed: number | null;
  intervalAvgOccupancy: number | null;
  latestVolume: number | null;
  sampleCount: number;
  trendPct: number | null;
  trendDirection: TrendDirection;
  sparkline: Array<number | null>;
  series: SeriesBucket[];
} {
  const byEpoch = new Map<number, AggBucketRow>();
  for (const r of aggRows) {
    byEpoch.set(r.bucket_epoch, r);
  }

  const series: SeriesBucket[] = Array.from({ length: bucketCount }, (_, i) => {
    const bucketStart = startEpoch + i * bucketSize;
    const hit = byEpoch.get(bucketStart);
    if (!hit) {
      return {
        bucketStartIso: new Date(bucketStart * 1000).toISOString(),
        label: formatBucketLabel(bucketStart, interval),
        avgFlow: null,
        minFlow: null,
        maxFlow: null,
        avgSpeed: null,
        avgHeadway: null,
        avgOccupancy: null,
        estimatedVolume: null,
        sampleCount: 0,
      };
    }

    const avgFlow = Math.round(hit.avg_flow);
    return {
      bucketStartIso: new Date(bucketStart * 1000).toISOString(),
      label: formatBucketLabel(bucketStart, interval),
      avgFlow,
      minFlow: avgFlow,
      maxFlow: avgFlow,
      avgSpeed: hit.avg_speed,
      avgHeadway: hit.avg_headway,
      avgOccupancy: hit.avg_occupancy,
      estimatedVolume: hit.estimated_volume,
      sampleCount: hit.sample_count,
    };
  });

  const nonEmpty = series.filter((s) => s.avgFlow !== null);
  const sparkline = series.map((s) => s.avgFlow);
  const latestVolume =
    nonEmpty.length > 0 ? nonEmpty[nonEmpty.length - 1].estimatedVolume : null;

  if (nonEmpty.length === 0) {
    return {
      intervalAvgFlow: null,
      intervalAvgSpeed: null,
      intervalAvgOccupancy: null,
      latestVolume: null,
      sampleCount: 0,
      trendPct: null,
      trendDirection: 'insufficient',
      sparkline,
      series,
    };
  }

  let flowSum = 0;
  let speedWeighted = 0;
  let speedWeightTotal = 0;
  let speedSimple = 0;
  let speedCount = 0;
  let occWeighted = 0;
  let occWeightTotal = 0;
  let occSimple = 0;
  let occCount = 0;
  let sampleCount = 0;

  for (const b of nonEmpty) {
    const f = b.avgFlow ?? 0;
    flowSum += f;
    sampleCount += b.sampleCount;
    if (b.avgSpeed !== null && b.avgSpeed > 0) {
      speedSimple += b.avgSpeed;
      speedCount += 1;
      if (f > 0) {
        speedWeighted += b.avgSpeed * f;
        speedWeightTotal += f;
      }
    }
    if (b.avgOccupancy !== null && b.avgOccupancy >= 0) {
      occSimple += b.avgOccupancy;
      occCount += 1;
      if (f > 0) {
        occWeighted += b.avgOccupancy * f;
        occWeightTotal += f;
      }
    }
  }

  const intervalAvgFlow = Math.round(flowSum / nonEmpty.length);
  const intervalAvgSpeed =
    speedWeightTotal > 0
      ? Math.round((speedWeighted / speedWeightTotal) * 10) / 10
      : speedCount > 0
        ? Math.round((speedSimple / speedCount) * 10) / 10
        : null;
  const intervalAvgOccupancy =
    occWeightTotal > 0
      ? Math.round((occWeighted / occWeightTotal) * 10) / 10
      : occCount > 0
        ? Math.round((occSimple / occCount) * 10) / 10
        : null;

  let trendPct: number | null = null;
  if (nonEmpty.length >= 2) {
    const midEpoch = startEpoch + windowSec / 2;
    let prev = nonEmpty.filter((b) => Math.floor(Date.parse(b.bucketStartIso) / 1000) < midEpoch);
    let next = nonEmpty.filter((b) => Math.floor(Date.parse(b.bucketStartIso) / 1000) >= midEpoch);
    if (prev.length === 0 || next.length === 0) {
      const midIdx = Math.floor(nonEmpty.length / 2);
      prev = nonEmpty.slice(0, midIdx);
      next = nonEmpty.slice(midIdx);
    }
    const prevAvg = prev.reduce((s, b) => s + (b.avgFlow ?? 0), 0) / prev.length;
    const nextAvg = next.reduce((s, b) => s + (b.avgFlow ?? 0), 0) / next.length;
    if (prevAvg > 0) {
      trendPct = Math.round(((nextAvg - prevAvg) / prevAvg) * 1000) / 10;
    } else if (nextAvg === 0) {
      trendPct = 0;
    } else {
      trendPct = 100;
    }
  }

  return {
    intervalAvgFlow,
    intervalAvgSpeed,
    intervalAvgOccupancy,
    latestVolume,
    sampleCount,
    trendPct,
    trendDirection: computeDirectionFromPct(trendPct),
    sparkline,
    series,
  };
}

function getLastNonEmptyBucket(series: SeriesBucket[]): SeriesBucket | null {
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i].avgFlow !== null || series[i].avgSpeed !== null || series[i].avgOccupancy !== null) {
      return series[i];
    }
  }
  return null;
}

/**
 * Combines lanes BELONGING TO THE SAME DIRECTION:
 * - Traffic Flow & Volume: SUM across lanes in that direction.
 * - Speed, Occupancy, Headway: flow-weighted average (weighted by each lane's flow rate).
 */
function combineSameDirectionLanes(
  laneResults: Array<{
    row: CounterRow;
    meta: ParsedCounterMetadata;
    computed: ReturnType<typeof buildLaneSeriesFromAgg>;
  }>,
  interval: IntervalKey,
  startEpoch: number,
  bucketSize: number,
  bucketCount: number,
  useSeriesAsLatest = false,
  selectedBucketEpoch: number | null = null
) {
  const combinedSeries: SeriesBucket[] = Array.from({ length: bucketCount }, (_, i) => {
    const bucketStart = startEpoch + i * bucketSize;
    let flowSum = 0;
    let volSum = 0;
    let hasVol = false;
    let activeLanes = 0;
    let speedWeighted = 0;
    let speedWeightTotal = 0;
    let speedSimple = 0;
    let speedCount = 0;
    let headwayWeighted = 0;
    let headwayWeightTotal = 0;
    let headwaySimple = 0;
    let headwayCount = 0;
    let occWeighted = 0;
    let occWeightTotal = 0;
    let occSimple = 0;
    let occCount = 0;
    let sampleSum = 0;

    for (const lane of laneResults) {
      const b = lane.computed.series[i];
      if (!b || b.avgFlow === null) continue;
      activeLanes += 1;
      const w = b.avgFlow > 0 ? b.avgFlow : 0;
      flowSum += b.avgFlow;
      if (b.estimatedVolume !== null) {
        volSum += b.estimatedVolume;
        hasVol = true;
      }
      sampleSum += b.sampleCount;

      if (b.avgSpeed !== null && b.avgSpeed > 0) {
        speedSimple += b.avgSpeed;
        speedCount += 1;
        if (w > 0) {
          speedWeighted += b.avgSpeed * w;
          speedWeightTotal += w;
        }
      }
      if (b.avgHeadway !== null && b.avgHeadway >= 0) {
        headwaySimple += b.avgHeadway;
        headwayCount += 1;
        if (w > 0) {
          headwayWeighted += b.avgHeadway * w;
          headwayWeightTotal += w;
        }
      }
      if (b.avgOccupancy !== null && b.avgOccupancy >= 0) {
        occSimple += b.avgOccupancy;
        occCount += 1;
        if (w > 0) {
          occWeighted += b.avgOccupancy * w;
          occWeightTotal += w;
        }
      }
    }

    const avgFlow = activeLanes > 0 ? Math.round(flowSum) : null;
    const avgSpeed =
      speedWeightTotal > 0
        ? Math.round((speedWeighted / speedWeightTotal) * 10) / 10
        : speedCount > 0
          ? Math.round((speedSimple / speedCount) * 10) / 10
          : null;
    const avgHeadway =
      headwayWeightTotal > 0
        ? Math.round((headwayWeighted / headwayWeightTotal) * 10) / 10
        : headwayCount > 0
          ? Math.round((headwaySimple / headwayCount) * 10) / 10
          : null;
    const avgOccupancy =
      occWeightTotal > 0
        ? Math.round((occWeighted / occWeightTotal) * 10) / 10
        : occCount > 0
          ? Math.round((occSimple / occCount) * 10) / 10
          : null;

    return {
      bucketStartIso: new Date(bucketStart * 1000).toISOString(),
      label: formatBucketLabel(bucketStart, interval),
      avgFlow,
      minFlow: avgFlow,
      maxFlow: avgFlow,
      avgSpeed,
      avgHeadway,
      avgOccupancy,
      estimatedVolume:
        activeLanes > 0 ? (hasVol ? volSum : estimateBucketVolume(avgFlow, interval)) : null,
      sampleCount: sampleSum,
    };
  });

  const nonNullBuckets = combinedSeries.filter((b) => b.avgFlow !== null);
  const lastCombinedBucket = getLastNonEmptyBucket(combinedSeries);

  let latestFlow: number | null = null;
  let latestSpeed: number | null = null;
  let latestHeadway: number | null = null;
  let latestOccupancy: number | null = null;
  let latestVolume: number | null = null;
  let lastSeenAt = '';

  if (selectedBucketEpoch !== null) {
    const exactBucket = combinedSeries.find(
      (b) => Math.floor(Date.parse(b.bucketStartIso) / 1000) === selectedBucketEpoch
    );
    if (
      exactBucket &&
      (exactBucket.avgFlow !== null ||
        exactBucket.avgSpeed !== null ||
        exactBucket.avgOccupancy !== null)
    ) {
      latestFlow = exactBucket.avgFlow;
      latestSpeed = exactBucket.avgSpeed;
      latestHeadway = exactBucket.avgHeadway;
      latestOccupancy = exactBucket.avgOccupancy;
      latestVolume = exactBucket.estimatedVolume;
      lastSeenAt = exactBucket.bucketStartIso;
    }
  } else if (useSeriesAsLatest) {
    if (lastCombinedBucket) {
      latestFlow = lastCombinedBucket.avgFlow;
      latestSpeed = lastCombinedBucket.avgSpeed;
      latestHeadway = lastCombinedBucket.avgHeadway;
      latestOccupancy = lastCombinedBucket.avgOccupancy;
      latestVolume = lastCombinedBucket.estimatedVolume;
      lastSeenAt = lastCombinedBucket.bucketStartIso;
    }
  } else {
    let latestFlowSum = 0;
    let hasLatestFlow = false;
    let latestSpeedWeighted = 0;
    let latestSpeedWeightTotal = 0;
    let latestSpeedSimple = 0;
    let latestSpeedCount = 0;
    let latestHeadwayWeighted = 0;
    let latestHeadwayWeightTotal = 0;
    let latestHeadwaySimple = 0;
    let latestHeadwayCount = 0;
    let latestOccWeighted = 0;
    let latestOccWeightTotal = 0;
    let latestOccSimple = 0;
    let latestOccCount = 0;
    lastSeenAt = laneResults[0]?.row.last_seen_at ?? '';

    for (const lane of laneResults) {
      const r = lane.row;
      if (r.last_seen_at > lastSeenAt) lastSeenAt = r.last_seen_at;
      const validFlow =
        r.latest_flow !== null && r.latest_flow >= 0 && r.latest_flow <= 25000
          ? r.latest_flow
          : null;
      if (validFlow !== null) {
        latestFlowSum += validFlow;
        hasLatestFlow = true;
      }
      const w = validFlow !== null && validFlow > 0 ? validFlow : 0;

      if (r.latest_speed !== null && r.latest_speed > 0 && r.latest_speed <= 250) {
        latestSpeedSimple += r.latest_speed;
        latestSpeedCount += 1;
        if (w > 0) {
          latestSpeedWeighted += r.latest_speed * w;
          latestSpeedWeightTotal += w;
        }
      }
      if (r.latest_headway !== null && r.latest_headway >= 0 && r.latest_headway <= 5000) {
        latestHeadwaySimple += r.latest_headway;
        latestHeadwayCount += 1;
        if (w > 0) {
          latestHeadwayWeighted += r.latest_headway * w;
          latestHeadwayWeightTotal += w;
        }
      }
      if (
        r.latest_occupancy !== null &&
        r.latest_occupancy >= 0 &&
        r.latest_occupancy <= 100
      ) {
        latestOccSimple += r.latest_occupancy;
        latestOccCount += 1;
        if (w > 0) {
          latestOccWeighted += r.latest_occupancy * w;
          latestOccWeightTotal += w;
        }
      }
    }

    latestFlow = hasLatestFlow ? Math.round(latestFlowSum) : null;
    latestSpeed =
      latestSpeedWeightTotal > 0
        ? Math.round((latestSpeedWeighted / latestSpeedWeightTotal) * 10) / 10
        : latestSpeedCount > 0
          ? Math.round((latestSpeedSimple / latestSpeedCount) * 10) / 10
          : null;
    latestHeadway =
      latestHeadwayWeightTotal > 0
        ? Math.round((latestHeadwayWeighted / latestHeadwayWeightTotal) * 10) / 10
        : latestHeadwayCount > 0
          ? Math.round((latestHeadwaySimple / latestHeadwayCount) * 10) / 10
          : null;
    latestOccupancy =
      latestOccWeightTotal > 0
        ? Math.round((latestOccWeighted / latestOccWeightTotal) * 10) / 10
        : latestOccCount > 0
          ? Math.round((latestOccSimple / latestOccCount) * 10) / 10
          : null;
    latestVolume =
      nonNullBuckets.length > 0
        ? nonNullBuckets[nonNullBuckets.length - 1].estimatedVolume
        : estimateBucketVolume(latestFlow, interval);
  }

  const intervalAvgFlow =
    nonNullBuckets.length > 0
      ? Math.round(
          nonNullBuckets.reduce((acc, b) => acc + (b.avgFlow ?? 0), 0) / nonNullBuckets.length
        )
      : null;

  const speedBuckets = combinedSeries.filter((b) => b.avgSpeed !== null && b.avgSpeed > 0);
  let intervalSpeedWeighted = 0;
  let intervalSpeedWeightTotal = 0;
  let intervalSpeedSimple = 0;
  for (const b of speedBuckets) {
    intervalSpeedSimple += b.avgSpeed ?? 0;
    if (b.avgFlow !== null && b.avgFlow > 0) {
      intervalSpeedWeighted += (b.avgSpeed ?? 0) * b.avgFlow;
      intervalSpeedWeightTotal += b.avgFlow;
    }
  }
  const intervalAvgSpeed =
    intervalSpeedWeightTotal > 0
      ? Math.round((intervalSpeedWeighted / intervalSpeedWeightTotal) * 10) / 10
      : speedBuckets.length > 0
        ? Math.round((intervalSpeedSimple / speedBuckets.length) * 10) / 10
        : null;

  const occBuckets = combinedSeries.filter((b) => b.avgOccupancy !== null && b.avgOccupancy >= 0);
  let intervalOccWeighted = 0;
  let intervalOccWeightTotal = 0;
  let intervalOccSimple = 0;
  for (const b of occBuckets) {
    intervalOccSimple += b.avgOccupancy ?? 0;
    if (b.avgFlow !== null && b.avgFlow > 0) {
      intervalOccWeighted += (b.avgOccupancy ?? 0) * b.avgFlow;
      intervalOccWeightTotal += b.avgFlow;
    }
  }
  const intervalAvgOccupancy =
    intervalOccWeightTotal > 0
      ? Math.round((intervalOccWeighted / intervalOccWeightTotal) * 10) / 10
      : occBuckets.length > 0
        ? Math.round((intervalOccSimple / occBuckets.length) * 10) / 10
        : null;

  const sampleCount = laneResults.reduce((acc, l) => acc + l.computed.sampleCount, 0);

  let trendPct: number | null = null;
  if (nonNullBuckets.length >= 2) {
    const midIdx = Math.floor(nonNullBuckets.length / 2);
    const prev = nonNullBuckets.slice(0, midIdx);
    const next = nonNullBuckets.slice(midIdx);
    const prevAvg = prev.reduce((s, b) => s + (b.avgFlow ?? 0), 0) / prev.length;
    const nextAvg = next.reduce((s, b) => s + (b.avgFlow ?? 0), 0) / next.length;
    if (prevAvg > 0) {
      trendPct = Math.round(((nextAvg - prevAvg) / prevAvg) * 1000) / 10;
    } else if (nextAvg === 0) {
      trendPct = 0;
    } else {
      trendPct = 100;
    }
  }

  return {
    lastSeenAt,
    latestFlow,
    latestSpeed,
    latestHeadway,
    latestOccupancy,
    latestVolume,
    intervalAvgFlow,
    intervalAvgSpeed,
    intervalAvgOccupancy,
    sampleCount,
    trendPct,
    trendDirection: computeDirectionFromPct(trendPct),
    sparkline: combinedSeries.map((s) => s.avgFlow),
    series: combinedSeries,
  };
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  // --- AUTHENTICATION ---
  router.get('/auth/status', (_req, res) => {
    res.json({
      needsInitialSetup: needsInitialAdminSetup(),
      envAdminConfigured: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    });
  });

  router.post('/auth/setup', (req, res) => {
    if (!needsInitialAdminSetup()) {
      res.status(403).json({ error: 'Inicijalni administratorski račun već je postavljen.' });
      return;
    }

    const { username, displayName, password } = req.body as {
      username?: unknown;
      displayName?: unknown;
      password?: unknown;
    };

    const cleanUsername =
      typeof username === 'string' && username.trim()
        ? username.trim().toLowerCase()
        : 'admin';
    const cleanDisplayName =
      typeof displayName === 'string' && displayName.trim()
        ? displayName.trim()
        : 'Administrator';

    if (!/^[a-z0-9._@-]{3,40}$/.test(cleanUsername)) {
      res.status(400).json({
        error: 'Korisničko ime mora imati 3–40 znakova (slova, brojevi, ., _, @, -).',
      });
      return;
    }

    if (typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Lozinka mora sadržavati najmanje 8 znakova.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const createInitialAdmin = db.transaction(() => {
      const cntRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1`)
        .get() as { cnt: number };
      if (cntRow.cnt > 0) {
        return null;
      }
      const result = db
        .prepare(
          `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
           VALUES (?, ?, ?, 'admin', 1, ?)`
        )
        .run(cleanUsername, cleanDisplayName, hashPassword(password), nowIso);

      return Number(result.lastInsertRowid);
    });

    const userId = createInitialAdmin();
    if (userId === null) {
      res.status(403).json({ error: 'Administrator je već konfiguriran.' });
      return;
    }

    const token = createSessionForUser(userId);
    res.status(201).json({
      token,
      user: {
        id: userId,
        username: cleanUsername,
        displayName: cleanDisplayName,
        role: 'admin',
        isActive: true,
      },
    });
  });

  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body as {
      username?: unknown;
      password?: unknown;
    };

    if (typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Unesite korisničko ime i lozinku.' });
      return;
    }

    const user = authenticateCredentials(username, password);
    if (!user) {
      res.status(401).json({ error: 'Neispravno korisničko ime ili lozinka.' });
      return;
    }

    const token = createSessionForUser(user.id);
    res.json({ token, user });
  });

  router.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.sessionTokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
    }
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // --- COUNTERS & TRENDS (DIRECTION & LANE AWARE, NEVER BLENDING OPPOSING DIRECTIONS) ---
  router.get('/counters', requireAuth, (req, res) => {
    const interval = parseInterval(req.query.interval);
    const anchor = parseAnchor(req.query.anchor);
    const refEpoch = parseRefEpoch(req.query.refTime);
    const rawBucketEpoch = parseRefEpoch(req.query.bucketTime);
    const isHistoricalSlice = refEpoch !== null;
    const queryText = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const trendFilter = typeof req.query.trend === 'string' ? req.query.trend : 'all';
    const sourceFilter = parseSourceFilter(req.query.source);

    const minLat = req.query.minLat !== undefined ? Number(req.query.minLat) : null;
    const maxLat = req.query.maxLat !== undefined ? Number(req.query.maxLat) : null;
    const minLon = req.query.minLon !== undefined ? Number(req.query.minLon) : null;
    const maxLon = req.query.maxLon !== undefined ? Number(req.query.maxLon) : null;

    const bounds = getWindowBounds(interval, anchor, refEpoch);
    const cfg = INTERVAL_CONFIGS[interval];
    const selectedBucketEpoch =
      rawBucketEpoch !== null
        ? Math.floor(rawBucketEpoch / cfg.bucketSize) * cfg.bucketSize
        : null;

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (sourceFilter) {
      whereClauses.push('source_feed = ?');
      params.push(sourceFilter);
    }

    if (queryText) {
      whereClauses.push(
        `(LOWER(counter_id) LIKE ? OR LOWER(COALESCE(source_counter_id, '')) LIKE ? OR LOWER(COALESCE(location_id, '')) LIKE ? OR LOWER(title) LIKE ? OR LOWER(COALESCE(site_name, '')) LIKE ? OR LOWER(description) LIKE ? OR LOWER(COALESCE(road_name, '')) LIKE ?)`
      );
      const likeVal = `%${queryText}%`;
      params.push(likeVal, likeVal, likeVal, likeVal, likeVal, likeVal, likeVal);
    }

    if (minLat !== null && Number.isFinite(minLat)) {
      whereClauses.push('latitude >= ?');
      params.push(minLat);
    }
    if (maxLat !== null && Number.isFinite(maxLat)) {
      whereClauses.push('latitude <= ?');
      params.push(maxLat);
    }
    if (minLon !== null && Number.isFinite(minLon)) {
      whereClauses.push('longitude >= ?');
      params.push(minLon);
    }
    if (maxLon !== null && Number.isFinite(maxLon)) {
      whereClauses.push('longitude <= ?');
      params.push(maxLon);
    }

    const sqlWhere = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const counterRows = db
      .prepare(
        `SELECT counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
                source_feed, road_name, title, site_name, description, direction_label, lane_label,
                longitude, latitude, refresh_rate_ms, last_seen_at,
                latest_flow, latest_speed, latest_headway, latest_occupancy
         FROM counters
         ${sqlWhere}
         ORDER BY counter_id ASC, direction ASC, lane ASC`
      )
      .all(...params) as CounterRow[];

    let effectiveStart = bounds.startEpoch;
    let effectiveEnd = bounds.endEpoch;
    if (!isHistoricalSlice && anchor === 'now' && bounds.latestDbEpoch !== null) {
      const latestBucket = Math.floor(bounds.latestDbEpoch / cfg.bucketSize) * cfg.bucketSize;
      if (latestBucket > bounds.endBucketStart && latestBucket <= bounds.endBucketStart + 7200) {
        effectiveStart = latestBucket - (cfg.bucketCount - 1) * cfg.bucketSize;
        effectiveEnd = latestBucket + cfg.bucketSize - 1;
      }
    }

    const aggRows = db
      .prepare(
        `SELECT counter_id, direction, lane, bucket_epoch, avg_flow, avg_speed, avg_headway, avg_occupancy, estimated_volume, sample_count
         FROM ${cfg.aggTable}
         WHERE bucket_epoch >= ? AND bucket_epoch <= ?
         ORDER BY bucket_epoch ASC`
      )
      .all(effectiveStart, effectiveEnd) as AggBucketRow[];

    const aggByChannel = new Map<string, AggBucketRow[]>();
    for (const r of aggRows) {
      const k = channelKey(r.counter_id, r.direction, r.lane);
      const list = aggByChannel.get(k);
      if (list) list.push(r);
      else aggByChannel.set(k, [r]);
    }

    const { p85ByLane, p85ByDirection, p85ByLocation } = loadP85Maps();

    const groupedLocations = new Map<
      string,
      Array<{ row: CounterRow; meta: ParsedCounterMetadata }>
    >();
    for (const row of counterRows) {
      const meta = metaFromRow(row);
      const locKey = row.location_id?.trim() || meta.locationId;
      const list = groupedLocations.get(locKey);
      if (list) list.push({ row, meta });
      else groupedLocations.set(locKey, [{ row, meta }]);
    }

    const bucketAgg = Array.from({ length: bounds.bucketCount }, (_, i) => {
      const bucketStart = effectiveStart + i * bounds.bucketSize;
      return {
        bucketStartIso: new Date(bucketStart * 1000).toISOString(),
        label: formatBucketLabel(bucketStart, interval),
        flowSum: 0,
        speedWeightedSum: 0,
        speedWeightTotal: 0,
        speedSimpleSum: 0,
        speedCount: 0,
        directionCount: 0,
      };
    });

    const items = [];
    for (const [locationId, entries] of groupedLocations.entries()) {
      const laneResults = entries.map(({ row, meta }) => ({
        row,
        meta,
        computed: buildLaneSeriesFromAgg(
          aggByChannel.get(channelKey(row.counter_id, row.direction, row.lane)) ?? [],
          interval,
          effectiveStart,
          cfg.windowSec,
          bounds.bucketSize,
          bounds.bucketCount
        ),
      }));

      // Group lanes strictly per Direction (never mix opposing directions)
      const byDirection = new Map<string, typeof laneResults>();
      for (const lr of laneResults) {
        const dir = lr.row.direction || lr.meta.direction || '1';
        const list = byDirection.get(dir);
        if (list) list.push(lr);
        else byDirection.set(dir, [lr]);
      }

      const sortedDirEntries = Array.from(byDirection.entries()).sort(([a], [b]) => {
        const rankDiff = directionSortRank(a) - directionSortRank(b);
        return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
      });

      const directionsSummary = sortedDirEntries.map(([dirCode, dirLanes]) => {
        dirLanes.sort((a, b) => {
          const rankDiff = laneSortRank(a.row.lane) - laneSortRank(b.row.lane);
          return rankDiff !== 0 ? rankDiff : a.row.counter_id.localeCompare(b.row.counter_id);
        });

        const dirAgg = combineSameDirectionLanes(
          dirLanes,
          interval,
          effectiveStart,
          bounds.bucketSize,
          bounds.bucketCount,
          isHistoricalSlice,
          selectedBucketEpoch
        );

        const dirP85 =
          p85ByDirection.get(`${locationId}::${dirCode}`) ??
          p85ByLane.get(
            channelKey(dirLanes[0].row.counter_id, dirLanes[0].row.direction, dirLanes[0].row.lane)
          ) ??
          null;
        const effectiveDirSpeed =
          selectedBucketEpoch !== null
            ? dirAgg.latestSpeed
            : (dirAgg.latestSpeed ?? dirAgg.intervalAvgSpeed);
        const dirSpeedMetrics = classifySpeedVsV85Backend(effectiveDirSpeed, dirP85);
        const dirLabel =
          dirLanes[0].row.direction_label?.trim() ||
          dirLanes[0].meta.directionLabel ||
          formatDirectionLabel(dirCode);

        const laneSummaries = dirLanes.map((l) => {
          const laneKey = channelKey(l.row.counter_id, l.row.direction, l.row.lane);
          const laneP85 = p85ByLane.get(laneKey) ?? null;
          const exactLaneBucket =
            selectedBucketEpoch !== null
              ? (l.computed.series.find(
                  (b) => Math.floor(Date.parse(b.bucketStartIso) / 1000) === selectedBucketEpoch
                ) ?? null)
              : null;
          const lastLaneBucket =
            selectedBucketEpoch !== null
              ? exactLaneBucket
              : isHistoricalSlice
                ? getLastNonEmptyBucket(l.computed.series)
                : null;
          const useBucketLaneValues = selectedBucketEpoch !== null || isHistoricalSlice;
          const laneFlow = useBucketLaneValues
            ? (lastLaneBucket?.avgFlow ?? null)
            : l.row.latest_flow;
          const laneSpeed = useBucketLaneValues
            ? (lastLaneBucket?.avgSpeed ?? null)
            : l.row.latest_speed;
          const laneHeadway = useBucketLaneValues
            ? (lastLaneBucket?.avgHeadway ?? null)
            : l.row.latest_headway;
          const laneOccupancy = useBucketLaneValues
            ? (lastLaneBucket?.avgOccupancy ?? null)
            : l.row.latest_occupancy;
          const laneVolume = useBucketLaneValues
            ? (lastLaneBucket?.estimatedVolume ?? null)
            : (l.computed.latestVolume ?? estimateBucketVolume(l.row.latest_flow, interval));
          const laneLastSeen = useBucketLaneValues
            ? (lastLaneBucket?.bucketStartIso ?? '')
            : l.row.last_seen_at;

          const laneSpeedMetrics = classifySpeedVsV85Backend(
            selectedBucketEpoch !== null ? laneSpeed : (laneSpeed ?? l.computed.intervalAvgSpeed),
            laneP85
          );

          return {
            counterId: l.row.counter_id,
            sourceCounterId: l.row.source_counter_id ?? l.row.counter_id,
            direction: l.row.direction,
            lane: l.row.lane,
            laneCode: l.meta.laneCode,
            directionCode: l.row.direction,
            directionLabel: dirLabel,
            laneRole: decodeLaneRole(l.row.lane),
            laneDisplayLabel:
              l.row.lane_label?.trim() ||
              formatLaneDisplayLabel(dirLabel, l.row.lane, l.meta.laneCode, l.meta.subChannel),
            title: l.row.site_name ?? l.row.title,
            description: l.row.description,
            lastSeenAt: laneLastSeen,
            latestFlow: laneFlow,
            latestSpeed: laneSpeed,
            latestHeadway: laneHeadway,
            latestOccupancy: laneOccupancy,
            latestVolume: laneVolume,
            p85Speed: laneP85,
            speedDropPct: laneSpeedMetrics.speedDropPct,
            speedClass: laneSpeedMetrics.speedClass,
            intervalAvgFlow: l.computed.intervalAvgFlow,
            intervalAvgSpeed: l.computed.intervalAvgSpeed,
            intervalAvgOccupancy: l.computed.intervalAvgOccupancy,
            sampleCount: l.computed.sampleCount,
            trendPct: l.computed.trendPct,
            trendDirection: l.computed.trendDirection,
          };
        });

        const avgLat =
          dirLanes.reduce((s, e) => s + e.row.latitude, 0) / Math.max(1, dirLanes.length);
        const avgLon =
          dirLanes.reduce((s, e) => s + e.row.longitude, 0) / Math.max(1, dirLanes.length);

        return {
          direction: dirCode,
          directionCode: dirCode,
          directionLabel: dirLabel,
          latitude: avgLat,
          longitude: avgLon,
          laneCount: laneSummaries.length,
          lastSeenAt: dirAgg.lastSeenAt,
          latestFlow: dirAgg.latestFlow,
          latestSpeed: dirAgg.latestSpeed,
          latestHeadway: dirAgg.latestHeadway,
          latestOccupancy: dirAgg.latestOccupancy,
          latestVolume: dirAgg.latestVolume,
          p85Speed: dirP85,
          speedDropPct: dirSpeedMetrics.speedDropPct,
          speedClass: dirSpeedMetrics.speedClass,
          intervalAvgFlow: dirAgg.intervalAvgFlow,
          intervalAvgSpeed: dirAgg.intervalAvgSpeed,
          intervalAvgOccupancy: dirAgg.intervalAvgOccupancy,
          sampleCount: dirAgg.sampleCount,
          trendPct: dirAgg.trendPct,
          trendDirection: dirAgg.trendDirection,
          sparkline: dirAgg.sparkline,
          series: dirAgg.series,
          lanes: laneSummaries,
        };
      });

      const primaryDir = directionsSummary[0];
      if (
        trendFilter !== 'all' &&
        !directionsSummary.some((d) => d.trendDirection === trendFilter)
      ) {
        continue;
      }

      // Accumulate network-wide series across directional carriageways (without blending opposing directions internally)
      for (const dirSummary of directionsSummary) {
        for (let i = 0; i < bounds.bucketCount; i++) {
          const b = dirSummary.series[i];
          if (b && b.avgFlow !== null) {
            bucketAgg[i].flowSum += b.avgFlow;
            bucketAgg[i].directionCount += 1;
            if (b.avgSpeed !== null && b.avgSpeed > 0) {
              bucketAgg[i].speedSimpleSum += b.avgSpeed;
              bucketAgg[i].speedCount += 1;
              if (b.avgFlow > 0) {
                bucketAgg[i].speedWeightedSum += b.avgSpeed * b.avgFlow;
                bucketAgg[i].speedWeightTotal += b.avgFlow;
              }
            }
          }
        }
      }

      const primaryRow = entries[0].row;
      const primaryMeta = entries[0].meta;
      const avgLat =
        entries.reduce((s, e) => s + e.row.latitude, 0) / Math.max(1, entries.length);
      const avgLon =
        entries.reduce((s, e) => s + e.row.longitude, 0) / Math.max(1, entries.length);

      const allLanes = directionsSummary.flatMap((d) => d.lanes);
      const stationSiteName =
        entries.find((e) => e.row.site_name)?.row.site_name ?? primaryRow.title;

      const description =
        directionsSummary.length > 1
          ? `${directionsSummary.length} smjera · ${allLanes.length} traka · ${primaryDir.directionLabel}: ${primaryDir.latestFlow ?? 0} voz/h`
          : allLanes.length > 1
            ? `${primaryDir.directionLabel} · ${allLanes.length} prometne trake · Zbirno ${primaryDir.latestFlow ?? 0} voz/h, prosj. ${primaryDir.latestSpeed ?? '—'} km/h`
            : primaryRow.description;

      const locationTitle =
        allLanes.length > 1 && stationSiteName === primaryRow.counter_id
          ? locationId
          : stationSiteName;

      items.push({
        counterId: locationId,
        locationId,
        counterNumber: primaryMeta.counterNumber,
        sourceFeed: (primaryRow.source_feed ?? 'hc_counters_datex') as DatexSourceFeed,
        roadName: primaryRow.road_name ?? null,
        title: locationTitle,
        siteName: stationSiteName,
        description,
        longitude: avgLon,
        latitude: avgLat,
        refreshRateMs: primaryRow.refresh_rate_ms,
        lastSeenAt: primaryDir.lastSeenAt,
        latestFlow: primaryDir.latestFlow,
        latestSpeed: primaryDir.latestSpeed,
        latestHeadway: primaryDir.latestHeadway,
        latestOccupancy: primaryDir.latestOccupancy,
        latestVolume: primaryDir.latestVolume,
        p85Speed: primaryDir.p85Speed ?? p85ByLocation.get(locationId) ?? null,
        speedDropPct: primaryDir.speedDropPct,
        speedClass: primaryDir.speedClass,
        intervalAvgFlow: primaryDir.intervalAvgFlow,
        intervalAvgSpeed: primaryDir.intervalAvgSpeed,
        intervalAvgOccupancy: primaryDir.intervalAvgOccupancy,
        sampleCount: primaryDir.sampleCount,
        trendPct: primaryDir.trendPct,
        trendDirection: primaryDir.trendDirection,
        sparkline: primaryDir.sparkline,
        laneCount: allLanes.length,
        directionCount: directionsSummary.length,
        directions: directionsSummary.map(({ series: _s, ...rest }) => rest),
        lanes: allLanes,
      });
    }

    items.sort(
      (a, b) => (b.latestFlow ?? -1) - (a.latestFlow ?? -1) || a.locationId.localeCompare(b.locationId)
    );

    const networkSeries = bucketAgg.map((b) => ({
      bucketStartIso: b.bucketStartIso,
      label: b.label,
      avgFlow: b.directionCount > 0 ? Math.round(b.flowSum / b.directionCount) : null,
      avgSpeed:
        b.speedWeightTotal > 0
          ? Math.round((b.speedWeightedSum / b.speedWeightTotal) * 10) / 10
          : b.speedCount > 0
            ? Math.round((b.speedSimpleSum / b.speedCount) * 10) / 10
            : null,
      activeCounters: b.directionCount,
      sampleCount: b.directionCount,
    }));

    const latestDbIso =
      bounds.latestDbEpoch !== null ? new Date(bounds.latestDbEpoch * 1000).toISOString() : null;
    const nowEpoch = Math.floor(Date.now() / 1000);
    const isStaleArchive =
      bounds.latestDbEpoch !== null && nowEpoch - bounds.latestDbEpoch > 24 * 3600;

    res.json({
      interval,
      anchor,
      windowStartIso: new Date(effectiveStart * 1000).toISOString(),
      windowEndIso: new Date(effectiveEnd * 1000).toISOString(),
      latestDbAt: latestDbIso,
      isStaleArchive,
      totalMatched: items.length,
      counters: items,
      networkSeries,
    });
  });

  router.get('/counters/:id/series', requireAuth, (req, res) => {
    const rawId = decodeURIComponent(String(req.params.id || '')).trim();
    if (!rawId) {
      res.status(400).json({ error: 'Nedostaje šifra brojačkog mjesta.' });
      return;
    }

    const { locationId, baseCounterId } = parseCounterMetadata(rawId);

    const laneRows = db
      .prepare(
        `SELECT counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
                source_feed, road_name, title, site_name, description, direction_label, lane_label,
                longitude, latitude, refresh_rate_ms, last_seen_at,
                latest_flow, latest_speed, latest_headway, latest_occupancy
         FROM counters
         WHERE location_id = ?
            OR base_counter_id = ?
            OR counter_id = ?
            OR source_counter_id = ?
            OR location_id = ?
         ORDER BY direction ASC, lane ASC, counter_id ASC`
      )
      .all(rawId, rawId, rawId, rawId, locationId) as CounterRow[];

    if (laneRows.length === 0 && baseCounterId !== rawId) {
      const byBase = db
        .prepare(
          `SELECT counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
                  source_feed, road_name, title, site_name, description, direction_label, lane_label,
                  longitude, latitude, refresh_rate_ms, last_seen_at,
                  latest_flow, latest_speed, latest_headway, latest_occupancy
           FROM counters
           WHERE counter_id = ? OR base_counter_id = ? OR location_id = ?
           ORDER BY direction ASC, lane ASC, counter_id ASC`
        )
        .all(baseCounterId, baseCounterId, baseCounterId) as CounterRow[];
      laneRows.push(...byBase);
    }

    if (laneRows.length === 0) {
      res.status(404).json({ error: 'Brojačko mjesto nije pronađeno.' });
      return;
    }

    const interval = parseInterval(req.query.interval);
    const anchor = parseAnchor(req.query.anchor);
    const refEpoch = parseRefEpoch(req.query.refTime);
    const isHistoricalSlice = refEpoch !== null;
    const bounds = getWindowBounds(interval, anchor, refEpoch);
    const cfg = INTERVAL_CONFIGS[interval];

    const uniqueCounterIds = Array.from(new Set(laneRows.map((r) => r.counter_id)));
    const placeholders = uniqueCounterIds.map(() => '?').join(', ');

    const maxLaneBucketRow = db
      .prepare(
        `SELECT MAX(bucket_epoch) AS max_bucket
         FROM ${cfg.aggTable}
         WHERE counter_id IN (${placeholders})`
      )
      .get(...uniqueCounterIds) as { max_bucket: number | null };

    let effectiveStart = bounds.startEpoch;
    let effectiveEnd = bounds.endEpoch;
    if (
      !isHistoricalSlice &&
      anchor === 'now' &&
      maxLaneBucketRow.max_bucket !== null &&
      maxLaneBucketRow.max_bucket > bounds.endBucketStart &&
      maxLaneBucketRow.max_bucket <= bounds.endBucketStart + 7200
    ) {
      effectiveStart = maxLaneBucketRow.max_bucket - (cfg.bucketCount - 1) * cfg.bucketSize;
      effectiveEnd = maxLaneBucketRow.max_bucket + cfg.bucketSize - 1;
    }

    const aggRows = db
      .prepare(
        `SELECT counter_id, direction, lane, bucket_epoch, avg_flow, avg_speed, avg_headway, avg_occupancy, estimated_volume, sample_count
         FROM ${cfg.aggTable}
         WHERE counter_id IN (${placeholders}) AND bucket_epoch >= ? AND bucket_epoch <= ?
         ORDER BY bucket_epoch ASC`
      )
      .all(...uniqueCounterIds, effectiveStart, effectiveEnd) as AggBucketRow[];

    const aggByChannel = new Map<string, AggBucketRow[]>();
    for (const r of aggRows) {
      const k = channelKey(r.counter_id, r.direction, r.lane);
      const list = aggByChannel.get(k);
      if (list) list.push(r);
      else aggByChannel.set(k, [r]);
    }

    const { p85ByLane, p85ByDirection, p85ByLocation } = loadP85Maps();

    const laneResults = laneRows.map((row) => {
      const meta = metaFromRow(row);
      const computed = buildLaneSeriesFromAgg(
        aggByChannel.get(channelKey(row.counter_id, row.direction, row.lane)) ?? [],
        interval,
        effectiveStart,
        cfg.windowSec,
        bounds.bucketSize,
        bounds.bucketCount
      );
      return { row, meta, computed };
    });

    const primaryRow = laneRows[0];
    const primaryMeta = metaFromRow(primaryRow);
    const effectiveLocationId = primaryRow.location_id?.trim() || primaryMeta.locationId;
    const avgLat = laneRows.reduce((s, r) => s + r.latitude, 0) / Math.max(1, laneRows.length);
    const avgLon = laneRows.reduce((s, r) => s + r.longitude, 0) / Math.max(1, laneRows.length);

    // Group lanes strictly by direction (never average opposing directions)
    const dirGroups = new Map<string, typeof laneResults>();
    for (const l of laneResults) {
      const dir = l.row.direction || l.meta.direction || '1';
      let list = dirGroups.get(dir);
      if (!list) {
        list = [];
        dirGroups.set(dir, list);
      }
      list.push(l);
    }

    const sortedDirEntries = Array.from(dirGroups.entries()).sort(([a], [b]) => {
      const rankDiff = directionSortRank(a) - directionSortRank(b);
      return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
    });

    const directions = sortedDirEntries.map(([dirCode, dirLanes]) => {
      dirLanes.sort((a, b) => {
        const rankDiff = laneSortRank(a.row.lane) - laneSortRank(b.row.lane);
        return rankDiff !== 0 ? rankDiff : a.row.counter_id.localeCompare(b.row.counter_id);
      });

      const dirAgg = combineSameDirectionLanes(
        dirLanes,
        interval,
        effectiveStart,
        bounds.bucketSize,
        bounds.bucketCount,
        isHistoricalSlice
      );

      const dirP85 =
        p85ByDirection.get(`${effectiveLocationId}::${dirCode}`) ??
        p85ByLane.get(
          channelKey(dirLanes[0].row.counter_id, dirLanes[0].row.direction, dirLanes[0].row.lane)
        ) ??
        null;
      const dirSpeedMetrics = classifySpeedVsV85Backend(
        dirAgg.latestSpeed ?? dirAgg.intervalAvgSpeed,
        dirP85
      );
      const dirLabel =
        dirLanes[0].row.direction_label?.trim() ||
        dirLanes[0].meta.directionLabel ||
        formatDirectionLabel(dirCode);

      return {
        direction: dirCode,
        directionCode: dirCode,
        directionLabel: dirLabel,
        laneCount: dirLanes.length,
        laneIds: dirLanes.map((g) => channelKey(g.row.counter_id, g.row.direction, g.row.lane)),
        latestFlow: dirAgg.latestFlow,
        latestSpeed: dirAgg.latestSpeed,
        latestHeadway: dirAgg.latestHeadway,
        latestOccupancy: dirAgg.latestOccupancy,
        latestVolume: dirAgg.latestVolume,
        p85Speed: dirP85,
        speedDropPct: dirSpeedMetrics.speedDropPct,
        speedClass: dirSpeedMetrics.speedClass,
        trend: {
          intervalAvgFlow: dirAgg.intervalAvgFlow,
          intervalAvgSpeed: dirAgg.intervalAvgSpeed,
          intervalAvgOccupancy: dirAgg.intervalAvgOccupancy,
          sampleCount: dirAgg.sampleCount,
          trendPct: dirAgg.trendPct,
          trendDirection: dirAgg.trendDirection,
        },
        series: dirAgg.series,
      };
    });

    const primaryDir = directions[0];

    const lanesPayload = laneResults
      .slice()
      .sort((a, b) => {
        const dDiff = directionSortRank(a.row.direction) - directionSortRank(b.row.direction);
        if (dDiff !== 0) return dDiff;
        const lDiff = laneSortRank(a.row.lane) - laneSortRank(b.row.lane);
        if (lDiff !== 0) return lDiff;
        return a.row.counter_id.localeCompare(b.row.counter_id);
      })
      .map((l) => {
        const key = channelKey(l.row.counter_id, l.row.direction, l.row.lane);
        const laneP85 = p85ByLane.get(key) ?? null;
        const lastLaneBucket = isHistoricalSlice ? getLastNonEmptyBucket(l.computed.series) : null;
        const laneFlow = isHistoricalSlice ? (lastLaneBucket?.avgFlow ?? null) : l.row.latest_flow;
        const laneSpeed = isHistoricalSlice
          ? (lastLaneBucket?.avgSpeed ?? null)
          : l.row.latest_speed;
        const laneHeadway = isHistoricalSlice
          ? (lastLaneBucket?.avgHeadway ?? null)
          : l.row.latest_headway;
        const laneOccupancy = isHistoricalSlice
          ? (lastLaneBucket?.avgOccupancy ?? null)
          : l.row.latest_occupancy;
        const laneVolume = isHistoricalSlice
          ? (lastLaneBucket?.estimatedVolume ?? null)
          : (l.computed.latestVolume ?? estimateBucketVolume(l.row.latest_flow, interval));
        const laneLastSeen = isHistoricalSlice
          ? (lastLaneBucket?.bucketStartIso ?? '')
          : l.row.last_seen_at;

        const dirLabel =
          l.row.direction_label?.trim() ||
          l.meta.directionLabel ||
          formatDirectionLabel(l.row.direction);
        const laneSpeedMetrics = classifySpeedVsV85Backend(
          laneSpeed ?? l.computed.intervalAvgSpeed,
          laneP85
        );
        return {
          channelKey: key,
          counterId: l.row.counter_id,
          sourceCounterId: l.row.source_counter_id ?? l.row.counter_id,
          direction: l.row.direction,
          lane: l.row.lane,
          laneCode: l.meta.laneCode,
          directionCode: l.row.direction,
          directionLabel: dirLabel,
          laneRole: decodeLaneRole(l.row.lane),
          laneDisplayLabel:
            l.row.lane_label?.trim() ||
            formatLaneDisplayLabel(dirLabel, l.row.lane, l.meta.laneCode, l.meta.subChannel),
          title: l.row.site_name ?? l.row.title,
          description: l.row.description,
          lastSeenAt: laneLastSeen,
          latestFlow: laneFlow,
          latestSpeed: laneSpeed,
          latestHeadway: laneHeadway,
          latestOccupancy: laneOccupancy,
          latestVolume: laneVolume,
          p85Speed: laneP85,
          speedDropPct: laneSpeedMetrics.speedDropPct,
          speedClass: laneSpeedMetrics.speedClass,
          trend: {
            intervalAvgFlow: l.computed.intervalAvgFlow,
            intervalAvgSpeed: l.computed.intervalAvgSpeed,
            intervalAvgOccupancy: l.computed.intervalAvgOccupancy,
            sampleCount: l.computed.sampleCount,
            trendPct: l.computed.trendPct,
            trendDirection: l.computed.trendDirection,
          },
          series: l.computed.series,
        };
      });

    const stationSiteName =
      laneRows.find((r) => r.site_name)?.site_name ?? primaryRow.title;
    const locationTitle =
      lanesPayload.length > 1 && stationSiteName === primaryRow.counter_id
        ? effectiveLocationId
        : stationSiteName;
    const locationDescription =
      directions.length > 1
        ? `${directions.length} smjera · ${lanesPayload.length} traka · ${stationSiteName}`
        : primaryRow.description;

    res.json({
      counter: {
        counterId: effectiveLocationId,
        locationId: effectiveLocationId,
        counterNumber: primaryMeta.counterNumber,
        sourceFeed: (primaryRow.source_feed ?? 'hc_counters_datex') as DatexSourceFeed,
        roadName: primaryRow.road_name ?? null,
        title: locationTitle,
        siteName: stationSiteName,
        description: locationDescription,
        longitude: avgLon,
        latitude: avgLat,
        refreshRateMs: primaryRow.refresh_rate_ms,
        lastSeenAt: primaryDir ? laneResults[0].row.last_seen_at : primaryRow.last_seen_at,
        latestFlow: primaryDir?.latestFlow ?? null,
        latestSpeed: primaryDir?.latestSpeed ?? null,
        latestHeadway: primaryDir?.latestHeadway ?? null,
        latestOccupancy: primaryDir?.latestOccupancy ?? null,
        latestVolume: primaryDir?.latestVolume ?? null,
        p85Speed: primaryDir?.p85Speed ?? p85ByLocation.get(effectiveLocationId) ?? null,
        speedDropPct: primaryDir?.speedDropPct ?? null,
        speedClass: primaryDir?.speedClass ?? 'unknown',
        laneCount: laneRows.length,
        directionCount: directions.length,
      },
      interval,
      anchor,
      trend: primaryDir?.trend ?? {
        intervalAvgFlow: null,
        intervalAvgSpeed: null,
        intervalAvgOccupancy: null,
        sampleCount: 0,
        trendPct: null,
        trendDirection: 'insufficient',
      },
      series: primaryDir?.series ?? [],
      directions,
      lanes: lanesPayload,
    });
  });

  // --- FULL DATABASE LOCATIONS EXPLORER ---
  router.get('/locations/records', requireAuth, (req, res) => {
    const rawDataset = typeof req.query.dataset === 'string' ? req.query.dataset : '15m';
    const dataset: '15m' | '1h' | '1d' | 'raw' | 'latest' =
      rawDataset === '1h' ||
      rawDataset === '1d' ||
      rawDataset === 'raw' ||
      rawDataset === 'latest'
        ? rawDataset
        : '15m';

    const queryText = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const directionFilter =
      typeof req.query.direction === 'string' && req.query.direction.trim() && req.query.direction !== 'all'
        ? normalizeDirectionValue(req.query.direction)
        : null;
    const laneFilter =
      typeof req.query.lane === 'string' && req.query.lane.trim() && req.query.lane !== 'all'
        ? normalizeLaneValue(req.query.lane)
        : null;

    const rawFrom = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const rawTo = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const minLat = req.query.minLat !== undefined && req.query.minLat !== '' ? Number(req.query.minLat) : null;
    const maxLat = req.query.maxLat !== undefined && req.query.maxLat !== '' ? Number(req.query.maxLat) : null;
    const minLon = req.query.minLon !== undefined && req.query.minLon !== '' ? Number(req.query.minLon) : null;
    const maxLon = req.query.maxLon !== undefined && req.query.maxLon !== '' ? Number(req.query.maxLon) : null;

    let fromEpoch: number | null = null;
    let toEpoch: number | null = null;
    if (rawFrom) {
      const ms = Date.parse(rawFrom);
      if (!Number.isFinite(ms)) {
        res.status(400).json({ error: 'Neispravan početni datum/vrijeme.' });
        return;
      }
      fromEpoch = Math.floor(ms / 1000);
    }
    if (rawTo) {
      const ms = Date.parse(rawTo);
      if (!Number.isFinite(ms)) {
        res.status(400).json({ error: 'Neispravan završni datum/vrijeme.' });
        return;
      }
      toEpoch = Math.floor(ms / 1000);
    }

    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const pageSize = Math.min(
      200,
      Math.max(10, Number.parseInt(String(req.query.pageSize ?? '50'), 10) || 50)
    );
    const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'time';
    const sortDir = req.query.sortDir === 'asc' ? 'ASC' : 'DESC';

    const sourceFilter = parseSourceFilter(req.query.source);
    const { p85ByLane } = loadP85Maps();

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (sourceFilter) {
      whereClauses.push('c.source_feed = ?');
      params.push(sourceFilter);
    }
    if (directionFilter) {
      whereClauses.push('c.direction = ?');
      params.push(directionFilter);
    }
    if (laneFilter) {
      whereClauses.push('c.lane = ?');
      params.push(laneFilter);
    }

    if (queryText) {
      whereClauses.push(
        `(LOWER(c.counter_id) LIKE ? OR LOWER(COALESCE(c.source_counter_id, '')) LIKE ? OR LOWER(COALESCE(c.location_id, '')) LIKE ? OR LOWER(c.title) LIKE ? OR LOWER(COALESCE(c.site_name, '')) LIKE ? OR LOWER(c.description) LIKE ? OR LOWER(COALESCE(c.road_name, '')) LIKE ?)`
      );
      const likeVal = `%${queryText}%`;
      params.push(likeVal, likeVal, likeVal, likeVal, likeVal, likeVal, likeVal);
    }
    if (minLat !== null && Number.isFinite(minLat)) {
      whereClauses.push('c.latitude >= ?');
      params.push(minLat);
    }
    if (maxLat !== null && Number.isFinite(maxLat)) {
      whereClauses.push('c.latitude <= ?');
      params.push(maxLat);
    }
    if (minLon !== null && Number.isFinite(minLon)) {
      whereClauses.push('c.longitude >= ?');
      params.push(minLon);
    }
    if (maxLon !== null && Number.isFinite(maxLon)) {
      whereClauses.push('c.longitude <= ?');
      params.push(maxLon);
    }

    if (dataset === 'latest') {
      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const countRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM counters c ${whereSql}`)
        .get(...params) as { cnt: number };

      const orderCol =
        sortBy === 'counterId'
          ? 'c.counter_id'
          : sortBy === 'speed'
            ? 'COALESCE(c.latest_speed, -1)'
            : sortBy === 'volume' || sortBy === 'flow'
              ? 'COALESCE(c.latest_flow, -1)'
              : 'c.last_seen_at';

      const totalRecords = countRow.cnt;
      const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;

      const rows = db
        .prepare(
          `SELECT c.counter_id, c.direction, c.lane, c.source_counter_id, c.base_counter_id,
                  c.location_id, c.source_feed, c.road_name, c.title, c.site_name,
                  c.description, c.direction_label, c.lane_label, c.latitude, c.longitude,
                  c.refresh_rate_ms, c.last_seen_at,
                  c.latest_flow, c.latest_speed, c.latest_headway, c.latest_occupancy
           FROM counters c
           ${whereSql}
           ORDER BY ${orderCol} ${sortDir}, c.counter_id ASC, c.direction ASC, c.lane ASC
           LIMIT ? OFFSET ?`
        )
        .all(...params, pageSize, offset) as CounterRow[];

      const records = rows.map((r) => {
        const meta = metaFromRow(r);
        const p85 = p85ByLane.get(channelKey(r.counter_id, r.direction, r.lane)) ?? null;
        const speedMetrics = classifySpeedVsV85Backend(r.latest_speed, p85);
        const dirLabel = r.direction_label?.trim() || meta.directionLabel;
        return {
          key: `${r.counter_id}|${r.direction}|${r.lane}|${r.last_seen_at}`,
          counterId: r.counter_id,
          sourceCounterId: r.source_counter_id ?? r.counter_id,
          locationId: r.location_id?.trim() || meta.locationId,
          sourceFeed: (r.source_feed ?? 'hc_counters_datex') as DatexSourceFeed,
          roadName: r.road_name ?? null,
          direction: r.direction,
          lane: r.lane,
          laneRole: decodeLaneRole(r.lane),
          directionCode: r.direction,
          directionLabel: dirLabel,
          laneCode: meta.laneCode,
          laneLabel:
            r.lane_label?.trim() ||
            formatLaneDisplayLabel(dirLabel, r.lane, meta.laneCode, meta.subChannel),
          title: r.site_name ?? r.title,
          description: r.description,
          latitude: r.latitude,
          longitude: r.longitude,
          timestampIso: r.last_seen_at,
          volume: r.latest_flow !== null ? Math.round(r.latest_flow / 12) : null,
          avgSpeed: r.latest_speed,
          avgFlow: r.latest_flow,
          avgHeadway: r.latest_headway,
          avgOccupancy: r.latest_occupancy,
          p85Speed: p85,
          speedDropPct: speedMetrics.speedDropPct,
          speedClass: speedMetrics.speedClass,
          sampleCount: 1,
        };
      });

      res.json({
        dataset,
        page: safePage,
        pageSize,
        totalRecords,
        totalPages,
        records,
      });
      return;
    }

    if (dataset === 'raw') {
      if (fromEpoch !== null) {
        whereClauses.push('m.recorded_epoch >= ?');
        params.push(fromEpoch);
      }
      if (toEpoch !== null) {
        whereClauses.push('m.recorded_epoch <= ?');
        params.push(toEpoch);
      }

      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM measurements m
           JOIN counters c
             ON c.counter_id = m.counter_id
            AND c.direction = m.direction
            AND c.lane = m.lane
           ${whereSql}`
        )
        .get(...params) as { cnt: number };

      const orderCol =
        sortBy === 'counterId'
          ? 'm.counter_id'
          : sortBy === 'speed'
            ? 'COALESCE(m.speed_avg_kmh, -1)'
            : sortBy === 'volume' || sortBy === 'flow'
              ? 'm.flow_vehicles_per_hour'
              : 'm.recorded_epoch';

      const totalRecords = countRow.cnt;
      const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;

      const rows = db
        .prepare(
          `SELECT m.id, m.counter_id, m.direction, m.lane, m.recorded_at,
                  m.flow_vehicles_per_hour, m.speed_avg_kmh, m.headway_avg_m, m.occupancy_pct,
                  c.source_counter_id, c.title, c.site_name, c.description, c.latitude, c.longitude,
                  c.source_feed, c.location_id, c.road_name, c.direction_label, c.lane_label
           FROM measurements m
           JOIN counters c
             ON c.counter_id = m.counter_id
            AND c.direction = m.direction
            AND c.lane = m.lane
           ${whereSql}
           ORDER BY ${orderCol} ${sortDir}, m.counter_id ASC, m.direction ASC, m.lane ASC
           LIMIT ? OFFSET ?`
        )
        .all(...params, pageSize, offset) as Array<{
        id: number;
        counter_id: string;
        direction: string;
        lane: string;
        recorded_at: string;
        flow_vehicles_per_hour: number;
        speed_avg_kmh: number | null;
        headway_avg_m: number | null;
        occupancy_pct: number | null;
        source_counter_id: string | null;
        title: string;
        site_name: string | null;
        description: string;
        latitude: number;
        longitude: number;
        source_feed: string | null;
        location_id: string | null;
        road_name: string | null;
        direction_label: string | null;
        lane_label: string | null;
      }>;

      const records = rows.map((r) => {
        const meta = parseCounterMetadata(r.source_counter_id || r.counter_id, {
          locationId: r.location_id,
          direction: r.direction,
          lane: r.lane,
          directionLabel: r.direction_label,
          laneLabel: r.lane_label,
        });
        const p85 = p85ByLane.get(channelKey(r.counter_id, r.direction, r.lane)) ?? null;
        const speedMetrics = classifySpeedVsV85Backend(r.speed_avg_kmh, p85);
        const dirLabel = r.direction_label?.trim() || meta.directionLabel;
        return {
          key: `raw-${r.id}`,
          counterId: r.counter_id,
          sourceCounterId: r.source_counter_id ?? r.counter_id,
          locationId: r.location_id?.trim() || meta.locationId,
          sourceFeed: (r.source_feed ?? 'hc_counters_datex') as DatexSourceFeed,
          roadName: r.road_name ?? null,
          direction: r.direction,
          lane: r.lane,
          laneRole: decodeLaneRole(r.lane),
          directionCode: r.direction,
          directionLabel: dirLabel,
          laneCode: meta.laneCode,
          laneLabel:
            r.lane_label?.trim() ||
            formatLaneDisplayLabel(dirLabel, r.lane, meta.laneCode, meta.subChannel),
          title: r.site_name ?? r.title,
          description: r.description,
          latitude: r.latitude,
          longitude: r.longitude,
          timestampIso: r.recorded_at,
          volume: Math.round(r.flow_vehicles_per_hour / 12),
          avgSpeed: r.speed_avg_kmh,
          avgFlow: r.flow_vehicles_per_hour,
          avgHeadway: r.headway_avg_m,
          avgOccupancy: r.occupancy_pct,
          p85Speed: p85,
          speedDropPct: speedMetrics.speedDropPct,
          speedClass: speedMetrics.speedClass,
          sampleCount: 1,
        };
      });

      res.json({
        dataset,
        page: safePage,
        pageSize,
        totalRecords,
        totalPages,
        records,
      });
      return;
    }

    // Curated sub-database tables: agg_15m, agg_1h, agg_1d
    const aggTable =
      dataset === '15m' ? 'agg_15m' : dataset === '1h' ? 'agg_1h' : 'agg_1d';

    if (fromEpoch !== null) {
      whereClauses.push('a.bucket_epoch >= ?');
      params.push(fromEpoch);
    }
    if (toEpoch !== null) {
      whereClauses.push('a.bucket_epoch <= ?');
      params.push(toEpoch);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM ${aggTable} a
         JOIN counters c
           ON c.counter_id = a.counter_id
          AND c.direction = a.direction
          AND c.lane = a.lane
         ${whereSql}`
      )
      .get(...params) as { cnt: number };

    const orderCol =
      sortBy === 'counterId'
        ? 'a.counter_id'
        : sortBy === 'speed'
          ? 'COALESCE(a.avg_speed, -1)'
          : sortBy === 'volume'
            ? 'a.estimated_volume'
            : sortBy === 'flow'
              ? 'a.avg_flow'
              : 'a.bucket_epoch';

    const totalRecords = countRow.cnt;
    const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = db
      .prepare(
        `SELECT a.counter_id, a.location_id, a.direction, a.lane, a.direction_code, a.lane_code,
                a.bucket_epoch, a.bucket_iso, a.avg_flow, a.avg_speed,
                a.avg_headway, a.avg_occupancy, a.estimated_volume, a.sample_count,
                c.source_counter_id, c.title, c.site_name, c.description, c.latitude, c.longitude,
                c.source_feed, c.road_name, c.direction_label, c.lane_label
         FROM ${aggTable} a
         JOIN counters c
           ON c.counter_id = a.counter_id
          AND c.direction = a.direction
          AND c.lane = a.lane
         ${whereSql}
         ORDER BY ${orderCol} ${sortDir}, a.counter_id ASC, a.direction ASC, a.lane ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<{
      counter_id: string;
      location_id: string;
      direction: string;
      lane: string;
      direction_code: string | null;
      lane_code: string | null;
      bucket_epoch: number;
      bucket_iso: string;
      avg_flow: number;
      avg_speed: number | null;
      avg_headway: number | null;
      avg_occupancy: number | null;
      estimated_volume: number;
      sample_count: number;
      source_counter_id: string | null;
      title: string;
      site_name: string | null;
      description: string;
      latitude: number;
      longitude: number;
      source_feed: string | null;
      road_name: string | null;
      direction_label: string | null;
      lane_label: string | null;
    }>;

    const records = rows.map((r) => {
      const meta = parseCounterMetadata(r.source_counter_id || r.counter_id, {
        locationId: r.location_id,
        direction: r.direction,
        lane: r.lane,
        directionLabel: r.direction_label,
        laneLabel: r.lane_label,
      });
      const p85 = p85ByLane.get(channelKey(r.counter_id, r.direction, r.lane)) ?? null;
      const speedMetrics = classifySpeedVsV85Backend(r.avg_speed, p85);
      const dirLabel = r.direction_label?.trim() || meta.directionLabel;
      return {
        key: `${dataset}-${r.counter_id}-${r.direction}-${r.lane}-${r.bucket_epoch}`,
        counterId: r.counter_id,
        sourceCounterId: r.source_counter_id ?? r.counter_id,
        locationId: r.location_id || meta.locationId,
        sourceFeed: (r.source_feed ?? 'hc_counters_datex') as DatexSourceFeed,
        roadName: r.road_name ?? null,
        direction: r.direction,
        lane: r.lane,
        laneRole: decodeLaneRole(r.lane),
        directionCode: r.direction,
        directionLabel: dirLabel,
        laneCode: meta.laneCode,
        laneLabel:
          r.lane_label?.trim() ||
          formatLaneDisplayLabel(dirLabel, r.lane, meta.laneCode, meta.subChannel),
        title: r.site_name ?? r.title,
        description: r.description,
        latitude: r.latitude,
        longitude: r.longitude,
        timestampIso: r.bucket_iso,
        volume: r.estimated_volume,
        avgSpeed: r.avg_speed,
        avgFlow: Math.round(r.avg_flow),
        avgHeadway: r.avg_headway,
        avgOccupancy: r.avg_occupancy,
        p85Speed: p85,
        speedDropPct: speedMetrics.speedDropPct,
        speedClass: speedMetrics.speedClass,
        sampleCount: r.sample_count,
      };
    });

    res.json({
      dataset,
      page: safePage,
      pageSize,
      totalRecords,
      totalPages,
      records,
    });
  });

  // --- FULL DATABASE & SUB-DATABASE CSV EXPORT ---
  function formatCsvCell(value: string | number | null | undefined): string {
    if (value === null || value === undefined) return '';
    let str = String(value);
    if (
      typeof value === 'string' &&
      (/^[=+\t\r@]/.test(str) || (str.startsWith('-') && !Number.isFinite(Number(str))))
    ) {
      str = `'${str}`;
    }
    if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function resolveExportDataset(query: Record<string, unknown>): 'raw' | '15m' | '1h' | '1d' {
    const mode = query.mode;
    if (mode === '15m' || mode === '1h' || mode === '1d') {
      return mode;
    }
    if (mode === 'aggregated') {
      const b = query.bucket;
      if (b === '1h' || b === '1d') return b;
      return '15m';
    }
    return 'raw';
  }

  function parseExportFilters(query: Record<string, unknown>): {
    error?: string;
    fromEpoch: number | null;
    toEpoch: number | null;
    counterIds: string[];
    locationIds: string[];
    directionFilter: string | null;
    laneFilter: string | null;
    matchedChannelsCount: number;
  } {
    const rawFrom = typeof query.from === 'string' ? query.from.trim() : '';
    const rawTo = typeof query.to === 'string' ? query.to.trim() : '';

    let fromEpoch: number | null = null;
    let toEpoch: number | null = null;

    if (rawFrom) {
      const ms = Date.parse(rawFrom);
      if (!Number.isFinite(ms)) {
        return {
          error: 'Neispravan početni datum/vrijeme.',
          fromEpoch: null,
          toEpoch: null,
          counterIds: [],
          locationIds: [],
          directionFilter: null,
          laneFilter: null,
          matchedChannelsCount: 0,
        };
      }
      fromEpoch = Math.floor(ms / 1000);
    }

    if (rawTo) {
      const ms = Date.parse(rawTo);
      if (!Number.isFinite(ms)) {
        return {
          error: 'Neispravan završni datum/vrijeme.',
          fromEpoch: null,
          toEpoch: null,
          counterIds: [],
          locationIds: [],
          directionFilter: null,
          laneFilter: null,
          matchedChannelsCount: 0,
        };
      }
      toEpoch = Math.floor(ms / 1000);
    }

    if (fromEpoch !== null && toEpoch !== null && fromEpoch > toEpoch) {
      return {
        error: 'Početni datum ne može biti nakon završnog datuma.',
        fromEpoch: null,
        toEpoch: null,
        counterIds: [],
        locationIds: [],
        directionFilter: null,
        laneFilter: null,
        matchedChannelsCount: 0,
      };
    }

    const sourceFilter = parseSourceFilter(query.source);
    const directionFilter =
      typeof query.direction === 'string' && query.direction.trim() && query.direction !== 'all'
        ? normalizeDirectionValue(query.direction)
        : null;
    const laneFilter =
      typeof query.lane === 'string' && query.lane.trim() && query.lane !== 'all'
        ? normalizeLaneValue(query.lane)
        : null;
    const qText = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
    const minLat = query.minLat !== undefined && query.minLat !== '' ? Number(query.minLat) : null;
    const maxLat = query.maxLat !== undefined && query.maxLat !== '' ? Number(query.maxLat) : null;
    const minLon = query.minLon !== undefined && query.minLon !== '' ? Number(query.minLon) : null;
    const maxLon = query.maxLon !== undefined && query.maxLon !== '' ? Number(query.maxLon) : null;

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (sourceFilter) {
      whereClauses.push('source_feed = ?');
      params.push(sourceFilter);
    }
    if (directionFilter) {
      whereClauses.push('direction = ?');
      params.push(directionFilter);
    }
    if (laneFilter) {
      whereClauses.push('lane = ?');
      params.push(laneFilter);
    }

    if (qText) {
      whereClauses.push(
        `(LOWER(counter_id) LIKE ? OR LOWER(COALESCE(source_counter_id, '')) LIKE ? OR LOWER(COALESCE(location_id, '')) LIKE ? OR LOWER(title) LIKE ? OR LOWER(COALESCE(site_name, '')) LIKE ? OR LOWER(description) LIKE ? OR LOWER(COALESCE(road_name, '')) LIKE ?)`
      );
      const likeVal = `%${qText}%`;
      params.push(likeVal, likeVal, likeVal, likeVal, likeVal, likeVal, likeVal);
    }
    if (minLat !== null && Number.isFinite(minLat)) {
      whereClauses.push('latitude >= ?');
      params.push(minLat);
    }
    if (maxLat !== null && Number.isFinite(maxLat)) {
      whereClauses.push('latitude <= ?');
      params.push(maxLat);
    }
    if (minLon !== null && Number.isFinite(minLon)) {
      whereClauses.push('longitude >= ?');
      params.push(minLon);
    }
    if (maxLon !== null && Number.isFinite(maxLon)) {
      whereClauses.push('longitude <= ?');
      params.push(maxLon);
    }

    const sqlWhere = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    let matchedCounters = db
      .prepare(
        `SELECT counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
                source_feed, road_name, title, site_name, description, direction_label, lane_label,
                longitude, latitude, refresh_rate_ms, last_seen_at,
                latest_flow, latest_speed, latest_headway, latest_occupancy
         FROM counters ${sqlWhere} ORDER BY counter_id ASC, direction ASC, lane ASC`
      )
      .all(...params) as CounterRow[];

    const rawLocations = typeof query.locations === 'string' ? query.locations.trim() : '';
    if (rawLocations) {
      const requestedSet = new Set(
        rawLocations
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
      if (requestedSet.size > 0) {
        matchedCounters = matchedCounters.filter((row) => {
          const upperId = row.counter_id.toUpperCase();
          const upperSrc = (row.source_counter_id ?? '').toUpperCase();
          const upperBase = (row.base_counter_id ?? '').toUpperCase();
          const upperLoc = (row.location_id ?? metaFromRow(row).locationId).toUpperCase();
          return (
            requestedSet.has(upperId) ||
            requestedSet.has(upperSrc) ||
            requestedSet.has(upperBase) ||
            requestedSet.has(upperLoc)
          );
        });
      }
    }

    const locationSet = new Set<string>();
    const counterIdSet = new Set<string>();

    for (const row of matchedCounters) {
      counterIdSet.add(row.counter_id);
      locationSet.add(row.location_id?.trim() || metaFromRow(row).locationId);
    }

    return {
      fromEpoch,
      toEpoch,
      counterIds: Array.from(counterIdSet),
      locationIds: Array.from(locationSet),
      directionFilter,
      laneFilter,
      matchedChannelsCount: matchedCounters.length,
    };
  }

  router.get('/export/preview', requireAuth, (req, res) => {
    const parsed = parseExportFilters(req.query as Record<string, unknown>);
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const dataset = resolveExportDataset(req.query as Record<string, unknown>);
    const targetTable =
      dataset === 'raw'
        ? 'measurements'
        : dataset === '15m'
          ? 'agg_15m'
          : dataset === '1h'
            ? 'agg_1h'
            : 'agg_1d';
    const timeCol = dataset === 'raw' ? 'recorded_at' : 'bucket_iso';
    const epochCol = dataset === 'raw' ? 'recorded_epoch' : 'bucket_epoch';

    const dbSpan = db
      .prepare(
        `SELECT MIN(${timeCol}) AS earliest_at, MAX(${timeCol}) AS latest_at,
                COUNT(*) AS total_db_measurements
         FROM ${targetTable}`
      )
      .get() as {
      earliest_at: string | null;
      latest_at: string | null;
      total_db_measurements: number;
    };

    if (parsed.matchedChannelsCount === 0) {
      res.json({
        dataset,
        matchedLocations: 0,
        matchedCounters: 0,
        matchedMeasurements: 0,
        earliestAt: null,
        latestAt: null,
        dbEarliestAt: dbSpan.earliest_at,
        dbLatestAt: dbSpan.latest_at,
        totalDbMeasurements: dbSpan.total_db_measurements,
      });
      return;
    }

    const whereParts: string[] = [];
    const params: Array<string | number> = [];

    const hasAllCounters =
      !req.query.locations &&
      !req.query.q &&
      !req.query.source &&
      !parsed.directionFilter &&
      !parsed.laneFilter &&
      req.query.minLat === undefined &&
      req.query.maxLat === undefined &&
      req.query.minLon === undefined &&
      req.query.maxLon === undefined;

    if (!hasAllCounters) {
      const placeholders = parsed.counterIds.map(() => '?').join(', ');
      whereParts.push(`counter_id IN (${placeholders})`);
      params.push(...parsed.counterIds);
      if (parsed.directionFilter) {
        whereParts.push('direction = ?');
        params.push(parsed.directionFilter);
      }
      if (parsed.laneFilter) {
        whereParts.push('lane = ?');
        params.push(parsed.laneFilter);
      }
    }
    if (parsed.fromEpoch !== null) {
      whereParts.push(`${epochCol} >= ?`);
      params.push(parsed.fromEpoch);
    }
    if (parsed.toEpoch !== null) {
      whereParts.push(`${epochCol} <= ?`);
      params.push(parsed.toEpoch);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const stats = db
      .prepare(
        `SELECT COUNT(*) AS cnt, MIN(${timeCol}) AS earliest_at, MAX(${timeCol}) AS latest_at
         FROM ${targetTable} ${whereSql}`
      )
      .get(...params) as { cnt: number; earliest_at: string | null; latest_at: string | null };

    res.json({
      dataset,
      matchedLocations: parsed.locationIds.length,
      matchedCounters: parsed.matchedChannelsCount,
      matchedMeasurements: stats.cnt,
      earliestAt: stats.earliest_at,
      latestAt: stats.latest_at,
      dbEarliestAt: dbSpan.earliest_at,
      dbLatestAt: dbSpan.latest_at,
      totalDbMeasurements: dbSpan.total_db_measurements,
    });
  });

  router.get('/export/csv', requireAuth, (req, res) => {
    const parsed = parseExportFilters(req.query as Record<string, unknown>);
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const dataset = resolveExportDataset(req.query as Record<string, unknown>);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `hc_promet_${dataset === 'raw' ? 'sirova_baza' : `podbaza_${dataset}`}_${dateStamp}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    // UTF-8 BOM for Croatian Excel compatibility
    res.write('\uFEFF');

    const whereParts: string[] = [];
    const params: Array<string | number> = [];

    const hasAllCounters =
      !req.query.locations &&
      !req.query.q &&
      !req.query.source &&
      !parsed.directionFilter &&
      !parsed.laneFilter &&
      req.query.minLat === undefined &&
      req.query.maxLat === undefined &&
      req.query.minLon === undefined &&
      req.query.maxLon === undefined;

    const alias = dataset === 'raw' ? 'm' : 'a';
    const epochCol = dataset === 'raw' ? 'recorded_epoch' : 'bucket_epoch';

    if (!hasAllCounters) {
      if (parsed.matchedChannelsCount === 0) {
        if (dataset === 'raw') {
          res.write(
            'Izvor;Cesta;Sifra_lokacije;Sifra_brojaca;Smjer;Traka;Vrijeme_mjerenja;Vrijeme_prikupljanja;Protok_voz_h;Brzina_km_h;Razmak_m;Zauzetost_%;Latitude;Longitude;Naziv;Opis\n'
          );
        } else {
          res.write(
            'Izvor;Cesta;Sifra_lokacije;Sifra_brojaca;Smjer;Traka;Pocetak_intervala;Interval;Volumen_vozila;Brzina_km_h;V85_km_h;Protok_voz_h;Razmak_m;Zauzetost_%;Uzoraka;Latitude;Longitude;Naziv\n'
          );
        }
        res.end();
        return;
      }
      const placeholders = parsed.counterIds.map(() => '?').join(', ');
      whereParts.push(`${alias}.counter_id IN (${placeholders})`);
      params.push(...parsed.counterIds);
      if (parsed.directionFilter) {
        whereParts.push(`${alias}.direction = ?`);
        params.push(parsed.directionFilter);
      }
      if (parsed.laneFilter) {
        whereParts.push(`${alias}.lane = ?`);
        params.push(parsed.laneFilter);
      }
    }

    if (parsed.fromEpoch !== null) {
      whereParts.push(`${alias}.${epochCol} >= ?`);
      params.push(parsed.fromEpoch);
    }
    if (parsed.toEpoch !== null) {
      whereParts.push(`${alias}.${epochCol} <= ?`);
      params.push(parsed.toEpoch);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    if (dataset === 'raw') {
      res.write(
        'Izvor;Cesta;Sifra_lokacije;Sifra_brojaca;Smjer;Traka;Vrijeme_mjerenja;Vrijeme_prikupljanja;Protok_voz_h;Brzina_km_h;Razmak_m;Zauzetost_%;Latitude;Longitude;Naziv;Opis\n'
      );

      const stmt = db.prepare(`
        SELECT
          m.counter_id,
          m.direction,
          m.lane,
          m.recorded_at,
          m.fetched_at,
          m.flow_vehicles_per_hour,
          m.speed_avg_kmh,
          m.headway_avg_m,
          m.occupancy_pct,
          c.source_counter_id,
          c.latitude,
          c.longitude,
          c.title,
          c.site_name,
          c.description,
          c.source_feed,
          c.location_id,
          c.road_name,
          c.direction_label,
          c.lane_label
        FROM measurements m
        JOIN counters c
          ON c.counter_id = m.counter_id
         AND c.direction = m.direction
         AND c.lane = m.lane
        ${whereSql}
        ORDER BY m.recorded_epoch ASC, m.counter_id ASC, m.direction ASC, m.lane ASC
      `);

      let buffer = '';
      let rowCount = 0;
      for (const row of stmt.iterate(...params) as IterableIterator<{
        counter_id: string;
        direction: string;
        lane: string;
        recorded_at: string;
        fetched_at: string;
        flow_vehicles_per_hour: number;
        speed_avg_kmh: number | null;
        headway_avg_m: number | null;
        occupancy_pct: number | null;
        source_counter_id: string | null;
        latitude: number;
        longitude: number;
        title: string;
        site_name: string | null;
        description: string;
        source_feed: string | null;
        location_id: string | null;
        road_name: string | null;
        direction_label: string | null;
        lane_label: string | null;
      }>) {
        const meta = parseCounterMetadata(row.source_counter_id || row.counter_id, {
          locationId: row.location_id,
          direction: row.direction,
          lane: row.lane,
          directionLabel: row.direction_label,
          laneLabel: row.lane_label,
        });
        buffer +=
          [
            formatCsvCell(formatSourceOperator(row.source_feed)),
            formatCsvCell(row.road_name ?? ''),
            formatCsvCell(row.location_id ?? meta.locationId),
            formatCsvCell(row.counter_id),
            formatCsvCell(row.direction_label ?? meta.directionLabel ?? ''),
            formatCsvCell(row.lane_label ?? meta.laneDisplayLabel),
            formatCsvCell(row.recorded_at),
            formatCsvCell(row.fetched_at),
            formatCsvCell(row.flow_vehicles_per_hour),
            formatCsvCell(row.speed_avg_kmh),
            formatCsvCell(row.headway_avg_m),
            formatCsvCell(row.occupancy_pct),
            formatCsvCell(row.latitude),
            formatCsvCell(row.longitude),
            formatCsvCell(row.site_name ?? row.title),
            formatCsvCell(row.description),
          ].join(';') + '\n';
        rowCount += 1;
        if (rowCount % 500 === 0) {
          res.write(buffer);
          buffer = '';
        }
      }
      if (buffer) {
        res.write(buffer);
      }
      res.end();
      return;
    }

    const aggTable =
      dataset === '15m' ? 'agg_15m' : dataset === '1h' ? 'agg_1h' : 'agg_1d';

    res.write(
      'Izvor;Cesta;Sifra_lokacije;Sifra_brojaca;Smjer;Traka;Pocetak_intervala;Interval;Volumen_vozila;Brzina_km_h;V85_km_h;Protok_voz_h;Razmak_m;Zauzetost_%;Uzoraka;Latitude;Longitude;Naziv\n'
    );

    const stmt = db.prepare(`
      SELECT
        a.counter_id,
        a.direction,
        a.lane,
        a.bucket_iso,
        a.estimated_volume,
        a.avg_speed,
        a.avg_flow,
        a.avg_headway,
        a.avg_occupancy,
        a.sample_count,
        cs.p85_speed_kmh,
        c.source_counter_id,
        c.latitude,
        c.longitude,
        c.title,
        c.site_name,
        c.source_feed,
        c.location_id,
        c.road_name,
        c.direction_label,
        c.lane_label
      FROM ${aggTable} a
      JOIN counters c
        ON c.counter_id = a.counter_id
       AND c.direction = a.direction
       AND c.lane = a.lane
      LEFT JOIN counter_stats cs
        ON cs.entity_key = ('LANE::' || a.counter_id || '::' || a.direction || '::' || a.lane)
      ${whereSql}
      ORDER BY a.bucket_epoch ASC, a.counter_id ASC, a.direction ASC, a.lane ASC
    `);

    let buffer = '';
    let rowCount = 0;
    for (const row of stmt.iterate(...params) as IterableIterator<{
      counter_id: string;
      direction: string;
      lane: string;
      bucket_iso: string;
      estimated_volume: number;
      avg_speed: number | null;
      avg_flow: number;
      avg_headway: number | null;
      avg_occupancy: number | null;
      sample_count: number;
      p85_speed_kmh: number | null;
      source_counter_id: string | null;
      latitude: number;
      longitude: number;
      title: string;
      site_name: string | null;
      source_feed: string | null;
      location_id: string | null;
      road_name: string | null;
      direction_label: string | null;
      lane_label: string | null;
    }>) {
      const meta = parseCounterMetadata(row.source_counter_id || row.counter_id, {
        locationId: row.location_id,
        direction: row.direction,
        lane: row.lane,
        directionLabel: row.direction_label,
        laneLabel: row.lane_label,
      });
      buffer +=
        [
          formatCsvCell(formatSourceOperator(row.source_feed)),
          formatCsvCell(row.road_name ?? ''),
          formatCsvCell(row.location_id ?? meta.locationId),
          formatCsvCell(row.counter_id),
          formatCsvCell(row.direction_label ?? meta.directionLabel ?? ''),
          formatCsvCell(row.lane_label ?? meta.laneDisplayLabel),
          formatCsvCell(row.bucket_iso),
          formatCsvCell(dataset),
          formatCsvCell(row.estimated_volume),
          formatCsvCell(row.avg_speed),
          formatCsvCell(row.p85_speed_kmh),
          formatCsvCell(Math.round(row.avg_flow)),
          formatCsvCell(row.avg_headway),
          formatCsvCell(row.avg_occupancy),
          formatCsvCell(row.sample_count),
          formatCsvCell(row.latitude),
          formatCsvCell(row.longitude),
          formatCsvCell(row.site_name ?? row.title),
        ].join(';') + '\n';
      rowCount += 1;
      if (rowCount % 500 === 0) {
        res.write(buffer);
        buffer = '';
      }
    }
    if (buffer) {
      res.write(buffer);
    }
    res.end();
  });

  // --- SYNC, WORKER TELEMETRY & ETL ---
  router.get('/sync/status', requireAuth, (_req, res) => {
    const logs = db
      .prepare(
        `SELECT id, started_at, finished_at, source, status,
                counters_updated, measurements_inserted, message
         FROM sync_logs
         ORDER BY id DESC LIMIT 25`
      )
      .all();

    const stats = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM counters) AS total_counters,
           (SELECT COUNT(*) FROM measurements) AS total_measurements,
           COALESCE(
             (SELECT MAX(recorded_at) FROM measurements),
             (SELECT MAX(bucket_iso) FROM agg_15m)
           ) AS latest_measurement_at`
      )
      .get() as {
      total_counters: number;
      total_measurements: number;
      latest_measurement_at: string | null;
    };

    const countBySourceStmt = db.prepare(
      'SELECT COUNT(*) AS cnt FROM counters WHERE source_feed = ?'
    );
    const siteCountBySourceStmt = db.prepare(
      'SELECT COUNT(*) AS cnt FROM datex_sites WHERE source_feed = ?'
    );
    const lastLogBySourceStmt = db.prepare(
      `SELECT id, started_at, finished_at, source, status,
              counters_updated, measurements_inserted, message
       FROM sync_logs
       WHERE source = ? OR source LIKE ?
       ORDER BY id DESC LIMIT 1`
    );

    const sources = DATEX_FEED_SOURCES.map((feed) => {
      const cntRow = countBySourceStmt.get(feed.id) as { cnt: number };
      const siteCntRow = siteCountBySourceStmt.get(feed.id) as { cnt: number };
      const lastFeedSync = lastLogBySourceStmt.get(feed.id, `%:${feed.id}`) ?? null;
      return {
        id: feed.id,
        name: feed.name,
        operator: feed.operator,
        url: feed.url,
        siteTableUrl: feed.siteTableUrl ?? null,
        format: 'DATEX II XML' as const,
        countersCount: cntRow.cnt,
        sitesCount: siteCntRow.cnt,
        lastSync: lastFeedSync,
      };
    });

    res.json({
      b2bConfigured: isB2bCredentialsConfigured(),
      pollingIntervalMinutes: 5,
      totalCounters: stats.total_counters,
      totalMeasurements: stats.total_measurements,
      latestMeasurementAt: stats.latest_measurement_at,
      lastSync: logs[0] ?? null,
      recentLogs: logs,
      sources,
      workerTelemetry: getEtlTelemetry(),
    });
  });

  router.post('/sync/trigger', requireAuth, requireAdmin, async (_req, res) => {
    const result = await pollHcB2bFeed('manual_poll');
    res.json(result);
  });

  router.post('/sync/reprocess', requireAuth, requireAdmin, (_req, res) => {
    const summary = runEtlPipeline(null, null);
    res.json({
      ok: true,
      ...summary,
      workerTelemetry: getEtlTelemetry(),
    });
  });

  router.post('/sync/import', requireAuth, requireAdmin, (req, res) => {
    let xmlText = '';
    let sourceFeed: DatexSourceFeed = 'datex_import';

    if (typeof req.body === 'string') {
      xmlText = req.body;
      const parsedFeed = parseSourceFilter(req.query.sourceFeed);
      if (parsedFeed) sourceFeed = parsedFeed;
    } else if (req.body && typeof req.body === 'object') {
      const bodyObj = req.body as { xml?: unknown; sourceFeed?: unknown };
      if (typeof bodyObj.xml === 'string') {
        xmlText = bodyObj.xml;
      }
      const parsedFeed = parseSourceFilter(bodyObj.sourceFeed);
      if (parsedFeed) sourceFeed = parsedFeed;
    }

    const result = ingestDatexXmlPayload(xmlText, 'datex_import', sourceFeed);
    if (result.status === 'error') {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // --- DATABASE BACKUP, RESTORE & PUBLISH SNAPSHOT (ADMIN ONLY) ---
  router.get('/admin/database/backup', requireAuth, requireAdmin, (_req, res) => {
    let tmpPath: string | null = null;
    try {
      tmpPath = createTemporaryBackupFile();
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      const filename = `hc_promet_baza_${stamp}.db`;
      const stat = fs.statSync(tmpPath);

      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');

      const cleanup = () => {
        if (tmpPath && fs.existsSync(tmpPath)) {
          try {
            fs.unlinkSync(tmpPath);
          } catch {
            // ignore cleanup error
          }
          tmpPath = null;
        }
      };

      const stream = fs.createReadStream(tmpPath);
      stream.on('error', (err) => {
        cleanup();
        if (!res.headersSent) {
          res.status(500).json({ error: 'Greška pri slanju sigurnosne kopije baze.' });
        } else {
          res.destroy(err);
        }
      });
      res.on('close', cleanup);
      res.on('finish', cleanup);
      stream.pipe(res);
    } catch (err) {
      if (tmpPath && fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup error
        }
      }
      const msg = err instanceof Error ? err.message : 'Izrada sigurnosne kopije nije uspjela.';
      res.status(500).json({ error: msg });
    }
  });

  router.post(
    '/admin/database/restore',
    requireAuth,
    requireAdmin,
    express.raw({
      type: ['application/octet-stream', 'application/x-sqlite3', '*/*'],
      limit: '250mb',
    }),
    (req: AuthenticatedRequest, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Odaberite valjanu .db datoteku za učitavanje.' });
        return;
      }

      const mode = req.query.mode === 'replace' ? 'replace' : 'merge';
      const tmpPath = path.join(os.tmpdir(), `hc_restore_${crypto.randomUUID()}.db`);

      try {
        fs.writeFileSync(tmpPath, req.body);
        const summary = restoreDatabaseFromFile(
          tmpPath,
          mode,
          req.user && req.sessionTokenHash
            ? {
                tokenHash: req.sessionTokenHash,
                userId: req.user.id,
                username: req.user.username,
              }
            : undefined
        );
        ensureSubDatabasesPopulated();

        if (process.env.NODE_ENV !== 'production' && process.env.DISABLE_SEED_SNAPSHOT !== 'true') {
          try {
            exportSeedSnapshot();
          } catch {
            // non-fatal
          }
        }

        res.json({
          ok: true,
          ...summary,
          message:
            mode === 'replace'
              ? `Baza je zamijenjena: ${summary.counters} traka/kanala, ${summary.measurements.toLocaleString('hr-HR')} sirovih mjerenja, ${summary.agg15m.toLocaleString('hr-HR')} (15m) zapisa.`
              : `Baza je spojena: ukupno ${summary.counters} traka/kanala, ${summary.measurements.toLocaleString('hr-HR')} sirovih mjerenja, ${summary.agg15m.toLocaleString('hr-HR')} (15m) zapisa.`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Vraćanje baze nije uspjelo.';
        res.status(400).json({ error: msg });
      } finally {
        try {
          if (fs.existsSync(tmpPath)) {
            fs.unlinkSync(tmpPath);
          }
        } catch {
          // ignore cleanup error
        }
      }
    }
  );

  router.post('/admin/database/snapshot', requireAuth, requireAdmin, (_req, res) => {
    try {
      const snap = exportSeedSnapshot();
      res.json({
        ok: true,
        sizeBytes: snap.sizeBytes,
        message: `Snimka baze za objavu spremljena (${(snap.sizeBytes / (1024 * 1024)).toFixed(2)} MB).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Spremanje snimke baze nije uspjelo.';
      res.status(500).json({ error: msg });
    }
  });

  // --- USER MANAGEMENT (ADMIN ONLY) ---
  router.get('/users', requireAuth, requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT id, username, display_name, role, is_active, created_at
         FROM users ORDER BY id ASC`
      )
      .all() as Array<{
      id: number;
      username: string;
      display_name: string;
      role: UserRole;
      is_active: number;
      created_at: string;
    }>;

    res.json({
      users: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        role: r.role,
        isActive: r.is_active === 1,
        createdAt: r.created_at,
      })),
    });
  });

  router.post('/users', requireAuth, requireAdmin, (req, res) => {
    const { username, displayName, password, role } = req.body as {
      username?: unknown;
      displayName?: unknown;
      password?: unknown;
      role?: unknown;
    };

    if (typeof username !== 'string' || !/^[a-zA-Z0-9._@-]{3,40}$/.test(username.trim())) {
      res.status(400).json({
        error: 'Korisničko ime mora imati 3–40 znakova (slova, brojevi, ., _, @, -).',
      });
      return;
    }
    if (typeof displayName !== 'string' || displayName.trim().length < 2) {
      res.status(400).json({ error: 'Unesite ime i prezime korisnika.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Lozinka mora imati najmanje 8 znakova.' });
      return;
    }

    const cleanRole: UserRole = role === 'admin' ? 'admin' : 'viewer';
    const cleanUsername = username.trim().toLowerCase();
    const cleanDisplayName = displayName.trim();

    const existing = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
      .get(cleanUsername);
    if (existing) {
      res.status(409).json({ error: 'Korisničko ime već postoji.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`
      )
      .run(cleanUsername, cleanDisplayName, hashPassword(password), cleanRole, nowIso);

    res.status(201).json({
      user: {
        id: Number(result.lastInsertRowid),
        username: cleanUsername,
        displayName: cleanDisplayName,
        role: cleanRole,
        isActive: true,
        createdAt: nowIso,
      },
    });
  });

  router.patch('/users/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Neispravan ID korisnika.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, username, display_name, role, is_active FROM users WHERE id = ?')
      .get(targetId) as
      | { id: number; username: string; display_name: string; role: UserRole; is_active: number }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Korisnik nije pronađen.' });
      return;
    }

    const { displayName, role, isActive, password } = req.body as {
      displayName?: unknown;
      role?: unknown;
      isActive?: unknown;
      password?: unknown;
    };

    const nextDisplayName =
      typeof displayName === 'string' && displayName.trim().length >= 2
        ? displayName.trim()
        : existing.display_name;
    const nextRole: UserRole =
      role === 'admin' || role === 'viewer' ? role : existing.role;
    const nextActive =
      typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;

    if (req.user?.id === targetId && (nextRole !== 'admin' || nextActive === 0)) {
      res.status(400).json({ error: 'Ne možete ukloniti vlastite administratorske ovlasti.' });
      return;
    }

    if (existing.role === 'admin' && existing.is_active === 1 && (nextRole !== 'admin' || nextActive === 0)) {
      const activeAdmins = db
        .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1`)
        .get() as { cnt: number };
      if (activeAdmins.cnt <= 1) {
        res.status(400).json({ error: 'Sustav mora imati barem jednog aktivnog administratora.' });
        return;
      }
    }

    if (typeof password === 'string' && password.length > 0) {
      if (password.length < 8) {
        res.status(400).json({ error: 'Nova lozinka mora imati najmanje 8 znakova.' });
        return;
      }
      db.prepare(
        `UPDATE users SET display_name = ?, role = ?, is_active = ?, password_hash = ? WHERE id = ?`
      ).run(nextDisplayName, nextRole, nextActive, hashPassword(password), targetId);
    } else {
      db.prepare(
        `UPDATE users SET display_name = ?, role = ?, is_active = ? WHERE id = ?`
      ).run(nextDisplayName, nextRole, nextActive, targetId);
    }

    if (nextActive === 0) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    }

    res.json({
      user: {
        id: targetId,
        username: existing.username,
        displayName: nextDisplayName,
        role: nextRole,
        isActive: nextActive === 1,
      },
    });
  });

  router.delete('/users/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Neispravan ID korisnika.' });
      return;
    }

    if (req.user?.id === targetId) {
      res.status(400).json({ error: 'Ne možete obrisati vlastiti korisnički račun.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, role, is_active FROM users WHERE id = ?')
      .get(targetId) as { id: number; role: UserRole; is_active: number } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Korisnik nije pronađen.' });
      return;
    }

    if (existing.role === 'admin' && existing.is_active === 1) {
      const activeAdmins = db
        .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1`)
        .get() as { cnt: number };
      if (activeAdmins.cnt <= 1) {
        res.status(400).json({ error: 'Sustav mora imati barem jednog aktivnog administratora.' });
        return;
      }
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    res.json({ ok: true });
  });

  return router;
}
