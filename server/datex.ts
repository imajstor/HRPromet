import { XMLParser } from 'fast-xml-parser';
import {
  clusterHacMqSensors,
  formatDirectionLabel,
  formatLaneDisplayLabel,
  normalizeDirectionValue,
  normalizeLaneValue,
  parseCounterMetadata,
  type HacMqSensorInput,
} from './counterMetadata.ts';

export type DatexSourceFeed = 'hac_traffic_data' | 'hc_counters_datex' | 'datex_import';

export interface DatexCharacteristic {
  index: number;
  valueType: string;
  lane: string | null;
  vehicleType: string | null;
  periodSec: number | null;
}

export interface DatexSiteDefinition {
  siteId: string;
  baseCounterId: string;
  sourceFeed: DatexSourceFeed;
  sourceIdentification?: string | null;
  siteIdentification?: string | null;
  measurementSiteName?: string | null;
  title: string | null;
  roadName: string | null;
  direction: string | null;
  directionLabel: string | null;
  latitude: number | null;
  longitude: number | null;
  periodSec: number | null;
  characteristics: DatexCharacteristic[];
}

export interface DatexParsedMeasurement {
  counterId: string;
  sourceCounterId: string;
  baseCounterId: string;
  locationId: string;
  sourceFeed: DatexSourceFeed;
  title: string;
  siteName: string | null;
  description: string;
  roadName: string | null;
  direction: string;
  directionLabel: string;
  lane: string;
  laneLabel: string;
  latitude: number;
  longitude: number;
  refreshRateMs: number | null;
  recordedAt: string;
  recordedEpoch: number;
  flowVehiclesPerHour: number | null;
  speedAvgKmh: number | null;
  headwayAvgM: number | null;
  occupancyPct: number | null;
}

export interface DatexParseResult {
  publicationTypes: string[];
  publicationTime: string | null;
  sites: DatexSiteDefinition[];
  rawMeasurements: Array<{
    siteId: string;
    sourceIdentification?: string | null;
    recordedAt: string;
    recordedEpoch: number;
    latitude: number | null;
    longitude: number | null;
    title: string | null;
    measurementSiteName: string | null;
    roadName: string | null;
    direction: string | null;
    directionLabel: string | null;
    values: Array<{
      index: number | null;
      valueType: string | null;
      lane: string | null;
      direction: string | null;
      vehicleType: string | null;
      flow: number | null;
      speed: number | null;
      headway: number | null;
      occupancy: number | null;
      periodSec: number | null;
    }>;
  }>;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  processEntities: false,
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (tagName) =>
    tagName === 'payloadPublication' ||
    tagName === 'publication' ||
    tagName === 'measurementSiteTable' ||
    tagName === 'measurementSiteRecord' ||
    tagName === 'measurementSpecificCharacteristics' ||
    tagName === 'siteMeasurements' ||
    tagName === 'measuredValue' ||
    tagName === 'elaboratedData' ||
    tagName === 'trafficStatus' ||
    tagName === 'value' ||
    tagName === 'locationContainedInGroup',
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function asObj(val: unknown): Record<string, unknown> | null {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
  return val as Record<string, unknown>;
}

function asFirstObj(val: unknown): Record<string, unknown> | null {
  if (Array.isArray(val)) {
    for (const item of val) {
      const obj = asObj(item);
      if (obj) return obj;
    }
    return null;
  }
  return asObj(val);
}

function asFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim().replace(',', '.');
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  const obj = asObj(val);
  if (obj && '#text' in obj) {
    return asFiniteNumber(obj['#text']);
  }
  return null;
}

function asText(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed || null;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  const obj = asObj(val);
  if (obj && '#text' in obj) {
    return asText(obj['#text']);
  }
  return null;
}

function normalizeXsiType(raw: unknown): string {
  const txt = asText(raw);
  if (!txt) return '';
  const idx = txt.lastIndexOf(':');
  return (idx >= 0 ? txt.slice(idx + 1) : txt).toLowerCase();
}

function extractLocalizedText(node: unknown): string | null {
  if (!node) return null;
  const direct = asText(node);
  if (direct) return direct;

  const obj = asObj(node);
  if (!obj) return null;

  const valuesObj = asObj(obj.values) ?? obj;
  const valueEntries = asArray(valuesObj.value);
  if (valueEntries.length === 0) return null;

  let hrMatch: string | null = null;
  let enMatch: string | null = null;
  let firstMatch: string | null = null;

  for (const entry of valueEntries) {
    const text = asText(entry);
    if (!text) continue;
    if (!firstMatch) firstMatch = text;

    const entryObj = asObj(entry);
    const lang = (
      asText(entryObj?.['@_lang']) ??
      asText(entryObj?.['@_xml:lang']) ??
      ''
    ).toLowerCase();
    if (lang.startsWith('hr') && !hrMatch) hrMatch = text;
    else if (lang.startsWith('en') && !enMatch) enMatch = text;
  }

  return hrMatch ?? enMatch ?? firstMatch;
}

const HR_LAT_MIN = 41.5;
const HR_LAT_MAX = 47.2;
const HR_LON_MIN = 12.8;
const HR_LON_MAX = 20.0;

function rescaleIntoRange(val: number, min: number, max: number): number | null {
  if (val >= min && val <= max) return val;
  if (Math.abs(val) > 90) {
    for (let exp = 1; exp <= 7; exp++) {
      const scaled = val / 10 ** exp;
      if (scaled >= min && scaled <= max) {
        return Number(scaled.toFixed(6));
      }
    }
  }
  return null;
}

/**
 * Validates and normalizes coordinates, recovering decimal-stripped values
 * (e.g. longitude `166016` -> `16.6016`, latitude `458150` -> `45.8150`)
 * inside Croatia's bounding box.
 */
export function normalizeCoordinatePair(
  rawLat: number | null,
  rawLon: number | null
): { latitude: number; longitude: number } | null {
  if (rawLat === null || rawLon === null) return null;
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
  if (rawLat === 0 && rawLon === 0) return null;

  const hrLat = rescaleIntoRange(rawLat, HR_LAT_MIN, HR_LAT_MAX);
  const hrLon = rescaleIntoRange(rawLon, HR_LON_MIN, HR_LON_MAX);
  if (hrLat !== null && hrLon !== null) {
    return { latitude: hrLat, longitude: hrLon };
  }

  // Fallback: standard WGS84 bounds for general imports outside Croatia
  if (rawLat >= -90 && rawLat <= 90 && rawLon >= -180 && rawLon <= 180) {
    return { latitude: rawLat, longitude: rawLon };
  }
  return null;
}

