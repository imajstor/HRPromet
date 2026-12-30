import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, downloadDatabaseCsv, fetchLocationRecords } from '../api';
import type {
  CoordinateBounds,
  IntervalKey,
  LocationRecordRow,
  LocationsDataset,
  SourceFilter,
  TrafficCounter,
} from '../types';
import { classifyFlow, classifySpeedVsV85 } from '../utils/flowIntensity';
import { DatabaseExportPanel } from './DatabaseExportPanel';

interface LocationsTableProps {
  token: string;
  counters: TrafficCounter[];
  interval: IntervalKey;
  onIntervalChange: (interval: IntervalKey) => void;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  sourceFilter: SourceFilter;
  onSourceFilterChange: (sf: SourceFilter) => void;
  bounds: CoordinateBounds;
  onBoundsChange: (bounds: CoordinateBounds) => void;
  onInspectOnMap: (counterId: string, preferredDirection?: string) => void;
}

type SortKey = 'time' | 'counterId' | 'volume' | 'speed' | 'flow';

function datasetFromInterval(interval: IntervalKey): LocationsDataset {
  if (interval === '1h_24h') return '1h';
  if (interval === '1d_15d' || interval === '1d_7d') return '1d';
  return '15m';
}

export function LocationsTable({
  token,
  counters,
  interval,
  onIntervalChange,
  searchQuery,
  onSearchQueryChange,
  sourceFilter,
  onSourceFilterChange,
  bounds,
  onBoundsChange,
  onInspectOnMap,
}: LocationsTableProps) {
  const [dataset, setDataset] = useState<LocationsDataset>(() => datasetFromInterval(interval));
  const [directionFilter, setDirectionFilter] = useState<string>('all');
  const [laneFilter, setLaneFilter] = useState<string>('all');
  const [fromLocal, setFromLocal] = useState('');
  const [toLocal, setToLocal] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('time');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [records, setRecords] = useState<LocationRecordRow[]>([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fromIso = fromLocal ? new Date(fromLocal).toISOString() : undefined;
      const toIso = toLocal ? new Date(toLocal).toISOString() : undefined;
      const res = await fetchLocationRecords(token, {
        dataset,
        q: searchQuery,
        source: sourceFilter,
        direction: directionFilter,
        lane: laneFilter,
        from: fromIso,
        to: toIso,
        bounds,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setRecords(res.records);
      setTotalRecords(res.totalRecords);
      setTotalPages(res.totalPages);
      if (res.page !== page) {
        setPage(res.page);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Učitavanje zapisa iz baze podataka nije uspjelo.'
      );
    } finally {
      setLoading(false);
    }
  }, [
    token,
    dataset,
    searchQuery,
    sourceFilter,
    directionFilter,
    laneFilter,
    fromLocal,
    toLocal,
    bounds,
    sortBy,
    sortDir,
    page,
    pageSize,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadRecords();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadRecords]);

  function handleDatasetChange(next: LocationsDataset) {
    setDataset(next);
    setPage(1);
    if (next === '15m') onIntervalChange('15m_3h');
    else if (next === '1h') onIntervalChange('1h_24h');
    else if (next === '1d') onIntervalChange('1d_7d');
  }

  function toggleSort(key: SortKey) {
    setPage(1);
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(key === 'counterId' ? 'asc' : 'desc');
    }
  }

  async function handleExportFilteredCsv() {
    setExportingCsv(true);
    setError(null);
    try {
      const exportMode =
        dataset === 'latest' ? 'raw' : (dataset as 'raw' | '15m' | '1h' | '1d');
      const { blob, filename } = await downloadDatabaseCsv(token, {
        mode: exportMode,
        bucket: exportMode === '1h' || exportMode === '1d' ? exportMode : '15m',
        from: fromLocal ? new Date(fromLocal).toISOString() : undefined,
        to: toLocal ? new Date(toLocal).toISOString() : undefined,
        q: searchQuery || undefined,
        source: sourceFilter,
        direction: directionFilter,
        lane: laneFilter,
        bounds,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Preuzimanje CSV datoteke nije uspjelo.'
      );
    } finally {
      setExportingCsv(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-[1440px] mx-auto space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-100">
              Pregled brojačkih lokacija po smjeru i prometnom traku
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Pretraživanje i prikaz svih pohranjenih zapisa iz baze i obrađenih podbaza (15 min, satno, dnevno) po brojaču, smjeru, prometnom traku i razdoblju.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Database className="w-4 h-4" />
              <span>Izvoz podbaza u CSV</span>
            </button>

            <button
              type="button"
              onClick={handleExportFilteredCsv}
              disabled={exportingCsv || totalRecords === 0}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 bg-[#131C2B] hover:bg-slate-800 border border-slate-400/20 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>
                {exportingCsv
                  ? 'Priprema...'
                  : `Izvezi filtrirano (${totalRecords.toLocaleString('hr-HR')})`}
              </span>
            </button>
          </div>
        </div>

        {/* Filter bar */}
        <div className="p-4 bg-[#131C2B] border border-slate-400/15 rounded-xl space-y-3">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Podbaza / Interval</label>
              <div className="inline-flex flex-wrap items-center p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg">
                {(
                  [
                    { id: '15m', label: '15-minutna' },
                    { id: '1h', label: 'Satna (1 h)' },
                    { id: '1d', label: 'Dnevna (24 h)' },
                    { id: 'raw', label: 'Sirovi zapisi (5 min)' },
                    { id: 'latest', label: 'Zadnje po trakama' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleDatasetChange(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      dataset === item.id
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Izvor podataka</label>
              <div className="inline-flex items-center p-1 bg-[#0B111B] border border-slate-400/15 rounded-lg">
                {(
                  [
                    { id: 'all', label: 'Svi' },
                    { id: 'hac_traffic_data', label: 'HAC' },
                    { id: 'hc_counters_datex', label: 'HC' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      onSourceFilterChange(opt.id);
                      setPage(1);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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

            <div>
              <label htmlFor="dir-filter" className="block text-xs text-slate-400 mb-1.5">
                Smjer
              </label>
              <select
                id="dir-filter"
                value={directionFilter}
                onChange={(e) => {
                  setDirectionFilter(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-2 text-xs bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value="all">Svi smjerovi</option>
                <option value="1">Smjer 1</option>
                <option value="2">Smjer 2</option>
                <option value="aligned">Aligned (HAC)</option>
                <option value="opposite">Opposite (HAC)</option>
              </select>
            </div>

            <div>
              <label htmlFor="lane-filter" className="block text-xs text-slate-400 mb-1.5">
                Prometni trak
              </label>
              <select
                id="lane-filter"
                value={laneFilter}
                onChange={(e) => {
                  setLaneFilter(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-2 text-xs bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value="all">Sve trake</option>
                <option value="1">Trak 1 (Vozni)</option>
                <option value="2">Trak 2 (Pretjecajni)</option>
                <option value="3">Trak 3 (Brzi / zaustavni)</option>
                <option value="total">Ukupno smjer</option>
              </select>
            </div>

            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs text-slate-400 mb-1.5">
                Brojačko mjesto (šifra, naziv ili opis)
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    onSearchQueryChange(e.target.value);
                    setPage(1);
                  }}
                  placeholder="npr. KARL:4003 ili Lučko"
                  className="w-full pl-8 pr-8 py-2 text-xs bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      onSearchQueryChange('');
                      setPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Time Range & Coordinate Bounds */}
          <div className="flex flex-wrap items-end gap-3 pt-1 border-t border-slate-400/10">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Razdoblje Od</label>
              <input
                type="datetime-local"
                disabled={dataset === 'latest'}
                value={fromLocal}
                onChange={(e) => {
                  setFromLocal(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 disabled:opacity-40"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Razdoblje Do</label>
              <input
                type="datetime-local"
                disabled={dataset === 'latest'}
                value={toLocal}
                onChange={(e) => {
                  setToLocal(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 disabled:opacity-40"
              />
            </div>

            {(fromLocal || toLocal) && (
              <button
                type="button"
                onClick={() => {
                  setFromLocal('');
                  setToLocal('');
                  setPage(1);
                }}
                className="px-2.5 py-1.5 text-xs text-slate-300 hover:text-white bg-[#0B111B] border border-slate-400/20 rounded-lg cursor-pointer"
              >
                Očisti razdoblje
              </button>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 ml-auto">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Lat min</label>
                <input
                  type="number"
                  step="0.01"
                  value={bounds.minLat}
                  onChange={(e) => {
                    onBoundsChange({ ...bounds, minLat: e.target.value });
                    setPage(1);
                  }}
                  placeholder="42.3"
                  className="w-20 px-2 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Lat max</label>
                <input
                  type="number"
                  step="0.01"
                  value={bounds.maxLat}
                  onChange={(e) => {
                    onBoundsChange({ ...bounds, maxLat: e.target.value });
                    setPage(1);
                  }}
                  placeholder="46.6"
                  className="w-20 px-2 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Lon min</label>
                <input
                  type="number"
                  step="0.01"
                  value={bounds.minLon}
                  onChange={(e) => {
                    onBoundsChange({ ...bounds, minLon: e.target.value });
                    setPage(1);
                  }}
                  placeholder="13.4"
                  className="w-20 px-2 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Lon max</label>
                <input
                  type="number"
                  step="0.01"
                  value={bounds.maxLon}
                  onChange={(e) => {
                    onBoundsChange({ ...bounds, maxLon: e.target.value });
                    setPage(1);
                  }}
                  placeholder="19.5"
                  className="w-20 px-2 py-1.5 text-xs font-mono-tabular bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100"
                />
              </div>
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3.5 text-xs text-red-200 bg-red-950/60 border border-red-500/30 rounded-lg"
          >
            {error}
          </div>
        )}

        {/* Full Paginated Database Table */}
        <div className="bg-[#131C2B] border border-slate-400/15 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 bg-[#0F172A] border-b border-slate-400/15 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
            <span className="font-mono-tabular">
              Ukupno pronađeno zapisa:{' '}
              <strong className="text-amber-400">{totalRecords.toLocaleString('hr-HR')}</strong>
              {loading && <span className="ml-2 text-slate-400">(učitavanje...)</span>}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-slate-400">Redaka po stranici:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="px-2 py-1 bg-[#0B111B] border border-slate-400/20 rounded text-slate-200 font-mono-tabular"
              >
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={200}>200</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#0B111B] text-slate-400 border-b border-slate-400/15">
                <tr>
                  <th className="py-3 px-4 text-left font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('time')}
                      className="inline-flex items-center gap-1 hover:text-slate-100 cursor-pointer"
                    >
                      <span>Vrijeme</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-4 text-left font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('counterId')}
                      className="inline-flex items-center gap-1 hover:text-slate-100 cursor-pointer"
                    >
                      <span>Brojač / Naziv</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-4 text-left font-medium">Izvor / Cesta</th>
                  <th className="py-3 px-4 text-left font-medium">Smjer / Prometni trak</th>
                  <th className="py-3 px-4 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('volume')}
                      className="inline-flex items-center gap-1 hover:text-slate-100 cursor-pointer"
                    >
                      <span>Volumen</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-4 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('speed')}
                      className="inline-flex items-center gap-1 hover:text-slate-100 cursor-pointer"
                    >
                      <span>Brzina / V85</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-4 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('flow')}
                      className="inline-flex items-center gap-1 hover:text-slate-100 cursor-pointer"
                    >
                      <span>Protok</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-4 text-right font-medium">Zauzetost</th>
                  <th className="py-3 px-4 text-right font-medium">Uzoraka</th>
                  <th className="py-3 px-4 text-right font-medium">Karta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-400/10">
                {records.map((rec) => {
                  const flowClass = classifyFlow(rec.avgFlow);
                  const speedV85 = classifySpeedVsV85(rec.avgSpeed, rec.p85Speed);
                  return (
                    <tr key={rec.key} className="hover:bg-slate-800/40 h-10">
                      <td className="py-2.5 px-4 font-mono-tabular text-slate-300 whitespace-nowrap">
                        {new Date(rec.timestampIso).toLocaleString('hr-HR', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-2.5 px-4 font-mono-tabular font-semibold text-slate-100 whitespace-nowrap">
                        <div>{rec.title && rec.title !== rec.counterId ? rec.title : rec.counterId}</div>
                        {rec.title && rec.title !== rec.counterId && (
                          <div className="text-[10px] font-normal text-slate-400">
                            {rec.sourceCounterId || rec.counterId}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block px-1.5 py-0.5 text-[10px] font-mono-tabular font-semibold rounded border mr-1.5 ${
                            rec.sourceFeed === 'hac_traffic_data'
                              ? 'bg-sky-500/15 border-sky-400/30 text-sky-300'
                              : 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                          }`}
                        >
                          {rec.sourceFeed === 'hac_traffic_data'
                            ? 'HAC'
                            : rec.sourceFeed === 'datex_import'
                              ? 'DATEX II'
                              : 'HC'}
                        </span>
                        {rec.roadName && (
                          <span className="font-mono-tabular text-xs text-slate-300">
                            {rec.roadName}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-300 max-w-xs truncate">
                        {rec.laneLabel}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular text-slate-100 whitespace-nowrap">
                        {rec.volume !== null ? `${rec.volume} voz` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular whitespace-nowrap">
                        <span className="text-sky-300">
                          {rec.avgSpeed !== null ? `${rec.avgSpeed.toFixed(1)} km/h` : '—'}
                        </span>
                        {rec.p85Speed !== null && (
                          <span
                            className="ml-1.5 text-[11px]"
                            style={{ color: speedV85.spec.textColor }}
                          >
                            (V85 {rec.p85Speed})
                          </span>
                        )}
                      </td>
                      <td
                        className="py-2.5 px-4 text-right font-mono-tabular whitespace-nowrap font-medium"
                        style={{ color: flowClass.textColor }}
                      >
                        {rec.avgFlow !== null ? `${Math.round(rec.avgFlow)} voz/h` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular text-emerald-300 whitespace-nowrap">
                        {rec.avgOccupancy !== null ? `${rec.avgOccupancy.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular text-slate-400 whitespace-nowrap">
                        {rec.sampleCount}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            onInspectOnMap(rec.locationId || rec.counterId, rec.direction)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 hover:text-amber-300 bg-[#0B111B] border border-slate-400/20 rounded transition-colors cursor-pointer"
                        >
                          <MapPin className="w-3 h-3" />
                          <span>Prikaži</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {records.length === 0 && !loading && (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-slate-500">
                      Nema rezultata u bazi za zadane filtere.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="px-4 py-3 bg-[#0F172A] border-t border-slate-400/15 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
            <span className="font-mono-tabular">
              Stranica <strong>{page}</strong> od <strong>{totalPages}</strong> (ukupno{' '}
              {totalRecords.toLocaleString('hr-HR')} zapisa)
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0B111B] border border-slate-400/20 rounded text-slate-200 disabled:opacity-40 hover:text-amber-300 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prethodna</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0B111B] border border-slate-400/20 rounded text-slate-200 disabled:opacity-40 hover:text-amber-300 cursor-pointer"
              >
                <span>Sljedeća</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {showExportModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Izvoz baze i podbaza u CSV"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm overflow-y-auto"
        >
          <div className="w-full max-w-3xl bg-[#131C2B] border border-slate-400/20 rounded-xl p-6 shadow-2xl my-auto">
            <DatabaseExportPanel
              token={token}
              availableLocations={counters}
              activeSearchQuery={searchQuery}
              activeSourceFilter={sourceFilter}
              activeBounds={bounds}
              onClose={() => setShowExportModal(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
