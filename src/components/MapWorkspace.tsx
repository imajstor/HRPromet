import { Compass, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useState } from 'react';
import type {
  AnchorMode,
  CoordinateBounds,
  CounterSeriesResponse,
  IntervalKey,
  MapMetricMode,
  NetworkSeriesPoint,
  SourceFilter,
  TrafficCounter,
} from '../types';
import {
  FLOW_CLASSES,
  SPEED_V85_CLASSES,
  V85_SPEED_CLASSES,
  type FlowClassFilter,
  type SpeedV85Filter,
  type V85SpeedFilter,
} from '../utils/flowIntensity';
import { CounterDetailPanel } from './CounterDetailPanel';
import { TrafficMap } from './TrafficMap';

interface MapWorkspaceProps {
  interval: IntervalKey;
  onIntervalChange: (interval: IntervalKey) => void;
  refTimeLocal: string;
  onRefTimeLocalChange: (val: string) => void;
  onClearRefTime: () => void;
  selectedBucketIso: string | null;
  onSelectBucket: (bucketStartIso: string) => void;
  onClearSelectedBucket: () => void;
  metricMode: MapMetricMode;
  onMetricModeChange: (mode: MapMetricMode) => void;
  anchor: AnchorMode;
  onAnchorChange: (anchor: AnchorMode) => void;
  isStaleArchive: boolean;
  latestDbAt: string | null;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  sourceFilter: SourceFilter;
  onSourceFilterChange: (sf: SourceFilter) => void;
  flowClassFilter: FlowClassFilter;
  onFlowClassFilterChange: (fc: FlowClassFilter) => void;
  speedFilter: SpeedV85Filter;
  onSpeedFilterChange: (sf: SpeedV85Filter) => void;
  v85Filter: V85SpeedFilter;
  onV85FilterChange: (vf: V85SpeedFilter) => void;
  bounds: CoordinateBounds;
  onBoundsChange: (bounds: CoordinateBounds) => void;
  followMapViewport: boolean;
  onFollowMapViewportChange: (val: boolean) => void;
  counters: TrafficCounter[];
  networkSeries: NetworkSeriesPoint[];
  selectedCounterId: string | null;
  selectedDirection?: string | null;
  onSelectDirection?: (directionCode: string | null) => void;
  onSelectCounter: (id: string | null, preferredDirection?: string) => void;
  selectedDetail: CounterSeriesResponse | null;
  detailLoading: boolean;
  loading: boolean;
  b2bConfigured: boolean;
  onRefresh: () => void;
  onOpenAdmin: () => void;
}

const REGION_PRESETS: Array<{ label: string; bounds: CoordinateBounds }> = [
  {
    label: 'Cijela Hrvatska',
    bounds: { minLat: '', maxLat: '', minLon: '', maxLon: '' },
  },
  {
    label: 'Središnja HR i Zagreb',
    bounds: { minLat: '45.35', maxLat: '46.55', minLon: '15.20', maxLon: '16.90' },
  },
  {
    label: 'Slavonija i Baranja',
    bounds: { minLat: '44.85', maxLat: '46.00', minLon: '16.90', maxLon: '19.45' },
  },
  {
    label: 'Istra i Kvarner',
    bounds: { minLat: '44.45', maxLat: '45.55', minLon: '13.45', maxLon: '15.20' },
  },
  {
    label: 'Dalmacija',
    bounds: { minLat: '42.35', maxLat: '44.50', minLon: '14.80', maxLon: '18.60' },
  },
];

const MAP_INTERVALS: IntervalKey[] = ['15m_3h', '1h_24h', '1d_7d'];

