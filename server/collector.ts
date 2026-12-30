import { parseCounterMetadata } from './counterMetadata.ts';
import {
  normalizeCoordinatePair,
  parseDatexXmlDocument,
  resolveDatexMeasurements,
  type DatexCharacteristic,
  type DatexParseResult,
  type DatexSiteDefinition,
  type DatexSourceFeed,
} from './datex.ts';
import { db } from './db.ts';
import { runEtlPipeline, setEtlStatus } from './etl.ts';

export interface DatexFeedDefinition {
  id: Exclude<DatexSourceFeed, 'datex_import'>;
  name: string;
  operator: 'HAC' | 'HC';
  url: string;
  siteTableUrl?: string;
}

export const DATEX_FEED_SOURCES: readonly DatexFeedDefinition[] = [
  {
    id: 'hac_traffic_data',
    name: 'HAC Traffic Data (DATEX II XML)',
    operator: 'HAC',
    url: 'https://b2b.promet-info.hr/dc/b2b.hac.trafficData',
    siteTableUrl: 'https://b2b.promet-info.hr/dc/b2b.hac.measurementSiteTableData',
  },
  {
    id: 'hc_counters_datex',
    name: 'HC Brojači prometa (DATEX II XML)',
    operator: 'HC',
    url: 'https://b2b.promet-info.hr/dc/b2b.counters.datex',
  },
] as const;

const SITE_TABLE_REFRESH_MS = 60 * 60 * 1000;

export const POLL_INTERVAL_MS = 5 * 60 * 1000;

export interface FeedSyncOutcome {
  feedId: DatexSourceFeed;
  feedName: string;
  status: 'success' | 'error';
  countersUpdated: number;
  measurementsInserted: number;
  sitesRegistered: number;
  message: string;
}

export interface SyncResult {
  status: 'success' | 'auth_missing' | 'partial' | 'error';
  countersUpdated: number;
  measurementsInserted: number;
  message: string;
  feeds?: FeedSyncOutcome[];
}

export function isB2bCredentialsConfigured(): boolean {
  const bearer = process.env.PROMET_INFO_BEARER_TOKEN?.trim();
  const username = process.env.PROMET_INFO_USERNAME?.trim();
  const password = process.env.PROMET_INFO_PASSWORD?.trim();
  return Boolean(bearer || (username && password));
}