function extractCoordinates(
  node: unknown,
  depth = 0
): { latitude: number; longitude: number } | null {
  if (!node || depth > 12) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = extractCoordinates(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = asObj(node);
  if (!obj) return null;

  const rawLat = asFiniteNumber(obj.latitude ?? obj['@_latitude']);
  const rawLon = asFiniteNumber(obj.longitude ?? obj['@_longitude']);
  const normalized = normalizeCoordinatePair(rawLat, rawLon);
  if (normalized) {
    return normalized;
  }

  const priorityKeys = [
    'pointCoordinates',
    'coordinatesForDisplay',
    'locationForDisplay',
    'pointByCoordinates',
    'point',
    'locationContainedInGroup',
    'location',
    'groupOfLocations',
    'measurementSiteLocation',
    'pertinentLocation',
    'tpegPointLocation',
    'alertCPoint',
    'supplementaryPositionalDescription',
  ];

  for (const key of priorityKeys) {
    if (key in obj) {
      const hit = extractCoordinates(obj[key], depth + 1);
      if (hit) return hit;
    }
  }

  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('@_') || key === '#text' || priorityKeys.includes(key)) continue;
    if (typeof val === 'object' && val !== null) {
      const hit = extractCoordinates(val, depth + 1);
      if (hit) return hit;
    }
  }

  return null;
}

function extractRoadName(node: unknown, depth = 0): string | null {
  if (!node || depth > 10) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = extractRoadName(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = asObj(node);
  if (!obj) return null;

  for (const key of ['roadNumber', 'roadName', 'roadIdentifier']) {
    if (key in obj) {
      const txt = extractLocalizedText(obj[key]) ?? asText(obj[key]);
      if (txt) return txt;
    }
  }

  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('@_') || key === '#text') continue;
    if (typeof val === 'object' && val !== null) {
      const hit = extractRoadName(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function inferRoadNameFromSiteId(siteId: string | null | undefined): string | null {
  if (!siteId) return null;
  const match = siteId.trim().match(/^COUNTER:([A-Z]\d+[A-Z0-9]*|BINA-ISTRA):/i);
  return match ? match[1].toUpperCase() : null;
}

const IGNORED_DIRECTION_VALUES = new Set([
  'unknown',
  'both',
  'alllanescompletecarriageway',
  'singlecarriageway',
  'dualcarriageway',
  'maincarriageway',
  'connectingcarriageway',
  'entrysliproad',
  'exitsliproad',
  'roundabout',
  'undefined',
  'other',
]);

const DATEX_DIRECTION_LABELS: Record<string, string> = {
  aligned: 'Aligned',
  opposite: 'Opposite',
  northbound: 'Sjever',
  southbound: 'Jug',
  eastbound: 'Istok',
  westbound: 'Zapad',
  northeastbound: 'Sjeveroistok',
  northwestbound: 'Sjeverozapad',
  southeastbound: 'Jugoistok',
  southwestbound: 'Jugozapad',
  inboundtowardstown: 'Ulaz u grad',
  outboundfromtown: 'Izlaz iz grada',
  clockwise: 'U smjeru kazaljke',
  anticlockwise: 'Suprotno od kazaljke',
};

function normalizeDatexDirectionText(raw: string | null): {
  code: string;
  label: string;
} | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (IGNORED_DIRECTION_VALUES.has(lower)) return null;
  if (lower === 'aligned' || lower === 'opposite') {
    return { code: lower, label: DATEX_DIRECTION_LABELS[lower] };
  }
  return {
    code: normalizeDirectionValue(trimmed),
    label: DATEX_DIRECTION_LABELS[lower] ?? trimmed,
  };
}

function extractDirectionInfo(
  node: unknown,
  depth = 0
): { direction: string | null; directionLabel: string | null } {
  if (!node || depth > 10) return { direction: null, directionLabel: null };
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = extractDirectionInfo(item, depth + 1);
      if (hit.direction || hit.directionLabel) return hit;
    }
    return { direction: null, directionLabel: null };
  }
  const obj = asObj(node);
  if (!obj) return { direction: null, directionLabel: null };

  // Priority: directionRelativeAtPoint (aligned vs opposite)
  for (const key of [
    'directionRelativeAtPoint',
    'directionRelativeOnLinearSection',
    'alertCDirectionNamed',
    'directionBoundOnLinearSection',
    'directionCompass',
    'affectedCarriagewayAndLanes',
    'carriageway',
    'measurementSide',
  ]) {
    if (key in obj) {
      const rawTxt = extractLocalizedText(obj[key]) ?? asText(obj[key]);
      const normalized = normalizeDatexDirectionText(rawTxt);
      if (normalized) {
        return { direction: normalized.code, directionLabel: normalized.label };
      }
    }
  }

  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('@_') || key === '#text') continue;
    if (typeof val === 'object' && val !== null) {
      const hit = extractDirectionInfo(val, depth + 1);
      if (hit.direction || hit.directionLabel) return hit;
    }
  }
  return { direction: null, directionLabel: null };
}

function extractSourceIdentification(
  node: unknown,
  depth = 0,
  skipKeys: string[] = []
): string | null {
  if (!node || depth > 8) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = extractSourceIdentification(item, depth + 1, skipKeys);
      if (hit) return hit;
    }
    return null;
  }
  const obj = asObj(node);
  if (!obj) return null;

  const direct =
    extractLocalizedText(obj.sourceIdentification) ??
    asText(obj.sourceIdentification) ??
    asText(obj['@_sourceIdentification']);
  if (direct) return direct;

  for (const key of ['source', 'sourceInformation']) {
    if (key in obj && !skipKeys.includes(key)) {
      const hit = extractSourceIdentification(obj[key], depth + 1, skipKeys);
      if (hit) return hit;
    }
  }

  for (const [key, val] of Object.entries(obj)) {
    if (
      key.startsWith('@_') ||
      key === '#text' ||
      key === 'source' ||
      key === 'sourceInformation' ||
      skipKeys.includes(key)
    ) {
      continue;
    }
    if (typeof val === 'object' && val !== null) {
      const hit = extractSourceIdentification(val, depth + 1, skipKeys);
      if (hit) return hit;
    }
  }

  return null;
}

