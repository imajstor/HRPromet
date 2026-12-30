import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import type { DirectionCounterSummary, MapMetricMode, TrafficCounter } from '../types';
import {
  FLOW_CLASSES,
  SPEED_V85_CLASSES,
  V85_SPEED_CLASSES,
  classifyAverageSpeed,
  classifyFlow,
  classifySpeedVsV85,
} from '../utils/flowIntensity';

type BaseLayerMode = 'esri_dark' | 'osm_dark' | 'osm_light';

interface TrafficMapProps {
  counters: TrafficCounter[];
  metricMode: MapMetricMode;
  selectedCounterId: string | null;
  selectedDirection?: string | null;
  onSelectCounter: (counterId: string, preferredDirection?: string) => void;
  onBoundsChange?: (bounds: {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
  }) => void;
  focusRequest?: { counterId: string; ts: number } | null;
  b2bConfigured: boolean;
  onOpenAdmin?: () => void;
  isHistorical?: boolean;
  isBucketSelected?: boolean;
}

interface DirectionalMarkerEntry {
  marker: L.CircleMarker;
  baseLat: number;
  baseLon: number;
  dirIndex: number;
  totalDirs: number;
}

function getDirectionalAppearance(
  dir: Pick<
    DirectionCounterSummary,
    'latestFlow' | 'latestSpeed' | 'intervalAvgFlow' | 'intervalAvgSpeed' | 'p85Speed'
  >,
  metricMode: MapMetricMode,
  isSelected: boolean,
  isBucketSelected: boolean,
  isHistorical: boolean
): {
  fillColor: string;
  strokeColor: string;
  radius: number;
} {
  const hasPointData = dir.latestFlow !== null || dir.latestSpeed !== null;
  if ((isBucketSelected || isHistorical) && !hasPointData) {
    return {
      fillColor: '#64748B',
      strokeColor: isSelected ? '#FFFFFF' : '#0B111B',
      radius: isSelected ? 7.5 : 4.5,
    };
  }

  if (metricMode === 'speed_drop') {
    const speedVal = isBucketSelected
      ? dir.latestSpeed
      : (dir.latestSpeed ?? dir.intervalAvgSpeed);
    const { spec } = classifySpeedVsV85(speedVal, dir.p85Speed);
    return {
      fillColor: spec.fillColor,
      strokeColor: isSelected ? '#FFFFFF' : spec.strokeColor,
      radius: isSelected ? spec.markerRadius + 3 : spec.markerRadius,
    };
  }

  if (metricMode === 'v85') {
    const avgSpeed = isBucketSelected
      ? dir.latestSpeed
      : (dir.intervalAvgSpeed ?? dir.latestSpeed);
    const spec = classifyAverageSpeed(avgSpeed);
    return {
      fillColor: spec.fillColor,
      strokeColor: isSelected ? '#FFFFFF' : spec.strokeColor,
      radius: isSelected ? spec.markerRadius + 3 : spec.markerRadius,
    };
  }

  const flowVal = isBucketSelected
    ? dir.latestFlow
    : (dir.latestFlow ?? dir.intervalAvgFlow);
  const spec = classifyFlow(flowVal);
  return {
    fillColor: spec.fillColor,
    strokeColor: isSelected ? '#FFFFFF' : spec.strokeColor,
    radius: isSelected ? spec.markerRadius + 3 : spec.markerRadius,
  };
}

function computeOffsetLatLng(
  map: L.Map,
  baseLat: number,
  baseLon: number,
  dirIndex: number,
  totalDirs: number
): L.LatLng {
  if (totalDirs <= 1) {
    return L.latLng(baseLat, baseLon);
  }
  const basePt = map.latLngToLayerPoint([baseLat, baseLon]);
  let dx = 0;
  let dy = 0;
  if (totalDirs === 2) {
    // Diagonal pixel separation keeps Direction 1 and Direction 2 distinct at any zoom
    dx = dirIndex === 0 ? -5.5 : 5.5;
    dy = dirIndex === 0 ? -3.0 : 3.0;
  } else {
    const angle = (2 * Math.PI * dirIndex) / totalDirs - Math.PI / 4;
    dx = Math.cos(angle) * 6.5;
    dy = Math.sin(angle) * 6.5;
  }
  return map.layerPointToLatLng(L.point(basePt.x + dx, basePt.y + dy));
}