function recordSyncLog(
  startedAt: string,
  source: string,
  status: string,
  countersUpdated: number,
  measurementsInserted: number,
  message: string
): void {
  const finishedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO sync_logs (
      started_at, finished_at, source, status,
      counters_updated, measurements_inserted, message
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(startedAt, finishedAt, source, status, countersUpdated, measurementsInserted, message);

  db.prepare(
    `DELETE FROM sync_logs WHERE id NOT IN (SELECT id FROM sync_logs ORDER BY id DESC LIMIT 100)`
  ).run();
}

function registerSiteAliases(
  map: Map<string, DatexSiteDefinition>,
  site: DatexSiteDefinition
): void {
  map.set(site.siteId, site);
  const srcId = site.sourceIdentification?.trim();
  if (srcId && !map.has(srcId)) {
    map.set(srcId, site);
  }
  const siteIdent = site.siteIdentification?.trim();
  if (siteIdent && !map.has(siteIdent)) {
    map.set(siteIdent, site);
  }
  const baseId = site.baseCounterId?.trim();
  if (baseId && !map.has(baseId)) {
    map.set(baseId, site);
  }
}

function getFeedSiteRegistryStats(sourceFeed: DatexSourceFeed): {
  count: number;
  latestUpdatedAt: string | null;
} {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt, MAX(updated_at) AS latest_updated_at
       FROM datex_sites
       WHERE source_feed = ?`
    )
    .get(sourceFeed) as { cnt: number; latest_updated_at: string | null };
  return {
    count: row.cnt,
    latestUpdatedAt: row.latest_updated_at,
  };
}

function loadSiteRegistryFromDb(): Map<string, DatexSiteDefinition> {
  const rows = db
    .prepare(
      `SELECT site_id, base_counter_id, source_feed, source_identification, site_identification,
              measurement_site_name, title, road_name, direction, direction_label,
              latitude, longitude, period_sec, characteristics_json
       FROM datex_sites`
    )
    .all() as Array<{
    site_id: string;
    base_counter_id: string | null;
    source_feed: string;
    source_identification: string | null;
    site_identification: string | null;
    measurement_site_name: string | null;
    title: string | null;
    road_name: string | null;
    direction: string | null;
    direction_label: string | null;
    latitude: number | null;
    longitude: number | null;
    period_sec: number | null;
    characteristics_json: string | null;
  }>;

  const map = new Map<string, DatexSiteDefinition>();
  for (const r of rows) {
    let characteristics: DatexCharacteristic[] = [];
    if (r.characteristics_json) {
      try {
        const parsed = JSON.parse(r.characteristics_json) as unknown;
        if (Array.isArray(parsed)) {
          characteristics = parsed as DatexCharacteristic[];
        }
      } catch {
        characteristics = [];
      }
    }
    const sourceFeed: DatexSourceFeed =
      r.source_feed === 'hac_traffic_data' ||
      r.source_feed === 'hc_counters_datex' ||
      r.source_feed === 'datex_import'
        ? r.source_feed
        : 'hc_counters_datex';

    const normCoords = normalizeCoordinatePair(r.latitude, r.longitude);
    const baseCounterId =
      r.base_counter_id?.trim() ||
      parseCounterMetadata(r.source_identification ?? r.site_id).baseCounterId;

    registerSiteAliases(map, {
      siteId: r.site_id,
      baseCounterId,
      sourceFeed,
      sourceIdentification: r.source_identification,
      siteIdentification: r.site_identification,
      measurementSiteName: r.measurement_site_name ?? r.title,
      title: r.title ?? r.measurement_site_name,
      roadName: r.road_name,
      direction: r.direction,
      directionLabel: r.direction_label,
      latitude: normCoords?.latitude ?? r.latitude,
      longitude: normCoords?.longitude ?? r.longitude,
      periodSec: r.period_sec,
      characteristics,
    });
  }
  return map;
}

function persistSitesToDb(sites: DatexSiteDefinition[]): number {
  if (sites.length === 0) return 0;
  const nowIso = new Date().toISOString();

  const upsertSite = db.prepare(`
    INSERT INTO datex_sites (
      site_id, base_counter_id, source_feed, source_identification, site_identification,
      measurement_site_name, title, road_name, direction, direction_label,
      latitude, longitude, period_sec, characteristics_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(site_id) DO UPDATE SET
      base_counter_id = COALESCE(excluded.base_counter_id, datex_sites.base_counter_id),
      source_feed = excluded.source_feed,
      source_identification = COALESCE(excluded.source_identification, datex_sites.source_identification),
      site_identification = COALESCE(excluded.site_identification, datex_sites.site_identification),
      measurement_site_name = COALESCE(excluded.measurement_site_name, datex_sites.measurement_site_name),
      title = COALESCE(excluded.title, datex_sites.title),
      road_name = COALESCE(excluded.road_name, datex_sites.road_name),
      direction = COALESCE(excluded.direction, datex_sites.direction),
      direction_label = COALESCE(excluded.direction_label, datex_sites.direction_label),
      latitude = COALESCE(excluded.latitude, datex_sites.latitude),
      longitude = COALESCE(excluded.longitude, datex_sites.longitude),
      period_sec = COALESCE(excluded.period_sec, datex_sites.period_sec),
      characteristics_json = CASE
        WHEN excluded.characteristics_json IS NOT NULL AND excluded.characteristics_json != '[]'
          THEN excluded.characteristics_json
        ELSE datex_sites.characteristics_json
      END,
      updated_at = excluded.updated_at
  `);

  const tx = db.transaction((list: DatexSiteDefinition[]) => {
    for (const s of list) {
      const normCoords = normalizeCoordinatePair(s.latitude, s.longitude);
      upsertSite.run(
        s.siteId,
        s.baseCounterId,
        s.sourceFeed,
        s.sourceIdentification ?? null,
        s.siteIdentification ?? null,
        s.measurementSiteName ?? s.title ?? null,
        s.title ?? s.measurementSiteName ?? null,
        s.roadName,
        s.direction ?? null,
        s.directionLabel,
        normCoords?.latitude ?? s.latitude,
        normCoords?.longitude ?? s.longitude,
        s.periodSec,
        JSON.stringify(s.characteristics),
        nowIso
      );
    }
  });

  tx(sites);
  return sites.length;
}

function persistMeasurementsToDb(
  parsed: DatexParseResult,
  siteRegistry: Map<string, DatexSiteDefinition>,
  sourceFeed: DatexSourceFeed
): {
  countersUpdated: number;
  measurementsInserted: number;
  minTouchedEpoch: number | null;
  maxTouchedEpoch: number | null;
} {
  const resolved = resolveDatexMeasurements(parsed, siteRegistry, sourceFeed);
  const fetchedAt = new Date().toISOString();

  const upsertCounter = db.prepare(`
    INSERT INTO counters (
      counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
      source_feed, road_name, title, site_name, description, direction_label, lane_label,
      longitude, latitude, refresh_rate_ms, last_seen_at,
      latest_flow, latest_speed, latest_headway, latest_occupancy
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(counter_id, direction, lane) DO UPDATE SET
      source_counter_id = COALESCE(excluded.source_counter_id, counters.source_counter_id),
      base_counter_id = COALESCE(excluded.base_counter_id, counters.base_counter_id),
      location_id = excluded.location_id,
      source_feed = excluded.source_feed,
      road_name = COALESCE(excluded.road_name, counters.road_name),
      title = excluded.title,
      site_name = COALESCE(excluded.site_name, counters.site_name),
      description = excluded.description,
      direction_label = excluded.direction_label,
      lane_label = excluded.lane_label,
      longitude = excluded.longitude,
      latitude = excluded.latitude,
      refresh_rate_ms = COALESCE(excluded.refresh_rate_ms, counters.refresh_rate_ms),
      last_seen_at = CASE
        WHEN excluded.last_seen_at >= counters.last_seen_at THEN excluded.last_seen_at
        ELSE counters.last_seen_at
      END,
      latest_flow = CASE
        WHEN excluded.last_seen_at >= counters.last_seen_at THEN excluded.latest_flow
        ELSE counters.latest_flow
      END,
      latest_speed = CASE
        WHEN excluded.last_seen_at >= counters.last_seen_at THEN excluded.latest_speed
        ELSE counters.latest_speed
      END,
      latest_headway = CASE
        WHEN excluded.last_seen_at >= counters.last_seen_at THEN excluded.latest_headway
        ELSE counters.latest_headway
      END,
      latest_occupancy = CASE
        WHEN excluded.last_seen_at >= counters.last_seen_at THEN COALESCE(excluded.latest_occupancy, counters.latest_occupancy)
        ELSE counters.latest_occupancy
      END
  `);

  const insertMeasurement = db.prepare(`
    INSERT INTO measurements (
      counter_id, direction, lane, recorded_at, recorded_epoch, fetched_at,
      flow_vehicles_per_hour, speed_avg_kmh, headway_avg_m, occupancy_pct
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(counter_id, direction, lane, recorded_epoch) DO NOTHING
  `);

  const hasRealSourceCounters = resolved.some(
    (m) => !m.counterId.startsWith('ELAB_') && !m.counterId.startsWith('STATUS_')
  );

  const uniqueChannels = new Set<string>();
  let measurementsInserted = 0;
  let minTouchedEpoch: number | null = null;
  let maxTouchedEpoch: number | null = null;

  const tx = db.transaction(() => {
    if (hasRealSourceCounters) {
      db.prepare(
        `DELETE FROM counters WHERE source_feed = ? AND (counter_id LIKE 'ELAB_%' OR counter_id LIKE 'STATUS_%')`
      ).run(sourceFeed);
      db.prepare(
        `DELETE FROM agg_15m WHERE (counter_id LIKE 'ELAB_%' OR counter_id LIKE 'STATUS_%') AND counter_id NOT IN (SELECT counter_id FROM counters)`
      ).run();
      db.prepare(
        `DELETE FROM agg_1h WHERE (counter_id LIKE 'ELAB_%' OR counter_id LIKE 'STATUS_%') AND counter_id NOT IN (SELECT counter_id FROM counters)`
      ).run();
      db.prepare(
        `DELETE FROM agg_1d WHERE (counter_id LIKE 'ELAB_%' OR counter_id LIKE 'STATUS_%') AND counter_id NOT IN (SELECT counter_id FROM counters)`
      ).run();
      db.prepare(
        `DELETE FROM counter_stats WHERE (location_id LIKE 'ELAB_%' OR location_id LIKE 'STATUS_%') AND location_id NOT IN (SELECT COALESCE(location_id, counter_id) FROM counters)`
      ).run();
    }

    for (const m of resolved) {
      upsertCounter.run(
        m.counterId,
        m.direction,
        m.lane,
        m.sourceCounterId,
        m.baseCounterId,
        m.locationId,
        m.sourceFeed,
        m.roadName,
        m.title,
        m.siteName,
        m.description,
        m.directionLabel,
        m.laneLabel,
        m.longitude,
        m.latitude,
        m.refreshRateMs,
        m.recordedAt,
        m.flowVehiclesPerHour,
        m.speedAvgKmh,
        m.headwayAvgM,
        m.occupancyPct
      );
      uniqueChannels.add(`${m.counterId}::${m.direction}::${m.lane}`);

      if (m.flowVehiclesPerHour !== null) {
        const res = insertMeasurement.run(
          m.counterId,
          m.direction,
          m.lane,
          m.recordedAt,
          m.recordedEpoch,
          fetchedAt,
          m.flowVehiclesPerHour,
          m.speedAvgKmh,
          m.headwayAvgM,
          m.occupancyPct
        );
        if (res.changes > 0) {
          measurementsInserted += 1;
          if (minTouchedEpoch === null || m.recordedEpoch < minTouchedEpoch) {
            minTouchedEpoch = m.recordedEpoch;
          }
          if (maxTouchedEpoch === null || m.recordedEpoch > maxTouchedEpoch) {
            maxTouchedEpoch = m.recordedEpoch;
          }
        }
      }
    }
  });

  tx();

  return {
    countersUpdated: uniqueChannels.size,
    measurementsInserted,
    minTouchedEpoch,
    maxTouchedEpoch,
  };
}

export function ingestDatexXmlPayload(
  xmlText: string,
  source: 'datex_import' | 'manual_poll' | 'b2b_poll',
  sourceFeed: DatexSourceFeed = 'datex_import'
): SyncResult {
  const startedAt = new Date().toISOString();

  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    const message = 'Prazan DATEX II XML sadržaj.';
    recordSyncLog(startedAt, `${source}:${sourceFeed}`, 'error', 0, 0, message);
    return { status: 'error', countersUpdated: 0, measurementsInserted: 0, message };
  }

  try {
    const parsed = parseDatexXmlDocument(xmlText, sourceFeed);
    const siteRegistry = loadSiteRegistryFromDb();
    for (const s of parsed.sites) {
      registerSiteAliases(siteRegistry, s);
    }
    const sitesRegistered = persistSitesToDb(parsed.sites);
    const {
      countersUpdated,
      measurementsInserted,
      minTouchedEpoch,
      maxTouchedEpoch,
    } = persistMeasurementsToDb(parsed, siteRegistry, sourceFeed);

    if (measurementsInserted > 0 && minTouchedEpoch !== null && maxTouchedEpoch !== null) {
      runEtlPipeline(minTouchedEpoch, maxTouchedEpoch);
    }

    const message = `DATEX II (${parsed.publicationTypes.join(', ')}): registrirano ${sitesRegistered} lokacija, obrađeno ${countersUpdated} traka/kanala, pohranjeno ${measurementsInserted} novih mjerenja.`;
    recordSyncLog(
      startedAt,
      `${source}:${sourceFeed}`,
      'success',
      countersUpdated,
      measurementsInserted,
      message
    );
    return { status: 'success', countersUpdated, measurementsInserted, message };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Neispravan DATEX II XML format.';
    const message = `Greška pri obradi DATEX II XML-a: ${errMsg}`;
    recordSyncLog(startedAt, `${source}:${sourceFeed}`, 'error', 0, 0, message);
    return { status: 'error', countersUpdated: 0, measurementsInserted: 0, message };
  }
}

let activePollPromise: Promise<SyncResult> | null = null;

const FEED_FETCH_TIMEOUT_MS = 45_000;
const INTER_FEED_DELAY_MS = 1_000;
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.max(secs * 1000, 1000), 10_000);
  }
  return null;
}

function formatFetchError(err: unknown): string {
  if (!(err instanceof Error)) {
    return 'Nepoznata mrežna ili XML greška.';
  }
  const cause = (err as Error & { cause?: unknown }).cause;
  const causeMsg =
    cause instanceof Error
      ? cause.message
      : cause && typeof cause === 'object' && 'code' in cause
        ? String((cause as { code?: unknown }).code)
        : '';
  return causeMsg && !err.message.includes(causeMsg)
    ? `${err.message} (${causeMsg})`
    : err.message;
}

async function fetchAndParseFeedWithRetry(
  feed: DatexFeedDefinition,
  authHeader: string
): Promise<
  | { feed: DatexFeedDefinition; startedAt: string; ok: true; parsed: DatexParseResult }
  | { feed: DatexFeedDefinition; startedAt: string; ok: false; error: string }
> {
  const feedStartedAt = new Date().toISOString();
  const maxAttempts = 3;
  let lastError = 'Nepoznata greška pri dohvaćanju.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(feed.url, {
        headers: {
          Authorization: authHeader,
          Accept: 'application/xml, text/xml, */*',
          'Cache-Control': 'no-cache',
          'User-Agent': 'HC-Promet-Collector/1.0',
        },
        signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
      });

      if (!response.ok) {
        const statusMsg = `HTTP ${response.status} (${response.statusText || 'Greška poslužitelja'})`;
        lastError = statusMsg;
        if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < maxAttempts) {
          const retryMs = parseRetryAfterMs(response.headers.get('Retry-After')) ?? attempt * 1500;
          console.warn(
            `[${feed.id}] Pokušaj ${attempt}/${maxAttempts} nije uspio (${statusMsg}); ponavljam za ${retryMs} ms...`
          );
          await delayMs(retryMs);
          continue;
        }
        return {
          feed,
          startedAt: feedStartedAt,
          ok: false,
          error: statusMsg,
        };
      }

      const xmlText = await response.text();
      const parsed = parseDatexXmlDocument(xmlText, feed.id);
      return {
        feed,
        startedAt: feedStartedAt,
        ok: true,
        parsed,
      };
    } catch (err) {
      lastError = formatFetchError(err);
      const isNonRetryableAuthOrFormat =
        lastError.includes('HTTP 401') || lastError.includes('HTTP 403');
      if (!isNonRetryableAuthOrFormat && attempt < maxAttempts) {
        const retryMs = attempt * 1500;
        console.warn(
          `[${feed.id}] Pokušaj ${attempt}/${maxAttempts} prekinut (${lastError}); ponavljam za ${retryMs} ms...`
        );
        await delayMs(retryMs);
        continue;
      }
      return {
        feed,
        startedAt: feedStartedAt,
        ok: false,
        error: lastError,
      };
    }
  }

  return {
    feed,
    startedAt: feedStartedAt,
    ok: false,
    error: lastError,
  };
}

export async function pollHcB2bFeed(source: 'b2b_poll' | 'manual_poll'): Promise<SyncResult> {
  if (activePollPromise) {
    return activePollPromise;
  }

  activePollPromise = (async (): Promise<SyncResult> => {
    const startedAt = new Date().toISOString();
    const bearer = process.env.PROMET_INFO_BEARER_TOKEN?.trim();
    const username = process.env.PROMET_INFO_USERNAME?.trim();
    const password = process.env.PROMET_INFO_PASSWORD?.trim();

    if (!bearer && !(username && password)) {
      const message =
        'B2B pristupni podaci (PROMET_INFO_USERNAME / PROMET_INFO_PASSWORD ili PROMET_INFO_BEARER_TOKEN) nisu konfigurirani na poslužitelju.';
      recordSyncLog(startedAt, source, 'auth_missing', 0, 0, message);
      return { status: 'auth_missing', countersUpdated: 0, measurementsInserted: 0, message };
    }

    const authHeader = bearer
      ? `Bearer ${bearer}`
      : `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

    const siteRegistry = loadSiteRegistryFromDb();
    const siteTableErrors = new Map<DatexSourceFeed, string>();
    const newSitesRegisteredByFeed = new Map<DatexSourceFeed, number>();
    let requestsSent = 0;

    for (const feed of DATEX_FEED_SOURCES) {
      if (!feed.siteTableUrl) continue;
      const stats = getFeedSiteRegistryStats(feed.id);
      const updatedMs = stats.latestUpdatedAt ? Date.parse(stats.latestUpdatedAt) : NaN;
      const isStale =
        stats.count === 0 ||
        !Number.isFinite(updatedMs) ||
        Date.now() - updatedMs >= SITE_TABLE_REFRESH_MS;

      if (source !== 'manual_poll' && !isStale) {
        continue;
      }

      if (requestsSent > 0) {
        await delayMs(INTER_FEED_DELAY_MS);
      }
      requestsSent += 1;

      const siteFeedOutcome = await fetchAndParseFeedWithRetry(
        {
          id: feed.id,
          name: `${feed.operator} Lokacije brojača (MeasurementSiteTable)`,
          operator: feed.operator,
          url: feed.siteTableUrl,
        },
        authHeader
      );

      if (siteFeedOutcome.ok) {
        for (const s of siteFeedOutcome.parsed.sites) {
          registerSiteAliases(siteRegistry, s);
        }
        if (siteFeedOutcome.parsed.sites.length > 0) {
          try {
            persistSitesToDb(siteFeedOutcome.parsed.sites);
          } catch (siteErr) {
            console.warn(`Upozorenje pri pohrani lokacija za ${feed.id}:`, siteErr);
          }
        }
        newSitesRegisteredByFeed.set(feed.id, siteFeedOutcome.parsed.sites.length);
      } else {
        siteTableErrors.set(feed.id, siteFeedOutcome.error);
        console.warn(
          `[${feed.id}] Dohvat tablice lokacija (${feed.siteTableUrl}) nije uspio: ${siteFeedOutcome.error}`
        );
      }
    }

    const fetchedFeeds: Array<
      | { feed: DatexFeedDefinition; startedAt: string; ok: true; parsed: DatexParseResult }
      | { feed: DatexFeedDefinition; startedAt: string; ok: false; error: string }
    > = [];

    for (const feed of DATEX_FEED_SOURCES) {
      if (requestsSent > 0) {
        await delayMs(INTER_FEED_DELAY_MS);
      }
      requestsSent += 1;
      const outcome = await fetchAndParseFeedWithRetry(feed, authHeader);
      fetchedFeeds.push(outcome);
    }

    const inlineSites: DatexSiteDefinition[] = [];
    for (const item of fetchedFeeds) {
      if (item.ok) {
        for (const s of item.parsed.sites) {
          registerSiteAliases(siteRegistry, s);
          inlineSites.push(s);
        }
      }
    }
    if (inlineSites.length > 0) {
      try {
        persistSitesToDb(inlineSites);
      } catch (siteErr) {
        console.warn('Upozorenje pri pohrani DATEX II lokacija:', siteErr);
      }
    }

    let totalCountersUpdated = 0;
    let totalMeasurementsInserted = 0;
    let minTouchedEpoch: number | null = null;
    let maxTouchedEpoch: number | null = null;
    const outcomes: FeedSyncOutcome[] = [];

    for (const item of fetchedFeeds) {
      const cachedSitesCount = getFeedSiteRegistryStats(item.feed.id).count;
      const fetchedSiteCount =
        (item.ok ? item.parsed.sites.length : 0) +
        (newSitesRegisteredByFeed.get(item.feed.id) ?? 0);
      const effectiveSiteCount = Math.max(fetchedSiteCount, cachedSitesCount);

      if (!item.ok) {
        const msg = `${item.feed.operator}: greška pri dohvaćanju DATEX II XML-a (${item.error}).`;
        recordSyncLog(item.startedAt, `${source}:${item.feed.id}`, 'error', 0, 0, msg);
        outcomes.push({
          feedId: item.feed.id,
          feedName: item.feed.name,
          status: 'error',
          countersUpdated: 0,
          measurementsInserted: 0,
          sitesRegistered: effectiveSiteCount,
          message: msg,
        });
        continue;
      }

      try {
        const res = persistMeasurementsToDb(item.parsed, siteRegistry, item.feed.id);
        totalCountersUpdated += res.countersUpdated;
        totalMeasurementsInserted += res.measurementsInserted;
        if (res.minTouchedEpoch !== null) {
          minTouchedEpoch =
            minTouchedEpoch === null
              ? res.minTouchedEpoch
              : Math.min(minTouchedEpoch, res.minTouchedEpoch);
        }
        if (res.maxTouchedEpoch !== null) {
          maxTouchedEpoch =
            maxTouchedEpoch === null
              ? res.maxTouchedEpoch
              : Math.max(maxTouchedEpoch, res.maxTouchedEpoch);
        }

        const siteTableErr = siteTableErrors.get(item.feed.id);
        if (res.countersUpdated === 0 && cachedSitesCount === 0 && siteTableErr) {
          const msg = `${item.feed.operator}: greška pri dohvaćanju lokacija brojača (${siteTableErr}).`;
          recordSyncLog(item.startedAt, `${source}:${item.feed.id}`, 'error', 0, 0, msg);
          outcomes.push({
            feedId: item.feed.id,
            feedName: item.feed.name,
            status: 'error',
            countersUpdated: 0,
            measurementsInserted: 0,
            sitesRegistered: 0,
            message: msg,
          });
          continue;
        }

        const emptyHint =
          res.countersUpdated === 0 && item.parsed.rawMeasurements.length > 0
            ? ` (${item.parsed.rawMeasurements.length} zapisa u XML-u bez uparenih koordinata lokacije)`
            : '';
        const siteLabel =
          cachedSitesCount > 0 && item.parsed.sites.length === 0
            ? `${cachedSitesCount} lokacija u registru`
            : `${effectiveSiteCount} lokacija`;
        const msg = `${item.feed.operator} DATEX II (${item.parsed.publicationTypes.join(', ')}): ${siteLabel}, ${res.countersUpdated} traka/kanala, ${res.measurementsInserted} novih mjerenja.${emptyHint}`;
        recordSyncLog(
          item.startedAt,
          `${source}:${item.feed.id}`,
          'success',
          res.countersUpdated,
          res.measurementsInserted,
          msg
        );
        outcomes.push({
          feedId: item.feed.id,
          feedName: item.feed.name,
          status: 'success',
          countersUpdated: res.countersUpdated,
          measurementsInserted: res.measurementsInserted,
          sitesRegistered: effectiveSiteCount,
          message: msg,
        });
      } catch (persistErr) {
        const errMsg =
          persistErr instanceof Error ? persistErr.message : 'Greška pri spremanju u bazu.';
        const msg = `${item.feed.operator}: greška pri pohrani DATEX II podataka (${errMsg}).`;
        recordSyncLog(item.startedAt, `${source}:${item.feed.id}`, 'error', 0, 0, msg);
        outcomes.push({
          feedId: item.feed.id,
          feedName: item.feed.name,
          status: 'error',
          countersUpdated: 0,
          measurementsInserted: 0,
          sitesRegistered: effectiveSiteCount,
          message: msg,
        });
      }
    }

    if (
      totalMeasurementsInserted > 0 &&
      minTouchedEpoch !== null &&
      maxTouchedEpoch !== null
    ) {
      runEtlPipeline(minTouchedEpoch, maxTouchedEpoch);
    }

    const okCount = outcomes.filter((o) => o.status === 'success').length;
    const status: SyncResult['status'] =
      okCount === outcomes.length ? 'success' : okCount > 0 ? 'partial' : 'error';
    const message = outcomes.map((o) => o.message).join(' | ');

    return {
      status,
      countersUpdated: totalCountersUpdated,
      measurementsInserted: totalMeasurementsInserted,
      message,
      feeds: outcomes,
    };
  })();

  try {
    return await activePollPromise;
  } finally {
    activePollPromise = null;
  }
}

let collectorInitialTimer: ReturnType<typeof setTimeout> | null = null;
let collectorInterval: ReturnType<typeof setInterval> | null = null;
let heartbeatInterval: ReturnType<typeof setInterval> | null = null;

function pruneExpiredSessions(): void {
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
  } catch {
    // Non-fatal maintenance cleanup
  }
}

export function startBackgroundCollector(): void {
  if (collectorInterval) {
    return;
  }

  const startedIso = new Date().toISOString();
  setEtlStatus('worker_pid', String(process.pid));
  setEtlStatus('worker_started_at', startedIso);
  setEtlStatus('worker_heartbeat_at', startedIso);
  setEtlStatus('next_poll_at', new Date(Date.now() + 2000).toISOString());

  let runningCycle = false;

  const runCycle = async () => {
    if (runningCycle) return;
    runningCycle = true;
    try {
      setEtlStatus('worker_pid', String(process.pid));
      setEtlStatus('worker_heartbeat_at', new Date().toISOString());
      await pollHcB2bFeed('b2b_poll');
      pruneExpiredSessions();
    } catch (err) {
      console.error('Background B2B poll cycle error:', err);
    } finally {
      try {
        setEtlStatus('worker_heartbeat_at', new Date().toISOString());
        setEtlStatus('next_poll_at', new Date(Date.now() + POLL_INTERVAL_MS).toISOString());
      } catch (statusErr) {
        console.error('Failed to update ETL status after poll cycle:', statusErr);
      }
      runningCycle = false;
    }
  };

  collectorInitialTimer = setTimeout(() => {
    collectorInitialTimer = null;
    void runCycle();
  }, 2000);

  collectorInterval = setInterval(() => {
    void runCycle();
  }, POLL_INTERVAL_MS);

  heartbeatInterval = setInterval(() => {
    try {
      setEtlStatus('worker_pid', String(process.pid));
      setEtlStatus('worker_heartbeat_at', new Date().toISOString());
    } catch (err) {
      console.error('Worker heartbeat error:', err);
    }
  }, 30_000);
}

export function stopBackgroundCollector(): void {
  if (collectorInitialTimer) {
    clearTimeout(collectorInitialTimer);
    collectorInitialTimer = null;
  }
  if (collectorInterval) {
    clearInterval(collectorInterval);
    collectorInterval = null;
  }
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
}
