import type { SpeedV85ClassId, V85SpeedClassId } from '../types';

export type FlowClassId =
  | 'lt100'
  | 'lt200'
  | 'lt500'
  | 'lt1000'
  | 'lt2000'
  | 'gt2000'
  | 'unknown';

export type FlowClassFilter = 'all' | Exclude<FlowClassId, 'unknown'>;
export type SpeedV85Filter = 'all' | Exclude<SpeedV85ClassId, 'unknown'>;
export type V85SpeedFilter = 'all' | Exclude<V85SpeedClassId, 'unknown'>;

export interface FlowClassSpec {
  id: Exclude<FlowClassId, 'unknown'>;
  label: string;
  rangeText: string;
  fillColor: string;
  strokeColor: string;
  textColor: string;
  markerRadius: number;
  legendSizePx: number;
}

export const FLOW_CLASSES: readonly FlowClassSpec[] = [
  {
    id: 'lt100',
    label: '< 100',
    rangeText: '< 100 voz/h',
    fillColor: '#22C55E',
    strokeColor: '#0B111B',
    textColor: '#4ADE80',
    markerRadius: 5,
    legendSizePx: 8,
  },
  {
    id: 'lt200',
    label: '< 200',
    rangeText: '< 200 voz/h',
    fillColor: '#84CC16',
    strokeColor: '#0B111B',
    textColor: '#A3E635',
    markerRadius: 6.5,
    legendSizePx: 10,
  },
  {
    id: 'lt500',
    label: '< 500',
    rangeText: '< 500 voz/h',
    fillColor: '#FACC15',
    strokeColor: '#0B111B',
    textColor: '#FDE047',
    markerRadius: 8,
    legendSizePx: 12,
  },
  {
    id: 'lt1000',
    label: '< 1000',
    rangeText: '< 1000 voz/h',
    fillColor: '#F97316',
    strokeColor: '#0B111B',
    textColor: '#FB923C',
    markerRadius: 10,
    legendSizePx: 14,
  },
  {
    id: 'lt2000',
    label: '< 2000',
    rangeText: '< 2000 voz/h',
    fillColor: '#EF4444',
    strokeColor: '#0B111B',
    textColor: '#F87171',
    markerRadius: 12,
    legendSizePx: 16,
  },
  {
    id: 'gt2000',
    label: '> 2000',
    rangeText: '> 2000 voz/h',
    fillColor: '#991B1B',
    strokeColor: '#F87171',
    textColor: '#FCA5A5',
    markerRadius: 14.5,
    legendSizePx: 18,
  },
] as const;

const UNKNOWN_FLOW_CLASS = {
  id: 'unknown' as const,
  label: 'Nema podataka',
  rangeText: 'Nema podataka',
  fillColor: '#64748B',
  strokeColor: '#0B111B',
  textColor: '#94A3B8',
  markerRadius: 4.5,
  legendSizePx: 8,
};

export function classifyFlow(
  flow: number | null | undefined
): FlowClassSpec | typeof UNKNOWN_FLOW_CLASS {
  if (flow === null || flow === undefined || !Number.isFinite(flow)) {
    return UNKNOWN_FLOW_CLASS;
  }
  if (flow < 100) return FLOW_CLASSES[0];
  if (flow < 200) return FLOW_CLASSES[1];
  if (flow < 500) return FLOW_CLASSES[2];
  if (flow < 1000) return FLOW_CLASSES[3];
  if (flow < 2000) return FLOW_CLASSES[4];
  return FLOW_CLASSES[5];
}

export interface SpeedV85ClassSpec {
  id: Exclude<SpeedV85ClassId, 'unknown'>;
  label: string;
  rangeText: string;
  fillColor: string;
  strokeColor: string;
  textColor: string;
  markerRadius: number;
}

export const SPEED_V85_CLASSES: readonly SpeedV85ClassSpec[] = [
  {
    id: 'drop50',
    label: '50%',
    rangeText: '≥50% niža brzina od V85',
    fillColor: '#991B1B',
    strokeColor: '#FCA5A5',
    textColor: '#FCA5A5',
    markerRadius: 11,
  },
  {
    id: 'drop35',
    label: '35%',
    rangeText: '35–50% niža brzina od V85',
    fillColor: '#EF4444',
    strokeColor: '#0B111B',
    textColor: '#F87171',
    markerRadius: 9.5,
  },
  {
    id: 'drop20',
    label: '20%',
    rangeText: '20–35% niža brzina od V85',
    fillColor: '#F97316',
    strokeColor: '#0B111B',
    textColor: '#FB923C',
    markerRadius: 8.5,
  },
  {
    id: 'drop10',
    label: '10%',
    rangeText: '10–20% niža brzina od V85',
    fillColor: '#84CC16',
    strokeColor: '#0B111B',
    textColor: '#A3E635',
    markerRadius: 7.5,
  },
  {
    id: 'ok',
    label: '>10%',
    rangeText: '<10% pada od V85 (normalno)',
    fillColor: '#15803D',
    strokeColor: '#0B111B',
    textColor: '#4ADE80',
    markerRadius: 7,
  },
] as const;