function buildDirectionalTooltip(
  counter: TrafficCounter,
  activeDir: DirectionCounterSummary,
  metricMode: MapMetricMode,
  isBucketSelected: boolean,
  isHistorical: boolean
): HTMLElement {
  const tooltipEl = document.createElement('div');
  tooltipEl.className = 'text-xs leading-snug min-w-[235px] max-w-[300px]';

  const sourceTag =
    counter.sourceFeed === 'hac_traffic_data'
      ? 'HAC'
      : counter.sourceFeed === 'datex_import'
        ? 'DATEX II'
        : 'HC';
  const baseId = counter.locationId || counter.counterId;
  const displayTitle =
    counter.siteName && counter.siteName !== baseId ? `${counter.siteName} (${baseId})` : baseId;

  const titleEl = document.createElement('div');
  titleEl.className = 'font-mono font-semibold text-slate-100';
  titleEl.textContent = counter.roadName
    ? `[${sourceTag}] ${displayTitle} · ${counter.roadName}`
    : `[${sourceTag}] ${displayTitle}`;
  tooltipEl.appendChild(titleEl);

  const dirHeaderEl = document.createElement('div');
  dirHeaderEl.className = 'mt-1 text-[11px] font-semibold text-amber-300';
  dirHeaderEl.textContent = activeDir.directionLabel;
  tooltipEl.appendChild(dirHeaderEl);

  const hasPointData = activeDir.latestFlow !== null || activeDir.latestSpeed !== null;
  const statsEl = document.createElement('div');
  statsEl.className = 'text-slate-200 mt-0.5 font-mono';
  if ((isBucketSelected || isHistorical) && !hasPointData) {
    statsEl.textContent = isBucketSelected
      ? 'Nema podataka u tom intervalu'
      : 'Nema podataka u presjeku';
  } else {
    const flowTxt =
      activeDir.latestFlow !== null ? `${Math.round(activeDir.latestFlow)} voz/h` : '—';
    const speedTxt =
      activeDir.latestSpeed !== null ? `${activeDir.latestSpeed.toFixed(1)} km/h` : '—';
    const occTxt =
      activeDir.latestOccupancy !== null ? ` · Zauz. ${activeDir.latestOccupancy.toFixed(1)}%` : '';
    statsEl.textContent = `${flowTxt} · ${speedTxt}${occTxt}`;
  }
  tooltipEl.appendChild(statsEl);

  if (activeDir.p85Speed !== null) {
    const v85El = document.createElement('div');
    v85El.className = 'text-[11px] font-mono text-slate-300 mt-0.5';
    const { dropPct } = classifySpeedVsV85(
      isBucketSelected
        ? activeDir.latestSpeed
        : (activeDir.latestSpeed ?? activeDir.intervalAvgSpeed),
      activeDir.p85Speed
    );
    const dropText =
      dropPct !== null
        ? dropPct > 0
          ? ` (-${dropPct.toFixed(1)}%)`
          : ` (+${Math.abs(dropPct).toFixed(1)}%)`
        : '';
    v85El.textContent = `V85: ${activeDir.p85Speed} km/h${dropText}`;
    tooltipEl.appendChild(v85El);
  }

  // Breakdown split by Direction and Lane
  const allDirs = counter.directions && counter.directions.length > 0 ? counter.directions : [activeDir];
  if (allDirs.length > 1 || (activeDir.lanes && activeDir.lanes.length > 1)) {
    const breakdownEl = document.createElement('div');
    breakdownEl.className =
      'mt-1.5 pt-1.5 border-t border-slate-500/30 space-y-1 text-[11px] font-mono text-slate-300';

    for (const d of allDirs) {
      const dirSummaryRow = document.createElement('div');
      const isFocusedDir = d.directionCode === activeDir.directionCode;
      dirSummaryRow.className = isFocusedDir ? 'text-slate-100 font-semibold' : 'text-slate-400';
      const dFlow = d.latestFlow !== null ? `${Math.round(d.latestFlow)} voz/h` : '—';
      const dSpeed = d.latestSpeed !== null ? `${d.latestSpeed.toFixed(0)} km/h` : '—';
      dirSummaryRow.textContent = `${d.directionLabel}: ${dFlow} · ${dSpeed}`;
      breakdownEl.appendChild(dirSummaryRow);

      if (d.lanes && d.lanes.length > 0) {
        for (const lane of d.lanes) {
          const laneRow = document.createElement('div');
          laneRow.className = 'pl-2 text-[10px] text-slate-300/90';
          const laneShort =
            lane.lane === 'total'
              ? 'Ukupno'
              : lane.laneRole
                ? `Trak ${lane.lane} (${lane.laneRole})`
                : `Trak ${lane.lane}`;
          const lFlow = lane.latestFlow !== null ? `${Math.round(lane.latestFlow)} voz/h` : '—';
          const lSpeed = lane.latestSpeed !== null ? `${Math.round(lane.latestSpeed)} km/h` : '—';
          const lOcc =
            lane.latestOccupancy !== null ? ` · ${lane.latestOccupancy.toFixed(0)}%` : '';
          laneRow.textContent = `• ${laneShort}: ${lFlow} · ${lSpeed}${lOcc}`;
          breakdownEl.appendChild(laneRow);
        }
      }
    }
    tooltipEl.appendChild(breakdownEl);
  }

  const classRowEl = document.createElement('div');
  classRowEl.className = 'mt-1.5 flex items-center gap-1.5 text-[11px] font-mono';

  const swatchEl = document.createElement('span');
  swatchEl.className = 'inline-block rounded-full shrink-0';
  swatchEl.style.width = '8px';
  swatchEl.style.height = '8px';

  const classTextEl = document.createElement('span');

  if ((isBucketSelected || isHistorical) && !hasPointData) {
    swatchEl.style.backgroundColor = '#64748B';
    classTextEl.style.color = '#94A3B8';
    classTextEl.textContent = 'Nema podataka u tom intervalu';
  } else if (metricMode === 'speed_drop') {
    const { spec } = classifySpeedVsV85(
      isBucketSelected
        ? activeDir.latestSpeed
        : (activeDir.latestSpeed ?? activeDir.intervalAvgSpeed),
      activeDir.p85Speed
    );
    swatchEl.style.backgroundColor = spec.fillColor;
    classTextEl.style.color = spec.textColor;
    classTextEl.textContent = `Smanjenje: ${spec.rangeText}`;
  } else if (metricMode === 'v85') {
    const avgSpeed = isBucketSelected
      ? activeDir.latestSpeed
      : (activeDir.intervalAvgSpeed ?? activeDir.latestSpeed);
    const avgSpeedSpec = classifyAverageSpeed(avgSpeed);
    swatchEl.style.backgroundColor = avgSpeedSpec.fillColor;
    if (avgSpeedSpec.id === 'lt40') {
      swatchEl.style.border = '1px solid #FCA5A5';
    }
    classTextEl.style.color = avgSpeedSpec.textColor;
    classTextEl.textContent =
      avgSpeed !== null
        ? `Prosječna brzina: ${avgSpeed.toFixed(1)} km/h (${avgSpeedSpec.rangeText})`
        : `Prosječna brzina: ${avgSpeedSpec.rangeText}`;
  } else {
    const flowSpec = classifyFlow(
      isBucketSelected
        ? activeDir.latestFlow
        : (activeDir.latestFlow ?? activeDir.intervalAvgFlow)
    );
    swatchEl.style.backgroundColor = flowSpec.fillColor;
    if (flowSpec.id === 'gt2000') {
      swatchEl.style.border = '1px solid #F87171';
    }
    classTextEl.style.color = flowSpec.textColor;
    classTextEl.textContent = `Klasa: ${flowSpec.rangeText}`;
  }

  classRowEl.appendChild(swatchEl);
  classRowEl.appendChild(classTextEl);
  tooltipEl.appendChild(classRowEl);

  return tooltipEl;
}

