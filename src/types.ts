export type UserRole = 'admin' | 'viewer';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  createdAt?: string;
}

export type IntervalKey = '15m_3h' | '1h_24h' | '1d_7d' | '1d_15d';
export type AnchorMode = 'now' | 'latest';
export type TrendDirection = 'up' | 'down' | 'stable' | 'insufficient';
export type SpeedV85ClassId = 'drop50' | 'drop35' | 'drop20' | 'drop10' | 'ok' | 'unknown';
export type V85SpeedClassId = 'gt100' | 'r80_100' | 'r60_80' | 'r40_60' | 'lt40' | 'unknown';
export type MapMetricMode = 'flow' | 'speed_drop' | 'v85';
export type DataSourceFeed = 'hac_traffic_data' | 'hc_counters_datex' | 'datex_import';
export type SourceFilter = 'all' | 'hac_traffic_data' | 'hc_counters_datex';

export interface LaneCounterSummary {
  counterId: string;
  sourceCounterId: string;
  direction: string;
  lane: string;
  laneCode: string | null;
  directionCode: string | null;
  directionLabel: string | null;
  laneRole: string | null;
  laneDisplayLabel: string;
  title: string;
  description: string;
  lastSeenAt: string;
  latestFlow: number | null;
  latestSpeed: number | null;
  latestHeadway: number | null;
  latestOccupancy: number | null;
  latestVolume: number | null;
  p85Speed: number | null;
  speedDropPct: number | null;
  speedClass: SpeedV85ClassId;
  intervalAvgFlow: number | null;
  intervalAvgSpeed: number | null;
  intervalAvgOccupancy: number | null;
  sampleCount: number;
  trendPct: number | null;
  trendDirection: TrendDirection;
}

export interface DirectionCounterSummary {
  direction: string;
  directionCode: string;
  directionLabel: string;
  latitude: number;
  longitude: number;
  laneCount: number;
  lastSeenAt: string;
  latestFlow: number | null;
  latestSpeed: number | null;
  latestHeadway: number | null;
  latestOccupancy: number | null;
  latestVolume: number | null;
  p85Speed: number | null;
  speedDropPct: number | null;
  speedClass: SpeedV85ClassId;
  intervalAvgFlow: number | null;
  intervalAvgSpeed: number | null;
  intervalAvgOccupancy: number | null;
  sampleCount: number;
  trendPct: number | null;
  trendDirection: TrendDirection;
  sparkline: Array<number | null>;
  lanes: LaneCounterSummary[];
}

export interface TrafficCounter {
  counterId: string;
  locationId: string;
  counterNumber: string | null;
  sourceFeed?: DataSourceFeed;
  roadName?: string | null;
  title: string;
  siteName?: string | null;
  description: string;
  longitude: number;
  latitude: number;
  refreshRateMs: number | null;
  lastSeenAt: string;
  latestFlow: number | null;
  latestSpeed: number | null;
  latestHeadway: number | null;
  latestOccupancy: number | null;
  latestVolume: number | null;
  p85Speed: number | null;
  speedDropPct: number | null;
  speedClass: SpeedV85ClassId;
  intervalAvgFlow: number | null;
  intervalAvgSpeed: number | null;
  intervalAvgOccupancy: number | null;
  sampleCount: number;
  trendPct: number | null;
  trendDirection: TrendDirection;
  sparkline: Array<number | null>;
  laneCount: number;
  directionCount: number;
  directions: DirectionCounterSummary[];
  lanes: LaneCounterSummary[];
}

export interface NetworkSeriesPoint {
  bucketStartIso: string;
  label: string;
  avgFlow: number | null;
  avgSpeed: number | null;
  activeCounters: number;
  sampleCount: number;
}

export interface CountersResponse {
  interval: IntervalKey;
  anchor: AnchorMode;
  windowStartIso: string;
  windowEndIso: string;
  latestDbAt: string | null;
  isStaleArchive: boolean;
  totalMatched: number;
  counters: TrafficCounter[];
  networkSeries: NetworkSeriesPoint[];
}

