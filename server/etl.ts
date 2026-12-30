import { formatDirectionLabel, parseCounterMetadata } from './counterMetadata.ts';
import { db, exportSeedSnapshot } from './db.ts';

export type SubDbInterval = '15m' | '1h' | '1d';

export const RAW_RETENTION_SECONDS = 24 * 3600;

const BUCKET_SIZES: Record<SubDbInterval, number> = {
  '15m': 900,
  '1h': 3600,
  '1d': 86400,
};

const TABLE_NAMES: Record<SubDbInterval, string> = {
  '15m': 'agg_15m',
  '1h': 'agg_1h',
  '1d': 'agg_1d',
};

function computePercentile85(sortedAsc: number[]): number | null {
  if (sortedAsc.length === 0) return null;
  if (sortedAsc.length === 1) return Math.round(sortedAsc[0] * 10) / 10;
  const pos = 0.85 * (sortedAsc.length - 1);
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  const weight = pos - lower;
  const val = sortedAsc[lower] * (1 - weight) + sortedAsc[upper] * weight;
  return Math.round(val * 10) / 10;
}

function estimateBucketVolume(avgFlow: number, interval: SubDbInterval): number {
  if (interval === '15m') return Math.round(avgFlow / 4);
  if (interval === '1h') return Math.round(avgFlow);
  return Math.round(avgFlow * 24);
}

export function setEtlStatus(key: string, value: string): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO etl_status (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, nowIso);
}