function extractSourceName(
  node: unknown,
  depth = 0,
  skipKeys: string[] = []
): string | null {
  if (!node || depth > 4) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = extractSourceName(item, depth + 1, skipKeys);
      if (hit) return hit;
    }
    return null;
  }
  const obj = asObj(node);
  if (!obj) return null;

  if ('sourceName' in obj) {
    const txt = extractLocalizedText(obj.sourceName);
    if (txt) return txt;
  }

  for (const key of ['source', 'sourceInformation']) {
    if (key in obj && !skipKeys.includes(key)) {
      const hit = extractSourceName(obj[key], depth + 1, skipKeys);
      if (hit) return hit;
    }
  }

  for (const [key, val] of Object.entries(obj)) {
    if (
      key.startsWith('@_') ||
      key === '#text' ||
      key === 'source' ||
      key === 'sourceInformation' ||
      skipKeys.includes(key)
    ) {
      continue;
    }
    if (typeof val === 'object' && val !== null) {
      const hit = extractSourceName(val, depth + 1, skipKeys);
      if (hit) return hit;
    }
  }

  return null;
}

function extractIsoTimestamp(raw: unknown): { iso: string; epoch: number } | null {
  const txt = asText(raw);
  if (!txt) return null;
  const ms = Date.parse(txt);
  if (!Number.isFinite(ms)) return null;
  return {
    iso: new Date(ms).toISOString(),
    epoch: Math.floor(ms / 1000),
  };
}

function extractPeriodSeconds(node: unknown): number | null {
  const obj = asObj(node);
  if (!obj) return null;
  const rawPeriod = asFiniteNumber(
    obj.period ?? obj.measurementPeriod ?? obj.integrationPeriod ?? obj.periodDefault
  );
  if (rawPeriod !== null && rawPeriod > 0) return rawPeriod;

  const durStr = asText(obj.period ?? obj.periodDefault);
  if (durStr) {
    const match = durStr.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
    if (match) {
      const h = Number(match[1] ?? 0);
      const m = Number(match[2] ?? 0);
      const s = Number(match[3] ?? 0);
      const total = h * 3600 + m * 60 + s;
      if (total > 0) return total;
    }
  }
  return null;
}

function extractVehicleType(node: unknown): string | null {
  const obj = asObj(node);
  if (!obj) return null;
  const svc =
    asObj(obj.specificVehicleCharacteristics) ??
    asObj(obj.forVehiclesWithCharacteristicsOf) ??
    obj;
  return asText(svc.vehicleType) ?? asText(svc.vehicleUsage) ?? null;
}

function extractLaneTag(node: unknown): string | null {
  const obj = asObj(node);
  if (!obj) return null;
  const raw =
    asText(obj.specificLane) ??
    asText(obj.laneNumber) ??
    asText(obj.lane) ??
    null;
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (
    lower === 'alllanescompletecarriageway' ||
    lower === 'alllanes' ||
    lower === 'unknown'
  ) {
    return null;
  }
  return normalizeLaneValue(raw);
}

function isDataError(node: Record<string, unknown>): boolean {
  const val = asText(node.dataError) ?? asText(node['@_dataError']);
  if (val && (val.toLowerCase() === 'true' || val === '1')) {
    return true;
  }
  return false;
}

function extractBasicDataMetrics(basicDataNode: unknown): {
  valueType: string | null;
  flow: number | null;
  speed: number | null;
  headway: number | null;
  occupancy: number | null;
  periodSec: number | null;
  lane: string | null;
  direction: string | null;
  vehicleType: string | null;
  dataError: boolean;
} {
  const obj = asObj(basicDataNode);
  if (!obj) {
    return {
      valueType: null,
      flow: null,
      speed: null,
      headway: null,
      occupancy: null,
      periodSec: null,
      lane: null,
      direction: null,
      vehicleType: null,
      dataError: false,
    };
  }

  const mvUnwrapped = asFirstObj(obj.measuredValue) ?? obj;
  const innerBasic =
    asFirstObj(mvUnwrapped.basicData) ??
    asFirstObj(mvUnwrapped.basicDataValue) ??
    asFirstObj(obj.basicData) ??
    asFirstObj(obj.basicDataValue) ??
    mvUnwrapped;

  const xsiType = normalizeXsiType(innerBasic['@_type'] ?? obj['@_type']);
  const periodSec = extractPeriodSeconds(innerBasic) ?? extractPeriodSeconds(obj);
  const lane = extractLaneTag(innerBasic) ?? extractLaneTag(obj);
  const dirInfo = extractDirectionInfo(innerBasic);
  const fallbackDir = dirInfo.direction ?? extractDirectionInfo(obj).direction;
  const vehicleType = extractVehicleType(innerBasic) ?? extractVehicleType(obj);
  const dataError = isDataError(innerBasic) || isDataError(obj);

  let flow: number | null = null;
  let speed: number | null = null;
  let headway: number | null = null;
  let occupancy: number | null = null;

  // Flow extraction
  const vehicleFlowObj = asObj(innerBasic.vehicleFlow) ?? asObj(innerBasic.trafficFlow);
  const rawFlow =
    asFiniteNumber(vehicleFlowObj?.vehicleFlowRate) ??
    asFiniteNumber(innerBasic.vehicleFlowRate) ??
    asFiniteNumber(vehicleFlowObj?.flowRate) ??
    asFiniteNumber(innerBasic.flowRate) ??
    asFiniteNumber(asObj(innerBasic.axleFlow)?.axleFlowRate);
  if (rawFlow !== null && rawFlow >= 0 && rawFlow <= 25000) {
    flow = rawFlow;
  }

  // Speed extraction
  const avgSpeedObj = asObj(innerBasic.averageVehicleSpeed) ?? asObj(innerBasic.trafficSpeed);
  const rawSpeed =
    asFiniteNumber(avgSpeedObj?.speed) ??
    asFiniteNumber(innerBasic.averageVehicleSpeed) ??
    (xsiType.includes('speed') ? asFiniteNumber(innerBasic.speed) : null) ??
    asFiniteNumber(asObj(innerBasic.speed)?.speed);
  if (rawSpeed !== null && rawSpeed > 0 && rawSpeed <= 250) {
    speed = rawSpeed;
  }

  // Headway extraction (distance or time)
  const headwayDistObj = asObj(innerBasic.averageDistanceHeadway);
  const headwayTimeObj = asObj(innerBasic.averageTimeHeadway);
  const trafficHeadwayObj = asObj(innerBasic.trafficHeadway);
  const rawHeadway =
    asFiniteNumber(headwayTimeObj?.duration) ??
    asFiniteNumber(innerBasic.averageTimeHeadway) ??
    asFiniteNumber(trafficHeadwayObj?.averageTimeHeadway) ??
    asFiniteNumber(headwayDistObj?.distance) ??
    asFiniteNumber(innerBasic.averageDistanceHeadway) ??
    asFiniteNumber(trafficHeadwayObj?.averageDistanceHeadway);
  if (rawHeadway !== null && rawHeadway >= 0 && rawHeadway <= 5000) {
    headway = rawHeadway;
  }

  // Occupancy / TrafficConcentration extraction (0-100%)
  const concObj =
    asObj(innerBasic.trafficConcentration) ??
    asObj(innerBasic.concentration) ??
    asObj(innerBasic.occupancy);
  const occObj = asObj(innerBasic.occupancy) ?? asObj(concObj?.occupancy);
  const rawOccupancy =
    asFiniteNumber(occObj?.percentage) ??
    asFiniteNumber(occObj?.occupancyPercentage) ??
    asFiniteNumber(innerBasic.occupancy) ??
    asFiniteNumber(concObj?.percentageOfVehicles) ??
    asFiniteNumber(concObj?.concentration) ??
    (xsiType.includes('concentration') ? asFiniteNumber(innerBasic.percentage) : null);
  if (rawOccupancy !== null && rawOccupancy >= 0 && rawOccupancy <= 100) {
    occupancy = Math.round(rawOccupancy * 10) / 10;
  }

  return {
    valueType:
      xsiType ||
      (flow !== null
        ? 'trafficflow'
        : speed !== null
          ? 'trafficspeed'
          : occupancy !== null
            ? 'trafficconcentration'
            : headway !== null
              ? 'trafficheadway'
              : null),
    flow,
    speed,
    headway,
    occupancy,
    periodSec,
    lane,
    direction: fallbackDir,
    vehicleType,
    dataError,
  };
}

