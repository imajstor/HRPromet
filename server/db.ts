import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  clusterHacMqSensors,
  formatDirectionLabel,
  formatLaneDisplayLabel,
  normalizeDirectionValue,
  normalizeLaneValue,
  parseCounterMetadata,
  type HacMqSensorInput,
} from './counterMetadata.ts';
import { normalizeCoordinatePair } from './datex.ts';

const explicitDbPath = process.env.DB_PATH?.trim();
const configuredDataDir = process.env.DATA_DIR?.trim();

export const dataDir = explicitDbPath
  ? path.dirname(path.resolve(process.cwd(), explicitDbPath))
  : configuredDataDir
    ? path.resolve(process.cwd(), configuredDataDir)
    : path.resolve(process.cwd(), 'data');

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

export const dbPath = explicitDbPath
  ? path.resolve(process.cwd(), explicitDbPath)
  : path.join(dataDir, 'hc_traffic.db');

export const seedDbPath = path.resolve(process.cwd(), 'seed', 'hc_traffic.db');

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function isNonEmptyFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function bootstrapSeedDatabaseIfEmpty(): void {
  if (isNonEmptyFile(dbPath) || !isNonEmptyFile(seedDbPath)) {
    return;
  }

  const lockPath = `${dbPath}.seed.lock`;
  let lockFd: number | null = null;

  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      lockFd = fs.openSync(lockPath, 'wx');
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        return;
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 15_000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock was removed by the owning process
      }
      sleepSync(50);
    }
  }

  try {
    if (!isNonEmptyFile(dbPath) && isNonEmptyFile(seedDbPath)) {
      const tmpCopyPath = `${dbPath}.seed.tmp`;
      fs.copyFileSync(seedDbPath, tmpCopyPath);
      fs.renameSync(tmpCopyPath, dbPath);
    }
  } catch (err) {
    console.warn('Upozorenje pri inicijalnom kopiranju snimke baze:', err);
  } finally {
    if (lockFd !== null) {
      try {
        fs.closeSync(lockFd);
      } catch {
        // ignore close error
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore unlink error
      }
    }
  }
}

bootstrapSeedDatabaseIfEmpty();

export const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

interface PragmaColInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function getTableInfo(tableName: string, schemaPrefix = ''): PragmaColInfo[] {
  const prefix = schemaPrefix ? `${schemaPrefix}.` : '';
  return db.prepare(`PRAGMA ${prefix}table_info(${tableName})`).all() as PragmaColInfo[];
}

function getPrimaryKeyCols(cols: PragmaColInfo[]): string[] {
  return cols
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

function tableExists(tableName: string): boolean {
  const row = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName);
  return Boolean(row);
}

function getTableSql(tableName: string): string {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { sql?: string } | undefined;
  return row?.sql ?? '';
}

const COUNTERS_TABLE_DDL = `
  CREATE TABLE counters (
    counter_id TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT '1',
    lane TEXT NOT NULL DEFAULT 'total',
    source_counter_id TEXT,
    base_counter_id TEXT,
    location_id TEXT,
    source_feed TEXT NOT NULL DEFAULT 'hc_counters_datex',
    road_name TEXT,
    title TEXT NOT NULL,
    site_name TEXT,
    description TEXT NOT NULL,
    direction_label TEXT,
    lane_label TEXT,
    longitude REAL NOT NULL,
    latitude REAL NOT NULL,
    refresh_rate_ms REAL,
    last_seen_at TEXT NOT NULL,
    latest_flow REAL,
    latest_speed REAL,
    latest_headway REAL,
    latest_occupancy REAL,
    PRIMARY KEY (counter_id, direction, lane)
  )
`;

const MEASUREMENTS_TABLE_DDL = `
  CREATE TABLE measurements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    counter_id TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT '1',
    lane TEXT NOT NULL DEFAULT 'total',
    recorded_at TEXT NOT NULL,
    recorded_epoch INTEGER NOT NULL,
    fetched_at TEXT NOT NULL,
    flow_vehicles_per_hour REAL NOT NULL,
    speed_avg_kmh REAL,
    headway_avg_m REAL,
    occupancy_pct REAL,
    FOREIGN KEY (counter_id, direction, lane) REFERENCES counters(counter_id, direction, lane) ON DELETE CASCADE,
    UNIQUE(counter_id, direction, lane, recorded_epoch)
  )
`;

function createAggTableDdl(tableName: string): string {
  return `
    CREATE TABLE ${tableName} (
      counter_id TEXT NOT NULL,
      location_id TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT '1',
      lane TEXT NOT NULL DEFAULT 'total',
      direction_code TEXT,
      lane_code TEXT,
      bucket_epoch INTEGER NOT NULL,
      bucket_iso TEXT NOT NULL,
      avg_flow REAL NOT NULL,
      avg_speed REAL,
      avg_headway REAL,
      avg_occupancy REAL,
      estimated_volume INTEGER NOT NULL,
      sample_count INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (counter_id, direction, lane, bucket_epoch)
    )
  `;
}

const COUNTER_STATS_DDL = `
  CREATE TABLE counter_stats (
    entity_key TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL CHECK(entity_type IN ('counter', 'direction', 'location')),
    location_id TEXT NOT NULL,
    direction_code TEXT,
    lane_code TEXT,
    lane_label TEXT,
    p85_speed_kmh REAL,
    valid_speed_samples INTEGER NOT NULL DEFAULT 0,
    rejected_samples INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )
`;