function aggregateIntoSubDb(
  interval: SubDbInterval,
  minEpoch: number | null,
  maxEpoch: number | null
): number {
  const bucketSize = BUCKET_SIZES[interval];
  const tableName = TABLE_NAMES[interval];
  const nowIso = new Date().toISOString();

  const whereParts = [
    'm.flow_vehicles_per_hour >= 0',
    'm.flow_vehicles_per_hour <= 25000',
    '(m.speed_avg_kmh IS NULL OR (m.speed_avg_kmh >= 0 AND m.speed_avg_kmh <= 250))',
    '(m.headway_avg_m IS NULL OR (m.headway_avg_m >= 0 AND m.headway_avg_m <= 5000))',
    '(m.occupancy_pct IS NULL OR (m.occupancy_pct >= 0 AND m.occupancy_pct <= 100))',
  ];
  const params: number[] = [];

  if (minEpoch !== null && maxEpoch !== null) {
    const startAligned = Math.floor(minEpoch / bucketSize) * bucketSize;
    const endAligned = Math.floor(maxEpoch / bucketSize) * bucketSize + bucketSize - 1;
    whereParts.push('m.recorded_epoch >= ?', 'm.recorded_epoch <= ?');
    params.push(startAligned, endAligned);
  }

  const rows = db
    .prepare(
      `SELECT
         m.counter_id,
         m.direction,
         m.lane,
         (CAST(m.recorded_epoch / ? AS INTEGER) * ?) AS bucket_epoch,
         AVG(m.flow_vehicles_per_hour) AS avg_flow,
         SUM(CASE WHEN m.speed_avg_kmh > 0 AND m.flow_vehicles_per_hour > 0 THEN m.speed_avg_kmh * m.flow_vehicles_per_hour ELSE 0 END) AS weighted_speed_sum,
         SUM(CASE WHEN m.speed_avg_kmh > 0 AND m.flow_vehicles_per_hour > 0 THEN m.flow_vehicles_per_hour ELSE 0 END) AS speed_weight_sum,
         AVG(CASE WHEN m.speed_avg_kmh > 0 THEN m.speed_avg_kmh ELSE NULL END) AS simple_avg_speed,
         SUM(CASE WHEN m.headway_avg_m IS NOT NULL AND m.headway_avg_m >= 0 AND m.flow_vehicles_per_hour > 0 THEN m.headway_avg_m * m.flow_vehicles_per_hour ELSE 0 END) AS weighted_headway_sum,
         SUM(CASE WHEN m.headway_avg_m IS NOT NULL AND m.headway_avg_m >= 0 AND m.flow_vehicles_per_hour > 0 THEN m.flow_vehicles_per_hour ELSE 0 END) AS headway_weight_sum,
         AVG(m.headway_avg_m) AS simple_avg_headway,
         SUM(CASE WHEN m.occupancy_pct IS NOT NULL AND m.occupancy_pct >= 0 AND m.flow_vehicles_per_hour > 0 THEN m.occupancy_pct * m.flow_vehicles_per_hour ELSE 0 END) AS weighted_occ_sum,
         SUM(CASE WHEN m.occupancy_pct IS NOT NULL AND m.occupancy_pct >= 0 AND m.flow_vehicles_per_hour > 0 THEN m.flow_vehicles_per_hour ELSE 0 END) AS occ_weight_sum,
         AVG(m.occupancy_pct) AS simple_avg_occ,
         COUNT(*) AS sample_count
       FROM measurements m
       WHERE ${whereParts.join(' AND ')}
       GROUP BY m.counter_id, m.direction, m.lane, bucket_epoch`
    )
    .all(bucketSize, bucketSize, ...params) as Array<{
    counter_id: string;
    direction: string;
    lane: string;
    bucket_epoch: number;
    avg_flow: number;
    weighted_speed_sum: number;
    speed_weight_sum: number;
    simple_avg_speed: number | null;
    weighted_headway_sum: number;
    headway_weight_sum: number;
    simple_avg_headway: number | null;
    weighted_occ_sum: number;
    occ_weight_sum: number;
    simple_avg_occ: number | null;
    sample_count: number;
  }>;

  const upsert = db.prepare(
    `INSERT INTO ${tableName} (
       counter_id, location_id, direction, lane, direction_code, lane_code,
       bucket_epoch, bucket_iso, avg_flow, avg_speed, avg_headway, avg_occupancy,
       estimated_volume, sample_count, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(counter_id, direction, lane, bucket_epoch) DO UPDATE SET
       location_id = excluded.location_id,
       direction_code = excluded.direction_code,
       lane_code = excluded.lane_code,
       bucket_iso = excluded.bucket_iso,
       avg_flow = excluded.avg_flow,
       avg_speed = excluded.avg_speed,
       avg_headway = excluded.avg_headway,
       avg_occupancy = excluded.avg_occupancy,
       estimated_volume = excluded.estimated_volume,
       sample_count = excluded.sample_count,
       updated_at = excluded.updated_at`
  );

  const counterHintsRows = db
    .prepare(
      `SELECT counter_id, direction, lane, location_id, direction_label, lane_label
       FROM counters`
    )
    .all() as Array<{
    counter_id: string;
    direction: string;
    lane: string;
    location_id: string | null;
    direction_label: string | null;
    lane_label: string | null;
  }>;
  const hintsByKey = new Map(
    counterHintsRows.map((h) => [`${h.counter_id}::${h.direction}::${h.lane}`, h])
  );

  const writeTx = db.transaction(() => {
    for (const r of rows) {
      const key = `${r.counter_id}::${r.direction}::${r.lane}`;
      const hint = hintsByKey.get(key);
      const meta = parseCounterMetadata(r.counter_id, {
        locationId: hint?.location_id,
        direction: r.direction,
        lane: r.lane,
        directionLabel: hint?.direction_label,
        laneLabel: hint?.lane_label,
      });

      const avgFlow = Math.round(r.avg_flow * 10) / 10;
      const avgSpeed =
        r.speed_weight_sum > 0
          ? Math.round((r.weighted_speed_sum / r.speed_weight_sum) * 10) / 10
          : r.simple_avg_speed !== null
            ? Math.round(r.simple_avg_speed * 10) / 10
            : null;
      const avgHeadway =
        r.headway_weight_sum > 0
          ? Math.round((r.weighted_headway_sum / r.headway_weight_sum) * 10) / 10
          : r.simple_avg_headway !== null
            ? Math.round(r.simple_avg_headway * 10) / 10
            : null;
      const avgOccupancy =
        r.occ_weight_sum > 0
          ? Math.round((r.weighted_occ_sum / r.occ_weight_sum) * 10) / 10
          : r.simple_avg_occ !== null
            ? Math.round(r.simple_avg_occ * 10) / 10
            : null;
      const volume = estimateBucketVolume(avgFlow, interval);

      upsert.run(
        r.counter_id,
        hint?.location_id ?? meta.locationId,
        r.direction,
        r.lane,
        r.direction,
        meta.laneCode ?? r.lane,
        r.bucket_epoch,
        new Date(r.bucket_epoch * 1000).toISOString(),
        avgFlow,
        avgSpeed,
        avgHeadway,
        avgOccupancy,
        volume,
        r.sample_count,
        nowIso
      );
    }
  });

  writeTx();
  return rows.length;
}