function collectPublications(root: Record<string, unknown>): Record<string, unknown>[] {
  const pubs: Record<string, unknown>[] = [];
  const envelope = asObj(root.Envelope) ?? asObj(root.envelope);
  const soapBody = envelope ? (asObj(envelope.Body) ?? asObj(envelope.body)) : null;
  const unwrappedRoot = soapBody ?? root;
  const logical =
    asObj(unwrappedRoot.d2LogicalModel) ??
    asObj(unwrappedRoot.messageContainer) ??
    unwrappedRoot;

  const typedPubKeys = [
    'measurementSiteTablePublication',
    'measuredDataPublication',
    'elaboratedDataPublication',
    'trafficStatusPublication',
  ];

  for (const p of asArray(logical.payloadPublication)) {
    const obj = asObj(p);
    if (obj) pubs.push(obj);
  }
  for (const key of typedPubKeys) {
    for (const p of asArray(logical[key])) {
      const obj = asObj(p);
      if (obj) pubs.push(obj);
    }
  }
  for (const p of asArray(logical.payload)) {
    const obj = asObj(p);
    if (obj) {
      for (const nested of asArray(obj.publication)) {
        const nObj = asObj(nested);
        if (nObj) pubs.push(nObj);
      }
      for (const key of typedPubKeys) {
        for (const nested of asArray(obj[key])) {
          const nObj = asObj(nested);
          if (nObj) pubs.push(nObj);
        }
      }
      if ('measurementSiteTable' in obj || 'siteMeasurements' in obj || 'elaboratedData' in obj) {
        pubs.push(obj);
      }
    }
  }
  for (const p of asArray(logical.publication)) {
    const obj = asObj(p);
    if (obj) pubs.push(obj);
  }
  if (
    pubs.length === 0 &&
    ('measurementSiteTable' in logical ||
      'siteMeasurements' in logical ||
      'elaboratedData' in logical ||
      'trafficStatus' in logical)
  ) {
    pubs.push(logical);
  }
  return pubs;
}