export function MapWorkspace({
  interval,
  onIntervalChange,
  refTimeLocal,
  onRefTimeLocalChange,
  onClearRefTime,
  selectedBucketIso,
  onSelectBucket,
  onClearSelectedBucket,
  metricMode,
  onMetricModeChange,
  anchor,
  onAnchorChange,
  isStaleArchive,
  latestDbAt,
  searchQuery,
  onSearchQueryChange,
  sourceFilter,
  onSourceFilterChange,
  flowClassFilter,
  onFlowClassFilterChange,
  speedFilter,
  onSpeedFilterChange,
  v85Filter,
  onV85FilterChange,
  bounds,
  onBoundsChange,
  followMapViewport,
  onFollowMapViewportChange,
  counters,
  networkSeries,
  selectedCounterId,
  selectedDirection = null,
  onSelectDirection,
  onSelectCounter,
  selectedDetail,
  detailLoading,
  loading,
  b2bConfigured,
  onRefresh,
  onOpenAdmin,
}: MapWorkspaceProps) {
  const [showCoordPopover, setShowCoordPopover] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ counterId: string; ts: number } | null>(null);

  const hasRefTime = Boolean(refTimeLocal);
  const hasCoordinateFilter =
    Boolean(bounds.minLat || bounds.maxLat || bounds.minLon || bounds.maxLon) ||
    followMapViewport;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Workspace Filter Toolbar */}
      <div className="px-5 py-2.5 bg-[#0F172A] border-b border-slate-400/15 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Metric Mode Switcher: Intenzitet prometa | Smanjenje brzine (V85) | Brzina */}
          <div
            role="group"
            aria-label="Odabir prikaza na karti"
            className="inline-flex items-center p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
          >
            <button
              type="button"
              onClick={() => onMetricModeChange('flow')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                metricMode === 'flow'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Intenzitet prometa
            </button>
            <button
              type="button"
              onClick={() => onMetricModeChange('speed_drop')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                metricMode === 'speed_drop'
                  ? 'bg-sky-400 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Smanjenje brzine (V85)
            </button>
            <button
              type="button"
              onClick={() => onMetricModeChange('v85')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                metricMode === 'v85'
                  ? 'bg-emerald-400 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Brzina
            </button>
          </div>

          {/* Source Filter Switcher: Svi | HAC | HC */}
          <div
            role="group"
            aria-label="Odabir izvora podataka"
            className="inline-flex items-center p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
          >
            {(
              [
                { id: 'all', label: 'Svi izvori' },
                { id: 'hac_traffic_data', label: 'HAC' },
                { id: 'hc_counters_datex', label: 'HC' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSourceFilterChange(opt.id)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceFilter === opt.id
                    ? 'bg-[#1E293B] text-amber-300 font-semibold ring-1 ring-amber-500/40'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Location Search, Class Filter, Coordinates */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="Šifra ili opis..."
              aria-label="Pretraži brojače po šifri ili opisu"
              className="pl-8 pr-7 py-1.5 w-44 text-xs bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange('')}
                aria-label="Očisti pretragu"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Class Filter (Flow, Speed Drop vs V85, or Absolute V85) */}
          {metricMode === 'flow' ? (
            <div
              role="group"
              aria-label="Filtriraj po klasi intenziteta protoka"
              className="inline-flex items-center gap-0.5 p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
            >
              <button
                type="button"
                onClick={() => onFlowClassFilterChange('all')}
                className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  flowClassFilter === 'all'
                    ? 'bg-[#1E293B] text-slate-100 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Svi
              </button>
              {FLOW_CLASSES.map((cls) => {
                const active = flowClassFilter === cls.id;
                return (
                  <button
                    key={cls.id}
                    type="button"
                    onClick={() => onFlowClassFilterChange(active ? 'all' : cls.id)}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs font-mono-tabular font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#1E293B] text-slate-100 ring-1 ring-slate-400/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className="rounded-full inline-block shrink-0"
                      style={{
                        width: '7px',
                        height: '7px',
                        backgroundColor: cls.fillColor,
                        border: cls.id === 'gt2000' ? '1px solid #F87171' : undefined,
                      }}
                    />
                    <span>{cls.label}</span>
                  </button>
                );
              })}
            </div>
          ) : metricMode === 'speed_drop' ? (
            <div
              role="group"
              aria-label="Filtriraj po klasi smanjenja brzine u odnosu na V85"
              className="inline-flex items-center gap-0.5 p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
            >
              <button
                type="button"
                onClick={() => onSpeedFilterChange('all')}
                className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  speedFilter === 'all'
                    ? 'bg-[#1E293B] text-slate-100 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Svi
              </button>
              {SPEED_V85_CLASSES.map((cls) => {
                const active = speedFilter === cls.id;
                return (
                  <button
                    key={cls.id}
                    type="button"
                    title={cls.rangeText}
                    onClick={() => onSpeedFilterChange(active ? 'all' : cls.id)}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs font-mono-tabular font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#1E293B] text-slate-100 ring-1 ring-slate-400/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className="rounded-full inline-block shrink-0"
                      style={{
                        width: '7px',
                        height: '7px',
                        backgroundColor: cls.fillColor,
                        border: cls.id === 'drop50' ? '1px solid #FCA5A5' : undefined,
                      }}
                    />
                    <span>{cls.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              role="group"
              aria-label="Filtriraj po klasi prosječne brzine"
              className="inline-flex items-center gap-0.5 p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
            >
              <button
                type="button"
                onClick={() => onV85FilterChange('all')}
                className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  v85Filter === 'all'
                    ? 'bg-[#1E293B] text-slate-100 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Svi
              </button>
              {V85_SPEED_CLASSES.map((cls) => {
                const active = v85Filter === cls.id;
                return (
                  <button
                    key={cls.id}
                    type="button"
                    title={cls.rangeText}
                    onClick={() => onV85FilterChange(active ? 'all' : cls.id)}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs font-mono-tabular font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#1E293B] text-slate-100 ring-1 ring-slate-400/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className="rounded-full inline-block shrink-0"
                      style={{
                        width: '7px',
                        height: '7px',
                        backgroundColor: cls.fillColor,
                        border: cls.id === 'lt40' ? '1px solid #FCA5A5' : undefined,
                      }}
                    />
                    <span>{cls.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Coordinate & Map Viewport Filter */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowCoordPopover((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                hasCoordinateFilter
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-[#0B111B] border-slate-400/20 text-slate-300 hover:text-white'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>Regija</span>
            </button>

            {showCoordPopover && (
              <div className="absolute right-0 mt-2 w-80 z-[600] bg-[#131C2B] border border-slate-400/20 rounded-xl p-4 shadow-xl">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-semibold text-slate-100">
                    Filtriranje po koordinatama (WGS84)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCoordPopover(false)}
                    className="text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-300 mb-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={followMapViewport}
                    onChange={(e) => onFollowMapViewportChange(e.target.checked)}
                    className="rounded border-slate-600 bg-[#0B111B] text-amber-500 focus:ring-amber-500"
                  />
                  <span>Prati vidljivi okvir karte</span>
                </label>

                <div className="grid grid-cols-2 gap-2 mb-3">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Lat min (°N)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={followMapViewport}
                      value={bounds.minLat}
                      onChange={(e) =>
                        onBoundsChange({ ...bounds, minLat: e.target.value })
                      }
                      placeholder="42.30"
                      className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded text-slate-100 disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Lat max (°N)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={followMapViewport}
                      value={bounds.maxLat}
                      onChange={(e) =>
                        onBoundsChange({ ...bounds, maxLat: e.target.value })
                      }
                      placeholder="46.60"
                      className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded text-slate-100 disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Lon min (°E)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={followMapViewport}
                      value={bounds.minLon}
                      onChange={(e) =>
                        onBoundsChange({ ...bounds, minLon: e.target.value })
                      }
                      placeholder="13.40"
                      className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded text-slate-100 disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Lon max (°E)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={followMapViewport}
                      value={bounds.maxLon}
                      onChange={(e) =>
                        onBoundsChange({ ...bounds, maxLon: e.target.value })
                      }
                      placeholder="19.50"
                      className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded text-slate-100 disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="text-[11px] text-slate-400 mb-1.5">Brzi odabir regije:</div>
                <div className="flex flex-wrap gap-1.5">
                  {REGION_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        onFollowMapViewportChange(false);
                        onBoundsChange(preset.bounds);
                      }}
                      className="px-2 py-1 text-[11px] bg-[#0B111B] hover:bg-slate-800 border border-slate-400/15 rounded text-slate-300 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Osvježi podatke iz baze"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-300 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Osvježi</span>
          </button>
        </div>
      </div>

      {/* Archival timestamp anchor notice if imported DATEX II data is historical and no refTime is set */}
      {!hasRefTime && isStaleArchive && latestDbAt && (
        <div className="px-6 py-2 bg-[#131C2B] border-b border-amber-500/25 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2 text-slate-300">
            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>
              Zadnje pohranjeno mjerenje u bazi je od{' '}
              <strong className="font-mono-tabular text-slate-100">
                {new Date(latestDbAt).toLocaleString('hr-HR')}
              </strong>
              .
            </span>
          </div>
          <div className="inline-flex items-center gap-1 p-0.5 bg-[#0B111B] border border-slate-400/15 rounded-md">
            <button
              type="button"
              onClick={() => onAnchorChange('now')}
              className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                anchor === 'now'
                  ? 'bg-[#1E293B] text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Trenutno vrijeme
            </button>
            <button
              type="button"
              onClick={() => onAnchorChange('latest')}
              className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                anchor === 'latest'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sidri na zadnje mjerenje
            </button>
          </div>
        </div>
      )}

      {/* Split Map + Right Detail Panel */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
        <div className="lg:col-span-8 min-h-[420px] lg:min-h-0 relative">
          <TrafficMap
            counters={counters}
            metricMode={metricMode}
            selectedCounterId={selectedCounterId}
            selectedDirection={selectedDirection}
            onSelectCounter={(id, preferredDirection) => onSelectCounter(id, preferredDirection)}
            onBoundsChange={(mapBounds) => {
              if (followMapViewport) {
                onBoundsChange({
                  minLat: String(mapBounds.minLat),
                  maxLat: String(mapBounds.maxLat),
                  minLon: String(mapBounds.minLon),
                  maxLon: String(mapBounds.maxLon),
                });
              }
            }}
            focusRequest={focusRequest}
            b2bConfigured={b2bConfigured}
            onOpenAdmin={onOpenAdmin}
            isHistorical={hasRefTime}
            isBucketSelected={Boolean(selectedBucketIso)}
          />
        </div>
        <div className="lg:col-span-4 min-h-[380px] lg:min-h-0">
          <CounterDetailPanel
            interval={interval}
            onIntervalChange={onIntervalChange}
            availableIntervals={MAP_INTERVALS}
            refTimeLocal={refTimeLocal}
            onRefTimeLocalChange={onRefTimeLocalChange}
            onClearRefTime={onClearRefTime}
            latestDbAt={latestDbAt}
            selectedBucketIso={selectedBucketIso}
            onSelectBucket={onSelectBucket}
            onClearSelectedBucket={onClearSelectedBucket}
            metricMode={metricMode}
            counters={counters}
            networkSeries={networkSeries}
            selectedCounterId={selectedCounterId}
            selectedDirection={selectedDirection}
            onSelectDirection={onSelectDirection}
            selectedDetail={selectedDetail}
            detailLoading={detailLoading}
            onSelectCounter={(id, preferredDirection) => onSelectCounter(id, preferredDirection)}
            onClearSelection={() => {
              onSelectDirection?.(null);
              onSelectCounter(null);
            }}
            onFocusOnMap={(id) => setFocusRequest({ counterId: id, ts: Date.now() })}
          />
        </div>
      </div>
    </div>
  );
}