const UNKNOWN_SPEED_CLASS = {
  id: 'unknown' as const,
  label: 'Nema V85',
  rangeText: 'Nedovoljno podataka za V85',
  fillColor: '#64748B',
  strokeColor: '#0B111B',
  textColor: '#94A3B8',
  markerRadius: 5,
};

export function classifySpeedVsV85(
  speed: number | null | undefined,
  p85Speed: number | null | undefined
): {
  spec: SpeedV85ClassSpec | typeof UNKNOWN_SPEED_CLASS;
  dropPct: number | null;
} {
  if (
    speed === null ||
    speed === undefined ||
    !Number.isFinite(speed) ||
    speed <= 0 ||
    speed > 250 ||
    p85Speed === null ||
    p85Speed === undefined ||
    !Number.isFinite(p85Speed) ||
    p85Speed <= 0
  ) {
    return { spec: UNKNOWN_SPEED_CLASS, dropPct: null };
  }

  const dropPct = Math.round(((p85Speed - speed) / p85Speed) * 1000) / 10;
  if (dropPct >= 50) return { spec: SPEED_V85_CLASSES[0], dropPct };
  if (dropPct >= 35) return { spec: SPEED_V85_CLASSES[1], dropPct };
  if (dropPct >= 20) return { spec: SPEED_V85_CLASSES[2], dropPct };
  if (dropPct >= 10) return { spec: SPEED_V85_CLASSES[3], dropPct };
  return { spec: SPEED_V85_CLASSES[4], dropPct };
}

export interface V85SpeedClassSpec {
  id: Exclude<V85SpeedClassId, 'unknown'>;
  label: string;
  rangeText: string;
  fillColor: string;
  strokeColor: string;
  textColor: string;
  markerRadius: number;
}

export const V85_SPEED_CLASSES: readonly V85SpeedClassSpec[] = [
  {
    id: 'gt100',
    label: '> 100',
    rangeText: '> 100 km/h (najveća brzina)',
    fillColor: '#15803D',
    strokeColor: '#0B111B',
    textColor: '#4ADE80',
    markerRadius: 8.5,
  },
  {
    id: 'r80_100',
    label: '80–100',
    rangeText: '80–100 km/h',
    fillColor: '#84CC16',
    strokeColor: '#0B111B',
    textColor: '#A3E635',
    markerRadius: 8,
  },
  {
    id: 'r60_80',
    label: '60–80',
    rangeText: '60–80 km/h',
    fillColor: '#F97316',
    strokeColor: '#0B111B',
    textColor: '#FB923C',
    markerRadius: 8,
  },
  {
    id: 'r40_60',
    label: '40–60',
    rangeText: '40–60 km/h',
    fillColor: '#EF4444',
    strokeColor: '#0B111B',
    textColor: '#F87171',
    markerRadius: 9,
  },
  {
    id: 'lt40',
    label: '< 40',
    rangeText: '< 40 km/h (najmanja brzina)',
    fillColor: '#991B1B',
    strokeColor: '#FCA5A5',
    textColor: '#FCA5A5',
    markerRadius: 10,
  },
] as const;

const UNKNOWN_V85_SPEED_CLASS = {
  id: 'unknown' as const,
  label: 'Nema brzine',
  rangeText: 'Nedovoljno podataka za prosječnu brzinu',
  fillColor: '#64748B',
  strokeColor: '#0B111B',
  textColor: '#94A3B8',
  markerRadius: 5,
};

export function classifyAverageSpeed(
  avgSpeed: number | null | undefined
): V85SpeedClassSpec | typeof UNKNOWN_V85_SPEED_CLASS {
  if (
    avgSpeed === null ||
    avgSpeed === undefined ||
    !Number.isFinite(avgSpeed) ||
    avgSpeed <= 0
  ) {
    return UNKNOWN_V85_SPEED_CLASS;
  }
  if (avgSpeed > 100) return V85_SPEED_CLASSES[0];
  if (avgSpeed >= 80) return V85_SPEED_CLASSES[1];
  if (avgSpeed >= 60) return V85_SPEED_CLASSES[2];
  if (avgSpeed >= 40) return V85_SPEED_CLASSES[3];
  return V85_SPEED_CLASSES[4];
}

export const classifyAbsoluteV85 = classifyAverageSpeed;


