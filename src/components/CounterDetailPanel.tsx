import { ArrowLeft, CalendarClock, MapPin, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  CounterSeriesBucket,
  CounterSeriesResponse,
  IntervalKey,
  MapMetricMode,
  NetworkSeriesPoint,
  TrafficCounter,
} from '../types';
import { classifyAverageSpeed, classifyFlow, classifySpeedVsV85 } from '../utils/flowIntensity';
import { TrafficChart, type ComparisonSeriesInput } from './TrafficChart';

interface CounterDetailPanelProps {
  interval: IntervalKey;
  onIntervalChange: (interval: IntervalKey) => void;
  availableIntervals?: IntervalKey[];
  refTimeLocal: string;
  onRefTimeLocalChange: (val: string) => void;
  onClearRefTime: () => void;
  latestDbAt: string | null;
  selectedBucketIso: string | null;
  onSelectBucket: (bucketStartIso: string) => void;
  onClearSelectedBucket: () => void;
  metricMode: MapMetricMode;
  counters: TrafficCounter[];
  networkSeries: NetworkSeriesPoint[];
  selectedCounterId: string | null;
  selectedDirection?: string | null;
  onSelectDirection?: (directionCode: string | null) => void;
  selectedDetail: CounterSeriesResponse | null;
  detailLoading: boolean;
  onSelectCounter: (counterId: string, preferredDirection?: string) => void;
  onClearSelection: () => void;
  onFocusOnMap: (counterId: string) => void;
}

const INTERVAL_TITLES: Record<IntervalKey, string> = {
  '15m_3h': '15-minutni promet (zadnja 3 sata)',
  '1h_24h': 'Satni promet (zadnjih 24 sata)',
  '1d_7d': 'Dnevni promet (zadnjih 7 dana)',
  '1d_15d': 'Dnevni promet (zadnjih 15 dana)',
};

const INTERVAL_LABELS: Record<IntervalKey, string> = {
  '15m_3h': '15-minutni',
  '1h_24h': '1-satni',
  '1d_7d': '24-satni',
  '1d_15d': 'Dnevni',
};

const DEFAULT_INTERVALS: IntervalKey[] = ['15m_3h', '1h_24h', '1d_7d'];

const SERIES_PALETTE = [
  { barColor: '#F59E0B', lineColor: '#FBBF24' },
  { barColor: '#0EA5E9', lineColor: '#38BDF8' },
  { barColor: '#10B981', lineColor: '#34D399' },
  { barColor: '#8B5CF6', lineColor: '#A78BFA' },
];

type DirectionSelection = 'compare_directions' | `dir:${string}`;
type LaneSelection = 'all' | 'compare_lanes' | `lane:${string}`;

