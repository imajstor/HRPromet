import type {
  AnchorMode,
  AuthUser,
  CoordinateBounds,
  CounterSeriesResponse,
  CountersResponse,
  DataSourceFeed,
  IntervalKey,
  LocationRecordsResponse,
  LocationsDataset,
  SourceFilter,
  SyncStatusResponse,
  TrendDirection,
  UserRole,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url, { ...options, headers });
  const text = await response.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `HTTP ${response.status}`;
    throw new ApiError(errMsg, response.status);
  }

  return data as T;
}

export function fetchAuthStatus(): Promise<{
  needsInitialSetup: boolean;
  envAdminConfigured: boolean;
}> {
  return requestJson('/api/auth/status');
}

export function setupInitialAdmin(payload: {
  username: string;
  displayName: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  return requestJson('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function loginUser(payload: {
  username: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  return requestJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function logoutUser(token: string): Promise<{ ok: boolean }> {
  return requestJson('/api/auth/logout', { method: 'POST' }, token);
}

export function fetchCounters(
  token: string,
  params: {
    interval: IntervalKey;
    anchor: AnchorMode;
    refTime?: string;
    bucketTime?: string;
    q: string;
    source?: SourceFilter;
    trend: 'all' | TrendDirection;
    bounds: CoordinateBounds;
  }
): Promise<CountersResponse> {
  const search = new URLSearchParams();
  search.set('interval', params.interval);
  search.set('anchor', params.anchor);
  if (params.refTime?.trim()) search.set('refTime', params.refTime.trim());
  if (params.bucketTime?.trim()) search.set('bucketTime', params.bucketTime.trim());
  if (params.q.trim()) search.set('q', params.q.trim());
  if (params.source && params.source !== 'all') search.set('source', params.source);
  if (params.trend !== 'all') search.set('trend', params.trend);
  if (params.bounds.minLat.trim()) search.set('minLat', params.bounds.minLat.trim());
  if (params.bounds.maxLat.trim()) search.set('maxLat', params.bounds.maxLat.trim());
  if (params.bounds.minLon.trim()) search.set('minLon', params.bounds.minLon.trim());
  if (params.bounds.maxLon.trim()) search.set('maxLon', params.bounds.maxLon.trim());

  return requestJson(`/api/counters?${search.toString()}`, {}, token);
}

export function fetchCounterSeries(
  token: string,
  counterId: string,
  interval: IntervalKey,
  anchor: AnchorMode,
  refTime?: string
): Promise<CounterSeriesResponse> {
  const search = new URLSearchParams({ interval, anchor });
  if (refTime?.trim()) search.set('refTime', refTime.trim());
  return requestJson(
    `/api/counters/${encodeURIComponent(counterId)}/series?${search.toString()}`,
    {},
    token
  );
}

export function fetchLocationRecords(
  token: string,
  params: {
    dataset: LocationsDataset;
    q?: string;
    source?: SourceFilter;
    direction?: string;
    lane?: string;
    from?: string;
    to?: string;
    bounds?: CoordinateBounds;
    sortBy?: 'time' | 'counterId' | 'volume' | 'speed' | 'flow';
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }
): Promise<LocationRecordsResponse> {
  const search = new URLSearchParams();
  search.set('dataset', params.dataset);
  if (params.q?.trim()) search.set('q', params.q.trim());
  if (params.source && params.source !== 'all') search.set('source', params.source);
  if (params.direction && params.direction !== 'all') search.set('direction', params.direction);
  if (params.lane && params.lane !== 'all') search.set('lane', params.lane);
  if (params.from?.trim()) search.set('from', params.from.trim());
  if (params.to?.trim()) search.set('to', params.to.trim());
  if (params.bounds?.minLat.trim()) search.set('minLat', params.bounds.minLat.trim());
  if (params.bounds?.maxLat.trim()) search.set('maxLat', params.bounds.maxLat.trim());
  if (params.bounds?.minLon.trim()) search.set('minLon', params.bounds.minLon.trim());
  if (params.bounds?.maxLon.trim()) search.set('maxLon', params.bounds.maxLon.trim());
  if (params.sortBy) search.set('sortBy', params.sortBy);
  if (params.sortDir) search.set('sortDir', params.sortDir);
  if (params.page) search.set('page', String(params.page));
  if (params.pageSize) search.set('pageSize', String(params.pageSize));

  return requestJson(`/api/locations/records?${search.toString()}`, {}, token);
}

export function fetchSyncStatus(token: string): Promise<SyncStatusResponse> {
  return requestJson('/api/sync/status', {}, token);
}

export function triggerManualSync(token: string): Promise<{
  status: string;
  countersUpdated: number;
  measurementsInserted: number;
  message: string;
}> {
  return requestJson('/api/sync/trigger', { method: 'POST' }, token);
}

export function triggerEtlReprocess(token: string): Promise<{
  ok: boolean;
  buckets15m: number;
  buckets1h: number;
  buckets1d: number;
}> {
  return requestJson('/api/sync/reprocess', { method: 'POST' }, token);
}

export function importDatexXmlSnapshot(
  token: string,
  xml: string,
  sourceFeed: DataSourceFeed = 'datex_import'
): Promise<{
  status: string;
  countersUpdated: number;
  measurementsInserted: number;
  message: string;
}> {
  return requestJson(
    '/api/sync/import',
    {
      method: 'POST',
      body: JSON.stringify({ xml, sourceFeed }),
    },
    token
  );
}

export function fetchUsers(token: string): Promise<{ users: AuthUser[] }> {
  return requestJson('/api/users', {}, token);
}

export function createUser(
  token: string,
  payload: { username: string; displayName: string; password: string; role: UserRole }
): Promise<{ user: AuthUser }> {
  return requestJson(
    '/api/users',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token
  );
}

export function updateUser(
  token: string,
  userId: number,
  payload: {
    displayName?: string;
    role?: UserRole;
    isActive?: boolean;
    password?: string;
  }
): Promise<{ user: AuthUser }> {
  return requestJson(
    `/api/users/${userId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    token
  );
}

export function deleteUser(token: string, userId: number): Promise<{ ok: boolean }> {
  return requestJson(`/api/users/${userId}`, { method: 'DELETE' }, token);
}

export interface ExportPreviewResponse {
  dataset: 'raw' | '15m' | '1h' | '1d';
  matchedLocations: number;
  matchedCounters: number;
  matchedMeasurements: number;
  earliestAt: string | null;
  latestAt: string | null;
  dbEarliestAt: string | null;
  dbLatestAt: string | null;
  totalDbMeasurements: number;
}

export interface ExportQueryParams {
  mode: 'raw' | '15m' | '1h' | '1d' | 'aggregated';
  bucket: '15m' | '1h' | '1d';
  from?: string;
  to?: string;
  locations?: string[];
  q?: string;
  source?: SourceFilter;
  direction?: string;
  lane?: string;
  bounds?: CoordinateBounds;
}

function buildExportSearchParams(params: ExportQueryParams): URLSearchParams {
  const search = new URLSearchParams();
  search.set('mode', params.mode);
  search.set('bucket', params.bucket);
  if (params.from?.trim()) search.set('from', params.from.trim());
  if (params.to?.trim()) search.set('to', params.to.trim());
  if (params.locations && params.locations.length > 0) {
    search.set('locations', params.locations.join(','));
  }
  if (params.q?.trim()) search.set('q', params.q.trim());
  if (params.source && params.source !== 'all') search.set('source', params.source);
  if (params.direction && params.direction !== 'all') search.set('direction', params.direction);
  if (params.lane && params.lane !== 'all') search.set('lane', params.lane);
  if (params.bounds?.minLat.trim()) search.set('minLat', params.bounds.minLat.trim());
  if (params.bounds?.maxLat.trim()) search.set('maxLat', params.bounds.maxLat.trim());
  if (params.bounds?.minLon.trim()) search.set('minLon', params.bounds.minLon.trim());
  if (params.bounds?.maxLon.trim()) search.set('maxLon', params.bounds.maxLon.trim());
  return search;
}

export function fetchExportPreview(
  token: string,
  params: ExportQueryParams
): Promise<ExportPreviewResponse> {
  const search = buildExportSearchParams(params);
  return requestJson(`/api/export/preview?${search.toString()}`, {}, token);
}

export async function downloadDatabaseCsv(
  token: string,
  params: ExportQueryParams
): Promise<{ blob: Blob; filename: string }> {
  const search = buildExportSearchParams(params);
  const response = await fetch(`/api/export/csv?${search.toString()}`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let errMsg = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { error?: string };
      if (json.error) errMsg = json.error;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(errMsg, response.status);
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename =
    match?.[1] || `hc_promet_izvoz_${new Date().toISOString().slice(0, 10)}.csv`;
  const blob = await response.blob();
  return { blob, filename };
}

export async function downloadSqliteBackup(
  token: string
): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch('/api/admin/database/backup', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let errMsg = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { error?: string };
      if (json.error) errMsg = json.error;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(errMsg, response.status);
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename =
    match?.[1] || `hc_promet_baza_${new Date().toISOString().slice(0, 10)}.db`;
  const blob = await response.blob();
  return { blob, filename };
}

export async function restoreSqliteBackup(
  token: string,
  file: File,
  mode: 'merge' | 'replace'
): Promise<{
  ok: boolean;
  mode: 'merge' | 'replace';
  counters: number;
  measurements: number;
  agg15m: number;
  agg1h: number;
  agg1d: number;
  users: number;
  message: string;
}> {
  const response = await fetch(`/api/admin/database/restore?mode=${mode}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  });

  const text = await response.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `HTTP ${response.status}`;
    throw new ApiError(errMsg, response.status);
  }

  return data as {
    ok: boolean;
    mode: 'merge' | 'replace';
    counters: number;
    measurements: number;
    agg15m: number;
    agg1h: number;
    agg1d: number;
    users: number;
    message: string;
  };
}

export function createDatabasePublishSnapshot(token: string): Promise<{
  ok: boolean;
  sizeBytes: number;
  message: string;
}> {
  return requestJson('/api/admin/database/snapshot', { method: 'POST' }, token);
}