export interface CounterSeriesBucket {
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

export interface DirectionSeriesDetail {
  direction: string;
  directionCode: string;
  directionLabel: string;
  laneCount: number;
  laneIds: string[];
  latestFlow: number | null;
  latestSpeed: number | null;
  latestHeadway: number | null;
  latestOccupancy: number | null;
  latestVolume: number | null;
  p85Speed: number | null;
  speedDropPct: number | null;
  speedClass: SpeedV85ClassId;
  trend: {
    intervalAvgFlow: number | null;
    intervalAvgSpeed: number | null;
    intervalAvgOccupancy: number | null;
    sampleCount: number;
    trendPct: number | null;
    trendDirection: TrendDirection;
  };
  series: CounterSeriesBucket[];
}

export interface LaneSeriesDetail {
  channelKey: string;
  counterId: string;
  sourceCounterId: string;
  direction: string;
  lane: string;
  laneCode: string | null;
  directionCode: string | null;
  directionLabel: string | null;
  laneRole: string | null;
  laneDisplayLabel: string;
  title: string;
  description: string;
  lastSeenAt: string;
  latestFlow: number | null;
  latestSpeed: number | null;
  latestHeadway: number | null;
  latestOccupancy: number | null;
  latestVolume: number | null;
  p85Speed: number | null;
  speedDropPct: number | null;
  speedClass: SpeedV85ClassId;
  trend: {
    intervalAvgFlow: number | null;
    intervalAvgSpeed: number | null;
    intervalAvgOccupancy: number | null;
    sampleCount: number;
    trendPct: number | null;
    trendDirection: TrendDirection;
  };
  series: CounterSeriesBucket[];
}

export interface CounterSeriesResponse {
  counter: {
    counterId: string;
    locationId: string;
    counterNumber: string | null;
    sourceFeed?: DataSourceFeed;
    roadName?: string | null;
    title: string;
    siteName?: string | null;
    description: string;
    longitude: number;
    latitude: number;
    refreshRateMs: number | null;
    lastSeenAt: string;
    latestFlow: number | null;
    latestSpeed: number | null;
    latestHeadway: number | null;
    latestOccupancy: number | null;
    latestVolume: number | null;
    p85Speed: number | null;
    speedDropPct: number | null;
    speedClass: SpeedV85ClassId;
    laneCount: number;
    directionCount: number;
  };
  interval: IntervalKey;
  anchor: AnchorMode;
  trend: {
    intervalAvgFlow: number | null;
    intervalAvgSpeed: number | null;
    intervalAvgOccupancy: number | null;
    sampleCount: number;
    trendPct: number | null;
    trendDirection: TrendDirection;
  };
  series: CounterSeriesBucket[];
  directions: DirectionSeriesDetail[];
  lanes: LaneSeriesDetail[];
}

export type LocationsDataset = '15m' | '1h' | '1d' | 'raw' | 'latest';

export interface LocationRecordRow {
  key: string;
  counterId: string;
  sourceCounterId?: string;
  locationId: string;
  sourceFeed?: DataSourceFeed;
  roadName?: string | null;
  direction: string;
  lane: string;
  laneRole: string;
  directionCode: string | null;
  directionLabel: string | null;
  laneCode: string | null;
  laneLabel: string;
  title: string;
  description: string;
  latitude: number;
  longitude: number;
  timestampIso: string;
  volume: number | null;
  avgSpeed: number | null;
  avgFlow: number | null;
  avgHeadway: number | null;
  avgOccupancy: number | null;
  p85Speed: number | null;
  speedDropPct: number | null;
  speedClass: SpeedV85ClassId;
  sampleCount: number;
}

export interface LocationRecordsResponse {
  dataset: LocationsDataset;
  page: number;
  pageSize: number;
  totalRecords: number;
  totalPages: number;
  records: LocationRecordRow[];
}

export interface SyncLogEntry {
  id: number;
  started_at: string;
  finished_at: string;
  source: string;
  status: string;
  counters_updated: number;
  measurements_inserted: number;
  message: string;
}

export interface WorkerTelemetry {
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
}

export interface DatexFeedSourceStatus {
  id: 'hac_traffic_data' | 'hc_counters_datex';
  name: string;
  operator: 'HAC' | 'HC';
  url: string;
  siteTableUrl?: string | null;
  format: 'DATEX II XML';
  countersCount: number;
  sitesCount?: number;
  lastSync: SyncLogEntry | null;
}

export interface SyncStatusResponse {
  b2bConfigured: boolean;
  pollingIntervalMinutes: number;
  totalCounters: number;
  totalMeasurements: number;
  latestMeasurementAt: string | null;
  lastSync: SyncLogEntry | null;
  recentLogs: SyncLogEntry[];
  sources?: DatexFeedSourceStatus[];
  workerTelemetry?: WorkerTelemetry;
}

export interface CoordinateBounds {
  minLat: string;
  maxLat: string;
  minLon: string;
  maxLon: string;
}