export function parseDatexXmlDocument(
  xmlText: string,
  sourceFeed: DatexSourceFeed
): DatexParseResult {
  const sanitizedXml = xmlText.replace(/^\uFEFF/, '').trim();
  if (!sanitizedXml) {
    throw new Error('Prazan XML dokument.');
  }
  if (/^<(?:!doctype\s+html|html)\b/i.test(sanitizedXml)) {
    throw new Error('Poslužitelj je vratio HTML stranicu umjesto DATEX II XML-a.');
  }

  const parsed = xmlParser.parse(sanitizedXml) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Neispravan XML dokument.');
  }

  const publications = collectPublications(parsed);
  if (publications.length === 0) {
    throw new Error('XML ne sadrži DATEX II payloadPublication strukturu.');
  }

  const publicationTypes: string[] = [];
  let publicationTime: string | null = null;
  const sites: DatexSiteDefinition[] = [];
  const rawMeasurements: DatexParseResult['rawMeasurements'] = [];

  for (const pub of publications) {
    const pubType = normalizeXsiType(pub['@_type']) || 'unknown';
    publicationTypes.push(pubType);

    const pubTimeParsed = extractIsoTimestamp(pub.publicationTime);
    if (pubTimeParsed && !publicationTime) {
      publicationTime = pubTimeParsed.iso;
    }

    const defaultTime = pubTimeParsed ?? {
      iso: new Date().toISOString(),
      epoch: Math.floor(Date.now() / 1000),
    };

    // 1. MeasurementSiteTablePublication (or embedded measurementSiteTable)
    for (const table of asArray(pub.measurementSiteTable)) {
      const tableObj = asObj(table);
      if (!tableObj) continue;

      for (const rec of asArray(tableObj.measurementSiteRecord)) {
        const recObj = asObj(rec);
        if (!recObj) continue;

        const recSourceId = extractSourceIdentification(recObj);
        const recSourceName = extractSourceName(recObj);
        const recSiteIdentification =
          asText(recObj.measurementSiteIdentification) ?? asText(recObj.id) ?? null;
        const siteId =
          asText(recObj['@_id']) ??
          recSiteIdentification ??
          recSourceId;
        if (!siteId) continue;

        const measurementSiteName = extractLocalizedText(recObj.measurementSiteName);
        const title =
          measurementSiteName ??
          recSourceName ??
          recSiteIdentification ??
          recSourceId ??
          null;
        const coords = extractCoordinates(recObj.measurementSiteLocation);
        const roadName =
          extractRoadName(recObj.measurementSiteLocation) ??
          inferRoadNameFromSiteId(recSourceId ?? siteId);
        const dirInfo = extractDirectionInfo(recObj.measurementSiteLocation ?? recObj);
        const periodSec = extractPeriodSeconds(recObj);
        const parsedBase = parseCounterMetadata(recSourceId ?? siteId);

        const characteristics: DatexCharacteristic[] = [];
        for (const ch of asArray(recObj.measurementSpecificCharacteristics)) {
          const chObj = asObj(ch);
          if (!chObj) continue;
          const idxNum = asFiniteNumber(chObj['@_index'] ?? chObj.index);
          const innerCh = asFirstObj(chObj.measurementSpecificCharacteristics) ?? chObj;
          const valType =
            asText(innerCh.specificMeasurementValueType) ??
            asText(chObj.specificMeasurementValueType) ??
            '';
          if (idxNum === null) continue;
          characteristics.push({
            index: idxNum,
            valueType: valType.toLowerCase(),
            lane: extractLaneTag(innerCh) ?? extractLaneTag(chObj),
            vehicleType: extractVehicleType(innerCh),
            periodSec: extractPeriodSeconds(innerCh),
          });
        }

        sites.push({
          siteId,
          baseCounterId: parsedBase.baseCounterId,
          sourceFeed,
          sourceIdentification: recSourceId,
          siteIdentification: recSiteIdentification,
          measurementSiteName: measurementSiteName ?? title,
          title,
          roadName,
          direction: dirInfo.direction,
          directionLabel: dirInfo.directionLabel,
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          periodSec,
          characteristics,
        });
      }
    }

    // 2. MeasuredDataPublication (siteMeasurements)
    for (const sm of asArray(pub.siteMeasurements)) {
      const smObj = asObj(sm);
      if (!smObj) continue;

      const smSourceId = extractSourceIdentification(smObj, 0, ['measuredValue']);
      const smSourceName = extractSourceName(smObj, 0, ['measuredValue']);
      const siteRefObj = asFirstObj(smObj.measurementSiteReference);
      const siteId =
        asText(siteRefObj?.['@_id']) ??
        asText(siteRefObj?.id) ??
        asText(smObj.measurementSiteReference) ??
        smSourceId ??
        asText(smObj['@_id']);
      if (!siteId) continue;

      const smTime = extractIsoTimestamp(smObj.measurementTimeDefault) ?? defaultTime;
      const inlineCoords = extractCoordinates(smObj.measurementSiteLocation ?? smObj.location);
      const inlineSiteName = extractLocalizedText(smObj.measurementSiteName);
      const inlineTitle = inlineSiteName ?? smSourceName ?? null;
      const inlineRoad = extractRoadName(smObj.measurementSiteLocation ?? smObj.location);
      const inlineDir = extractDirectionInfo(smObj.measurementSiteLocation ?? smObj.location ?? smObj);

      const valuesByCounter = new Map<
        string,
        {
          sourceIdentification: string | null;
          title: string | null;
          values: DatexParseResult['rawMeasurements'][number]['values'];
        }
      >();

      for (const mv of asArray(smObj.measuredValue)) {
        const mvObj = asObj(mv);
        if (!mvObj) continue;

        const idxNum = asFiniteNumber(mvObj['@_index'] ?? mvObj.measuredValueIndex);
        const mvSourceId = extractSourceIdentification(mvObj) ?? smSourceId;
        const mvSourceName = extractSourceName(mvObj) ?? inlineTitle;
        const mvDir = extractDirectionInfo(mvObj);

        const innerNodes =
          mvObj.measuredValue !== undefined ? asArray(mvObj.measuredValue) : [mvObj];

        for (const innerItem of innerNodes) {
          const innerMv = asObj(innerItem);
          if (!innerMv) continue;
          const metrics = extractBasicDataMetrics(innerMv);
          if (metrics.dataError) continue;
          if (
            metrics.flow === null &&
            metrics.speed === null &&
            metrics.headway === null &&
            metrics.occupancy === null
          ) {
            continue;
          }

          const bucketKey = mvSourceId ?? siteId;
          let group = valuesByCounter.get(bucketKey);
          if (!group) {
            group = {
              sourceIdentification: mvSourceId,
              title: mvSourceName,
              values: [],
            };
            valuesByCounter.set(bucketKey, group);
          }

          group.values.push({
            index: idxNum,
            valueType: metrics.valueType,
            lane: metrics.lane,
            direction: metrics.direction ?? mvDir.direction,
            vehicleType: metrics.vehicleType,
            flow: metrics.flow,
            speed: metrics.speed,
            headway: metrics.headway,
            occupancy: metrics.occupancy,
            periodSec: metrics.periodSec,
          });
        }
      }

      for (const group of valuesByCounter.values()) {
        if (group.values.length > 0) {
          rawMeasurements.push({
            siteId,
            sourceIdentification: group.sourceIdentification,
            recordedAt: smTime.iso,
            recordedEpoch: smTime.epoch,
            latitude: inlineCoords?.latitude ?? null,
            longitude: inlineCoords?.longitude ?? null,
            title: group.title,
            measurementSiteName: inlineSiteName ?? group.title,
            roadName: inlineRoad,
            direction: inlineDir.direction,
            directionLabel: inlineDir.directionLabel,
            values: group.values,
          });
        }
      }
    }

    // 3. ElaboratedDataPublication (elaboratedData)
    const elaboratedGrouped = new Map<string, DatexParseResult['rawMeasurements'][number]>();
    for (const ed of asArray(pub.elaboratedData)) {
      const edObj = asObj(ed);
      if (!edObj) continue;
      const basicData = asFirstObj(edObj.basicData) ?? asFirstObj(edObj.basicDataValue) ?? edObj;
      const metrics = extractBasicDataMetrics(basicData);
      if (metrics.dataError) continue;
      if (
        metrics.flow === null &&
        metrics.speed === null &&
        metrics.headway === null &&
        metrics.occupancy === null
      ) {
        continue;
      }

      const locNode =
        basicData.pertinentLocation ??
        basicData.locationReference ??
        edObj.pertinentLocation ??
        edObj.locationReference ??
        edObj.location ??
        basicData.location;
      const coords = extractCoordinates(locNode);
      const roadName = extractRoadName(locNode);
      const dirInfo = extractDirectionInfo(locNode ?? edObj);
      const predefinedRef = asFirstObj(asFirstObj(locNode)?.predefinedLocationReference);
      const edSiteRef =
        asFirstObj(edObj.measurementSiteReference) ??
        asFirstObj(edObj.reference) ??
        asFirstObj(basicData.measurementSiteReference);
      const edSourceId =
        extractSourceIdentification(edObj) ?? extractSourceIdentification(basicData);
      const edSourceName = extractSourceName(edObj) ?? extractSourceName(basicData);
      const siteId =
        edSourceId ??
        asText(predefinedRef?.['@_id']) ??
        asText(edSiteRef?.['@_id']) ??
        asText(edObj['@_id']) ??
        asText(basicData['@_id']) ??
        (coords ? `ELAB_${coords.latitude.toFixed(4)}_${coords.longitude.toFixed(4)}` : null);
      if (!siteId) continue;

      const edTime =
        extractIsoTimestamp(edObj.time) ??
        extractIsoTimestamp(edObj.measurementTimeDefault) ??
        extractIsoTimestamp(basicData.measurementOrCalculationTime) ??
        extractIsoTimestamp(
          asFirstObj(asFirstObj(edObj.validity)?.validityTimeSpecification)?.overallStartTime
        ) ??
        defaultTime;

      const groupKey = `${siteId}::${edTime.epoch}`;
      let entry = elaboratedGrouped.get(groupKey);
      if (!entry) {
        const locObj = asFirstObj(locNode);
        const siteTitle =
          edSourceName ??
          extractLocalizedText(locObj?.locationDescriptor) ??
          edSourceId ??
          extractLocalizedText(locObj?.locationForDisplay) ??
          roadName ??
          null;
        entry = {
          siteId,
          sourceIdentification: edSourceId,
          recordedAt: edTime.iso,
          recordedEpoch: edTime.epoch,
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          title: siteTitle,
          measurementSiteName: siteTitle,
          roadName,
          direction: dirInfo.direction,
          directionLabel: dirInfo.directionLabel,
          values: [],
        };
        elaboratedGrouped.set(groupKey, entry);
      }
      entry.values.push({
        index: asFiniteNumber(edObj['@_index']),
        valueType: metrics.valueType,
        lane: metrics.lane,
        direction: metrics.direction,
        vehicleType: metrics.vehicleType,
        flow: metrics.flow,
        speed: metrics.speed,
        headway: metrics.headway,
        occupancy: metrics.occupancy,
        periodSec: metrics.periodSec,
      });
    }
    for (const entry of elaboratedGrouped.values()) {
      rawMeasurements.push(entry);
    }

    // 4. TrafficStatusPublication (trafficStatus)
    const statusGrouped = new Map<string, DatexParseResult['rawMeasurements'][number]>();
    for (const ts of asArray(pub.trafficStatus)) {
      const tsObj = asObj(ts);
      if (!tsObj) continue;
      const metrics = extractBasicDataMetrics(tsObj);
      if (metrics.dataError) continue;
      if (
        metrics.flow === null &&
        metrics.speed === null &&
        metrics.headway === null &&
        metrics.occupancy === null
      ) {
        continue;
      }
      const locNode = tsObj.pertinentLocation ?? tsObj.locationReference ?? tsObj.location;
      const coords = extractCoordinates(locNode);
      const roadName = extractRoadName(locNode);
      const dirInfo = extractDirectionInfo(locNode ?? tsObj);
      const tsSourceId = extractSourceIdentification(tsObj);
      const tsSourceName = extractSourceName(tsObj);
      const siteId =
        tsSourceId ??
        asText(tsObj['@_id']) ??
        (coords ? `STATUS_${coords.latitude.toFixed(4)}_${coords.longitude.toFixed(4)}` : null);
      if (!siteId) continue;

      const tsTime = extractIsoTimestamp(tsObj.time) ?? defaultTime;
      const groupKey = `${siteId}::${tsTime.epoch}`;
      let entry = statusGrouped.get(groupKey);
      if (!entry) {
        entry = {
          siteId,
          sourceIdentification: tsSourceId,
          recordedAt: tsTime.iso,
          recordedEpoch: tsTime.epoch,
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          title: tsSourceName ?? tsSourceId ?? roadName ?? null,
          measurementSiteName: tsSourceName ?? tsSourceId ?? roadName ?? null,
          roadName,
          direction: dirInfo.direction,
          directionLabel: dirInfo.directionLabel,
          values: [],
        };
        statusGrouped.set(groupKey, entry);
      }
      entry.values.push({
        index: asFiniteNumber(tsObj['@_index']),
        valueType: metrics.valueType,
        lane: metrics.lane,
        direction: metrics.direction,
        vehicleType: metrics.vehicleType,
        flow: metrics.flow,
        speed: metrics.speed,
        headway: metrics.headway,
        occupancy: metrics.occupancy,
        periodSec: metrics.periodSec,
      });
    }
    for (const entry of statusGrouped.values()) {
      rawMeasurements.push(entry);
    }
  }

  return {
    publicationTypes,
    publicationTime,
    sites,
    rawMeasurements,
  };
}