export function recomputeCounterStatsAndP85(): {
  countersProcessed: number;
  locationsProcessed: number;
  rejectedSamplesTotal: number;
} {
  const nowIso = new Date().toISOString();

  const allCounters = db
    .prepare(
      `SELECT counter_id, direction, lane, location_id, direction_label, lane_label
       FROM counters
       ORDER BY counter_id ASC, direction ASC, lane ASC`
    )
    .all() as Array<{
    counter_id: string;
    direction: string;
    lane: string;
    location_id: string | null;
    direction_label: string | null;
    lane_label: string | null;
  }>;

  // Count rejected outliers per (counter_id, direction, lane)
  const outlierRows = db
    .prepare(
      `SELECT counter_id, direction, lane, COUNT(*) AS cnt
       FROM measurements
       WHERE flow_vehicles_per_hour < 0
          OR flow_vehicles_per_hour > 25000
          OR (speed_avg_kmh IS NOT NULL AND (speed_avg_kmh < 0 OR speed_avg_kmh > 250))
          OR (headway_avg_m IS NOT NULL AND (headway_avg_m < 0 OR headway_avg_m > 5000))
          OR (occupancy_pct IS NOT NULL AND (occupancy_pct < 0 OR occupancy_pct > 100))
       GROUP BY counter_id, direction, lane`
    )
    .all() as Array<{ counter_id: string; direction: string; lane: string; cnt: number }>;

  const rejectedByLane = new Map<string, number>();
  let rejectedSamplesTotal = 0;
  for (const r of outlierRows) {
    rejectedByLane.set(`${r.counter_id}::${r.direction}::${r.lane}`, r.cnt);
    rejectedSamplesTotal += r.cnt;
  }

  // Per-lane V85 speeds from 15-min sub-database
  const laneSpeedRows = db
    .prepare(
      `SELECT counter_id, direction, lane, avg_speed AS speed_avg_kmh
       FROM agg_15m
       WHERE avg_speed IS NOT NULL AND avg_speed > 0 AND avg_speed <= 250
       ORDER BY counter_id ASC, direction ASC, lane ASC, avg_speed ASC`
    )
    .all() as Array<{
    counter_id: string;
    direction: string;
    lane: string;
    speed_avg_kmh: number;
  }>;

  const speedsByLane = new Map<string, number[]>();
  for (const row of laneSpeedRows) {
    const key = `${row.counter_id}::${row.direction}::${row.lane}`;
    let list = speedsByLane.get(key);
    if (!list) {
      list = [];
      speedsByLane.set(key, list);
    }
    list.push(row.speed_avg_kmh);
  }

  // Flow-weighted directional 15-min speeds per (location_id, direction, bucket_epoch) — NEVER mix opposing directions
  const dirBucketRows = db
    .prepare(
      `SELECT
         location_id,
         direction,
         bucket_epoch,
         SUM(CASE WHEN avg_speed > 0 AND avg_flow > 0 THEN avg_speed * avg_flow ELSE 0 END) AS weighted_sum,
         SUM(CASE WHEN avg_speed > 0 AND avg_flow > 0 THEN avg_flow ELSE 0 END) AS weight_sum,
         AVG(CASE WHEN avg_speed > 0 THEN avg_speed ELSE NULL END) AS simple_speed
       FROM agg_15m
       WHERE avg_speed IS NOT NULL AND avg_speed > 0 AND avg_speed <= 250
       GROUP BY location_id, direction, bucket_epoch`
    )
    .all() as Array<{
    location_id: string;
    direction: string;
    bucket_epoch: number;
    weighted_sum: number;
    weight_sum: number;
    simple_speed: number | null;
  }>;

  const speedsByDir = new Map<string, number[]>();
  for (const r of dirBucketRows) {
    const dirSpeed =
      r.weight_sum > 0
        ? r.weighted_sum / r.weight_sum
        : r.simple_speed;
    if (dirSpeed === null || dirSpeed <= 0) continue;
    const key = `${r.location_id}::${r.direction}`;
    let list = speedsByDir.get(key);
    if (!list) {
      list = [];
      speedsByDir.set(key, list);
    }
    list.push(Math.round(dirSpeed * 10) / 10);
  }

  const upsertStat = db.prepare(`
    INSERT INTO counter_stats (
      entity_key, entity_type, location_id, direction_code, lane_code, lane_label,
      p85_speed_kmh, valid_speed_samples, rejected_samples, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(entity_key) DO UPDATE SET
      entity_type = excluded.entity_type,
      location_id = excluded.location_id,
      direction_code = excluded.direction_code,
      lane_code = excluded.lane_code,
      lane_label = excluded.lane_label,
      p85_speed_kmh = excluded.p85_speed_kmh,
      valid_speed_samples = excluded.valid_speed_samples,
      rejected_samples = excluded.rejected_samples,
      updated_at = excluded.updated_at
  `);

  const directionsByLoc = new Map<string, Set<string>>();
  const dirRejected = new Map<string, number>();
  const locRejected = new Map<string, number>();

  const tx = db.transaction(() => {
    db.exec('DELETE FROM counter_stats');

    for (const c of allCounters) {
      const meta = parseCounterMetadata(c.counter_id, {
        locationId: c.location_id,
        direction: c.direction,
        lane: c.lane,
        directionLabel: c.direction_label,
        laneLabel: c.lane_label,
      });
      const locId = c.location_id ?? meta.locationId;

      let dirSet = directionsByLoc.get(locId);
      if (!dirSet) {
        dirSet = new Set<string>();
        directionsByLoc.set(locId, dirSet);
      }
      dirSet.add(c.direction);

      const laneKey = `${c.counter_id}::${c.direction}::${c.lane}`;
      const cSpeeds = speedsByLane.get(laneKey) ?? [];
      const p85 = computePercentile85(cSpeeds);
      const rej = rejectedByLane.get(laneKey) ?? 0;

      const dirKey = `${locId}::${c.direction}`;
      dirRejected.set(dirKey, (dirRejected.get(dirKey) ?? 0) + rej);
      locRejected.set(locId, (locRejected.get(locId) ?? 0) + rej);

      upsertStat.run(
        `LANE::${laneKey}`,
        'counter',
        locId,
        c.direction,
        c.lane,
        c.lane_label ?? meta.laneDisplayLabel,
        p85,
        cSpeeds.length,
        rej,
        nowIso
      );
    }

    for (const [locId, dirs] of directionsByLoc.entries()) {
      const sortedDirs = Array.from(dirs).sort((a, b) => a.localeCompare(b));
      let primaryDirP85: number | null = null;
      let primaryDirSamples = 0;

      for (let i = 0; i < sortedDirs.length; i++) {
        const dir = sortedDirs[i];
        const dirKey = `${locId}::${dir}`;
        const dSpeeds = (speedsByDir.get(dirKey) ?? []).slice().sort((a, b) => a - b);
        const dirP85 = computePercentile85(dSpeeds);

        if (i === 0) {
          primaryDirP85 = dirP85;
          primaryDirSamples = dSpeeds.length;
        }

        upsertStat.run(
          `DIR::${locId}::${dir}`,
          'direction',
          locId,
          dir,
          null,
          formatDirectionLabel(dir),
          dirP85,
          dSpeeds.length,
          dirRejected.get(dirKey) ?? 0,
          nowIso
        );
      }

      // Location fallback V85 uses primary direction (never blending opposing directions)
      upsertStat.run(
        `LOC::${locId}`,
        'location',
        locId,
        sortedDirs[0] ?? null,
        null,
        sortedDirs[0] ? formatDirectionLabel(sortedDirs[0]) : 'Smjer 1',
        primaryDirP85,
        primaryDirSamples,
        locRejected.get(locId) ?? 0,
        nowIso
      );
    }
  });

  tx();
  setEtlStatus('rejected_outliers_total', String(rejectedSamplesTotal));

  return {
    countersProcessed: allCounters.length,
    locationsProcessed: directionsByLoc.size,
    rejectedSamplesTotal,
  };
}

