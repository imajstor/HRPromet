import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  fetchAuthStatus,
  fetchCounterSeries,
  fetchCounters,
  fetchSyncStatus,
  logoutUser,
} from './api';
import { AdminSystemView } from './components/AdminSystemView';
import { AuthGate } from './components/AuthGate';
import { LocationsTable } from './components/LocationsTable';
import { MapWorkspace } from './components/MapWorkspace';
import { TopBar, type WorkspaceTab } from './components/TopBar';
import { UsersManagementView } from './components/UsersManagementView';
import type {
  AnchorMode,
  AuthUser,
  CoordinateBounds,
  CounterSeriesResponse,
  CountersResponse,
  IntervalKey,
  MapMetricMode,
  SourceFilter,
} from './types';
import {
  classifyAverageSpeed,
  classifyFlow,
  classifySpeedVsV85,
  type FlowClassFilter,
  type SpeedV85Filter,
  type V85SpeedFilter,
} from './utils/flowIntensity';

export default function App() {
  // In-memory session token (never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [needsInitialSetup, setNeedsInitialSetup] = useState(false);
  const [bootLoading, setBootLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('map');
  const [interval, setIntervalKey] = useState<IntervalKey>('15m_3h');
  const [refTimeLocal, setRefTimeLocal] = useState<string>('');
  const [selectedBucketIso, setSelectedBucketIso] = useState<string | null>(null);
  const [metricMode, setMetricMode] = useState<MapMetricMode>('flow');
  const [anchor, setAnchor] = useState<AnchorMode>('now');
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [flowClassFilter, setFlowClassFilter] = useState<FlowClassFilter>('all');
  const [speedFilter, setSpeedFilter] = useState<SpeedV85Filter>('all');
  const [v85Filter, setV85Filter] = useState<V85SpeedFilter>('all');
  const [bounds, setBounds] = useState<CoordinateBounds>({
    minLat: '',
    maxLat: '',
    minLon: '',
    maxLon: '',
  });
  const [followMapViewport, setFollowMapViewport] = useState(false);

  const [countersData, setCountersData] = useState<CountersResponse | null>(null);
  const [b2bConfigured, setB2bConfigured] = useState(false);
  const [loadingCounters, setLoadingCounters] = useState(false);

  const [selectedCounterId, setSelectedCounterId] = useState<string | null>(null);
  const [selectedDirection, setSelectedDirection] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<CounterSeriesResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const refTimeIso = useMemo(() => {
    if (!refTimeLocal) return undefined;
    const ms = Date.parse(refTimeLocal);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }, [refTimeLocal]);

  const effectiveAnchor: AnchorMode = refTimeIso ? 'latest' : anchor;

  const refreshAuthStatus = useCallback(async () => {
    setBootLoading(true);
    try {
      const status = await fetchAuthStatus();
      setNeedsInitialSetup(status.needsInitialSetup);
    } catch {
      setNeedsInitialSetup(false);
    } finally {
      setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const handleUnauthorized = useCallback(() => {
    setToken(null);
    setUser(null);
    setActiveTab('map');
    setCountersData(null);
    setSelectedCounterId(null);
    setSelectedDirection(null);
    setSelectedDetail(null);
    setSelectedBucketIso(null);
  }, []);

  const loadCounters = useCallback(async () => {
    if (!token) return;
    setLoadingCounters(true);
    try {
      const [cRes, sRes] = await Promise.all([
        fetchCounters(token, {
          interval,
          anchor: effectiveAnchor,
          refTime: refTimeIso,
          bucketTime: selectedBucketIso ?? undefined,
          q: searchQuery,
          source: sourceFilter,
          trend: 'all',
          bounds,
        }),
        fetchSyncStatus(token),
      ]);
      setCountersData(cRes);
      setB2bConfigured(sRes.b2bConfigured);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      }
    } finally {
      setLoadingCounters(false);
    }
  }, [
    token,
    interval,
    effectiveAnchor,
    refTimeIso,
    selectedBucketIso,
    searchQuery,
    sourceFilter,
    bounds,
    handleUnauthorized,
  ]);

  const filteredCounters = useMemo(() => {
    const all = countersData?.counters ?? [];
    const hasBucket = Boolean(selectedBucketIso);
    if (metricMode === 'speed_drop') {
      if (speedFilter === 'all') return all;
      return all.filter(
        (c) =>
          classifySpeedVsV85(
            hasBucket ? c.latestSpeed : (c.latestSpeed ?? c.intervalAvgSpeed),
            c.p85Speed
          ).spec.id === speedFilter
      );
    }
    if (metricMode === 'v85') {
      if (v85Filter === 'all') return all;
      return all.filter(
        (c) =>
          classifyAverageSpeed(
            hasBucket ? c.latestSpeed : (c.intervalAvgSpeed ?? c.latestSpeed)
          ).id === v85Filter
      );
    }
    if (flowClassFilter === 'all') return all;
    return all.filter(
      (c) =>
        classifyFlow(hasBucket ? c.latestFlow : (c.latestFlow ?? c.intervalAvgFlow)).id ===
        flowClassFilter
    );
  }, [
    countersData,
    metricMode,
    flowClassFilter,
    speedFilter,
    v85Filter,
    selectedBucketIso,
  ]);

  useEffect(() => {
    if (!token) return;
    const timer = window.setTimeout(() => {
      void loadCounters();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [token, loadCounters]);

  const loadCounterDetail = useCallback(async () => {
    if (!token || !selectedCounterId) {
      setSelectedDetail(null);
      return;
    }
    setDetailLoading(true);
    try {
      const detail = await fetchCounterSeries(
        token,
        selectedCounterId,
        interval,
        effectiveAnchor,
        refTimeIso
      );
      setSelectedDetail(detail);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      }
    } finally {
      setDetailLoading(false);
    }
  }, [token, selectedCounterId, interval, effectiveAnchor, refTimeIso, handleUnauthorized]);

  useEffect(() => {
    void loadCounterDetail();
  }, [loadCounterDetail]);

  // Background UI refresh every 60s when signed in
  useEffect(() => {
    if (!token) return;
    const id = window.setInterval(() => {
      void loadCounters();
      if (selectedCounterId) {
        void loadCounterDetail();
      }
    }, 60000);
    return () => window.clearInterval(id);
  }, [token, loadCounters, selectedCounterId, loadCounterDetail]);

  async function handleLogout() {
    if (token) {
      try {
        await logoutUser(token);
      } catch {
        // Ignore network errors on logout
      }
    }
    handleUnauthorized();
    void refreshAuthStatus();
  }

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#0B111B] text-slate-300 flex items-center justify-center text-sm">
        Pokretanje sustava HC Promet...
      </div>
    );
  }

  if (!token || !user) {
    return (
      <AuthGate
        needsInitialSetup={needsInitialSetup}
        onAuthenticated={(newToken, authUser) => {
          setToken(newToken);
          setUser(authUser);
          setNeedsInitialSetup(false);
        }}
      />
    );
  }

  return (
    <div className="h-screen flex flex-col bg-[#0B111B] text-slate-100 overflow-hidden">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        user={user}
        onLogout={() => {
          void handleLogout();
        }}
      />

      {activeTab === 'map' && (
        <MapWorkspace
          interval={interval}
          onIntervalChange={(next) => {
            setIntervalKey(next);
            setSelectedBucketIso(null);
          }}
          refTimeLocal={refTimeLocal}
          onRefTimeLocalChange={(val) => {
            setRefTimeLocal(val);
            setSelectedBucketIso(null);
          }}
          onClearRefTime={() => {
            setRefTimeLocal('');
            setSelectedBucketIso(null);
          }}
          selectedBucketIso={selectedBucketIso}
          onSelectBucket={(iso) => {
            setSelectedBucketIso((prev) => (prev === iso ? null : iso));
          }}
          onClearSelectedBucket={() => setSelectedBucketIso(null)}
          metricMode={metricMode}
          onMetricModeChange={setMetricMode}
          anchor={anchor}
          onAnchorChange={(next) => {
            setAnchor(next);
            setSelectedBucketIso(null);
          }}
          isStaleArchive={countersData?.isStaleArchive ?? false}
          latestDbAt={countersData?.latestDbAt ?? null}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          sourceFilter={sourceFilter}
          onSourceFilterChange={setSourceFilter}
          flowClassFilter={flowClassFilter}
          onFlowClassFilterChange={setFlowClassFilter}
          speedFilter={speedFilter}
          onSpeedFilterChange={setSpeedFilter}
          v85Filter={v85Filter}
          onV85FilterChange={setV85Filter}
          bounds={bounds}
          onBoundsChange={setBounds}
          followMapViewport={followMapViewport}
          onFollowMapViewportChange={(val) => {
            setFollowMapViewport(val);
            if (!val) {
              setBounds({ minLat: '', maxLat: '', minLon: '', maxLon: '' });
            }
          }}
          counters={filteredCounters}
          networkSeries={countersData?.networkSeries ?? []}
          selectedCounterId={selectedCounterId}
          selectedDirection={selectedDirection}
          onSelectDirection={setSelectedDirection}
          onSelectCounter={(id, preferredDirection) => {
            setSelectedCounterId(id);
            setSelectedDirection(id ? (preferredDirection ?? null) : null);
          }}
          selectedDetail={selectedDetail}
          detailLoading={detailLoading}
          loading={loadingCounters}
          b2bConfigured={b2bConfigured}
          onRefresh={() => {
            void loadCounters();
            void loadCounterDetail();
          }}
          onOpenAdmin={() => setActiveTab('admin')}
        />
      )}

      {activeTab === 'locations' && (
        <LocationsTable
          token={token}
          counters={filteredCounters}
          interval={interval}
          onIntervalChange={setIntervalKey}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          sourceFilter={sourceFilter}
          onSourceFilterChange={setSourceFilter}
          bounds={bounds}
          onBoundsChange={setBounds}
          onInspectOnMap={(counterId, preferredDirection) => {
            setSelectedCounterId(counterId);
            setSelectedDirection(preferredDirection ?? null);
            setActiveTab('map');
          }}
        />
      )}

      {activeTab === 'admin' && (
        <AdminSystemView
          token={token}
          currentUser={user}
          counters={countersData?.counters ?? []}
          onDataChanged={() => {
            void loadCounters();
            void loadCounterDetail();
          }}
        />
      )}

      {activeTab === 'users' && user.role === 'admin' && (
        <UsersManagementView token={token} currentUser={user} />
      )}
    </div>
  );
}