function isHeavyOnlyVehicleType(vehicleType: string | null): boolean {
  if (!vehicleType) return false;
  const lower = vehicleType.toLowerCase();
  return (
    lower !== 'anyvehicle' &&
    lower !== 'allvehicles' &&
    lower !== 'unknown' &&
    (lower.includes('heavy') ||
      lower.includes('lorry') ||
      lower.includes('truck') ||
      lower.includes('bus') ||
      lower.includes('trailer') ||
      lower.includes('articulated'))
  );
}

function getVehiclePriority(vehicleType: string | null): number {
  if (!vehicleType) return 2;
  const lower = vehicleType.toLowerCase();
  if (lower === 'anyvehicle' || lower === 'allvehicles' || lower === 'unknown') {
    return 2;
  }
  return isHeavyOnlyVehicleType(vehicleType) ? 0 : 1;
}

/**
 * Determines whether a site's `index` values represent distinct metric types
 * (e.g. HAC MQ: 1=headway, 2=flow, 3=speed, 4=concentration) rather than physical lanes.
 */
function siteUsesIndicesStrictlyForMetrics(
  characteristics: DatexCharacteristic[],
  values: DatexParseResult['rawMeasurements'][number]['values']
): boolean {
  if (characteristics.some((c) => Boolean(c.lane))) {
    return false;
  }
  if (characteristics.length >= 2) {
    const distinctTypes = new Set(
      characteristics.map((c) => c.valueType).filter(Boolean)
    );
    if (distinctTypes.size === characteristics.length) {
      return true;
    }
    return false;
  }
  // If no site characteristics exist, inspect raw values:
  // If multiple indices report the same metric type (e.g. index 1 & 2 both have flow),
  // or a single value contains multiple metrics, index represents lanes.
  const indexed = values.filter((v) => v.index !== null);
  if (indexed.length >= 2) {
    const flowIndices = indexed.filter((v) => v.flow !== null);
    const speedIndices = indexed.filter((v) => v.speed !== null);
    if (flowIndices.length >= 2 || speedIndices.length >= 2) {
      return false; // multiple lanes reporting flow/speed!
    }
    const multiMetricEntries = indexed.filter(
      (v) => Number(v.flow !== null) + Number(v.speed !== null) + Number(v.occupancy !== null) >= 2
    );
    if (multiMetricEntries.length > 0) {
      return false;
    }
    const types = new Set(indexed.map((v) => v.valueType).filter(Boolean));
    if (types.size === indexed.length && types.size >= 2) {
      return true; // index 1 = flow, index 2 = speed on same carriageway
    }
  }
  return false;
}

