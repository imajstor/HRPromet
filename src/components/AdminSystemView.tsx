import { Cpu, Database, Download, RefreshCw, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent } from 'react';
import {
  ApiError,
  createDatabasePublishSnapshot,
  downloadSqliteBackup,
  fetchSyncStatus,
  importDatexXmlSnapshot,
  restoreSqliteBackup,
  triggerEtlReprocess,
  triggerManualSync,
} from '../api';
import type { AuthUser, DataSourceFeed, SyncStatusResponse, TrafficCounter } from '../types';
import { DatabaseExportPanel } from './DatabaseExportPanel';

interface AdminSystemViewProps {
  token: string;
  currentUser: AuthUser;
  counters: TrafficCounter[];
  onDataChanged: () => void;
}

export function AdminSystemView({
  token,
  currentUser,
  counters,
  onDataChanged,
}: AdminSystemViewProps) {
  const [syncStatus, setSyncStatus] = useState<SyncStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importFeed, setImportFeed] = useState<DataSourceFeed>('datex_import');
  const [downloadingDb, setDownloadingDb] = useState(false);
  const [restoringDb, setRestoringDb] = useState(false);
  const [snapshottingDb, setSnapshottingDb] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isAdmin = currentUser.role === 'admin';

  async function loadAll() {
    setLoading(true);
    try {
      const s = await fetchSyncStatus(token);
      setSyncStatus(s);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Greška pri učitavanju statusa sustava.',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
    const timer = window.setInterval(async () => {
      try {
        const s = await fetchSyncStatus(token);
        setSyncStatus(s);
      } catch {
        // ignore transient background refresh failure
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [token]);

  async function handleManualSync() {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await triggerManualSync(token);
      setFeedback({
        type: res.status === 'success' ? 'ok' : 'err',
        text: res.message,
      });
      await loadAll();
      if (res.status === 'success' || res.status === 'partial') {
        onDataChanged();
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Sinkronizacija nije uspjela.',
      });
    } finally {
      setSyncing(false);
    }
  }

  async function handleEtlReprocess() {
    setReprocessing(true);
    setFeedback(null);
    try {
      const res = await triggerEtlReprocess(token);
      setFeedback({
        type: 'ok',
        text: `Podbaze i V85 brzine ponovno su obrađene (${res.buckets15m} 15-min, ${res.buckets1h} satnih, ${res.buckets1d} dnevnih zapisa).`,
      });
      await loadAll();
      onDataChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Obrada podbaza nije uspjela.',
      });
    } finally {
      setReprocessing(false);
    }
  }

  async function handleDatexXmlUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImporting(true);
    setFeedback(null);
    try {
      const xmlText = await file.text();
      const res = await importDatexXmlSnapshot(token, xmlText, importFeed);
      setFeedback({ type: 'ok', text: res.message });
      await loadAll();
      onDataChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof ApiError
            ? err.message
            : 'Uvoz nije uspio. Provjerite je li datoteka valjani DATEX II XML dokument.',
      });
    } finally {
      setImporting(false);
    }
  }

  async function handleDownloadDbBackup() {
    setDownloadingDb(true);
    setFeedback(null);
    try {
      const { blob, filename } = await downloadSqliteBackup(token);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setFeedback({ type: 'ok', text: `Preuzeta sigurnosna kopija baze (${filename}).` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Preuzimanje baze nije uspjelo.',
      });
    } finally {
      setDownloadingDb(false);
    }
  }

  async function handleSavePublishSnapshot() {
    setSnapshottingDb(true);
    setFeedback(null);
    try {
      const res = await createDatabasePublishSnapshot(token);
      setFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Spremanje snimke baze nije uspjelo.',
      });
    } finally {
      setSnapshottingDb(false);
    }
  }

  async function handleRestoreDbUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setRestoringDb(true);
    setFeedback(null);
    try {
      const res = await restoreSqliteBackup(token, file, restoreMode);
      setFeedback({ type: 'ok', text: res.message });
      await loadAll();
      onDataChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Učitavanje .db baze nije uspjelo.',
      });
    } finally {
      setRestoringDb(false);
    }
  }

  function formatLogSource(source: string): string {
    if (source === 'b2b_poll:hac_traffic_data') return 'HAC (5 min)';
    if (source === 'b2b_poll:hc_counters_datex') return 'HC (5 min)';
    if (source === 'manual_poll:hac_traffic_data') return 'Ručno · HAC';
    if (source === 'manual_poll:hc_counters_datex') return 'Ručno · HC';
    if (source === 'datex_import:hac_traffic_data') return 'XML uvoz · HAC';
    if (source === 'datex_import:hc_counters_datex') return 'XML uvoz · HC';
    if (source.startsWith('datex_import')) return 'XML uvoz (DATEX II)';
    if (source.startsWith('b2b_poll')) return 'Automatski (5 min)';
    if (source.startsWith('manual_poll')) return 'Ručna sinkronizacija';
    return source;
  }

  const telemetry = syncStatus?.workerTelemetry;

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-[1200px] mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-100">
            {isAdmin ? 'Sustav prikupljanja i ETL obrada' : 'Status prikupljanja podataka'}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Odvojeni pozadinski proces neprekidno prikuplja podatke s b2b.promet-info.hr svakih 5 minuta, čisti anomalije pri izračunu podbaza (15 min, 1 h, 24 h) i računa V85 referentne brzine.
          </p>
        </div>

        {feedback && (
          <div
            role="status"
            className={`p-3.5 text-xs rounded-lg border ${
              feedback.type === 'ok'
                ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-200'
                : 'bg-red-950/50 border-red-500/30 text-red-200'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Standalone Collector & ETL Worker Status */}
        <section className="bg-[#131C2B] border border-slate-400/15 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-[#0B111B] border border-slate-400/20 rounded-lg text-amber-400">
                <Cpu className="w-4 h-4" />
              </div>
              <div>
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Zasebni proces prikupljanja i ETL obrade (24/7)
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Radi neovisno o web sučelju i prijavi korisnika; sirova baza čuva zadnja 24 sata, dok se podbaze (15 min, 1 h, 24 h) i V85 iz 15-min podbaze trajno pohranjuju.
                </p>
              </div>
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={handleEtlReprocess}
                disabled={reprocessing || loading}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B111B] hover:bg-slate-800 border border-slate-400/20 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${reprocessing ? 'animate-spin' : ''}`} />
                <span>{reprocessing ? 'Obrada podbaza...' : 'Preračunaj podbaze i V85'}</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 border border-slate-400/15 rounded-lg overflow-hidden bg-[#0B111B]">
            <div className="p-3.5 border-r border-b sm:border-b-0 border-slate-400/10">
              <div className="text-[11px] text-slate-400">Status procesa</div>
              <div
                className={`mt-1 text-sm font-semibold font-mono-tabular ${
                  telemetry?.workerAlive ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {telemetry?.workerAlive
                  ? `Aktivan (PID ${telemetry.workerPid ?? '—'})`
                  : 'Čeka signal'}
              </div>
            </div>
            <div className="p-3.5 sm:border-r border-b sm:border-b-0 border-slate-400/10">
              <div className="text-[11px] text-slate-400">Zadnji heartbeat</div>
              <div className="mt-1 font-mono-tabular text-xs font-medium text-slate-200">
                {telemetry?.workerHeartbeatAt
                  ? new Date(telemetry.workerHeartbeatAt).toLocaleTimeString('hr-HR')
                  : '—'}
              </div>
            </div>
            <div className="p-3.5 border-r border-slate-400/10">
              <div className="text-[11px] text-slate-400">Zadnja ETL obrada</div>
              <div className="mt-1 font-mono-tabular text-xs font-medium text-slate-200">
                {telemetry?.lastEtlAt
                  ? new Date(telemetry.lastEtlAt).toLocaleString('hr-HR')
                  : '—'}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] text-slate-400">Odbačene anomalije (u ETL)</div>
              <div className="mt-1 font-mono-tabular text-sm font-semibold text-slate-200">
                {(telemetry?.rejectedOutliersTotal ?? 0).toLocaleString('hr-HR')}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 border border-slate-400/15 rounded-lg overflow-hidden bg-[#0B111B]">
            <div className="p-3.5 border-r border-b sm:border-b-0 border-slate-400/10">
              <div className="text-[11px] text-slate-400">Sirova baza (5 min · zadnja 24 h)</div>
              <div className="mt-1 font-mono-tabular text-base font-semibold text-slate-100">
                {(telemetry?.subDbCounts.raw ?? syncStatus?.totalMeasurements ?? 0).toLocaleString(
                  'hr-HR'
                )}
              </div>
            </div>
            <div className="p-3.5 sm:border-r border-b sm:border-b-0 border-slate-400/10">
              <div className="text-[11px] text-slate-400">Podbaza 15 min</div>
              <div className="mt-1 font-mono-tabular text-base font-semibold text-amber-400">
                {(telemetry?.subDbCounts.m15 ?? 0).toLocaleString('hr-HR')}
              </div>
            </div>
            <div className="p-3.5 border-r border-slate-400/10">
              <div className="text-[11px] text-slate-400">Podbaza 1 sat</div>
              <div className="mt-1 font-mono-tabular text-base font-semibold text-sky-300">
                {(telemetry?.subDbCounts.h1 ?? 0).toLocaleString('hr-HR')}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] text-slate-400">Podbaza 24 sata</div>
              <div className="mt-1 font-mono-tabular text-base font-semibold text-emerald-300">
                {(telemetry?.subDbCounts.d1 ?? 0).toLocaleString('hr-HR')}
              </div>
            </div>
          </div>
        </section>

        {/* Data collection summary */}
        <section className="bg-[#131C2B] border border-slate-400/15 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Izvori podataka: DATEX II XML (HAC + Hrvatske ceste)
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Sustav sekvencijalno (jedan za drugim, s pauzom i automatskim ponavljanjem) dohvaća i spaja podatke s dva B2B DATEX II XML izvora na poslužitelju b2b.promet-info.hr.
              </p>
            </div>

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={syncing || loading}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? 'Sinkronizacija...' : 'Sinkroniziraj B2B sada'}</span>
                </button>

                <select
                  value={importFeed}
                  onChange={(e) => setImportFeed(e.target.value as DataSourceFeed)}
                  aria-label="Ciljani izvor za ručni DATEX II XML uvoz"
                  className="px-2.5 py-2 text-xs bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="datex_import">Opći DATEX II uvoz</option>
                  <option value="hac_traffic_data">HAC (trafficData)</option>
                  <option value="hc_counters_datex">HC (counters.datex)</option>
                </select>

                <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 bg-[#0B111B] hover:bg-slate-800 border border-slate-400/20 rounded-lg transition-colors cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{importing ? 'Uvoz...' : 'Uvezi DATEX II XML'}</span>
                  <input
                    type="file"
                    accept=".xml,.datex,application/xml,text/xml"
                    onChange={handleDatexXmlUpload}
                    disabled={importing}
                    className="sr-only"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(
              syncStatus?.sources ?? [
                {
                  id: 'hac_traffic_data' as const,
                  name: 'HAC Traffic Data (DATEX II XML)',
                  operator: 'HAC' as const,
                  url: 'https://b2b.promet-info.hr/dc/b2b.hac.trafficData',
                  siteTableUrl: 'https://b2b.promet-info.hr/dc/b2b.hac.measurementSiteTableData',
                  format: 'DATEX II XML' as const,
                  countersCount: 0,
                  sitesCount: 0,
                  lastSync: null,
                },
                {
                  id: 'hc_counters_datex' as const,
                  name: 'HC Brojači prometa (DATEX II XML)',
                  operator: 'HC' as const,
                  url: 'https://b2b.promet-info.hr/dc/b2b.counters.datex',
                  siteTableUrl: null,
                  format: 'DATEX II XML' as const,
                  countersCount: 0,
                  sitesCount: 0,
                  lastSync: null,
                },
              ]
            ).map((src) => (
              <div
                key={src.id}
                className="p-4 bg-[#0B111B] border border-slate-400/15 rounded-lg space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`px-2 py-0.5 text-[11px] font-mono-tabular font-semibold rounded border shrink-0 ${
                        src.operator === 'HAC'
                          ? 'bg-sky-500/15 border-sky-400/30 text-sky-300'
                          : 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                      }`}
                    >
                      {src.operator}
                    </span>
                    <span className="text-xs font-semibold text-slate-100 truncate">
                      {src.name}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-slate-300 shrink-0">
                    {src.countersCount} brojača
                    {typeof src.sitesCount === 'number' && src.sitesCount > 0
                      ? ` · ${src.sitesCount} lok.`
                      : ''}
                  </span>
                </div>
                <div className="text-[11px] font-mono-tabular text-slate-400 break-all space-y-0.5">
                  <div>{src.url}</div>
                  {src.siteTableUrl && (
                    <div className="text-slate-500">Lokacije: {src.siteTableUrl}</div>
                  )}
                </div>
                <div className="text-[11px] text-slate-400 flex items-center justify-between gap-2 pt-1 border-t border-slate-400/10">
                  <span
                    className="truncate"
                    title={src.lastSync ? src.lastSync.message : undefined}
                  >
                    {src.lastSync ? src.lastSync.message : 'Još nema sinkronizacije'}
                  </span>
                  {src.lastSync && (
                    <span
                      className={`shrink-0 font-medium ${
                        src.lastSync.status === 'success' ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {new Date(src.lastSync.finished_at).toLocaleTimeString('hr-HR')}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 border border-slate-400/15 rounded-lg overflow-hidden">
            <div className="p-4 border-r border-b sm:border-b-0 border-slate-400/15">
              <div className="text-xs text-slate-400">B2B konfiguracija</div>
              <div
                className={`mt-1 text-sm font-semibold ${
                  syncStatus?.b2bConfigured ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {syncStatus?.b2bConfigured ? 'Postavljena na poslužitelju' : 'Nedostaju tajne'}
              </div>
            </div>
            <div className="p-4 sm:border-r border-b sm:border-b-0 border-slate-400/15">
              <div className="text-xs text-slate-400">Brojača u bazi</div>
              <div className="mt-1 font-mono-tabular text-lg font-semibold text-slate-100">
                {syncStatus?.totalCounters ?? 0}
              </div>
            </div>
            <div className="p-4 border-r border-slate-400/15">
              <div className="text-xs text-slate-400">Pohranjenih mjerenja</div>
              <div className="mt-1 font-mono-tabular text-lg font-semibold text-slate-100">
                {(syncStatus?.totalMeasurements ?? 0).toLocaleString('hr-HR')}
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-slate-400">Zadnje mjerenje</div>
              <div className="mt-1 font-mono-tabular text-xs font-medium text-slate-200">
                {syncStatus?.latestMeasurementAt
                  ? new Date(syncStatus.latestMeasurementAt).toLocaleString('hr-HR')
                  : 'Nema podataka'}
              </div>
            </div>
          </div>

          {!syncStatus?.b2bConfigured && (
            <div className="p-3.5 bg-[#0B111B] border border-slate-400/15 rounded-lg text-xs text-slate-300 leading-relaxed">
              Za automatsko preuzimanje s B2B sučelja postavite poslužiteljske tajne{' '}
              <span className="font-mono-tabular text-amber-300">PROMET_INFO_USERNAME</span> i{' '}
              <span className="font-mono-tabular text-amber-300">PROMET_INFO_PASSWORD</span> (ili{' '}
              <span className="font-mono-tabular text-amber-300">PROMET_INFO_BEARER_TOKEN</span>) u
              postavkama okoline. Do tada možete ručno uvesti preuzetu DATEX II XML datoteku.
            </div>
          )}

          {/* Sync logs table */}
          <div>
            <h3 className="text-xs font-semibold text-slate-300 mb-2.5">
              Povijest prikupljanja (zadnjih 25 izvršavanja)
            </h3>
            <div className="overflow-x-auto border border-slate-400/15 rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-[#0B111B] text-slate-400 border-b border-slate-400/15">
                  <tr>
                    <th className="py-2.5 px-3 text-left font-medium">Vrijeme</th>
                    <th className="py-2.5 px-3 text-left font-medium">Izvor</th>
                    <th className="py-2.5 px-3 text-left font-medium">Status</th>
                    <th className="py-2.5 px-3 text-right font-medium">Brojača</th>
                    <th className="py-2.5 px-3 text-right font-medium">Novih zapisa</th>
                    <th className="py-2.5 px-3 text-left font-medium">Poruka</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-400/10">
                  {(syncStatus?.recentLogs ?? []).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-800/40">
                      <td className="py-2 px-3 font-mono-tabular text-slate-300 whitespace-nowrap">
                        {new Date(log.finished_at).toLocaleString('hr-HR')}
                      </td>
                      <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                        {formatLogSource(log.source)}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={
                            log.status === 'success'
                              ? 'text-emerald-400'
                              : log.status === 'auth_missing'
                                ? 'text-amber-400'
                                : 'text-red-400'
                          }
                        >
                          {log.status === 'success'
                            ? 'Uspješno'
                            : log.status === 'auth_missing'
                              ? 'Bez B2B tajni'
                              : 'Greška'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono-tabular text-slate-200">
                        {log.counters_updated}
                      </td>
                      <td className="py-2 px-3 text-right font-mono-tabular text-amber-400">
                        {log.measurements_inserted}
                      </td>
                      <td className="py-2 px-3 text-slate-400 max-w-md truncate" title={log.message}>
                        {log.message}
                      </td>
                    </tr>
                  ))}
                  {(!syncStatus || syncStatus.recentLogs.length === 0) && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        Još nema zabilježenih izvršavanja prikupljanja.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* Database Backup, Restore & Publish Snapshot (Admin) */}
        {isAdmin && (
          <section className="bg-[#131C2B] border border-slate-400/15 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-[#0B111B] border border-slate-400/20 rounded-lg text-amber-400">
                  <Database className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    Sigurnosna kopija, prijenos i zadržavanje baze (.db)
                  </h2>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed max-w-3xl">
                    Preuzmite cjelovitu SQLite bazu (brojači, sirova mjerenja, 15m/1h/24h podbaze, V85 i korisnici) ili je vratite/spojite nakon ponovne objave aplikacije. Postojeća baza u radnom prostoru automatski se sprema u snimku za sljedeću objavu, bez prebrisivanja već postojeće baze na trajnim poslužiteljima.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadDbBackup}
                  disabled={downloadingDb || restoringDb}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{downloadingDb ? 'Priprema .db kopije...' : 'Preuzmi bazu (.db)'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleSavePublishSnapshot}
                  disabled={snapshottingDb || restoringDb}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B111B] hover:bg-slate-800 border border-slate-400/20 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${snapshottingDb ? 'animate-spin' : ''}`} />
                  <span>{snapshottingDb ? 'Spremanje snimke...' : 'Osvježi snimku za objavu'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={restoreMode}
                  onChange={(e) => setRestoreMode(e.target.value as 'merge' | 'replace')}
                  aria-label="Način vraćanja baze podataka"
                  className="px-2.5 py-2 text-xs bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="merge">Spoji s postojećom bazom</option>
                  <option value="replace">Zamijeni cijelu bazu</option>
                </select>

                <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 bg-[#0B111B] hover:bg-slate-800 border border-slate-400/20 rounded-lg transition-colors cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{restoringDb ? 'Učitavanje baze...' : 'Učitaj bazu (.db)'}</span>
                  <input
                    type="file"
                    accept=".db,.sqlite,.sqlite3,application/x-sqlite3,application/octet-stream"
                    onChange={handleRestoreDbUpload}
                    disabled={restoringDb}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>
          </section>
        )}

        {/* Full Database & Sub-Database CSV Export */}
        <section className="bg-[#131C2B] border border-slate-400/15 rounded-xl p-6">
          <DatabaseExportPanel token={token} availableLocations={counters} />
        </section>
      </div>
    </div>
  );
}
