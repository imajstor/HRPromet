import { Download, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  downloadDatabaseCsv,
  fetchExportPreview,
  type ExportPreviewResponse,
} from '../api';
import type { CoordinateBounds, SourceFilter, TrafficCounter } from '../types';

interface DatabaseExportPanelProps {
  token: string;
  availableLocations: TrafficCounter[];
  activeSearchQuery?: string;
  activeSourceFilter?: SourceFilter;
  activeBounds?: CoordinateBounds;
  onClose?: () => void;
}

type ExportDatasetMode = 'raw' | '15m' | '1h' | '1d';
type ExportLocationScope = 'all' | 'filtered' | 'selected';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function DatabaseExportPanel({
  token,
  availableLocations,
  activeSearchQuery = '',
  activeSourceFilter = 'all',
  activeBounds,
  onClose,
}: DatabaseExportPanelProps) {
  const [datasetMode, setDatasetMode] = useState<ExportDatasetMode>('15m');
  const [fromLocal, setFromLocal] = useState('');
  const [toLocal, setToLocal] = useState('');

  const hasActiveFilter = Boolean(
    activeSearchQuery.trim() ||
      (activeSourceFilter && activeSourceFilter !== 'all') ||
      activeBounds?.minLat.trim() ||
      activeBounds?.maxLat.trim() ||
      activeBounds?.minLon.trim() ||
      activeBounds?.maxLon.trim()
  );

  const [locationScope, setLocationScope] = useState<ExportLocationScope>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [locationSearch, setLocationSearch] = useState('');
  const [manualCodes, setManualCodes] = useState('');

  const [preview, setPreview] = useState<ExportPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const combinedSelectedLocations = useMemo(() => {
    const manualList = manualCodes
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return Array.from(new Set([...selectedIds, ...manualList]));
  }, [selectedIds, manualCodes]);

  const queryParams = useMemo(() => {
    const fromIso = fromLocal ? new Date(fromLocal).toISOString() : undefined;
    const toIso = toLocal ? new Date(toLocal).toISOString() : undefined;

    return {
      mode: datasetMode,
      bucket: (datasetMode === 'raw' ? '15m' : datasetMode) as '15m' | '1h' | '1d',
      from: fromIso,
      to: toIso,
      locations: locationScope === 'selected' ? combinedSelectedLocations : undefined,
      q: locationScope === 'filtered' ? activeSearchQuery : undefined,
      source: locationScope === 'filtered' ? activeSourceFilter : undefined,
      bounds: locationScope === 'filtered' ? activeBounds : undefined,
    };
  }, [
    datasetMode,
    fromLocal,
    toLocal,
    locationScope,
    combinedSelectedLocations,
    activeSearchQuery,
    activeSourceFilter,
    activeBounds,
  ]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (locationScope === 'selected' && combinedSelectedLocations.length === 0) {
        setPreview((prev) =>
          prev
            ? { ...prev, matchedLocations: 0, matchedCounters: 0, matchedMeasurements: 0 }
            : null
        );
        return;
      }

      setPreviewLoading(true);
      setError(null);
      try {
        const res = await fetchExportPreview(token, queryParams);
        if (!cancelled) {
          setPreview(res);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof ApiError ? err.message : 'Provjera opsega izvoza nije uspjela.'
          );
        }
      } finally {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [token, queryParams, locationScope, combinedSelectedLocations.length]);

  const filteredLocationList = useMemo(() => {
    const q = locationSearch.trim().toLowerCase();
    if (!q) return availableLocations;
    return availableLocations.filter(
      (c) =>
        (c.locationId || c.counterId).toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
    );
  }, [availableLocations, locationSearch]);

  function applyQuickHours(hours: number | null) {
    if (hours === null) {
      setFromLocal('');
      setToLocal('');
      return;
    }
    const anchorMs = preview?.dbLatestAt ? Date.parse(preview.dbLatestAt) : Date.now();
    const end = new Date(Number.isFinite(anchorMs) ? anchorMs : Date.now());
    const start = new Date(end.getTime() - hours * 3600 * 1000);
    setFromLocal(toLocalDateTimeInput(start));
    setToLocal(toLocalDateTimeInput(end));
  }

  function toggleLocation(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleDownload() {
    if (locationScope === 'selected' && combinedSelectedLocations.length === 0) {
      setError('Odaberite ili upišite barem jednu šifru lokacije.');
      return;
    }

    setDownloading(true);
    setError(null);
    try {
      const { blob, filename } = await downloadDatabaseCsv(token, queryParams);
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
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-100">
            Izvoz sirove baze i obrađenih podbaza u CSV (;)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Izvezite sirovu bazu ili očišćene podbaze (15-minutna, satna, dnevna s V85 brzinom i dekodiranim smjerovima/trakama).
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori prozor izvoza"
            className="p-1.5 text-slate-400 hover:text-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Sub-database Selection */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 bg-[#0B111B] border border-slate-400/15 rounded-lg space-y-2.5">
          <div className="text-xs font-medium text-slate-300">Odabir baze / podbaze</div>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#131C2B] border border-slate-400/15 rounded-lg">
            {(
              [
                { id: '15m', label: 'Podbaza 15 min' },
                { id: '1h', label: 'Podbaza 1 sat' },
                { id: '1d', label: 'Podbaza 24 sata' },
                { id: 'raw', label: 'Sirova baza (5 min)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDatasetMode(opt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  datasetMode === opt.id
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-slate-400">
            {datasetMode === 'raw'
              ? 'Sadrži sva nefiltrirana 5-minutna očitanja za zadnja 24 sata po pojedinom brojaču.'
              : 'Sadrži očišćene i vremenski usklađene intervale s V85 referentnom brzinom (iz 15-min podbaze) i dekodiranim smjerom/trakom.'}
          </div>
        </div>

        {/* Time range */}
        <div className="p-4 bg-[#0B111B] border border-slate-400/15 rounded-lg space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">Vremensko razdoblje</span>
            <div className="flex flex-wrap items-center gap-1">
              {[
                { label: 'Cijela baza', hours: null },
                { label: '3 h', hours: 3 },
                { label: '24 h', hours: 24 },
                { label: '15 dana', hours: 15 * 24 },
                { label: '30 dana', hours: 30 * 24 },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyQuickHours(preset.hours)}
                  className="px-2 py-0.5 text-[11px] bg-[#131C2B] hover:bg-slate-800 border border-slate-400/15 rounded text-slate-300 cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Od (datum i vrijeme)</label>
              <input
                type="datetime-local"
                value={fromLocal}
                onChange={(e) => setFromLocal(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Do (datum i vrijeme)</label>
              <input
                type="datetime-local"
                value={toLocal}
                onChange={(e) => setToLocal(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
              />
            </div>
          </div>

          {preview?.dbEarliestAt && preview?.dbLatestAt && (
            <div className="text-[11px] text-slate-400 font-mono-tabular">
              Raspon u bazi: {new Date(preview.dbEarliestAt).toLocaleString('hr-HR')} –{' '}
              {new Date(preview.dbLatestAt).toLocaleString('hr-HR')}
            </div>
          )}
        </div>
      </div>

      {/* Location Scope */}
      <div className="p-4 bg-[#0B111B] border border-slate-400/15 rounded-lg space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-300">Opseg lokacija</span>
          <div className="inline-flex items-center p-1 bg-[#131C2B] border border-slate-400/15 rounded-lg">
            <button
              type="button"
              onClick={() => setLocationScope('all')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                locationScope === 'all'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Sve lokacije
            </button>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => setLocationScope('filtered')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  locationScope === 'filtered'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Trenutno filtrirane
              </button>
            )}
            <button
              type="button"
              onClick={() => setLocationScope('selected')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                locationScope === 'selected'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Odabrane lokacije ({combinedSelectedLocations.length})
            </button>
          </div>
        </div>

        {locationScope === 'selected' && (
          <div className="space-y-2.5 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={locationSearch}
                  onChange={(e) => setLocationSearch(e.target.value)}
                  placeholder="Pretraži popis lokacija..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#131C2B] border border-slate-400/20 rounded text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <input
                type="text"
                value={manualCodes}
                onChange={(e) => setManualCodes(e.target.value)}
                placeholder="Ili upišite šifre odvojene zarezom (npr. COUNTER:KARL:2141)"
                className="w-full px-3 py-1.5 text-xs font-mono-tabular bg-[#131C2B] border border-slate-400/20 rounded text-slate-100 placeholder:text-slate-500"
              />
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Odabrano lokacija: {combinedSelectedLocations.length}</span>
              <div className="space-x-3">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      filteredLocationList.map((c) => c.locationId || c.counterId)
                    )
                  }
                  className="text-amber-400 hover:text-amber-300 cursor-pointer"
                >
                  Odaberi prikazane
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedIds([]);
                    setManualCodes('');
                  }}
                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  Očisti sve
                </button>
              </div>
            </div>

            <div className="max-h-40 overflow-y-auto border border-slate-400/15 rounded bg-[#131C2B] divide-y divide-slate-400/10">
              {filteredLocationList.slice(0, 120).map((loc) => {
                const id = loc.locationId || loc.counterId;
                const checked = selectedIds.includes(id);
                return (
                  <label
                    key={id}
                    className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs hover:bg-slate-800/40 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleLocation(id)}
                        className="rounded border-slate-600 bg-[#0B111B] text-amber-500 focus:ring-amber-500"
                      />
                      <span className="font-mono-tabular text-slate-100 truncate">{id}</span>
                      {loc.laneCount > 1 && (
                        <span className="text-[11px] text-slate-400 shrink-0">
                          · {loc.laneCount} trake
                        </span>
                      )}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-400 shrink-0">
                      {loc.latitude.toFixed(3)}, {loc.longitude.toFixed(3)}
                    </span>
                  </label>
                );
              })}
              {filteredLocationList.length === 0 && (
                <div className="py-4 text-center text-xs text-slate-500">
                  Nema lokacija za prikaz.
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 text-xs text-red-200 bg-red-950/60 border border-red-500/30 rounded-lg"
        >
          {error}
        </div>
      )}

      {/* Footer summary + Download CTA */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
        <div className="text-xs text-slate-300 font-mono-tabular">
          {previewLoading ? (
            <span className="text-slate-400">Izračunavanje opsega iz baze...</span>
          ) : preview ? (
            <span>
              Za izvoz spremno:{' '}
              <strong className="text-amber-400">
                {preview.matchedMeasurements.toLocaleString('hr-HR')}
              </strong>{' '}
              zapisa ·{' '}
              <strong className="text-slate-100">
                {preview.matchedLocations.toLocaleString('hr-HR')}
              </strong>{' '}
              lokacija ({preview.matchedCounters.toLocaleString('hr-HR')} brojača/traka)
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={handleDownload}
          disabled={
            downloading ||
            previewLoading ||
            (preview !== null && preview.matchedMeasurements === 0)
          }
          className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-4 h-4" />
          <span>{downloading ? 'Priprema CSV datoteke...' : 'Preuzmi CSV (;)'}</span>
        </button>
      </div>
    </div>
  );
}