export function resolveDatexMeasurements(
  parsed: DatexParseResult,
  siteRegistry: Map<string, DatexSiteDefinition>,
  sourceFeed: DatexSourceFeed
): DatexParsedMeasurement[] {
  const resolved: DatexParsedMeasurement[] = [];

  for (const item of parsed.rawMeasurements) {
    const fallbackLoc = parseCounterMetadata(item.sourceIdentification ?? item.siteId).locationId;
    const site =
      siteRegistry.get(item.siteId) ??
      (item.sourceIdentification ? siteRegistry.get(item.sourceIdentification) : undefined) ??
      siteRegistry.get(fallbackLoc);

    const coords = normalizeCoordinatePair(
      item.latitude ?? site?.latitude ?? null,
      item.longitude ?? site?.longitude ?? null
    );
    if (!coords) continue;

    const effectiveId =
      item.sourceIdentification?.trim() || site?.sourceIdentification?.trim() || item.siteId;

    const charByIndex = new Map<number, DatexCharacteristic>();
    const characteristics = site?.characteristics ?? [];
    for (const ch of characteristics) {
      charByIndex.set(ch.index, ch);
    }

    const parsedBaseMeta = parseCounterMetadata(effectiveId);
    const hasAuthoritativeCroatianLane = Boolean(
      parsedBaseMeta.laneCode && /^\d{2}$/.test(parsedBaseMeta.laneCode)
    );
    const indexIsMetricOnly = siteUsesIndicesStrictlyForMetrics(characteristics, item.values);

    const siteDirection =
      item.direction ??
      site?.direction ??
      normalizeDirectionValue(item.directionLabel ?? site?.directionLabel);

    type BucketAcc = {
      directionKey: string;
      laneKey: string;
      flow: number | null;
      flowPriority: number;
      speed: number | null;
      speedPriority: number;
      headway: number | null;
      occupancy: number | null;
      periodSec: number | null;
    };

    const byDirLane = new Map<string, BucketAcc>();

    for (const val of item.values) {
      const ch = val.index !== null ? charByIndex.get(val.index) : undefined;
      let laneKey = val.lane ?? ch?.lane ?? null;
      if (!laneKey && !hasAuthoritativeCroatianLane && val.index !== null && !indexIsMetricOnly) {
        laneKey = String(Math.trunc(val.index));
      }
      const normalizedLane = laneKey ? normalizeLaneValue(laneKey) : 'total';
      const valDirection = hasAuthoritativeCroatianLane
        ? parsedBaseMeta.direction
        : val.direction
          ? normalizeDirectionValue(val.direction)
          : siteDirection && siteDirection !== 'unknown'
            ? normalizeDirectionValue(siteDirection)
            : '1';

      const vehicleType = val.vehicleType ?? ch?.vehicleType ?? null;
      const priority = getVehiclePriority(vehicleType);
      const periodSec = val.periodSec ?? ch?.periodSec ?? site?.periodSec ?? null;

      const accKey = `${valDirection}::${normalizedLane}`;
      let acc = byDirLane.get(accKey);
      if (!acc) {
        acc = {
          directionKey: valDirection,
          laneKey: normalizedLane,
          flow: null,
          flowPriority: -1,
          speed: null,
          speedPriority: -1,
          headway: null,
          occupancy: null,
          periodSec,
        };
        byDirLane.set(accKey, acc);
      }
      if (acc.periodSec === null && periodSec !== null) {
        acc.periodSec = periodSec;
      }

      if (val.flow !== null && (acc.flow === null || priority > acc.flowPriority)) {
        acc.flow = val.flow;
        acc.flowPriority = priority;
      }
      if (val.speed !== null && (acc.speed === null || priority > acc.speedPriority)) {
        acc.speed = val.speed;
        acc.speedPriority = priority;
      }
      if (val.headway !== null && acc.headway === null) {
        acc.headway = val.headway;
      }
      if (val.occupancy !== null && acc.occupancy === null) {
        acc.occupancy = val.occupancy;
      }
    }

    const roadName =
      item.roadName ??
      site?.roadName ??
      inferRoadNameFromSiteId(effectiveId) ??
      inferRoadNameFromSiteId(item.siteId) ??
      null;
    const siteName =
      item.measurementSiteName ??
      site?.measurementSiteName ??
      item.title ??
      site?.title ??
      null;
    const baseTitle =
      siteName ?? (roadName ? `${roadName} · ${parsedBaseMeta.baseCounterId}` : parsedBaseMeta.baseCounterId);

    if (hasAuthoritativeCroatianLane) {
      // Combine all metrics from this single HC channel (-11, -21, etc.) under its base counterId + (direction, lane)
      let flow: number | null = null;
      let speed: number | null = null;
      let headway: number | null = null;
      let occupancy: number | null = null;
      let periodSec: number | null = site?.periodSec ?? null;
      for (const acc of byDirLane.values()) {
        if (flow === null && acc.flow !== null) flow = acc.flow;
        if (speed === null && acc.speed !== null) speed = acc.speed;
        if (headway === null && acc.headway !== null) headway = acc.headway;
        if (occupancy === null && acc.occupancy !== null) occupancy = acc.occupancy;
        if (periodSec === null && acc.periodSec !== null) periodSec = acc.periodSec;
      }
      if (flow === null && speed === null && occupancy === null) continue;
      if (flow === null) flow = 0;

      // Preserve distinct subchannel key when _0_1_2_3 suffix is present so subchannels stay separate
      const canonicalCounterId = parsedBaseMeta.subChannel
        ? `${parsedBaseMeta.baseCounterId}:${parsedBaseMeta.subChannel}`
        : parsedBaseMeta.baseCounterId;

      const direction = parsedBaseMeta.direction;
      const directionLabel = parsedBaseMeta.directionLabel ?? formatDirectionLabel(direction);
      const lane = parsedBaseMeta.lane;
      const laneLabel = parsedBaseMeta.laneDisplayLabel;

      resolved.push({
        counterId: canonicalCounterId,
        sourceCounterId: effectiveId,
        baseCounterId: parsedBaseMeta.baseCounterId,
        locationId: parsedBaseMeta.locationId,
        sourceFeed,
        title: baseTitle,
        siteName,
        description: roadName
          ? `${roadName} · ${laneLabel} · ${baseTitle}`
          : `${laneLabel} · ${baseTitle}`,
        roadName,
        direction,
        directionLabel,
        lane,
        laneLabel,
        latitude: coords.latitude,
        longitude: coords.longitude,
        refreshRateMs: periodSec !== null ? periodSec * 1000 : null,
        recordedAt: item.recordedAt,
        recordedEpoch: item.recordedEpoch,
        flowVehiclesPerHour: flow,
        speedAvgKmh: speed,
        headwayAvgM: headway,
        occupancyPct: occupancy,
      });
      continue;
    }

    // HAC / generic DATEX II: emit one row per distinct (direction, lane) without overwriting
    const buckets = Array.from(byDirLane.values());
    const specificLanes = buckets.filter((b) => b.laneKey !== 'total');
    const finalBuckets = specificLanes.length > 0 ? specificLanes : buckets;

    for (const acc of finalBuckets) {
      if (acc.flow === null && acc.speed === null && acc.occupancy === null) continue;
      const direction = acc.directionKey || '1';
      const directionLabel = formatDirectionLabel(
        direction,
        item.directionLabel ?? site?.directionLabel ?? null
      );
      const lane = acc.laneKey || 'total';
      const laneLabel = formatLaneDisplayLabel(directionLabel, lane);

      resolved.push({
        counterId: parsedBaseMeta.baseCounterId,
        sourceCounterId: effectiveId,
        baseCounterId: parsedBaseMeta.baseCounterId,
        locationId: parsedBaseMeta.locationId,
        sourceFeed,
        title: baseTitle,
        siteName,
        description: roadName
          ? `${roadName} · ${laneLabel} · ${baseTitle}`
          : `${laneLabel} · ${baseTitle}`,
        roadName,
        direction,
        directionLabel,
        lane,
        laneLabel,
        latitude: coords.latitude,
        longitude: coords.longitude,
        refreshRateMs: acc.periodSec !== null ? acc.periodSec * 1000 : null,
        recordedAt: item.recordedAt,
        recordedEpoch: item.recordedEpoch,
        flowVehiclesPerHour: acc.flow ?? 0,
        speedAvgKmh: acc.speed,
        headwayAvgM: acc.headway,
        occupancyPct: acc.occupancy,
      });
    }
  }

  // Group HAC MQ sensors sharing physical station sections & proximate coordinates
  // so MQ carriageways/lanes map cleanly into directions & lanes.
  if (sourceFeed === 'hac_traffic_data' || resolved.some((r) => /MQ\d+/i.test(r.title))) {
    const mqInputs: HacMqSensorInput[] = [];
    const seenMqIds = new Set<string>();

    // Seed with known HAC siteRegistry entries so sibling MQ sensors cluster consistently
    // even if a snapshot only updates a subset of sites
    for (const s of siteRegistry.values()) {
      if (s.sourceFeed !== 'hac_traffic_data') continue;
      if (!s.title || !/MQ\d+/i.test(s.title)) continue;
      const normCoords = normalizeCoordinatePair(s.latitude, s.longitude);
      if (!normCoords) continue;
      if (seenMqIds.has(s.siteId)) continue;
      seenMqIds.add(s.siteId);
      mqInputs.push({
        counterId: s.siteId,
        title: s.measurementSiteName ?? s.title,
        roadName: s.roadName ?? inferRoadNameFromSiteId(s.siteId),
        latitude: normCoords.latitude,
        longitude: normCoords.longitude,
        explicitDirection: s.direction,
      });
    }

    for (const r of resolved) {
      if (seenMqIds.has(r.counterId)) continue;
      if (!/MQ\d+/i.test(r.title)) continue;
      seenMqIds.add(r.counterId);
      mqInputs.push({
        counterId: r.counterId,
        title: r.siteName ?? r.title,
        roadName: r.roadName,
        latitude: r.latitude,
        longitude: r.longitude,
        explicitDirection:
          r.direction !== '1' && r.direction !== 'unknown' ? r.direction : null,
        explicitLane: r.lane !== 'total' ? r.lane : null,
      });
    }

    const clusters = clusterHacMqSensors(mqInputs);
    for (const r of resolved) {
      const cluster = clusters.get(r.counterId);
      if (!cluster) continue;
      r.locationId = cluster.locationId;
      r.baseCounterId = cluster.locationId;
      r.siteName = cluster.siteName;
      if (r.direction === '1' || r.direction === 'unknown') {
        r.direction = cluster.direction;
        r.directionLabel = cluster.directionLabel;
      }
      if (r.lane === 'total') {
        r.lane = cluster.lane;
      }
      r.laneLabel = formatLaneDisplayLabel(r.directionLabel, r.lane);
      r.description = r.roadName
        ? `${r.roadName} · ${cluster.siteName} · ${r.laneLabel}`
        : `${cluster.siteName} · ${r.laneLabel}`;
    }
  }

  return resolved;
}