function formatTableTime(bucketStartIso: string, interval: IntervalKey): string {
  const d = new Date(bucketStartIso);
  if (interval === '1d_15d' || interval === '1d_7d') {
    return d.toLocaleDateString('hr-HR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  return d.toLocaleString('hr-HR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function stepLocalDateTime(
  currentLocal: string,
  deltaMinutes: number,
  fallbackIso: string | null
): string {
  const baseMs = currentLocal
    ? Date.parse(currentLocal)
    : fallbackIso
      ? Date.parse(fallbackIso)
      : Date.now();
  const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const next = new Date(safeMs + deltaMinutes * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}T${pad(
    next.getHours()
  )}:${pad(next.getMinutes())}`;
}

function IntervalAndSliceControls({
  interval,
  onIntervalChange,
  availableIntervals,
  refTimeLocal,
  onRefTimeLocalChange,
  onClearRefTime,
  latestDbAt,
  selectedBucketIso,
  onClearSelectedBucket,
}: {
  interval: IntervalKey;
  onIntervalChange: (interval: IntervalKey) => void;
  availableIntervals: IntervalKey[];
  refTimeLocal: string;
  onRefTimeLocalChange: (val: string) => void;
  onClearRefTime: () => void;
  latestDbAt: string | null;
  selectedBucketIso: string | null;
  onClearSelectedBucket: () => void;
}) {
  const hasRefTime = Boolean(refTimeLocal);
  const isLiveMode = !hasRefTime && !selectedBucketIso;

  return (
    <div className="mt-4 pt-4 border-t border-slate-400/15 space-y-2.5">
      {selectedBucketIso && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 bg-amber-500/10 border border-amber-500/35 rounded-lg text-xs">
          <div className="min-w-0 truncate">
            <span className="text-slate-300">Na karti: </span>
            <strong className="font-mono-tabular text-amber-300">
              {formatTableTime(selectedBucketIso, interval)}
            </strong>
          </div>
          <button
            type="button"
            onClick={onClearSelectedBucket}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-amber-200 hover:text-white bg-[#0B111B] border border-amber-500/30 rounded transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-3 h-3" />
            <span>Poništi</span>
          </button>
        </div>
      )}

      {/* Interval selector */}
      <div
        role="group"
        aria-label="Odabir vremenskog intervala"
        className="grid grid-cols-3 gap-1 p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
      >
        {availableIntervals.map((optId) => {
          const active = interval === optId;
          return (
            <button
              key={optId}
              type="button"
              onClick={() => onIntervalChange(optId)}
              className={`px-2 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap truncate cursor-pointer ${
                active
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {INTERVAL_LABELS[optId]}
            </button>
          );
        })}
      </div>

      {/* Vremenski presjek controls */}
      <div className="p-2.5 bg-[#0B111B] border border-slate-400/15 rounded-lg space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-300 whitespace-nowrap">
            <CalendarClock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Vremenski presjek</span>
          </span>
          <button
            type="button"
            onClick={onClearRefTime}
            title="Prikaz najnovijih podataka uz automatsko osvježavanje"
            className={`px-2.5 py-1 text-[11px] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isLiveMode
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'bg-[#131C2B] text-amber-300 hover:text-amber-200 border border-amber-500/30 font-medium'
            }`}
          >
            Najnovije
          </button>
        </div>

        <input
          type="datetime-local"
          value={refTimeLocal}
          onChange={(e) => onRefTimeLocalChange(e.target.value)}
          aria-label="Opcionalni vremenski presjek"
          className={`w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#131C2B] border rounded-md text-slate-100 focus:outline-none focus:border-amber-500 ${
            hasRefTime ? 'border-amber-500/60' : 'border-slate-400/20'
          }`}
        />

        <div className="grid grid-cols-6 gap-1">
          {[
            { label: '-24 h', mins: -24 * 60 },
            { label: '-1 h', mins: -60 },
            { label: '-15 m', mins: -15 },
            { label: '+15 m', mins: 15 },
            { label: '+1 h', mins: 60 },
            { label: '+24 h', mins: 24 * 60 },
          ].map((step) => (
            <button
              key={step.label}
              type="button"
              onClick={() =>
                onRefTimeLocalChange(stepLocalDateTime(refTimeLocal, step.mins, latestDbAt))
              }
              className="py-1 text-[11px] font-mono-tabular text-slate-300 hover:text-white bg-[#131C2B] hover:bg-slate-800 border border-slate-400/15 rounded transition-colors whitespace-nowrap cursor-pointer text-center"
            >
              {step.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function CompactListBadge({
  counter,
  metricMode,
  isBucketSelected,
}: {
  counter: TrafficCounter;
  metricMode: MapMetricMode;
  isBucketSelected: boolean;
}) {
  const hasPointData = counter.latestFlow !== null || counter.latestSpeed !== null;
  if (isBucketSelected && !hasPointData) {
    return <span className="font-mono-tabular font-medium text-slate-400">Nema zapisa</span>;
  }

  if (metricMode === 'speed_drop') {
    const speedVal = isBucketSelected
      ? counter.latestSpeed
      : (counter.latestSpeed ?? counter.intervalAvgSpeed);
    const { spec, dropPct } = classifySpeedVsV85(speedVal, counter.p85Speed);
    return (
      <span className="font-mono-tabular font-medium" style={{ color: spec.textColor }}>
        {dropPct !== null
          ? dropPct > 0
            ? `-${dropPct.toFixed(0)}% V85`
            : 'V85 OK'
          : 'Nema V85'}
      </span>
    );
  }
  if (metricMode === 'v85') {
    const avgSpeed = isBucketSelected
      ? counter.latestSpeed
      : (counter.intervalAvgSpeed ?? counter.latestSpeed);
    const spec = classifyAverageSpeed(avgSpeed);
    return (
      <span className="font-mono-tabular font-medium" style={{ color: spec.textColor }}>
        {avgSpeed !== null ? `${avgSpeed.toFixed(1)} km/h` : 'Nema brzine'}
      </span>
    );
  }
  const flowVal = isBucketSelected
    ? counter.latestFlow
    : (counter.latestFlow ?? counter.intervalAvgFlow);
  const spec = classifyFlow(flowVal);
  return (
    <span className="font-mono-tabular font-medium" style={{ color: spec.textColor }}>
      {spec.label}
    </span>
  );
}

function shortLaneButtonLabel(lane: string, laneRole: string | null): string {
  if (lane === 'total') return 'Ukupni presjek';
  if (laneRole) return `Trak ${lane} (${laneRole})`;
  return `Trak ${lane}`;
}

export function CounterDetailPanel({
  interval,
  onIntervalChange,
  availableIntervals = DEFAULT_INTERVALS,
  refTimeLocal,
  onRefTimeLocalChange,
  onClearRefTime,
  latestDbAt,
  selectedBucketIso,
  onSelectBucket,
  onClearSelectedBucket,
  metricMode,
  counters,
  networkSeries,
  selectedCounterId,
  selectedDirection = null,
  onSelectDirection,
  selectedDetail,
  detailLoading,
  onSelectCounter,
  onClearSelection,
  onFocusOnMap,
}: CounterDetailPanelProps) {
  const [dirSelection, setDirSelection] = useState<DirectionSelection>('dir:1');
  const [laneSelection, setLaneSelection] = useState<LaneSelection>('all');

  // Synchronize default direction to preferredDirection (e.g. from offset map pin) or Direction 1
  useEffect(() => {
    const dirs = selectedDetail?.directions ?? [];
    if (dirs.length === 0) {
      if (selectedDirection) {
        setDirSelection(`dir:${selectedDirection}`);
      } else {
        setDirSelection('dir:1');
      }
      setLaneSelection('all');
      return;
    }

    const matchPreferred = selectedDirection
      ? dirs.find((d) => d.directionCode === selectedDirection)
      : undefined;
    const chosen = matchPreferred ?? dirs[0];
    setDirSelection(`dir:${chosen.directionCode}`);
    setLaneSelection('all');
  }, [selectedCounterId, selectedDirection, selectedDetail?.directions]);

  const directions = selectedDetail?.directions ?? [];
  const allLanes = selectedDetail?.lanes ?? [];

  const activeDirCode = dirSelection.startsWith('dir:') ? dirSelection.slice(4) : null;
  const activeDir = useMemo(() => {
    if (directions.length === 0) return null;
    if (activeDirCode) {
      return directions.find((d) => d.directionCode === activeDirCode) ?? directions[0];
    }
    return directions[0];
  }, [directions, activeDirCode]);

  const lanesForActiveDir = useMemo(() => {
    if (!activeDir) return allLanes;
    return allLanes.filter((l) => l.direction === activeDir.directionCode);
  }, [allLanes, activeDir]);

  const activeLane = useMemo(() => {
    if (!laneSelection.startsWith('lane:')) return null;
    const key = laneSelection.slice(5);
    return lanesForActiveDir.find((l) => l.channelKey === key || l.counterId === key) ?? null;
  }, [lanesForActiveDir, laneSelection]);

  const isCompareDirections = dirSelection === 'compare_directions' && directions.length > 1;
  const isCompareLanes =
    !isCompareDirections && laneSelection === 'compare_lanes' && lanesForActiveDir.length > 1;

  const comparisonSeries: ComparisonSeriesInput[] | undefined = useMemo(() => {
    if (isCompareDirections) {
      return directions.map((d, idx) => ({
        id: `dir-${d.directionCode}`,
        label: d.directionLabel,
        barColor: SERIES_PALETTE[idx % SERIES_PALETTE.length].barColor,
        lineColor: SERIES_PALETTE[idx % SERIES_PALETTE.length].lineColor,
        points: d.series,
        p85Speed: d.p85Speed,
      }));
    }
    if (isCompareLanes) {
      return lanesForActiveDir.map((l, idx) => ({
        id: `lane-${l.channelKey}`,
        label: shortLaneButtonLabel(l.lane, l.laneRole),
        barColor: SERIES_PALETTE[idx % SERIES_PALETTE.length].barColor,
        lineColor: SERIES_PALETTE[idx % SERIES_PALETTE.length].lineColor,
        points: l.series,
        p85Speed: l.p85Speed,
      }));
    }
    return undefined;
  }, [isCompareDirections, isCompareLanes, directions, lanesForActiveDir]);

  const singleScope = useMemo(() => {
    if (!selectedDetail) return null;
    if (activeLane) {
      return {
        label: `${activeDir?.directionLabel ?? activeLane.directionLabel ?? ''} · ${shortLaneButtonLabel(
          activeLane.lane,
          activeLane.laneRole
        )}`,
        latestVolume: activeLane.latestVolume,
        latestSpeed: activeLane.latestSpeed,
        latestFlow: activeLane.latestFlow,
        latestHeadway: activeLane.latestHeadway,
        latestOccupancy: activeLane.latestOccupancy,
        p85Speed: activeLane.p85Speed,
        series: activeLane.series,
      };
    }
    if (activeDir) {
      return {
        label:
          activeDir.laneCount > 1
            ? `${activeDir.directionLabel} (sve trake)`
            : activeDir.directionLabel,
        latestVolume: activeDir.latestVolume,
        latestSpeed: activeDir.latestSpeed,
        latestFlow: activeDir.latestFlow,
        latestHeadway: activeDir.latestHeadway,
        latestOccupancy: activeDir.latestOccupancy,
        p85Speed: activeDir.p85Speed,
        series: activeDir.series,
      };
    }
    return {
      label: 'Smjer 1',
      latestVolume: selectedDetail.counter.latestVolume,
      latestSpeed: selectedDetail.counter.latestSpeed,
      latestFlow: selectedDetail.counter.latestFlow,
      latestHeadway: selectedDetail.counter.latestHeadway,
      latestOccupancy: selectedDetail.counter.latestOccupancy,
      p85Speed: selectedDetail.counter.p85Speed,
      series: selectedDetail.series,
    };
  }, [selectedDetail, activeDir, activeLane]);

  const isBucketSelected = Boolean(selectedBucketIso);

  if (selectedCounterId) {
    const locationMeta =
      selectedDetail?.counter ??
      counters.find(
        (c) => c.locationId === selectedCounterId || c.counterId === selectedCounterId
      ) ??
      null;

    const summarySeries: CounterSeriesBucket[] = singleScope?.series ?? selectedDetail?.series ?? [];
    const selectedPoint = selectedBucketIso
      ? summarySeries.find((pt) => pt.bucketStartIso === selectedBucketIso) ?? null
      : null;

    const summaryVolume = selectedBucketIso
      ? (selectedPoint?.estimatedVolume ?? null)
      : (singleScope?.latestVolume ?? locationMeta?.latestVolume ?? null);
    const summarySpeed = selectedBucketIso
      ? (selectedPoint?.avgSpeed ?? null)
      : (singleScope?.latestSpeed ?? locationMeta?.latestSpeed ?? null);
    const summaryFlow = selectedBucketIso
      ? (selectedPoint?.avgFlow ?? null)
      : (singleScope?.latestFlow ?? locationMeta?.latestFlow ?? null);
    const summaryOccupancy = selectedBucketIso
      ? (selectedPoint?.avgOccupancy ?? null)
      : (singleScope?.latestOccupancy ?? locationMeta?.latestOccupancy ?? null);
    const summaryHeadway = selectedBucketIso
      ? (selectedPoint?.avgHeadway ?? null)
      : (singleScope?.latestHeadway ?? locationMeta?.latestHeadway ?? null);
    const summaryP85 = singleScope?.p85Speed ?? locationMeta?.p85Speed ?? null;
    const speedClassification = classifySpeedVsV85(summarySpeed, summaryP85);

    const chartTitleScope = isCompareDirections
      ? 'Usporedba smjerova'
      : isCompareLanes
        ? `${activeDir?.directionLabel ?? 'Smjer'} · Usporedba traka`
        : (singleScope?.label ?? 'Smjer 1');

    return (
      <aside className="h-full flex flex-col bg-[#131C2B] border-l border-slate-400/15 overflow-y-auto">
        {/* 1. Station Header + KPI Summary */}
        <div className="p-5 border-b border-slate-400/15 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onClearSelection}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Natrag na pregled mreže</span>
            </button>
            <button
              type="button"
              onClick={() => onFocusOnMap(selectedCounterId)}
              title="Centriraj kartu na ovu lokaciju"
              className="p-1.5 text-slate-300 hover:text-amber-400 bg-[#0B111B] border border-slate-400/20 rounded-md transition-colors shrink-0 cursor-pointer"
            >
              <MapPin className="w-4 h-4" />
            </button>
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-1.5 mb-1 text-[11px] font-mono-tabular">
              {locationMeta?.sourceFeed && (
                <span
                  className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                    locationMeta.sourceFeed === 'hac_traffic_data'
                      ? 'bg-sky-500/15 border-sky-400/30 text-sky-300'
                      : 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                  }`}
                >
                  {locationMeta.sourceFeed === 'hac_traffic_data'
                    ? 'HAC'
                    : locationMeta.sourceFeed === 'datex_import'
                      ? 'DATEX II'
                      : 'HC'}
                </span>
              )}
              {locationMeta?.roadName && (
                <span className="text-slate-300 font-medium">{locationMeta.roadName}</span>
              )}
              {directions.length > 0 && (
                <span className="text-slate-400">
                  · {directions.length} {directions.length === 1 ? 'smjer' : 'smjera'} ·{' '}
                  {allLanes.length} {allLanes.length === 1 ? 'trak' : 'traka'}
                </span>
              )}
            </div>

            <h2 className="font-mono-tabular text-base font-semibold text-slate-100">
              {locationMeta?.siteName && locationMeta.siteName !== (locationMeta.locationId || selectedCounterId)
                ? locationMeta.siteName
                : (locationMeta?.locationId ?? locationMeta?.counterId ?? selectedCounterId)}
              {locationMeta?.siteName &&
              locationMeta.siteName !== (locationMeta.locationId ?? selectedCounterId) ? (
                <span className="ml-2 text-xs font-normal text-slate-400">
                  ({locationMeta.locationId ?? selectedCounterId})
                </span>
              ) : null}
            </h2>

            <p className="mt-0.5 text-xs text-slate-400 leading-relaxed">
              {locationMeta?.description ?? 'Mjerna lokacija cestovnog prometa'}
            </p>

            {locationMeta && (
              <div className="mt-1 text-xs text-slate-400 font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>
                  {locationMeta.latitude.toFixed(5)}° N, {locationMeta.longitude.toFixed(5)}° E
                </span>
                <span aria-hidden="true">·</span>
                {selectedBucketIso ? (
                  <span className="text-amber-300">
                    Interval: {formatTableTime(selectedBucketIso, interval)}
                  </span>
                ) : (
                  <span>
                    Zadnji zapis:{' '}
                    {locationMeta.lastSeenAt && Number.isFinite(Date.parse(locationMeta.lastSeenAt))
                      ? new Date(locationMeta.lastSeenAt).toLocaleString('hr-HR', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Nema zapisa u presjeku'}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* KPI Matrix OR Side-by-Side Comparison Matrix */}
          {isCompareDirections || isCompareLanes ? (
            <div className="border border-slate-400/15 rounded-lg overflow-hidden bg-[#0B111B]">
              <table className="w-full text-xs">
                <thead className="border-b border-slate-400/15 text-[11px] text-slate-400">
                  <tr>
                    <th className="py-2 px-3 text-left font-medium">
                      {isCompareDirections ? 'Smjer' : 'Prometni trak'}
                    </th>
                    <th className="py-2 px-2.5 text-right font-medium">Protok</th>
                    <th className="py-2 px-2.5 text-right font-medium">Brzina</th>
                    <th className="py-2 px-2.5 text-right font-medium">Zauzetost</th>
                    <th className="py-2 px-3 text-right font-medium">V85</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-400/10 font-mono-tabular">
                  {isCompareDirections
                    ? directions.map((d, idx) => {
                        const bucketRow = selectedBucketIso
                          ? d.series.find((b) => b.bucketStartIso === selectedBucketIso)
                          : null;
                        const flow = selectedBucketIso ? (bucketRow?.avgFlow ?? null) : d.latestFlow;
                        const spd = selectedBucketIso ? (bucketRow?.avgSpeed ?? null) : d.latestSpeed;
                        const occ = selectedBucketIso
                          ? (bucketRow?.avgOccupancy ?? null)
                          : d.latestOccupancy;
                        return (
                          <tr key={d.directionCode}>
                            <td className="py-2 px-3 text-left font-sans text-slate-200 font-medium">
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="w-2 h-2 rounded-sm shrink-0"
                                  style={{
                                    backgroundColor:
                                      SERIES_PALETTE[idx % SERIES_PALETTE.length].barColor,
                                  }}
                                />
                                <span>{d.directionLabel}</span>
                              </span>
                            </td>
                            <td className="py-2 px-2.5 text-right text-amber-300 whitespace-nowrap">
                              {flow !== null ? `${Math.round(flow)} voz/h` : '—'}
                            </td>
                            <td className="py-2 px-2.5 text-right text-sky-300 whitespace-nowrap">
                              {spd !== null ? `${spd.toFixed(1)}` : '—'}
                            </td>
                            <td className="py-2 px-2.5 text-right text-emerald-300 whitespace-nowrap">
                              {occ !== null ? `${occ.toFixed(1)}%` : '—'}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-300 whitespace-nowrap">
                              {d.p85Speed !== null ? `${d.p85Speed}` : '—'}
                            </td>
                          </tr>
                        );
                      })
                    : lanesForActiveDir.map((l, idx) => {
                        const bucketRow = selectedBucketIso
                          ? l.series.find((b) => b.bucketStartIso === selectedBucketIso)
                          : null;
                        const flow = selectedBucketIso ? (bucketRow?.avgFlow ?? null) : l.latestFlow;
                        const spd = selectedBucketIso ? (bucketRow?.avgSpeed ?? null) : l.latestSpeed;
                        const occ = selectedBucketIso
                          ? (bucketRow?.avgOccupancy ?? null)
                          : l.latestOccupancy;
                        return (
                          <tr key={l.channelKey}>
                            <td className="py-2 px-3 text-left font-sans text-slate-200 font-medium">
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="w-2 h-2 rounded-sm shrink-0"
                                  style={{
                                    backgroundColor:
                                      SERIES_PALETTE[idx % SERIES_PALETTE.length].barColor,
                                  }}
                                />
                                <span>{shortLaneButtonLabel(l.lane, l.laneRole)}</span>
                              </span>
                            </td>
                            <td className="py-2 px-2.5 text-right text-amber-300 whitespace-nowrap">
                              {flow !== null ? `${Math.round(flow)} voz/h` : '—'}
                            </td>
                            <td className="py-2 px-2.5 text-right text-sky-300 whitespace-nowrap">
                              {spd !== null ? `${spd.toFixed(1)}` : '—'}
                            </td>
                            <td className="py-2 px-2.5 text-right text-emerald-300 whitespace-nowrap">
                              {occ !== null ? `${occ.toFixed(1)}%` : '—'}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-300 whitespace-nowrap">
                              {l.p85Speed !== null ? `${l.p85Speed}` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="border border-slate-400/15 rounded-lg overflow-hidden bg-[#0B111B]">
              <div className="grid grid-cols-2 sm:grid-cols-4">
                <div className="p-3 border-r border-b sm:border-b-0 border-slate-400/10">
                  <div className="text-[11px] text-slate-400">Vozila</div>
                  <div className="mt-0.5 font-mono-tabular text-base font-semibold text-slate-100">
                    {summaryVolume !== null ? `${summaryVolume}` : '—'}
                    <span className="ml-1 text-[11px] font-normal text-slate-400">voz</span>
                  </div>
                </div>
                <div className="p-3 sm:border-r border-b sm:border-b-0 border-slate-400/10">
                  <div className="text-[11px] text-slate-400">Prosjek brzina</div>
                  <div className="mt-0.5 font-mono-tabular text-base font-semibold text-sky-300">
                    {summarySpeed !== null ? `${summarySpeed.toFixed(1)}` : '—'}
                    <span className="ml-1 text-[11px] font-normal text-slate-400">km/h</span>
                  </div>
                </div>
                <div className="p-3 border-r border-slate-400/10">
                  <div className="text-[11px] text-slate-400">Protok</div>
                  <div className="mt-0.5 font-mono-tabular text-base font-semibold text-amber-400">
                    {summaryFlow !== null ? `${Math.round(summaryFlow)}` : '—'}
                    <span className="ml-1 text-[11px] font-normal text-slate-400">voz/h</span>
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[11px] text-slate-400">V85 / odstupanje</div>
                  <div
                    className="mt-0.5 font-mono-tabular text-sm font-semibold"
                    style={{ color: speedClassification.spec.textColor }}
                  >
                    {summaryP85 !== null ? `${summaryP85} km/h` : '—'}
                  </div>
                  {speedClassification.dropPct !== null && (
                    <div className="text-[10px] font-mono-tabular text-slate-400">
                      {speedClassification.dropPct > 0
                        ? `-${speedClassification.dropPct.toFixed(1)}% od V85`
                        : `+${Math.abs(speedClassification.dropPct).toFixed(1)}% od V85`}
                    </div>
                  )}
                </div>
              </div>
              {(summaryOccupancy !== null || summaryHeadway !== null) && (
                <div className="px-3 py-1.5 border-t border-slate-400/10 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-tabular text-slate-400">
                  {summaryOccupancy !== null && (
                    <span>
                      Zauzetost: <strong className="text-emerald-300">{summaryOccupancy.toFixed(1)}%</strong>
                    </span>
                  )}
                  {summaryHeadway !== null && (
                    <span>
                      Razmak vozila: <strong className="text-slate-200">{summaryHeadway.toFixed(1)} m</strong>
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Direction & Lane Filter Controls (Never average opposing directions) */}
        <div className="px-5 py-3.5 border-b border-slate-400/15 bg-[#0F172A]/60 space-y-2.5">
          <div>
            <div className="text-[11px] font-medium text-slate-400 mb-1.5">Smjer (Direction):</div>
            <div
              role="group"
              aria-label="Odabir smjera prometa"
              className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
            >
              {directions.map((dir) => {
                const key = `dir:${dir.directionCode}` as DirectionSelection;
                const active = dirSelection === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setDirSelection(key);
                      setLaneSelection('all');
                      onSelectDirection?.(dir.directionCode);
                    }}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {dir.directionLabel}
                  </button>
                );
              })}

              {directions.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setDirSelection('compare_directions');
                    setLaneSelection('all');
                    onSelectDirection?.(null);
                  }}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isCompareDirections
                      ? 'bg-sky-400 text-slate-950 font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Usporedba smjerova
                </button>
              )}
            </div>
          </div>

          {!isCompareDirections && lanesForActiveDir.length > 0 && (
            <div>
              <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                Prometni trak ({activeDir?.directionLabel ?? 'Smjer'}):
              </div>
              <div
                role="group"
                aria-label="Odabir prometne trake"
                className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg"
              >
                <button
                  type="button"
                  onClick={() => setLaneSelection('all')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    laneSelection === 'all'
                      ? 'bg-[#1E293B] text-amber-300 font-semibold ring-1 ring-amber-500/40'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {lanesForActiveDir.length > 1 ? 'Sve trake (ukupno)' : 'Ukupno smjer'}
                </button>

                {lanesForActiveDir.map((lane) => {
                  const key = `lane:${lane.channelKey}` as LaneSelection;
                  const active = laneSelection === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setLaneSelection(key)}
                      className={`px-2.5 py-1 text-xs font-mono-tabular rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-[#1E293B] text-sky-300 font-semibold ring-1 ring-sky-400/40'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {shortLaneButtonLabel(lane.lane, lane.laneRole)}
                    </button>
                  );
                })}

                {lanesForActiveDir.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setLaneSelection('compare_lanes')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isCompareLanes
                        ? 'bg-[#1E293B] text-emerald-300 font-semibold ring-1 ring-emerald-400/40'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Usporedba traka
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 3. Time Series Chart + Interval Controls */}
        <div className="p-5 border-b border-slate-400/15">
          <h3 className="font-display text-sm font-semibold text-slate-200 mb-2">
            {INTERVAL_TITLES[interval]} · {chartTitleScope}
          </h3>
          <TrafficChart
            points={summarySeries}
            comparisonSeries={comparisonSeries}
            interval={interval}
            loading={detailLoading}
            p85Speed={summaryP85}
            preferVolume
            selectedBucketIso={selectedBucketIso}
            onSelectBucket={onSelectBucket}
          />
          <IntervalAndSliceControls
            interval={interval}
            onIntervalChange={onIntervalChange}
            availableIntervals={availableIntervals}
            refTimeLocal={refTimeLocal}
            onRefTimeLocalChange={onRefTimeLocalChange}
            onClearRefTime={onClearRefTime}
            latestDbAt={latestDbAt}
            selectedBucketIso={selectedBucketIso}
            onClearSelectedBucket={onClearSelectedBucket}
          />
        </div>

        {/* 4. Interval Table */}
        <div className="p-5">
          <h3 className="font-display text-sm font-semibold text-slate-200 mb-3">
            Tablični prikaz po intervalima
          </h3>
          <div className="max-h-64 overflow-auto border border-slate-400/15 rounded-lg">
            {comparisonSeries && comparisonSeries.length >= 2 ? (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[#0B111B] text-slate-400 border-b border-slate-400/15">
                  <tr>
                    <th className="py-2 px-3 text-left font-medium">Vrijeme</th>
                    {comparisonSeries.map((cs) => (
                      <th key={cs.id} className="py-2 px-2.5 text-right font-medium whitespace-nowrap">
                        {cs.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-400/10 font-mono-tabular">
                  {(comparisonSeries[0]?.points ?? [])
                    .slice()
                    .reverse()
                    .map((row, revIdx, arr) => {
                      const origIdx = arr.length - 1 - revIdx;
                      const isSelectedRow = selectedBucketIso === row.bucketStartIso;
                      return (
                        <tr
                          key={row.bucketStartIso}
                          onClick={() => onSelectBucket(row.bucketStartIso)}
                          className={`cursor-pointer transition-colors ${
                            isSelectedRow
                              ? 'bg-amber-500/15 hover:bg-amber-500/20'
                              : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td
                            className={`py-2 px-3 text-left whitespace-nowrap ${
                              isSelectedRow ? 'text-amber-300 font-semibold' : 'text-slate-300'
                            }`}
                          >
                            {formatTableTime(row.bucketStartIso, interval)}
                          </td>
                          {comparisonSeries.map((cs) => {
                            const pt = cs.points[origIdx];
                            return (
                              <td
                                key={cs.id}
                                className="py-2 px-2.5 text-right text-slate-200 whitespace-nowrap"
                              >
                                {pt && pt.avgFlow !== null ? (
                                  <>
                                    <span className="text-amber-300">{pt.avgFlow}</span>
                                    {pt.avgSpeed !== null && (
                                      <span className="text-sky-300 ml-1">
                                        · {pt.avgSpeed.toFixed(0)} km/h
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  '—'
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[#0B111B] text-slate-400 border-b border-slate-400/15">
                  <tr>
                    <th className="py-2 px-3 text-left font-medium">Vrijeme</th>
                    <th className="py-2 px-2.5 text-right font-medium">Vozila</th>
                    <th className="py-2 px-2.5 text-right font-medium">Brzina</th>
                    <th className="py-2 px-2.5 text-right font-medium">Protok</th>
                    <th className="py-2 px-3 text-right font-medium">Zauz.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-400/10 font-mono-tabular">
                  {summarySeries
                    .slice()
                    .reverse()
                    .map((row) => {
                      const isSelectedRow = selectedBucketIso === row.bucketStartIso;
                      return (
                        <tr
                          key={row.bucketStartIso}
                          onClick={() => onSelectBucket(row.bucketStartIso)}
                          className={`cursor-pointer transition-colors ${
                            isSelectedRow
                              ? 'bg-amber-500/15 hover:bg-amber-500/20'
                              : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td
                            className={`py-2 px-3 text-left whitespace-nowrap ${
                              isSelectedRow ? 'text-amber-300 font-semibold' : 'text-slate-300'
                            }`}
                          >
                            {formatTableTime(row.bucketStartIso, interval)}
                          </td>
                          <td className="py-2 px-2.5 text-right text-slate-100 whitespace-nowrap">
                            {row.estimatedVolume !== null ? `${row.estimatedVolume}` : '—'}
                          </td>
                          <td className="py-2 px-2.5 text-right text-sky-300 whitespace-nowrap">
                            {row.avgSpeed !== null ? `${row.avgSpeed} km/h` : '—'}
                          </td>
                          <td className="py-2 px-2.5 text-right text-amber-400 whitespace-nowrap">
                            {row.avgFlow !== null ? `${row.avgFlow} voz/h` : '—'}
                          </td>
                          <td className="py-2 px-3 text-right text-emerald-300 whitespace-nowrap">
                            {row.avgOccupancy !== null ? `${row.avgOccupancy.toFixed(1)}%` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  {summarySeries.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-500">
                        Nema zapisa za odabrani interval.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </aside>
    );
  }

  // Network Overview Mode
  const activeFlows = counters
    .map((c) => c.latestFlow)
    .filter((v): v is number => v !== null);
  const activeSpeeds = counters
    .map((c) => c.latestSpeed)
    .filter((v): v is number => v !== null && v > 0);

  const avgNetworkFlow =
    activeFlows.length > 0
      ? Math.round(activeFlows.reduce((a, b) => a + b, 0) / activeFlows.length)
      : null;
  const avgNetworkSpeed =
    activeSpeeds.length > 0
      ? Math.round((activeSpeeds.reduce((a, b) => a + b, 0) / activeSpeeds.length) * 10) / 10
      : null;

  const peakCounter = counters.reduce<TrafficCounter | null>((best, cur) => {
    if (cur.latestFlow === null) return best;
    if (!best || best.latestFlow === null || cur.latestFlow > best.latestFlow) {
      return cur;
    }
    return best;
  }, null);

  return (
    <aside className="h-full flex flex-col bg-[#131C2B] border-l border-slate-400/15 overflow-y-auto">
      <div className="p-5 border-b border-slate-400/15">
        <h2 className="font-display text-base font-semibold text-slate-100">
          Pregled odabrane mreže
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Odaberite smjerni marker na karti ili stupac grafikona za detalje po smjeru i prometnom traku.
        </p>
      </div>

      {/* 4 Network KPI cells */}
      <div className="grid grid-cols-2 border-b border-slate-400/15">
        <div className="p-4 border-r border-b border-slate-400/10">
          <div className="text-xs text-slate-400">Prikazanih lokacija</div>
          <div className="mt-1 font-mono-tabular text-xl font-semibold text-slate-100">
            {counters.length}
          </div>
        </div>
        <div className="p-4 border-b border-slate-400/10">
          <div className="text-xs text-slate-400">Prosječni protok</div>
          <div className="mt-1 font-mono-tabular text-xl font-semibold text-amber-400">
            {avgNetworkFlow !== null ? `${avgNetworkFlow}` : '—'}
            <span className="ml-1 text-xs font-normal text-slate-400">voz/h</span>
          </div>
        </div>
        <div className="p-4 border-r border-slate-400/10">
          <div className="text-xs text-slate-400">Prosječna brzina</div>
          <div className="mt-1 font-mono-tabular text-lg font-semibold text-sky-300">
            {avgNetworkSpeed !== null ? `${avgNetworkSpeed}` : '—'}
            <span className="ml-1 text-xs font-normal text-slate-400">km/h</span>
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-400">Vršno opterećenje</div>
          <div className="mt-1 font-mono-tabular text-sm font-semibold text-slate-100 truncate">
            {peakCounter && peakCounter.latestFlow !== null
              ? `${Math.round(peakCounter.latestFlow)} voz/h`
              : '—'}
          </div>
          {peakCounter && (
            <div className="font-mono-tabular text-[11px] text-slate-400 truncate">
              {peakCounter.siteName || peakCounter.locationId || peakCounter.counterId}
            </div>
          )}
        </div>
      </div>

      {/* Network Aggregate Trend Chart */}
      <div className="p-5 border-b border-slate-400/15">
        <h3 className="font-display text-sm font-semibold text-slate-200 mb-3">
          Mrežni prosjek · {INTERVAL_TITLES[interval]}
        </h3>
        <TrafficChart
          points={networkSeries}
          interval={interval}
          preferVolume={false}
          selectedBucketIso={selectedBucketIso}
          onSelectBucket={onSelectBucket}
        />
        <IntervalAndSliceControls
          interval={interval}
          onIntervalChange={onIntervalChange}
          availableIntervals={availableIntervals}
          refTimeLocal={refTimeLocal}
          onRefTimeLocalChange={onRefTimeLocalChange}
          onClearRefTime={onClearRefTime}
          latestDbAt={latestDbAt}
          selectedBucketIso={selectedBucketIso}
          onClearSelectedBucket={onClearSelectedBucket}
        />
      </div>

      {/* Filtered Location Quick List */}
      <div className="p-5 flex-1">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-display text-sm font-semibold text-slate-200">
            Brojačke lokacije ({counters.length})
          </h3>
          <span className="text-xs text-slate-500">Sortirano po protoku</span>
        </div>

        <div className="divide-y divide-slate-400/10 border border-slate-400/15 rounded-lg overflow-hidden">
          {counters.slice(0, 60).map((counter) => (
            <button
              key={counter.locationId || counter.counterId}
              type="button"
              onClick={() => {
                const stationId = counter.locationId || counter.counterId;
                const firstDir = counter.directions?.[0]?.directionCode;
                onSelectCounter(stationId, firstDir);
                onFocusOnMap(stationId);
              }}
              className="w-full px-3.5 py-2.5 text-left hover:bg-slate-800/50 transition-colors flex items-center justify-between gap-3 cursor-pointer"
            >
              <div className="min-w-0">
                <div className="font-mono-tabular text-xs font-semibold text-slate-100 truncate flex items-center gap-1.5">
                  <span
                    className={`px-1 py-0.2 text-[10px] rounded border shrink-0 ${
                      counter.sourceFeed === 'hac_traffic_data'
                        ? 'bg-sky-500/15 border-sky-400/30 text-sky-300'
                        : 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                    }`}
                  >
                    {counter.sourceFeed === 'hac_traffic_data' ? 'HAC' : 'HC'}
                  </span>
                  <span className="truncate">
                    {counter.siteName || counter.locationId || counter.counterId}
                  </span>
                  {counter.directionCount > 1 || counter.laneCount > 1 ? (
                    <span className="font-sans font-normal text-slate-400 shrink-0">
                      · {counter.directionCount}s/{counter.laneCount}t
                    </span>
                  ) : null}
                </div>
                <div className="text-[11px] text-slate-400 font-mono-tabular truncate mt-0.5">
                  {counter.roadName ? `${counter.roadName} · ` : ''}
                  {counter.latestSpeed !== null ? `${counter.latestSpeed.toFixed(0)} km/h` : '—'}
                  {counter.p85Speed !== null ? ` (V85: ${counter.p85Speed})` : ''}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-mono-tabular text-xs font-semibold text-slate-100">
                  {counter.latestFlow !== null ? `${Math.round(counter.latestFlow)} voz/h` : '—'}
                </div>
                <div className="text-[11px] font-mono-tabular mt-0.5">
                  <CompactListBadge
                    counter={counter}
                    metricMode={metricMode}
                    isBucketSelected={isBucketSelected}
                  />
                </div>
              </div>
            </button>
          ))}
          {counters.length === 0 && (
            <div className="px-4 py-6 text-center text-xs text-slate-500">
              Nema brojačkih lokacija za trenutne kriterije filtriranja.
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