interface LegacyCounterRow {
  counter_id: string;
  direction?: string | null;
  lane?: string | null;
  source_counter_id?: string | null;
  base_counter_id?: string | null;
  title: string;
  site_name?: string | null;
  description: string;
  longitude: number;
  latitude: number;
  refresh_rate_ms: number | null;
  last_seen_at: string;
  latest_flow: number | null;
  latest_speed: number | null;
  latest_headway: number | null;
  latest_occupancy?: number | null;
  source_feed?: string | null;
  location_id?: string | null;
  road_name?: string | null;
  direction_label?: string | null;
  lane_label?: string | null;
}

interface LegacyDatexSiteRow {
  site_id: string;
  source_feed: string;
  source_identification?: string | null;
  measurement_site_name?: string | null;
  title: string | null;
  road_name: string | null;
  direction?: string | null;
  direction_label: string | null;
  latitude: number | null;
  longitude: number | null;
}

interface ResolvedLegacyCounterTarget {
  oldCounterId: string;
  newCounterId: string;
  direction: string;
  lane: string;
  sourceCounterId: string;
  baseCounterId: string;
  locationId: string;
  siteName: string | null;
  title: string;
  description: string;
  directionLabel: string;
  laneLabel: string;
  latitude: number;
  longitude: number;
  sourceFeed: string;
  roadName: string | null;
}

function resolveLegacyCounterMappings(
  rows: LegacyCounterRow[],
  sites: LegacyDatexSiteRow[]
): ResolvedLegacyCounterTarget[] {
  const siteById = new Map<string, LegacyDatexSiteRow>();
  for (const s of sites) {
    siteById.set(s.site_id, s);
    if (s.source_identification) {
      siteById.set(s.source_identification, s);
    }
  }

  // Cluster HAC MQ sensors together across stations
  const hacMqInputs: HacMqSensorInput[] = [];
  const seenHacMq = new Set<string>();
  for (const r of rows) {
    const isHac = r.source_feed === 'hac_traffic_data';
    const site = siteById.get(r.counter_id);
    const effectiveTitle = site?.measurement_site_name ?? site?.title ?? r.site_name ?? r.title;
    if ((isHac || /MQ\d+/i.test(effectiveTitle)) && /MQ\d+/i.test(effectiveTitle)) {
      const coords = normalizeCoordinatePair(r.latitude, r.longitude) ?? {
        latitude: r.latitude,
        longitude: r.longitude,
      };
      if (!seenHacMq.has(r.counter_id)) {
        seenHacMq.add(r.counter_id);
        hacMqInputs.push({
          counterId: r.counter_id,
          title: effectiveTitle,
          roadName: r.road_name ?? site?.road_name ?? null,
          latitude: coords.latitude,
          longitude: coords.longitude,
          explicitDirection:
            site?.direction ??
            (r.direction && r.direction !== 'unknown' && r.direction !== '1'
              ? r.direction
              : null),
          explicitLane: r.lane && r.lane !== 'total' ? r.lane : null,
        });
      }
    }
  }
  const hacClusters = clusterHacMqSensors(hacMqInputs);

  return rows.map((r) => {
    const site = siteById.get(r.counter_id);
    const coords = normalizeCoordinatePair(r.latitude, r.longitude) ?? {
      latitude: r.latitude,
      longitude: r.longitude,
    };
    const meta = parseCounterMetadata(r.counter_id, {
      locationId: r.location_id,
      direction: r.direction,
      lane: r.lane,
      directionLabel: r.direction_label ?? site?.direction_label,
      laneLabel: r.lane_label,
    });
    const hasHc2Digit = Boolean(meta.laneCode && /^\d{2}$/.test(meta.laneCode));
    const hacCluster = hacClusters.get(r.counter_id);

    const newCounterId = hasHc2Digit
      ? meta.subChannel
        ? `${meta.baseCounterId}:${meta.subChannel}`
        : meta.baseCounterId
      : r.counter_id;

    const direction = hacCluster
      ? hacCluster.direction
      : r.direction
        ? normalizeDirectionValue(r.direction)
        : meta.direction;

    const lane = hacCluster
      ? hacCluster.lane
      : r.lane
        ? normalizeLaneValue(r.lane)
        : meta.lane;

    const locationId = hacCluster
      ? hacCluster.locationId
      : hasHc2Digit
        ? meta.locationId
        : r.location_id?.trim() || meta.locationId;

    const baseCounterId = hacCluster
      ? hacCluster.locationId
      : r.base_counter_id?.trim() || meta.baseCounterId;

    const directionLabel = hacCluster
      ? hacCluster.directionLabel
      : formatDirectionLabel(direction, r.direction_label ?? site?.direction_label);

    const laneLabel = hacCluster
      ? hacCluster.laneLabel
      : formatLaneDisplayLabel(directionLabel, lane, meta.laneCode, meta.subChannel);

    const siteName =
      hacCluster?.siteName ??
      site?.measurement_site_name ??
      site?.title ??
      r.site_name ??
      (r.title && r.title !== r.counter_id ? r.title : null);

    const title = siteName || r.title || newCounterId;
    const roadName = r.road_name ?? site?.road_name ?? null;
    const description =
      hacCluster || hasHc2Digit
        ? roadName
          ? `${roadName} · ${laneLabel} · ${title}`
          : `${laneLabel} · ${title}`
        : r.description;

    return {
      oldCounterId: r.counter_id,
      newCounterId,
      direction,
      lane,
      sourceCounterId: r.source_counter_id?.trim() || r.counter_id,
      baseCounterId,
      locationId,
      siteName,
      title,
      description,
      directionLabel,
      laneLabel,
      latitude: coords.latitude,
      longitude: coords.longitude,
      sourceFeed: r.source_feed ?? 'hc_counters_datex',
      roadName,
    };
  });
}