export function TrafficMap({
  counters,
  metricMode,
  selectedCounterId,
  selectedDirection = null,
  onSelectCounter,
  onBoundsChange,
  focusRequest,
  b2bConfigured,
  onOpenAdmin,
  isHistorical = false,
  isBucketSelected = false,
}: TrafficMapProps) {
  const [baseLayer, setBaseLayer] = useState<BaseLayerMode>('esri_dark');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const directionalMarkersRef = useRef<DirectionalMarkerEntry[]>([]);
  const onSelectRef = useRef(onSelectCounter);
  const onBoundsRef = useRef(onBoundsChange);

  onSelectRef.current = onSelectCounter;
  onBoundsRef.current = onBoundsChange;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [45.15, 16.0],
      zoom: 7,
      minZoom: 6,
      maxZoom: 18,
      preferCanvas: true,
      zoomControl: true,
    });

    const tileGroup = L.layerGroup().addTo(map);
    const layerGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    tileGroupRef.current = tileGroup;
    layerGroupRef.current = layerGroup;

    const emitBounds = () => {
      if (!onBoundsRef.current) return;
      const b = map.getBounds();
      onBoundsRef.current({
        minLat: Number(b.getSouth().toFixed(4)),
        maxLat: Number(b.getNorth().toFixed(4)),
        minLon: Number(b.getWest().toFixed(4)),
        maxLon: Number(b.getEast().toFixed(4)),
      });
    };

    const syncMarkerOffsets = () => {
      for (const entry of directionalMarkersRef.current) {
        if (entry.totalDirs > 1) {
          entry.marker.setLatLng(
            computeOffsetLatLng(map, entry.baseLat, entry.baseLon, entry.dirIndex, entry.totalDirs)
          );
        }
      }
    };

    map.on('moveend', emitBounds);
    map.on('zoomend', syncMarkerOffsets);

    return () => {
      map.off('moveend', emitBounds);
      map.off('zoomend', syncMarkerOffsets);
      map.remove();
      mapRef.current = null;
      tileGroupRef.current = null;
      layerGroupRef.current = null;
      directionalMarkersRef.current = [];
    };
  }, []);

  useEffect(() => {
    const tileGroup = tileGroupRef.current;
    if (!tileGroup) return;

    tileGroup.clearLayers();

    if (baseLayer === 'esri_dark') {
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
          maxNativeZoom: 16,
          maxZoom: 18,
        }
      ).addTo(tileGroup);

      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 16,
          maxZoom: 18,
        }
      ).addTo(tileGroup);
    } else {
      L.tileLayer('https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; OpenStreetMap France',
        subdomains: 'abc',
        maxNativeZoom: 19,
        maxZoom: 19,
      }).addTo(tileGroup);
    }
  }, [baseLayer]);

  useEffect(() => {
    const layerGroup = layerGroupRef.current;
    const map = mapRef.current;
    if (!layerGroup || !map) return;

    layerGroup.clearLayers();
    directionalMarkersRef.current = [];

    for (const counter of counters) {
      const stationId = counter.locationId || counter.counterId;
      const isStationSelected =
        counter.counterId === selectedCounterId || counter.locationId === selectedCounterId;

      const directionsToRender: DirectionCounterSummary[] =
        counter.directions && counter.directions.length > 0
          ? counter.directions
          : [
              {
                direction: '1',
                directionCode: '1',
                directionLabel: 'Smjer 1',
                latitude: counter.latitude,
                longitude: counter.longitude,
                laneCount: counter.laneCount,
                lastSeenAt: counter.lastSeenAt,
                latestFlow: counter.latestFlow,
                latestSpeed: counter.latestSpeed,
                latestHeadway: counter.latestHeadway,
                latestOccupancy: counter.latestOccupancy,
                latestVolume: counter.latestVolume,
                p85Speed: counter.p85Speed,
                speedDropPct: counter.speedDropPct,
                speedClass: counter.speedClass,
                intervalAvgFlow: counter.intervalAvgFlow,
                intervalAvgSpeed: counter.intervalAvgSpeed,
                intervalAvgOccupancy: counter.intervalAvgOccupancy,
                sampleCount: counter.sampleCount,
                trendPct: counter.trendPct,
                trendDirection: counter.trendDirection,
                sparkline: counter.sparkline,
                lanes: counter.lanes,
              },
            ];

      const totalDirs = directionsToRender.length;

      directionsToRender.forEach((dir, dirIndex) => {
        const baseLat = Number.isFinite(dir.latitude) ? dir.latitude : counter.latitude;
        const baseLon = Number.isFinite(dir.longitude) ? dir.longitude : counter.longitude;
        const offsetPos = computeOffsetLatLng(map, baseLat, baseLon, dirIndex, totalDirs);

        const isDirSelected =
          isStationSelected &&
          (selectedDirection ? dir.directionCode === selectedDirection : dirIndex === 0);

        const style = getDirectionalAppearance(
          dir,
          metricMode,
          isDirSelected,
          isBucketSelected,
          isHistorical
        );

        const marker = L.circleMarker(offsetPos, {
          radius: style.radius,
          fillColor: style.fillColor,
          color: style.strokeColor,
          weight: isDirSelected ? 2.5 : isStationSelected ? 1.8 : 1.2,
          opacity: 1,
          fillOpacity: isDirSelected ? 0.98 : isStationSelected ? 0.92 : 0.85,
        });

        const tooltipEl = buildDirectionalTooltip(
          counter,
          dir,
          metricMode,
          isBucketSelected,
          isHistorical
        );

        marker.bindTooltip(tooltipEl, {
          direction: 'top',
          offset: [0, -6],
          opacity: 0.96,
        });

        marker.on('click', () => {
          onSelectRef.current(stationId, dir.directionCode);
        });

        marker.addTo(layerGroup);
        if (isDirSelected) {
          marker.bringToFront();
        }
        directionalMarkersRef.current.push({
          marker,
          baseLat,
          baseLon,
          dirIndex,
          totalDirs,
        });
      });
    }
  }, [counters, metricMode, selectedCounterId, selectedDirection, isHistorical, isBucketSelected]);

  useEffect(() => {
    if (!focusRequest || !mapRef.current) return;
    const target = counters.find(
      (c) => c.locationId === focusRequest.counterId || c.counterId === focusRequest.counterId
    );
    if (!target) return;
    mapRef.current.setView(
      [target.latitude, target.longitude],
      Math.max(mapRef.current.getZoom(), 11),
      {
        animate: true,
      }
    );
  }, [focusRequest, counters]);

  return (
    <div
      className={`relative w-full h-full min-h-[420px] bg-[#0B111B] ${
        baseLayer === 'osm_dark' ? 'osm-dark-tiles' : ''
      }`}
    >
      <div ref={containerRef} className="w-full h-full" />

      {/* Map base layer switcher */}
      <div
        role="group"
        aria-label="Odabir sloja karte"
        className="pointer-events-auto absolute top-3 right-3 z-[400] inline-flex items-center p-1 bg-[#131C2B]/95 border border-slate-400/20 rounded-lg text-xs"
      >
        {(
          [
            { id: 'esri_dark', label: 'Tamna karta' },
            { id: 'osm_dark', label: 'OSM Tamna' },
            { id: 'osm_light', label: 'OSM Ceste' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setBaseLayer(item.id)}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              baseLayer === item.id
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Dynamic Map Legend */}
      <div className="pointer-events-auto absolute bottom-4 left-4 z-[400] bg-[#131C2B]/95 border border-slate-400/20 rounded-lg px-3.5 py-2.5 text-xs text-slate-300 shadow-lg max-w-[92%]">
        {metricMode === 'flow' ? (
          <>
            <div className="font-medium text-slate-200 mb-2">
              Intenzitet prometa po smjeru (voz/h)
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 font-mono-tabular">
              {FLOW_CLASSES.map((cls) => (
                <span key={cls.id} className="inline-flex items-center gap-1.5">
                  <span
                    className="rounded-full inline-block shrink-0"
                    style={{
                      width: `${cls.legendSizePx}px`,
                      height: `${cls.legendSizePx}px`,
                      backgroundColor: cls.fillColor,
                      border:
                        cls.id === 'gt2000'
                          ? '1.5px solid #F87171'
                          : '1px solid rgba(11, 17, 27, 0.85)',
                    }}
                  />
                  <span className="text-[11px] text-slate-200">{cls.label}</span>
                </span>
              ))}
            </div>
          </>
        ) : metricMode === 'speed_drop' ? (
          <>
            <div className="font-medium text-slate-200 mb-2">
              Smanjenje brzine po smjeru u odnosu na V85
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 font-mono-tabular">
              {SPEED_V85_CLASSES.map((cls) => (
                <span key={cls.id} className="inline-flex items-center gap-1.5">
                  <span
                    className="rounded-full inline-block shrink-0"
                    style={{
                      width: '10px',
                      height: '10px',
                      backgroundColor: cls.fillColor,
                      border:
                        cls.id === 'drop50'
                          ? '1.5px solid #FCA5A5'
                          : '1px solid rgba(11, 17, 27, 0.85)',
                    }}
                  />
                  <span className="text-[11px] text-slate-200">{cls.label}</span>
                </span>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="font-medium text-slate-200 mb-2">
              Prosječna brzina po smjeru (km/h)
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 font-mono-tabular">
              {V85_SPEED_CLASSES.map((cls) => (
                <span key={cls.id} className="inline-flex items-center gap-1.5">
                  <span
                    className="rounded-full inline-block shrink-0"
                    style={{
                      width: '10px',
                      height: '10px',
                      backgroundColor: cls.fillColor,
                      border:
                        cls.id === 'lt40'
                          ? '1.5px solid #FCA5A5'
                          : '1px solid rgba(11, 17, 27, 0.85)',
                    }}
                  />
                  <span className="text-[11px] text-slate-200">{cls.label}</span>
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Empty database overlay */}
      {counters.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-[450] flex items-center justify-center p-6">
          <div className="pointer-events-auto max-w-md bg-[#131C2B]/95 border border-slate-400/20 rounded-xl p-6 text-center">
            <h3 className="font-display text-base font-semibold text-slate-100">
              Nema učitanih brojačkih mjesta
            </h3>
            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
              {b2bConfigured
                ? 'Pozadinsko prikupljanje s b2b.promet-info.hr (DATEX II XML: HAC i HC) uskoro će pohraniti podatke ili trenutni filteri ne odgovaraju niti jednom brojaču.'
                : 'Pristupni podaci za B2B izvore (PROMET_INFO_USERNAME i PROMET_INFO_PASSWORD) još nisu postavljeni na poslužitelju. Možete ih postaviti u tajnama okoline ili uvesti DATEX II XML datoteku u upravljanju sustavom.'}
            </p>
            {onOpenAdmin && (
              <button
                type="button"
                onClick={onOpenAdmin}
                className="mt-4 px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg transition-colors cursor-pointer"
              >
                Otvori sinkronizaciju podataka
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