export function pruneOldRawMeasurements(): number {
  const cutoffEpoch = Math.floor(Date.now() / 1000) - RAW_RETENTION_SECONDS;
  const info = db
    .prepare('DELETE FROM measurements WHERE recorded_epoch < ?')
    .run(cutoffEpoch);
  return info.changes;
}

export function runEtlPipeline(
  minEpoch: number | null = null,
  maxEpoch: number | null = null
): {
  buckets15m: number;
  buckets1h: number;
  buckets1d: number;
  rawPruned: number;
  p85Stats: ReturnType<typeof recomputeCounterStatsAndP85>;
} {
  const buckets15m = aggregateIntoSubDb('15m', minEpoch, maxEpoch);
  const buckets1h = aggregateIntoSubDb('1h', minEpoch, maxEpoch);
  const buckets1d = aggregateIntoSubDb('1d', minEpoch, maxEpoch);
  const p85Stats = recomputeCounterStatsAndP85();
  const rawPruned = pruneOldRawMeasurements();

  setEtlStatus('last_etl_at', new Date().toISOString());

  if (process.env.NODE_ENV !== 'production' && process.env.DISABLE_SEED_SNAPSHOT !== 'true') {
    try {
      exportSeedSnapshot();
    } catch (err) {
      console.warn('Upozorenje pri osvježavanju seed snimke baze:', err);
    }
  }

  return { buckets15m, buckets1h, buckets1d, rawPruned, p85Stats };
}