function migrateDatexSitesColumns(): void {
  const existingSiteCols = new Set(getTableInfo('datex_sites').map((c) => c.name));
  const additions: Array<[string, string]> = [
    ['source_identification', 'TEXT'],
    ['base_counter_id', 'TEXT'],
    ['site_identification', 'TEXT'],
    ['measurement_site_name', 'TEXT'],
    ['direction', 'TEXT'],
  ];
  for (const [col, def] of additions) {
    if (!existingSiteCols.has(col)) {
      db.exec(`ALTER TABLE datex_sites ADD COLUMN ${col} ${def}`);
    }
  }

  // Backfill base_counter_id, measurement_site_name, direction & normalized coords on existing sites
  const rows = db
    .prepare(
      `SELECT site_id, source_identification, site_identification, base_counter_id,
              measurement_site_name, title, direction, direction_label, latitude, longitude
       FROM datex_sites`
    )
    .all() as Array<{
    site_id: string;
    source_identification: string | null;
    site_identification: string | null;
    base_counter_id: string | null;
    measurement_site_name: string | null;
    title: string | null;
    direction: string | null;
    direction_label: string | null;
    latitude: number | null;
    longitude: number | null;
  }>;

  const upd = db.prepare(`
    UPDATE datex_sites
    SET base_counter_id = ?,
        measurement_site_name = ?,
        direction = ?,
        latitude = ?,
        longitude = ?
    WHERE site_id = ?
  `);

  const tx = db.transaction(() => {
    for (const r of rows) {
      const meta = parseCounterMetadata(r.source_identification ?? r.site_id);
      const normCoords = normalizeCoordinatePair(r.latitude, r.longitude);
      const nextBase = r.base_counter_id ?? meta.baseCounterId;
      const nextName = r.measurement_site_name ?? r.title;
      const nextDir =
        r.direction ??
        (r.direction_label ? normalizeDirectionValue(r.direction_label) : null);
      const nextLat = normCoords?.latitude ?? r.latitude;
      const nextLon = normCoords?.longitude ?? r.longitude;

      if (
        nextBase !== r.base_counter_id ||
        nextName !== r.measurement_site_name ||
        nextDir !== r.direction ||
        nextLat !== r.latitude ||
        nextLon !== r.longitude
      ) {
        upd.run(nextBase, nextName, nextDir, nextLat, nextLon, r.site_id);
      }
    }
  });
  tx();
}

