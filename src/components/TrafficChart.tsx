import { useState } from 'react';
import type { IntervalKey } from '../types';
import { classifyFlow } from '../utils/flowIntensity';

export interface ChartPoint {
  label: string;
  bucketStartIso: string;
  avgFlow: number | null;
  avgSpeed: number | null;
  avgOccupancy?: number | null;
  sampleCount: number;
  minFlow?: number | null;
  maxFlow?: number | null;
  estimatedVolume?: number | null;
}

export interface ComparisonSeriesInput {
  id: string;
  label: string;
  barColor: string;
  lineColor: string;
  points: ChartPoint[];
  p85Speed?: number | null;
}

export type SecondaryChartMetric = 'speed' | 'occupancy';

interface TrafficChartProps {
  points: ChartPoint[];
  interval: IntervalKey;
  loading?: boolean;
  p85Speed?: number | null;
  preferVolume?: boolean;
  selectedBucketIso?: string | null;
  onSelectBucket?: (bucketStartIso: string) => void;
  comparisonSeries?: ComparisonSeriesInput[];
}

export function TrafficChart({
  points,
  interval,
  loading,
  p85Speed = null,
  preferVolume = true,
  selectedBucketIso = null,
  onSelectBucket,
  comparisonSeries,
}: TrafficChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [secondaryMetric, setSecondaryMetric] = useState<SecondaryChartMetric>('speed');

  if (loading) {
    return (
      <div className="h-56 w-full bg-[#0B111B]/70 border border-slate-400/10 rounded-lg animate-pulse flex items-center justify-center text-xs text-slate-500">
        Učitavanje vremenske serije...
      </div>
    );
  }

  const isComparison = Boolean(comparisonSeries && comparisonSeries.length >= 2);
  const activeSeriesList: ComparisonSeriesInput[] = isComparison
    ? comparisonSeries!
    : [
        {
          id: 'primary',
          label: 'Odabrani prikaz',
          barColor: '#F59E0B',
          lineColor: '#38BDF8',
          points,
          p85Speed,
        },
      ];

  const baseTimeline = activeSeriesList[0]?.points ?? points;

  const getPrimaryBarValue = (pt: ChartPoint): number | null => {
    if (preferVolume && pt.estimatedVolume !== undefined && pt.estimatedVolume !== null) {
      return pt.estimatedVolume;
    }
    return pt.avgFlow;
  };

  const usesVolume =
    preferVolume &&
    activeSeriesList.some((s) =>
      s.points.some((p) => p.estimatedVolume !== undefined && p.estimatedVolume !== null)
    );

  const hasOccupancyData = activeSeriesList.some((s) =>
    s.points.some((p) => p.avgOccupancy !== undefined && p.avgOccupancy !== null)
  );
  const effectiveSecondaryMetric: SecondaryChartMetric =
    secondaryMetric === 'occupancy' && hasOccupancyData ? 'occupancy' : 'speed';

  const getSecondaryValue = (pt: ChartPoint): number | null => {
    if (effectiveSecondaryMetric === 'occupancy') {
      return pt.avgOccupancy !== undefined && pt.avgOccupancy !== null && pt.avgOccupancy >= 0
        ? pt.avgOccupancy
        : null;
    }
    return pt.avgSpeed !== null && pt.avgSpeed > 0 ? pt.avgSpeed : null;
  };

  const allBarValues = activeSeriesList.flatMap((s) =>
    s.points
      .map(getPrimaryBarValue)
      .filter((v): v is number => v !== null && Number.isFinite(v))
  );
  const allSecondaryValues = activeSeriesList.flatMap((s) =>
    s.points
      .map(getSecondaryValue)
      .filter((v): v is number => v !== null && Number.isFinite(v))
  );

  if (
    baseTimeline.length === 0 ||
    (allBarValues.length === 0 && allSecondaryValues.length === 0)
  ) {
    return (
      <div className="h-56 w-full bg-[#0B111B]/70 border border-slate-400/10 rounded-lg flex flex-col items-center justify-center px-4 text-center">
        <p className="text-sm font-medium text-slate-300">
          Nema zabilježenih mjerenja u ovom vremenskom intervalu
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Podaci se prikupljaju svakih 5 minuta ili možete prebaciti sidrište na zadnje zabilježeno mjerenje.
        </p>
      </div>
    );
  }

  const width = 560;
  const height = 224;
  const padLeft = 46;
  const padRight = 40;
  const padTop = 20;
  const padBottom = 28;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const rawMaxBar = allBarValues.length > 0 ? Math.max(...allBarValues) : 50;
  const maxBar = Math.max(20, Math.ceil((rawMaxBar * 1.15) / 10) * 10);

  let maxSecondary = 100;
  if (effectiveSecondaryMetric === 'occupancy') {
    const rawMaxOcc = allSecondaryValues.length > 0 ? Math.max(...allSecondaryValues) : 30;
    maxSecondary = Math.min(100, Math.max(20, Math.ceil((rawMaxOcc * 1.2) / 10) * 10));
  } else {
    const speedCandidates = [...allSecondaryValues];
    if (!isComparison && p85Speed !== null && p85Speed > 0) {
      speedCandidates.push(p85Speed);
    }
    const rawMaxSpeed = speedCandidates.length > 0 ? Math.max(...speedCandidates) : 100;
    maxSecondary = Math.max(60, Math.ceil((rawMaxSpeed * 1.15) / 10) * 10);
  }

  const slotW = chartW / baseTimeline.length;
  const seriesCount = activeSeriesList.length;
  const groupPadRatio = isComparison ? 0.16 : 0.42;
  const groupW = Math.max(8, slotW * (1 - groupPadRatio));
  const subBarGap = isComparison && seriesCount > 1 ? 2 : 0;
  const subBarW = Math.max(
    4,
    Math.min(22, (groupW - subBarGap * (seriesCount - 1)) / seriesCount)
  );
  const actualGroupW = subBarW * seriesCount + subBarGap * (seriesCount - 1);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
    barVal: Math.round(maxBar * frac),
    secVal: Math.round(maxSecondary * frac),
    y: padTop + chartH - frac * chartH,
  }));

  // Polyline paths per series
  const seriesLines = activeSeriesList.map((s) => {
    const segs: string[][] = [];
    let currentSeg: string[] = [];
    s.points.forEach((pt, i) => {
      const val = getSecondaryValue(pt);
      if (val !== null) {
        const x = padLeft + i * slotW + slotW / 2;
        const y = padTop + chartH - Math.min(1, val / maxSecondary) * chartH;
        currentSeg.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      } else if (currentSeg.length > 0) {
        segs.push(currentSeg);
        currentSeg = [];
      }
    });
    if (currentSeg.length > 0) segs.push(currentSeg);
    return { series: s, segs };
  });

  const p85Y =
    !isComparison &&
    effectiveSecondaryMetric === 'speed' &&
    p85Speed !== null &&
    p85Speed > 0
      ? padTop + chartH - Math.min(1, p85Speed / maxSecondary) * chartH
      : null;

  const isDailyInterval = interval === '1d_15d' || interval === '1d_7d';
  const labelEvery =
    interval === '1h_24h' ? 4 : interval === '1d_15d' ? 3 : interval === '1d_7d' ? 1 : 2;
  const hoveredBucketIso =
    hoveredIdx !== null ? baseTimeline[hoveredIdx]?.bucketStartIso ?? null : null;

  const formatAxisTime = (iso: string, fallback: string): string => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return fallback;
    const d = new Date(ms);
    if (isDailyInterval) {
      return d.toLocaleDateString('hr-HR', { day: '2-digit', month: '2-digit' });
    }
    return d.toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className="select-none space-y-2">
      {/* Legend + Optional Secondary Metric Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {isComparison ? (
            activeSeriesList.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-sm inline-block shrink-0"
                  style={{ backgroundColor: s.barColor }}
                />
                <span
                  className="w-2.5 h-0.5 inline-block shrink-0"
                  style={{ backgroundColor: s.lineColor }}
                />
                <span className="text-slate-200 font-medium">{s.label}</span>
              </span>
            ))
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500/85 inline-block" />
                <span>{usesVolume ? 'Volumen (voz)' : 'Protok (voz/h)'}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`w-3 h-0.5 inline-block ${
                    effectiveSecondaryMetric === 'occupancy' ? 'bg-emerald-400' : 'bg-sky-400'
                  }`}
                />
                <span
                  className={
                    effectiveSecondaryMetric === 'occupancy' ? 'text-emerald-300' : 'text-sky-300'
                  }
                >
                  {effectiveSecondaryMetric === 'occupancy'
                    ? 'Zauzetost (%)'
                    : 'Prosječna brzina (km/h)'}
                </span>
              </span>
              {effectiveSecondaryMetric === 'speed' && p85Speed !== null && p85Speed > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 border-t border-dashed border-violet-400 inline-block" />
                  <span className="font-mono-tabular text-violet-300">V85: {p85Speed} km/h</span>
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {hasOccupancyData && (
            <div
              role="group"
              aria-label="Sekundarna metrika grafikona"
              className="inline-flex items-center p-0.5 bg-[#0B111B] border border-slate-400/15 rounded-md text-[10px]"
            >
              <button
                type="button"
                onClick={() => setSecondaryMetric('speed')}
                className={`px-2 py-0.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  effectiveSecondaryMetric === 'speed'
                    ? 'bg-[#1E293B] text-sky-300 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Brzina
              </button>
              <button
                type="button"
                onClick={() => setSecondaryMetric('occupancy')}
                className={`px-2 py-0.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  effectiveSecondaryMetric === 'occupancy'
                    ? 'bg-[#1E293B] text-emerald-300 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Zauzetost %
              </button>
            </div>
          )}
          {onSelectBucket && (
            <span className="text-[10px] text-slate-500 hidden sm:inline">
              Klik na stupac prikazuje na karti
            </span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-56 overflow-visible"
        role="img"
        aria-label="Grafikon volumena prometa (stupci) i brzine ili zauzetosti (linija)"
      >
        {/* Grid lines & Y-axes */}
        {yTicks.map((tick) => (
          <g key={tick.barVal}>
            <line
              x1={padLeft}
              y1={tick.y}
              x2={width - padRight}
              y2={tick.y}
              stroke="rgba(148, 163, 184, 0.12)"
              strokeDasharray={tick.barVal === 0 ? undefined : '3 3'}
            />
            <text
              x={padLeft - 7}
              y={tick.y + 3.5}
              textAnchor="end"
              fill="#94A3B8"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {tick.barVal}
            </text>
            <text
              x={width - padRight + 7}
              y={tick.y + 3.5}
              textAnchor="start"
              fill={effectiveSecondaryMetric === 'occupancy' ? '#34D399' : '#38BDF8'}
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {tick.secVal}
            </text>
          </g>
        ))}

        <text
          x={padLeft - 6}
          y={10}
          textAnchor="end"
          fill="#64748B"
          fontSize="9"
          fontFamily="JetBrains Mono, monospace"
        >
          {usesVolume ? 'voz' : 'voz/h'}
        </text>
        <text
          x={width - padRight + 6}
          y={10}
          textAnchor="start"
          fill={effectiveSecondaryMetric === 'occupancy' ? '#34D399' : '#38BDF8'}
          fontSize="9"
          fontFamily="JetBrains Mono, monospace"
        >
          {effectiveSecondaryMetric === 'occupancy' ? '%' : 'km/h'}
        </text>

        {/* V85 horizontal dashed reference line (single-series speed mode) */}
        {p85Y !== null && (
          <line
            x1={padLeft}
            y1={p85Y}
            x2={width - padRight}
            y2={p85Y}
            stroke="rgba(167, 139, 250, 0.55)"
            strokeWidth="1.2"
            strokeDasharray="4 4"
            className="pointer-events-none"
          />
        )}

        {/* Volume / Flow Columns (single or side-by-side grouped) */}
        {baseTimeline.map((pt, i) => {
          const xSlotLeft = padLeft + i * slotW;
          const xCenter = xSlotLeft + slotW / 2;
          const groupStartX = xCenter - actualGroupW / 2;
          const isHovered = hoveredIdx === i;
          const isSelected = selectedBucketIso === pt.bucketStartIso;
          const hasSelection = Boolean(selectedBucketIso);
          const showTickLabel = (baseTimeline.length - 1 - i) % labelEvery === 0 || isSelected;

          return (
            <g
              key={pt.bucketStartIso}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              onClick={() => onSelectBucket?.(pt.bucketStartIso)}
              className={onSelectBucket ? 'cursor-pointer' : 'cursor-crosshair'}
            >
              <rect
                x={xSlotLeft}
                y={padTop}
                width={slotW}
                height={chartH}
                fill={
                  isSelected
                    ? 'rgba(245, 158, 11, 0.16)'
                    : isHovered
                      ? 'rgba(245, 158, 11, 0.08)'
                      : 'transparent'
                }
              />

              {activeSeriesList.map((s, sIdx) => {
                const sPt = s.points[i];
                const val = sPt ? getPrimaryBarValue(sPt) : null;
                const bx = groupStartX + sIdx * (subBarW + subBarGap);
                if (val === null) {
                  return (
                    <line
                      key={`${s.id}-empty-${pt.bucketStartIso}`}
                      x1={bx}
                      y1={padTop + chartH - 1}
                      x2={bx + subBarW}
                      y2={padTop + chartH - 1}
                      stroke={isSelected ? '#FBBF24' : 'rgba(148, 163, 184, 0.2)'}
                      strokeWidth={isSelected ? '2.0' : '1.1'}
                    />
                  );
                }

                const barH = (val / maxBar) * chartH;
                const y = padTop + chartH - barH;
                const barColor = isComparison
                  ? s.barColor
                  : sPt?.avgFlow !== null
                    ? classifyFlow(sPt.avgFlow).fillColor
                    : '#F59E0B';

                return (
                  <rect
                    key={`${s.id}-bar-${pt.bucketStartIso}`}
                    x={bx}
                    y={y}
                    width={subBarW}
                    height={Math.max(2, barH)}
                    rx={1.5}
                    fill={barColor}
                    fillOpacity={
                      isSelected ? 1 : isHovered ? 0.95 : hasSelection ? 0.35 : isComparison ? 0.8 : 0.74
                    }
                    stroke={isSelected ? '#FFFFFF' : isHovered ? '#F8FAFC' : 'none'}
                    strokeWidth={isSelected ? 1.4 : isHovered ? 0.9 : 0}
                  />
                );
              })}

              {isSelected && (
                <line
                  x1={xCenter}
                  y1={padTop}
                  x2={xCenter}
                  y2={padTop + chartH}
                  stroke="rgba(251, 191, 36, 0.55)"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                  className="pointer-events-none"
                />
              )}

              {showTickLabel && (
                <text
                  x={xCenter}
                  y={height - 6}
                  textAnchor="middle"
                  fill={isSelected ? '#FBBF24' : isHovered ? '#F1F5F9' : '#64748B'}
                  fontSize="10"
                  fontWeight={isSelected ? '700' : '400'}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {formatAxisTime(pt.bucketStartIso, pt.label)}
                </text>
              )}
            </g>
          );
        })}

        {/* Overlaid Secondary Metric Polylines (Speed or Occupancy %) */}
        {seriesLines.map(({ series, segs }) => {
          const stroke =
            !isComparison && effectiveSecondaryMetric === 'occupancy'
              ? '#34D399'
              : series.lineColor;
          return (
            <g key={`line-group-${series.id}`} className="pointer-events-none">
              {segs.map((seg, idx) =>
                seg.length >= 2 ? (
                  <polyline
                    key={`${series.id}-seg-${idx}`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isComparison ? '2.0' : '2.2'}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={seg.join(' ')}
                  />
                ) : null
              )}
              {series.points.map((pt, i) => {
                const val = getSecondaryValue(pt);
                if (val === null) return null;
                const x = padLeft + i * slotW + slotW / 2;
                const y = padTop + chartH - Math.min(1, val / maxSecondary) * chartH;
                const isHovered = hoveredIdx === i;
                return (
                  <circle
                    key={`${series.id}-dot-${pt.bucketStartIso}`}
                    cx={x}
                    cy={y}
                    r={isHovered ? 4.2 : isComparison ? 2.2 : 2.6}
                    fill={stroke}
                    stroke="#0B111B"
                    strokeWidth="1.2"
                  />
                );
              })}
            </g>
          );
        })}
      </svg>

      {/* Hover inspection bar (single-series or multi-series side-by-side) */}
      {hoveredIdx !== null && hoveredBucketIso && (
        <div className="px-3 py-2 bg-[#0B111B] border border-slate-400/20 rounded-md space-y-1.5 text-xs">
          <div className="font-mono-tabular text-slate-200 font-medium">
            {isDailyInterval
              ? new Date(hoveredBucketIso).toLocaleDateString('hr-HR', {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                })
              : new Date(hoveredBucketIso).toLocaleString('hr-HR', {
                  day: '2-digit',
                  month: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
          </div>

          {isComparison ? (
            <div className="space-y-1 font-mono-tabular">
              {activeSeriesList.map((s) => {
                const pt = s.points[hoveredIdx];
                const hasData =
                  pt && (pt.avgFlow !== null || pt.avgSpeed !== null || pt.avgOccupancy !== null);
                return (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="inline-flex items-center gap-1.5 text-slate-200">
                      <span
                        className="w-2 h-2 rounded-sm inline-block shrink-0"
                        style={{ backgroundColor: s.barColor }}
                      />
                      <span>{s.label}</span>
                    </span>
                    {hasData ? (
                      <span className="text-slate-300 flex flex-wrap items-center gap-2.5">
                        {pt.estimatedVolume !== undefined && pt.estimatedVolume !== null && (
                          <span>
                            <strong className="text-slate-100">{pt.estimatedVolume}</strong> voz
                          </span>
                        )}
                        {pt.avgFlow !== null && (
                          <span>
                            <strong className="text-amber-300">{pt.avgFlow}</strong> voz/h
                          </span>
                        )}
                        {pt.avgSpeed !== null && (
                          <span>
                            <strong className="text-sky-300">{pt.avgSpeed}</strong> km/h
                          </span>
                        )}
                        {pt.avgOccupancy !== undefined && pt.avgOccupancy !== null && (
                          <span>
                            <strong className="text-emerald-300">{pt.avgOccupancy}%</strong> zauz.
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-slate-500">Nema uzoraka</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (() => {
            const pt = baseTimeline[hoveredIdx];
            if (!pt || (pt.avgFlow === null && pt.avgSpeed === null && pt.avgOccupancy === null)) {
              return (
                <div className="text-slate-500">Nema zabilježenih uzoraka u ovom intervalu</div>
              );
            }
            return (
              <div className="flex flex-wrap items-center gap-3 text-slate-300 font-mono-tabular">
                {pt.estimatedVolume !== undefined && pt.estimatedVolume !== null && (
                  <span>
                    Volumen: <strong className="text-slate-100">{pt.estimatedVolume}</strong> voz
                  </span>
                )}
                {pt.avgSpeed !== null && (
                  <span>
                    Brzina: <strong className="text-sky-300">{pt.avgSpeed}</strong> km/h
                  </span>
                )}
                {pt.avgFlow !== null && (
                  <span>
                    Protok:{' '}
                    <strong style={{ color: classifyFlow(pt.avgFlow).textColor }}>
                      {pt.avgFlow}
                    </strong>{' '}
                    voz/h
                  </span>
                )}
                {pt.avgOccupancy !== undefined && pt.avgOccupancy !== null && (
                  <span>
                    Zauzetost:{' '}
                    <strong className="text-emerald-300">{pt.avgOccupancy}%</strong>
                  </span>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