export function ensureSubDatabasesPopulated(): void {
  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM measurements) AS raw_cnt,
         (SELECT COUNT(*) FROM agg_15m) AS m15_cnt,
         (SELECT COUNT(*) FROM agg_1h) AS h1_cnt,
         (SELECT COUNT(*) FROM agg_1d) AS d1_cnt,
         (SELECT COUNT(*) FROM counter_stats) AS stats_cnt`
    )
    .get() as {
    raw_cnt: number;
    m15_cnt: number;
    h1_cnt: number;
    d1_cnt: number;
    stats_cnt: number;
  };

  if (
    counts.raw_cnt > 0 &&
    (counts.m15_cnt === 0 || counts.h1_cnt === 0 || counts.d1_cnt === 0 || counts.stats_cnt === 0)
  ) {
    runEtlPipeline(null, null);
  } else {
    if (counts.m15_cnt > 0) {
      recomputeCounterStatsAndP85();
    }
    if (counts.raw_cnt > 0) {
      pruneOldRawMeasurements();
    }
  }
}

export function getEtlTelemetry(): {
  workerPid: number | null;
  workerStartedAt: string | null;
  workerHeartbeatAt: string | null;
  workerAlive: boolean;
  lastEtlAt: string | null;
  nextPollAt: string | null;
  rejectedOutliersTotal: number;
  subDbCounts: {
    raw: number;
    m15: number;
    h1: number;
    d1: number;
  };
} {
  const rows = db
    .prepare('SELECT key, value, updated_at FROM etl_status')
    .all() as Array<{ key: string; value: string; updated_at: string }>;

  const map = new Map<string, { value: string; updatedAt: string }>();
  for (const r of rows) {
    map.set(r.key, { value: r.value, updatedAt: r.updated_at });
  }

  const heartbeat = map.get('worker_heartbeat_at')?.value ?? null;
  const heartbeatMs = heartbeat ? Date.parse(heartbeat) : NaN;
  const workerAlive = Number.isFinite(heartbeatMs) && Date.now() - heartbeatMs < 120_000;

  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM measurements) AS raw_cnt,
         (SELECT COUNT(*) FROM agg_15m) AS m15_cnt,
         (SELECT COUNT(*) FROM agg_1h) AS h1_cnt,
         (SELECT COUNT(*) FROM agg_1d) AS d1_cnt`
    )
    .get() as { raw_cnt: number; m15_cnt: number; h1_cnt: number; d1_cnt: number };

  const pidRaw = map.get('worker_pid')?.value;
  const rejRaw = map.get('rejected_outliers_total')?.value;

  return {
    workerPid: pidRaw && /^\d+$/.test(pidRaw) ? Number(pidRaw) : null,
    workerStartedAt: map.get('worker_started_at')?.value ?? null,
    workerHeartbeatAt: heartbeat,
    workerAlive,
    lastEtlAt: map.get('last_etl_at')?.value ?? null,
    nextPollAt: map.get('next_poll_at')?.value ?? null,
    rejectedOutliersTotal: rejRaw && /^\d+$/.test(rejRaw) ? Number(rejRaw) : 0,
    subDbCounts: {
      raw: counts.raw_cnt,
      m15: counts.m15_cnt,
      h1: counts.h1_cnt,
      d1: counts.d1_cnt,
    },
  };
}