function migrateGranularDirectionLaneSchema(): void {
  const countersCols = getTableInfo('counters');
  const countersPk = getPrimaryKeyCols(countersCols);
  const countersColSet = new Set(countersCols.map((c) => c.name));
  const needsCountersRebuild =
    !sameStringArray(countersPk, ['counter_id', 'direction', 'lane']) ||
    !countersColSet.has('source_counter_id') ||
    !countersColSet.has('base_counter_id') ||
    !countersColSet.has('site_name') ||
    !countersColSet.has('latest_occupancy');

  const measCols = getTableInfo('measurements');
  const measColSet = new Set(measCols.map((c) => c.name));
  const measSql = getTableSql('measurements').toLowerCase();
  const needsMeasRebuild =
    !measColSet.has('direction') ||
    !measColSet.has('lane') ||
    !measColSet.has('occupancy_pct') ||
    !measSql.includes('counter_id, direction, lane, recorded_epoch');

  const aggNeedsRebuild = (tbl: 'agg_15m' | 'agg_1h' | 'agg_1d'): boolean => {
    const cols = getTableInfo(tbl);
    const pk = getPrimaryKeyCols(cols);
    const colSet = new Set(cols.map((c) => c.name));
    return (
      !sameStringArray(pk, ['counter_id', 'direction', 'lane', 'bucket_epoch']) ||
      !colSet.has('avg_occupancy')
    );
  };

  const needsAgg15m = aggNeedsRebuild('agg_15m');
  const needsAgg1h = aggNeedsRebuild('agg_1h');
  const needsAgg1d = aggNeedsRebuild('agg_1d');

  const statsSql = getTableSql('counter_stats').toLowerCase();
  const needsStatsRebuild = !statsSql.includes("'direction'");

  if (
    !needsCountersRebuild &&
    !needsMeasRebuild &&
    !needsAgg15m &&
    !needsAgg1h &&
    !needsAgg1d &&
    !needsStatsRebuild
  ) {
    return;
  }

  console.log('Pokretanje in-place migracije baze na granularne podatke po smjeru i prometnoj traci...');

  // SQLite prohibits changing PRAGMA foreign_keys inside an active transaction
  db.pragma('foreign_keys = OFF');
  try {
    const runMigrationTx = db.transaction(() => {
      const existingCounterRows = db
        .prepare('SELECT * FROM counters')
        .all() as LegacyCounterRow[];
      const existingSiteRows = tableExists('datex_sites')
        ? (db.prepare('SELECT * FROM datex_sites').all() as LegacyDatexSiteRow[])
        : [];

      const mappings = resolveLegacyCounterMappings(existingCounterRows, existingSiteRows);
      const mapByOld = new Map<string, ResolvedLegacyCounterTarget>();
      for (const m of mappings) {
        mapByOld.set(m.oldCounterId, m);
      }

      db.exec(`
        DROP TABLE IF EXISTS _legacy_counter_map;
        CREATE TEMP TABLE _legacy_counter_map (
          old_counter_id TEXT PRIMARY KEY,
          new_counter_id TEXT NOT NULL,
          direction TEXT NOT NULL,
          lane TEXT NOT NULL,
          location_id TEXT NOT NULL,
          direction_label TEXT,
          lane_label TEXT
        );
      `);
      const insMapStmt = db.prepare(`
        INSERT OR REPLACE INTO _legacy_counter_map (
          old_counter_id, new_counter_id, direction, lane, location_id, direction_label, lane_label
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of mappings) {
        insMapStmt.run(
          m.oldCounterId,
          m.newCounterId,
          m.direction,
          m.lane,
          m.locationId,
          m.directionLabel,
          m.laneLabel
        );
      }

      if (needsCountersRebuild) {
        db.exec(`DROP TABLE IF EXISTS counters_new;`);
        db.exec(COUNTERS_TABLE_DDL.replace('CREATE TABLE counters', 'CREATE TABLE counters_new'));
        const insertCounterNew = db.prepare(`
          INSERT INTO counters_new (
            counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
            source_feed, road_name, title, site_name, description, direction_label, lane_label,
            longitude, latitude, refresh_rate_ms, last_seen_at,
            latest_flow, latest_speed, latest_headway, latest_occupancy
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(counter_id, direction, lane) DO UPDATE SET
            last_seen_at = CASE WHEN excluded.last_seen_at > counters_new.last_seen_at THEN excluded.last_seen_at ELSE counters_new.last_seen_at END,
            latest_flow = CASE WHEN excluded.last_seen_at > counters_new.last_seen_at THEN excluded.latest_flow ELSE counters_new.latest_flow END,
            latest_speed = CASE WHEN excluded.last_seen_at > counters_new.last_seen_at THEN excluded.latest_speed ELSE counters_new.latest_speed END,
            latest_headway = CASE WHEN excluded.last_seen_at > counters_new.last_seen_at THEN excluded.latest_headway ELSE counters_new.latest_headway END,
            latest_occupancy = COALESCE(excluded.latest_occupancy, counters_new.latest_occupancy),
            site_name = COALESCE(excluded.site_name, counters_new.site_name)
        `);

        for (const r of existingCounterRows) {
          const m = mapByOld.get(r.counter_id)!;
          insertCounterNew.run(
            m.newCounterId,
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
            r.refresh_rate_ms,
            r.last_seen_at,
            r.latest_flow,
            r.latest_speed,
            r.latest_headway,
            r.latest_occupancy ?? null
          );
        }

        db.exec(`
          DROP TABLE counters;
          ALTER TABLE counters_new RENAME TO counters;
        `);
      }

      if (needsMeasRebuild) {
        db.exec(`DROP TABLE IF EXISTS measurements_new;`);
        db.exec(
          MEASUREMENTS_TABLE_DDL.replace('CREATE TABLE measurements', 'CREATE TABLE measurements_new')
        );
        const dirExpr = measColSet.has('direction')
          ? `COALESCE(NULLIF(m.direction, ''), map.direction, '1')`
          : `COALESCE(map.direction, '1')`;
        const laneExpr = measColSet.has('lane')
          ? `COALESCE(NULLIF(m.lane, ''), map.lane, 'total')`
          : `COALESCE(map.lane, 'total')`;
        const occExpr = measColSet.has('occupancy_pct') ? 'm.occupancy_pct' : 'NULL';

        db.exec(`
          INSERT OR IGNORE INTO measurements_new (
            counter_id, direction, lane, recorded_at, recorded_epoch, fetched_at,
            flow_vehicles_per_hour, speed_avg_kmh, headway_avg_m, occupancy_pct
          )
          SELECT
            COALESCE(map.new_counter_id, m.counter_id),
            ${dirExpr},
            ${laneExpr},
            m.recorded_at,
            m.recorded_epoch,
            m.fetched_at,
            m.flow_vehicles_per_hour,
            m.speed_avg_kmh,
            m.headway_avg_m,
            ${occExpr}
          FROM measurements m
          LEFT JOIN _legacy_counter_map map ON map.old_counter_id = m.counter_id
          WHERE EXISTS (
            SELECT 1 FROM counters c
            WHERE c.counter_id = COALESCE(map.new_counter_id, m.counter_id)
              AND c.direction = ${dirExpr}
              AND c.lane = ${laneExpr}
          );

          DROP TABLE measurements;
          ALTER TABLE measurements_new RENAME TO measurements;
        `);
      }

      const migrateAggTable = (tbl: 'agg_15m' | 'agg_1h' | 'agg_1d', needed: boolean) => {
        if (!needed) return;
        const cols = new Set(getTableInfo(tbl).map((c) => c.name));
        const dirExpr = cols.has('direction')
          ? `COALESCE(NULLIF(a.direction, ''), map.direction, '1')`
          : `COALESCE(map.direction, '1')`;
        const laneExpr = cols.has('lane')
          ? `COALESCE(NULLIF(a.lane, ''), map.lane, 'total')`
          : `COALESCE(map.lane, 'total')`;
        const occExpr = cols.has('avg_occupancy') ? 'a.avg_occupancy' : 'NULL';
        const tmpTbl = `${tbl}_new`;

        db.exec(`DROP TABLE IF EXISTS ${tmpTbl};`);
        db.exec(createAggTableDdl(tmpTbl));
        db.exec(`
          INSERT OR IGNORE INTO ${tmpTbl} (
            counter_id, location_id, direction, lane, direction_code, lane_code,
            bucket_epoch, bucket_iso, avg_flow, avg_speed, avg_headway, avg_occupancy,
            estimated_volume, sample_count, updated_at
          )
          SELECT
            COALESCE(map.new_counter_id, a.counter_id),
            COALESCE(map.location_id, a.location_id),
            ${dirExpr},
            ${laneExpr},
            COALESCE(${dirExpr}, a.direction_code),
            COALESCE(a.lane_code, ${laneExpr}),
            a.bucket_epoch,
            a.bucket_iso,
            a.avg_flow,
            a.avg_speed,
            a.avg_headway,
            ${occExpr},
            a.estimated_volume,
            a.sample_count,
            a.updated_at
          FROM ${tbl} a
          LEFT JOIN _legacy_counter_map map ON map.old_counter_id = a.counter_id;

          DROP TABLE ${tbl};
          ALTER TABLE ${tmpTbl} RENAME TO ${tbl};
        `);
      };

      migrateAggTable('agg_15m', needsAgg15m);
      migrateAggTable('agg_1h', needsAgg1h);
      migrateAggTable('agg_1d', needsAgg1d);

      if (needsStatsRebuild) {
        db.exec(`
          DROP TABLE IF EXISTS counter_stats;
          ${COUNTER_STATS_DDL};
        `);
      } else {
        // Force fresh directional/lane V85 recomputation on next boot check
        db.exec(`DELETE FROM counter_stats;`);
      }

      db.exec('DROP TABLE IF EXISTS _legacy_counter_map;');
    });

    runMigrationTx();
    console.log('In-place migracija baze uspješno završena.');
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'viewer')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    ${COUNTERS_TABLE_DDL.replace('CREATE TABLE counters', 'CREATE TABLE IF NOT EXISTS counters')};

    ${MEASUREMENTS_TABLE_DDL.replace('CREATE TABLE measurements', 'CREATE TABLE IF NOT EXISTS measurements')};

    CREATE TABLE IF NOT EXISTS sync_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      counters_updated INTEGER NOT NULL DEFAULT 0,
      measurements_inserted INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL
    );

    ${createAggTableDdl('agg_15m').replace('CREATE TABLE agg_15m', 'CREATE TABLE IF NOT EXISTS agg_15m')};
    ${createAggTableDdl('agg_1h').replace('CREATE TABLE agg_1h', 'CREATE TABLE IF NOT EXISTS agg_1h')};
    ${createAggTableDdl('agg_1d').replace('CREATE TABLE agg_1d', 'CREATE TABLE IF NOT EXISTS agg_1d')};

    ${COUNTER_STATS_DDL.replace('CREATE TABLE counter_stats', 'CREATE TABLE IF NOT EXISTS counter_stats')};

    -- Standalone ETL/Collector process heartbeat & telemetry
    CREATE TABLE IF NOT EXISTS etl_status (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Persistent DATEX II MeasurementSiteTable registry
    CREATE TABLE IF NOT EXISTS datex_sites (
      site_id TEXT PRIMARY KEY,
      base_counter_id TEXT,
      source_feed TEXT NOT NULL,
      source_identification TEXT,
      site_identification TEXT,
      measurement_site_name TEXT,
      title TEXT,
      road_name TEXT,
      direction TEXT,
      direction_label TEXT,
      latitude REAL,
      longitude REAL,
      period_sec REAL,
      characteristics_json TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  migrateDatexSitesColumns();
  migrateGranularDirectionLaneSchema();

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_counters_source_feed
      ON counters(source_feed);
    CREATE INDEX IF NOT EXISTS idx_counters_location_id
      ON counters(location_id);
    CREATE INDEX IF NOT EXISTS idx_counters_base_id
      ON counters(base_counter_id);

    CREATE INDEX IF NOT EXISTS idx_measurements_counter_epoch
      ON measurements(counter_id, direction, lane, recorded_epoch DESC);
    CREATE INDEX IF NOT EXISTS idx_measurements_epoch
      ON measurements(recorded_epoch DESC);

    CREATE INDEX IF NOT EXISTS idx_sessions_expires
      ON sessions(expires_at);

    CREATE INDEX IF NOT EXISTS idx_agg_15m_loc_epoch
      ON agg_15m(location_id, bucket_epoch DESC);
    CREATE INDEX IF NOT EXISTS idx_agg_15m_epoch
      ON agg_15m(bucket_epoch DESC);

    CREATE INDEX IF NOT EXISTS idx_agg_1h_loc_epoch
      ON agg_1h(location_id, bucket_epoch DESC);
    CREATE INDEX IF NOT EXISTS idx_agg_1h_epoch
      ON agg_1h(bucket_epoch DESC);

    CREATE INDEX IF NOT EXISTS idx_agg_1d_loc_epoch
      ON agg_1d(location_id, bucket_epoch DESC);
    CREATE INDEX IF NOT EXISTS idx_agg_1d_epoch
      ON agg_1d(bucket_epoch DESC);

    CREATE INDEX IF NOT EXISTS idx_counter_stats_loc
      ON counter_stats(location_id);
  `);
}

function escapeSqlStringLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

export function exportSeedSnapshot(): { path: string; sizeBytes: number } {
  const seedDir = path.dirname(seedDbPath);
  if (!fs.existsSync(seedDir)) {
    fs.mkdirSync(seedDir, { recursive: true });
  }
  const tmpPath = `${seedDbPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    db.exec(`VACUUM INTO '${escapeSqlStringLiteral(tmpPath)}'`);
    fs.renameSync(tmpPath, seedDbPath);
    return {
      path: seedDbPath,
      sizeBytes: fs.statSync(seedDbPath).size,
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function createTemporaryBackupFile(): string {
  const tmpPath = path.join(os.tmpdir(), `hc_traffic_backup_${crypto.randomUUID()}.db`);
  db.exec(`VACUUM INTO '${escapeSqlStringLiteral(tmpPath)}'`);
  return tmpPath;
}

export interface RestoreResultSummary {
  mode: 'merge' | 'replace';
  counters: number;
  measurements: number;
  agg15m: number;
  agg1h: number;
  agg1d: number;
  users: number;
}

export function restoreDatabaseFromFile(
  uploadedFilePath: string,
  mode: 'merge' | 'replace',
  preserveAdmin?: { tokenHash: string; userId: number; username: string }
): RestoreResultSummary {
  if (!fs.existsSync(uploadedFilePath)) {
    throw new Error('Prenesena datoteka baze nije pronađena.');
  }

  const stat = fs.statSync(uploadedFilePath);
  if (stat.size < 100) {
    throw new Error('Datoteka je premala da bi bila valjana SQLite baza.');
  }

  const headerBuf = Buffer.alloc(16);
  const fd = fs.openSync(uploadedFilePath, 'r');
  try {
    fs.readSync(fd, headerBuf, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (headerBuf.toString('utf8', 0, 15) !== 'SQLite format 3') {
    throw new Error('Datoteka nije valjana SQLite 3 baza podataka (.db).');
  }

  const inspectDb = new Database(uploadedFilePath, { readonly: true });
  const srcTables = new Set<string>();
  const srcColumns = new Map<string, Set<string>>();
  let srcCounterRows: LegacyCounterRow[] = [];
  let srcSiteRows: LegacyDatexSiteRow[] = [];

  try {
    const checkRow = inspectDb.pragma('quick_check', { simple: true }) as string;
    if (checkRow !== 'ok') {
      throw new Error('Provjera integriteta SQLite baze nije prošla.');
    }

    const tableRows = inspectDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>;
    for (const row of tableRows) {
      srcTables.add(row.name);
    }

    if (!srcTables.has('counters') || !srcTables.has('measurements')) {
      throw new Error('Odabrana baza ne sadrži obvezne tablice brojača i mjerenja.');
    }

    const inspectedTables = [
      'users',
      'counters',
      'measurements',
      'agg_15m',
      'agg_1h',
      'agg_1d',
      'counter_stats',
      'datex_sites',
      'sync_logs',
    ];
    for (const tbl of inspectedTables) {
      if (!srcTables.has(tbl)) continue;
      const cols = inspectDb.prepare(`PRAGMA table_info(${tbl})`).all() as Array<{ name: string }>;
      srcColumns.set(tbl, new Set(cols.map((c) => c.name)));
    }

    srcCounterRows = inspectDb.prepare('SELECT * FROM counters').all() as LegacyCounterRow[];
    if (srcTables.has('datex_sites')) {
      srcSiteRows = inspectDb.prepare('SELECT * FROM datex_sites').all() as LegacyDatexSiteRow[];
    }
  } finally {
    inspectDb.close();
  }

  // Capture currently signed-in admin & session before replace so admin is never locked out
  const preservedAdminRow =
    mode === 'replace' && preserveAdmin
      ? (db
          .prepare(
            `SELECT username, display_name, password_hash, role, is_active, created_at
             FROM users WHERE id = ?`
          )
          .get(preserveAdmin.userId) as
          | {
              username: string;
              display_name: string;
              password_hash: string;
              role: 'admin' | 'viewer';
              is_active: number;
              created_at: string;
            }
          | undefined)
      : undefined;

  const preservedSessionRow =
    mode === 'replace' && preserveAdmin
      ? (db
          .prepare(
            `SELECT token_hash, expires_at, created_at
             FROM sessions WHERE token_hash = ?`
          )
          .get(preserveAdmin.tokenHash) as
          | { token_hash: string; expires_at: string; created_at: string }
          | undefined)
      : undefined;

  const hasCol = (tbl: string, col: string) => srcColumns.get(tbl)?.has(col) ?? false;
  const srcHasGranularSchema =
    hasCol('counters', 'direction') &&
    hasCol('counters', 'lane') &&
    hasCol('measurements', 'direction') &&
    hasCol('measurements', 'lane');

  const resolvedMappings = srcHasGranularSchema
    ? []
    : resolveLegacyCounterMappings(srcCounterRows, srcSiteRows);
  const resolvedByOldId = new Map(resolvedMappings.map((m) => [m.oldCounterId, m]));

  db.exec(`ATTACH DATABASE '${escapeSqlStringLiteral(uploadedFilePath)}' AS restore_src`);
  try {
    const runTx = db.transaction(() => {
      if (mode === 'replace') {
        db.exec(`
          DELETE FROM sessions;
          DELETE FROM measurements;
          DELETE FROM agg_15m;
          DELETE FROM agg_1h;
          DELETE FROM agg_1d;
          DELETE FROM counter_stats;
          DELETE FROM datex_sites;
          DELETE FROM sync_logs;
          DELETE FROM counters;
        `);
        if (srcTables.has('users')) {
          db.exec('DELETE FROM users;');
        }
      }

      if (srcTables.has('users')) {
        db.exec(`
          INSERT OR IGNORE INTO users (username, display_name, password_hash, role, is_active, created_at)
          SELECT username, display_name, password_hash, role, is_active, created_at
          FROM restore_src.users;
        `);
      }

      if (mode === 'replace' && preservedAdminRow && preservedSessionRow) {
        let activeUser = db
          .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
          .get(preservedAdminRow.username) as { id: number } | undefined;

        if (!activeUser) {
          const ins = db
            .prepare(
              `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
               VALUES (?, ?, ?, 'admin', 1, ?)`
            )
            .run(
              preservedAdminRow.username,
              preservedAdminRow.display_name,
              preservedAdminRow.password_hash,
              preservedAdminRow.created_at
            );
          activeUser = { id: Number(ins.lastInsertRowid) };
        }

        db.prepare(
          `INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at, created_at)
           VALUES (?, ?, ?, ?)`
        ).run(
          preservedSessionRow.token_hash,
          activeUser.id,
          preservedSessionRow.expires_at,
          preservedSessionRow.created_at
        );
      }

      if (srcHasGranularSchema) {
        const srcCounterIdSel = hasCol('counters', 'source_counter_id')
          ? 'source_counter_id'
          : 'counter_id';
        const baseCounterIdSel = hasCol('counters', 'base_counter_id')
          ? 'base_counter_id'
          : 'counter_id';
        const locIdSel = hasCol('counters', 'location_id') ? 'location_id' : 'counter_id';
        const sourceFeedSel = hasCol('counters', 'source_feed')
          ? `COALESCE(source_feed, 'hc_counters_datex')`
          : `'hc_counters_datex'`;
        const roadNameSel = hasCol('counters', 'road_name') ? 'road_name' : 'NULL';
        const siteNameSel = hasCol('counters', 'site_name') ? 'site_name' : 'NULL';
        const dirLabelSel = hasCol('counters', 'direction_label') ? 'direction_label' : 'NULL';
        const laneLabelSel = hasCol('counters', 'lane_label') ? 'lane_label' : 'NULL';
        const latestOccSel = hasCol('counters', 'latest_occupancy') ? 'latest_occupancy' : 'NULL';

        db.exec(`
          INSERT INTO counters (
            counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
            source_feed, road_name, title, site_name, description, direction_label, lane_label,
            longitude, latitude, refresh_rate_ms, last_seen_at,
            latest_flow, latest_speed, latest_headway, latest_occupancy
          )
          SELECT
            counter_id, direction, lane, ${srcCounterIdSel}, ${baseCounterIdSel}, ${locIdSel},
            ${sourceFeedSel}, ${roadNameSel}, title, ${siteNameSel}, description, ${dirLabelSel}, ${laneLabelSel},
            longitude, latitude, refresh_rate_ms, last_seen_at,
            latest_flow, latest_speed, latest_headway, ${latestOccSel}
          FROM restore_src.counters
          WHERE 1
          ON CONFLICT(counter_id, direction, lane) DO UPDATE SET
            title = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.title ELSE counters.title END,
            site_name = COALESCE(excluded.site_name, counters.site_name),
            description = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.description ELSE counters.description END,
            longitude = excluded.longitude,
            latitude = excluded.latitude,
            refresh_rate_ms = COALESCE(excluded.refresh_rate_ms, counters.refresh_rate_ms),
            last_seen_at = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.last_seen_at ELSE counters.last_seen_at END,
            latest_flow = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.latest_flow ELSE counters.latest_flow END,
            latest_speed = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.latest_speed ELSE counters.latest_speed END,
            latest_headway = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.latest_headway ELSE counters.latest_headway END,
            latest_occupancy = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN COALESCE(excluded.latest_occupancy, counters.latest_occupancy) ELSE counters.latest_occupancy END,
            source_feed = COALESCE(excluded.source_feed, counters.source_feed),
            location_id = COALESCE(excluded.location_id, counters.location_id),
            road_name = COALESCE(excluded.road_name, counters.road_name),
            direction_label = COALESCE(excluded.direction_label, counters.direction_label),
            lane_label = COALESCE(excluded.lane_label, counters.lane_label);
        `);

        const measOccSel = hasCol('measurements', 'occupancy_pct') ? 'm.occupancy_pct' : 'NULL';
        db.exec(`
          INSERT OR IGNORE INTO measurements (
            counter_id, direction, lane, recorded_at, recorded_epoch, fetched_at,
            flow_vehicles_per_hour, speed_avg_kmh, headway_avg_m, occupancy_pct
          )
          SELECT
            m.counter_id, m.direction, m.lane, m.recorded_at, m.recorded_epoch, m.fetched_at,
            m.flow_vehicles_per_hour, m.speed_avg_kmh, m.headway_avg_m, ${measOccSel}
          FROM restore_src.measurements m
          WHERE EXISTS (
            SELECT 1 FROM counters c
            WHERE c.counter_id = m.counter_id AND c.direction = m.direction AND c.lane = m.lane
          );
        `);

        for (const aggTbl of ['agg_15m', 'agg_1h', 'agg_1d'] as const) {
          if (!srcTables.has(aggTbl)) continue;
          const aggOccSel = hasCol(aggTbl, 'avg_occupancy') ? 'avg_occupancy' : 'NULL';
          const aggDirSel = hasCol(aggTbl, 'direction') ? 'direction' : `'1'`;
          const aggLaneSel = hasCol(aggTbl, 'lane') ? 'lane' : `'total'`;
          db.exec(`
            INSERT OR IGNORE INTO ${aggTbl} (
              counter_id, location_id, direction, lane, direction_code, lane_code,
              bucket_epoch, bucket_iso, avg_flow, avg_speed, avg_headway, avg_occupancy,
              estimated_volume, sample_count, updated_at
            )
            SELECT
              counter_id, location_id, ${aggDirSel}, ${aggLaneSel}, direction_code, lane_code,
              bucket_epoch, bucket_iso, avg_flow, avg_speed, avg_headway, ${aggOccSel},
              estimated_volume, sample_count, updated_at
            FROM restore_src.${aggTbl};
          `);
        }
      } else {
        // Restore legacy single-column counters schema by resolving direction & lane on the fly
        db.exec(`
          DROP TABLE IF EXISTS _restore_counter_map;
          CREATE TEMP TABLE _restore_counter_map (
            old_counter_id TEXT PRIMARY KEY,
            new_counter_id TEXT NOT NULL,
            direction TEXT NOT NULL,
            lane TEXT NOT NULL,
            location_id TEXT NOT NULL
          );
        `);
        const insMap = db.prepare(`
          INSERT OR REPLACE INTO _restore_counter_map (
            old_counter_id, new_counter_id, direction, lane, location_id
          ) VALUES (?, ?, ?, ?, ?)
        `);
        const upsertCounter = db.prepare(`
          INSERT INTO counters (
            counter_id, direction, lane, source_counter_id, base_counter_id, location_id,
            source_feed, road_name, title, site_name, description, direction_label, lane_label,
            longitude, latitude, refresh_rate_ms, last_seen_at,
            latest_flow, latest_speed, latest_headway, latest_occupancy
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(counter_id, direction, lane) DO UPDATE SET
            last_seen_at = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.last_seen_at ELSE counters.last_seen_at END,
            latest_flow = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.latest_flow ELSE counters.latest_flow END,
            latest_speed = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.latest_speed ELSE counters.latest_speed END,
            latest_headway = CASE WHEN excluded.last_seen_at > counters.last_seen_at THEN excluded.latest_headway ELSE counters.latest_headway END
        `);

        for (const r of srcCounterRows) {
          const m = resolvedByOldId.get(r.counter_id)!;
          insMap.run(m.oldCounterId, m.newCounterId, m.direction, m.lane, m.locationId);
          upsertCounter.run(
            m.newCounterId,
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
            r.refresh_rate_ms,
            r.last_seen_at,
            r.latest_flow,
            r.latest_speed,
            r.latest_headway,
            r.latest_occupancy ?? null
          );
        }

        db.exec(`
          INSERT OR IGNORE INTO measurements (
            counter_id, direction, lane, recorded_at, recorded_epoch, fetched_at,
            flow_vehicles_per_hour, speed_avg_kmh, headway_avg_m, occupancy_pct
          )
          SELECT
            map.new_counter_id, map.direction, map.lane,
            m.recorded_at, m.recorded_epoch, m.fetched_at,
            m.flow_vehicles_per_hour, m.speed_avg_kmh, m.headway_avg_m, NULL
          FROM restore_src.measurements m
          JOIN _restore_counter_map map ON map.old_counter_id = m.counter_id;
        `);

        for (const aggTbl of ['agg_15m', 'agg_1h', 'agg_1d'] as const) {
          if (!srcTables.has(aggTbl)) continue;
          db.exec(`
            INSERT OR IGNORE INTO ${aggTbl} (
              counter_id, location_id, direction, lane, direction_code, lane_code,
              bucket_epoch, bucket_iso, avg_flow, avg_speed, avg_headway, avg_occupancy,
              estimated_volume, sample_count, updated_at
            )
            SELECT
              map.new_counter_id, map.location_id, map.direction, map.lane,
              map.direction, COALESCE(a.lane_code, map.lane),
              a.bucket_epoch, a.bucket_iso, a.avg_flow, a.avg_speed, a.avg_headway, NULL,
              a.estimated_volume, a.sample_count, a.updated_at
            FROM restore_src.${aggTbl} a
            JOIN _restore_counter_map map ON map.old_counter_id = a.counter_id;
          `);
        }

        db.exec('DROP TABLE IF EXISTS _restore_counter_map;');
      }

      if (srcTables.has('counter_stats') && srcHasGranularSchema) {
        db.exec(`
          INSERT OR IGNORE INTO counter_stats (
            entity_key, entity_type, location_id, direction_code, lane_code, lane_label,
            p85_speed_kmh, valid_speed_samples, rejected_samples, updated_at
          )
          SELECT
            entity_key, entity_type, location_id, direction_code, lane_code, lane_label,
            p85_speed_kmh, valid_speed_samples, rejected_samples, updated_at
          FROM restore_src.counter_stats;
        `);
      }

      if (srcTables.has('datex_sites')) {
        const srcIdentSel = hasCol('datex_sites', 'source_identification')
          ? 'source_identification'
          : 'NULL';
        const baseIdSel = hasCol('datex_sites', 'base_counter_id')
          ? 'base_counter_id'
          : 'NULL';
        const siteIdentSel = hasCol('datex_sites', 'site_identification')
          ? 'site_identification'
          : 'NULL';
        const siteNameSel = hasCol('datex_sites', 'measurement_site_name')
          ? 'measurement_site_name'
          : 'title';
        const dirSel = hasCol('datex_sites', 'direction') ? 'direction' : 'NULL';
        db.exec(`
          INSERT OR IGNORE INTO datex_sites (
            site_id, base_counter_id, source_feed, source_identification, site_identification,
            measurement_site_name, title, road_name, direction, direction_label,
            latitude, longitude, period_sec, characteristics_json, updated_at
          )
          SELECT
            site_id, ${baseIdSel}, source_feed, ${srcIdentSel}, ${siteIdentSel},
            ${siteNameSel}, title, road_name, ${dirSel}, direction_label,
            latitude, longitude, period_sec, characteristics_json, updated_at
          FROM restore_src.datex_sites;
        `);
      }

      if (srcTables.has('sync_logs')) {
        db.exec(`
          INSERT INTO sync_logs (
            started_at, finished_at, source, status,
            counters_updated, measurements_inserted, message
          )
          SELECT
            r.started_at, r.finished_at, r.source, r.status,
            r.counters_updated, r.measurements_inserted, r.message
          FROM restore_src.sync_logs r
          WHERE NOT EXISTS (
            SELECT 1 FROM sync_logs s
            WHERE s.started_at = r.started_at AND s.source = r.source
          );
        `);
      }
    });

    runTx.immediate();
  } finally {
    try {
      db.exec('DETACH DATABASE restore_src');
    } catch {
      // ignore detach error
    }
  }

  initializeDatabase();
  db.pragma('wal_checkpoint(TRUNCATE)');

  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM counters) AS counters,
         (SELECT COUNT(*) FROM measurements) AS measurements,
         (SELECT COUNT(*) FROM agg_15m) AS agg15m,
         (SELECT COUNT(*) FROM agg_1h) AS agg1h,
         (SELECT COUNT(*) FROM agg_1d) AS agg1d,
         (SELECT COUNT(*) FROM users) AS users`
    )
    .get() as {
    counters: number;
    measurements: number;
    agg15m: number;
    agg1h: number;
    agg1d: number;
    users: number;
  };

  return {
    mode,
    ...counts,
  };
}
