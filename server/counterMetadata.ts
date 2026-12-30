export interface ParsedCounterMetadata {
  counterId: string;
  baseCounterId: string;
  locationId: string;
  counterNumber: string | null;
  laneCode: string | null;
  subChannel: string | null;
  direction: string;
  directionCode: string | null;
  directionLabel: string | null;
  lane: string;
  laneDigit: string | null;
  laneRole: string | null;
  laneDisplayLabel: string;
}

export function normalizeDirectionValue(raw: string | null | undefined): string {
  if (!raw) return 'unknown';
  const trimmed = raw.trim();
  if (!trimmed) return 'unknown';
  const lower = trimmed.toLowerCase();
  if (lower === '1' || lower === 'a' || lower === 'smjer 1' || lower === 'smjer a') return '1';
  if (lower === '2' || lower === 'b' || lower === 'smjer 2' || lower === 'smjer b') return '2';
  if (lower === 'aligned' || lower === 'positive' || lower === 'same') return 'aligned';
  if (lower === 'opposite' || lower === 'negative' || lower === 'reverse') return 'opposite';
  return lower;
}

export function formatDirectionLabel(
  direction: string,
  explicitLabel?: string | null
): string {
  const cleanExplicit = explicitLabel?.trim();
  switch (direction) {
    case '1':
      return 'Smjer 1';
    case '2':
      return 'Smjer 2';
    case 'aligned':
      return cleanExplicit &&
        cleanExplicit.toLowerCase() !== 'aligned' &&
        cleanExplicit.toLowerCase() !== 'opposite'
        ? `Smjer 1 (${cleanExplicit})`
        : 'Smjer 1 (Aligned)';
    case 'opposite':
      return cleanExplicit &&
        cleanExplicit.toLowerCase() !== 'aligned' &&
        cleanExplicit.toLowerCase() !== 'opposite'
        ? `Smjer 2 (${cleanExplicit})`
        : 'Smjer 2 (Opposite)';
    case 'unknown':
      return cleanExplicit || 'Smjer 1';
    default:
      return cleanExplicit || `Smjer ${direction}`;
  }
}

export function normalizeLaneValue(raw: string | null | undefined): string {
  if (!raw) return 'total';
  const trimmed = raw.trim().toLowerCase();
  if (
    !trimmed ||
    trimmed === 'total' ||
    trimmed === 'all' ||
    trimmed === 'alllanes' ||
    trimmed === 'alllanescompletecarriageway' ||
    trimmed === 'unknown'
  ) {
    return 'total';
  }
  const m = trimmed.match(/(\d+)/);
  if (m) return String(Number.parseInt(m[1], 10));
  return trimmed;
}

export function decodeLaneRole(laneDigit: string): string {
  switch (laneDigit) {
    case '1':
      return 'Vozni trak';
    case '2':
      return 'Pretjecajni trak';
    case '3':
      return 'Dodatni trak (3)';
    case '4':
      return 'Zaustavni / trak (4)';
    default:
      return laneDigit === 'total' ? 'Ukupni presjek' : `Trak ${laneDigit}`;
  }
}

export function formatLaneDisplayLabel(
  directionLabel: string | null,
  lane: string,
  laneCode?: string | null,
  subChannel?: string | null
): string {
  const role = decodeLaneRole(lane);
  const codePart = laneCode ? ` (${laneCode})` : '';
  const subTag = subChannel ? ` [${subChannel}]` : '';
  if (lane === 'total') {
    return `${directionLabel ? `${directionLabel} · ` : ''}Ukupni presjek${subTag}`;
  }
  const dirPart = directionLabel ? `${directionLabel} · ` : '';
  return `${dirPart}Trak ${lane} - ${role}${codePart}${subTag}`;
}

export function decodeDirection(dirDigit: string): {
  direction: string;
  directionCode: string;
  directionLabel: string;
} {
  if (dirDigit === '1') {
    return { direction: '1', directionCode: '1', directionLabel: 'Smjer 1' };
  }
  if (dirDigit === '2') {
    return { direction: '2', directionCode: '2', directionLabel: 'Smjer 2' };
  }
  const normalized = normalizeDirectionValue(dirDigit);
  return {
    direction: normalized,
    directionCode: normalized,
    directionLabel: formatDirectionLabel(normalized),
  };
}

export interface CounterMetadataHints {
  locationId?: string | null;
  baseCounterId?: string | null;
  direction?: string | null;
  lane?: string | null;
  directionLabel?: string | null;
  laneLabel?: string | null;
}

/**
 * Parses counter IDs such as:
 * - COUNTER:KARL:4003-21 -> baseCounterId COUNTER:KARL:4003, counterNumber 4003, direction '2', lane '1' (Vozni)
 * - COUNTER:KARL:4003-12 -> baseCounterId COUNTER:KARL:4003, direction '1', lane '2' (Pretjecajni)
 * - DUGO:_3011- 21 -> baseCounterId DUGO:_3011, direction '2', lane '1'
 * - SVIL:_4002-21_0_1_2_3 -> baseCounterId SVIL:_4002, direction '2', lane '1', subChannel '0_1_2_3'
 * - HAC_SITE_101-L1 -> baseCounterId HAC_SITE_101, lane '1'
 */
export function parseCounterMetadata(
  counterId: string,
  hints?: CounterMetadataHints
): ParsedCounterMetadata {
  const trimmed = counterId.trim();
  const lastColon = trimmed.lastIndexOf(':');
  const lastDash = trimmed.lastIndexOf('-');

  let baseCounterId = hints?.baseCounterId?.trim() || hints?.locationId?.trim() || trimmed;
  let locationId = hints?.locationId?.trim() || baseCounterId;
  let laneCode: string | null = null;
  let subChannel: string | null = null;

  if (lastDash > lastColon && lastDash < trimmed.length - 1) {
    const rawPrefix = trimmed.slice(0, lastDash).trim();
    const rawSuffix = trimmed.slice(lastDash + 1).replace(/\s+/g, '').trim();
    const twoDigitMatch = rawSuffix.match(/^(\d{2})(?:_(.+))?$/);
    if (twoDigitMatch) {
      if (rawPrefix) {
        if (!hints?.baseCounterId?.trim()) baseCounterId = rawPrefix;
        if (!hints?.locationId?.trim()) locationId = rawPrefix;
      }
      laneCode = twoDigitMatch[1];
      subChannel = twoDigitMatch[2] ?? null;
    } else if (/^L\d{1,2}$/i.test(rawSuffix)) {
      if (rawPrefix) {
        if (!hints?.baseCounterId?.trim()) baseCounterId = rawPrefix;
        if (!hints?.locationId?.trim()) locationId = rawPrefix;
      }
      laneCode = rawSuffix.toUpperCase();
    }
  }

  const numMatch = baseCounterId.match(/(\d{4,5})$/);
  const counterNumber = numMatch ? numMatch[1] : null;

  // Authoritative 2-digit Croatian HC suffix (-11, -12, -21, -22, etc.)
  if (laneCode && /^\d{2}$/.test(laneCode)) {
    const dirDigit = laneCode[0];
    const laneDigit = laneCode[1];
    const dirInfo = decodeDirection(dirDigit);
    const direction = hints?.direction ? normalizeDirectionValue(hints.direction) : dirInfo.direction;
    const lane = hints?.lane ? normalizeLaneValue(hints.lane) : laneDigit;
    const directionLabel = formatDirectionLabel(direction, hints?.directionLabel);
    const laneRole = decodeLaneRole(lane);

    return {
      counterId: trimmed,
      baseCounterId,
      locationId,
      counterNumber,
      laneCode,
      subChannel,
      direction,
      directionCode: direction,
      directionLabel,
      lane,
      laneDigit: lane !== 'total' ? lane : null,
      laneRole,
      laneDisplayLabel: formatLaneDisplayLabel(directionLabel, lane, laneCode, subChannel),
    };
  }

  // DATEX II lane suffix (-L1, -L2) or explicit direction/lane hints
  if (laneCode || hints?.direction || hints?.lane) {
    const datexLaneMatch = laneCode?.match(/^L(\d{1,2})$/i);
    const lane = hints?.lane
      ? normalizeLaneValue(hints.lane)
      : datexLaneMatch
        ? String(Number.parseInt(datexLaneMatch[1], 10))
        : 'total';
    const direction = hints?.direction
      ? normalizeDirectionValue(hints.direction)
      : hints?.directionLabel
        ? normalizeDirectionValue(hints.directionLabel)
        : '1';
    const directionLabel = formatDirectionLabel(direction, hints?.directionLabel);
    const laneRole = decodeLaneRole(lane);

    return {
      counterId: trimmed,
      baseCounterId,
      locationId,
      counterNumber,
      laneCode,
      subChannel,
      direction,
      directionCode: direction,
      directionLabel,
      lane,
      laneDigit: lane !== 'total' ? lane : null,
      laneRole,
      laneDisplayLabel:
        hints?.laneLabel?.trim() || formatLaneDisplayLabel(directionLabel, lane, laneCode, subChannel),
    };
  }

  const direction = hints?.directionLabel
    ? normalizeDirectionValue(hints.directionLabel)
    : '1';
  const directionLabel = formatDirectionLabel(direction, hints?.directionLabel);
  return {
    counterId: trimmed,
    baseCounterId,
    locationId,
    counterNumber,
    laneCode: null,
    subChannel: null,
    direction,
    directionCode: direction,
    directionLabel,
    lane: 'total',
    laneDigit: null,
    laneRole: 'Ukupni presjek',
    laneDisplayLabel: hints?.laneLabel?.trim() || formatLaneDisplayLabel(directionLabel, 'total'),
  };
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export interface HacSectionInfo {
  mqLabel: string | null;
  mqNum: number | null;
  sectionKey: string;
  humanTitle: string;
}

/**
 * Extracts MQ index and normalized corridor section from HAC site names such as:
 * - "4_MQ10_IVR:4005:Zagreb istok - Sveta Helena:Ivanja Reka"
 * - "MQ12-sc_VRG:12010:Kobiljača:Zagvozd"
 */
export function extractHacSectionInfo(
  rawTitle: string | null | undefined,
  roadName: string | null | undefined,
  fallbackId: string
): HacSectionInfo {
  const title = (rawTitle ?? '').trim();
  const mqMatch = title.match(/(?:^|\d+_)(MQ(\d+)[^:]*):(.+)$/i);
  if (mqMatch) {
    const mqLabel = mqMatch[1].trim();
    const mqNum = Number.parseInt(mqMatch[2], 10);
    const rest = mqMatch[3].trim();
    const parts = rest.split(':').map((s) => s.trim()).filter(Boolean);
    const roadPrefix = roadName ? `${roadName.toUpperCase()}:` : '';
    // Section key removes node prefix like "IVR" / "VRG" if followed by code:name
    const sectionKey = `${roadPrefix}${rest}`.toLowerCase();
    const humanParts = parts.filter((p) => !/^\d{4,5}$/.test(p));
    const humanTitle =
      humanParts.length >= 2
        ? `${humanParts[0]} (${humanParts[humanParts.length - 1]})`
        : humanParts[0] || rest;
    return {
      mqLabel,
      mqNum: Number.isFinite(mqNum) ? mqNum : null,
      sectionKey,
      humanTitle,
    };
  }

  return {
    mqLabel: null,
    mqNum: null,
    sectionKey: `${roadName ?? ''}:${title || fallbackId}`.toLowerCase(),
    humanTitle: title || fallbackId,
  };
}

export interface HacMqSensorInput {
  counterId: string;
  title: string | null;
  roadName: string | null;
  latitude: number;
  longitude: number;
  explicitDirection?: string | null;
  explicitLane?: string | null;
}

export interface HacMqClusterAssignment {
  counterId: string;
  locationId: string;
  siteName: string;
  direction: string;
  directionLabel: string;
  lane: string;
  laneLabel: string;
}

/**
 * Groups co-located HAC MQ carriageway/lane sensors into unified physical stations:
 * - Clusters sensors sharing the same corridor section within 120m into one physical station.
 * - Splits carriageway sub-clusters separated by >12m median into `aligned` vs `opposite` directions
 *   (honoring any explicit XML `directionRelativeAtPoint` when present).
 * - Within each carriageway, uses distance from the opposite carriageway center to distinguish
 *   outer driving lane (`1` - Vozni) from inner overtaking lane (`2` - Pretjecajni), falling back
 *   to explicit lane/MQ ordering when single-carriageway.
 */
export function clusterHacMqSensors(
  sensors: HacMqSensorInput[]
): Map<string, HacMqClusterAssignment> {
  const result = new Map<string, HacMqClusterAssignment>();
  if (sensors.length === 0) return result;

  const enriched = sensors.map((s) => ({
    ...s,
    info: extractHacSectionInfo(s.title, s.roadName, s.counterId),
  }));

  // Group by sectionKey first, then cluster spatially within <= 120m
  const bySection = new Map<string, typeof enriched>();
  for (const s of enriched) {
    const list = bySection.get(s.info.sectionKey);
    if (list) list.push(s);
    else bySection.set(s.info.sectionKey, [s]);
  }

  for (const group of bySection.values()) {
    group.sort((a, b) => a.counterId.localeCompare(b.counterId));
    const visited = new Set<number>();

    for (let i = 0; i < group.length; i++) {
      if (visited.has(i)) continue;
      const stationMembers = [group[i]];
      visited.add(i);

      // BFS spatial closure within 120m
      for (let q = 0; q < stationMembers.length; q++) {
        const cur = stationMembers[q];
        for (let j = 0; j < group.length; j++) {
          if (visited.has(j)) continue;
          if (
            haversineMeters(cur.latitude, cur.longitude, group[j].latitude, group[j].longitude) <=
            120
          ) {
            visited.add(j);
            stationMembers.push(group[j]);
          }
        }
      }

      stationMembers.sort((a, b) => a.counterId.localeCompare(b.counterId));
      const anchor = stationMembers[0];
      const locationId =
        stationMembers.length === 1
          ? anchor.counterId
          : `HAC_LOC:${anchor.roadName ?? 'AC'}:${anchor.counterId.split(':').pop() ?? anchor.counterId}`;
      const siteName = anchor.info.humanTitle;

      if (stationMembers.length === 1) {
        const s = stationMembers[0];
        const dir = s.explicitDirection
          ? normalizeDirectionValue(s.explicitDirection)
          : s.info.mqNum !== null
            ? s.info.mqNum % 2 === 1
              ? 'aligned'
              : 'opposite'
            : 'aligned';
        const lane = s.explicitLane ? normalizeLaneValue(s.explicitLane) : 'total';
        const dirLabel = formatDirectionLabel(dir);
        result.set(s.counterId, {
          counterId: s.counterId,
          locationId,
          siteName,
          direction: dir,
          directionLabel: dirLabel,
          lane,
          laneLabel: formatLaneDisplayLabel(dirLabel, lane),
        });
        continue;
      }

      // Split into carriageway sub-clusters within <= 12m (lanes of same carriageway are ~3-5m apart;
      // opposing carriageways across motorway median are typically 15-50m apart).
      const cwVisited = new Set<number>();
      const carriageways: Array<typeof stationMembers> = [];

      for (let a = 0; a < stationMembers.length; a++) {
        if (cwVisited.has(a)) continue;
        const cw = [stationMembers[a]];
        cwVisited.add(a);
        for (let q = 0; q < cw.length; q++) {
          const cur = cw[q];
          for (let b = 0; b < stationMembers.length; b++) {
            if (cwVisited.has(b)) continue;
            if (
              haversineMeters(
                cur.latitude,
                cur.longitude,
                stationMembers[b].latitude,
                stationMembers[b].longitude
              ) <= 12
            ) {
              cwVisited.add(b);
              cw.push(stationMembers[b]);
            }
          }
        }
        carriageways.push(cw);
      }

      // Order carriageways deterministically: prioritize explicit direction if provided, else coordinate/ID
      carriageways.sort((c1, c2) => {
        const d1 = c1.find((x) => x.explicitDirection)?.explicitDirection;
        const d2 = c2.find((x) => x.explicitDirection)?.explicitDirection;
        if (d1 === 'aligned' && d2 !== 'aligned') return -1;
        if (d2 === 'aligned' && d1 !== 'aligned') return 1;
        if (d1 === 'opposite' && d2 !== 'opposite') return 1;
        if (d2 === 'opposite' && d1 !== 'opposite') return -1;
        return c1[0].counterId.localeCompare(c2[0].counterId);
      });

      const cwCentroids = carriageways.map((cw) => ({
        lat: cw.reduce((sum, m) => sum + m.latitude, 0) / cw.length,
        lon: cw.reduce((sum, m) => sum + m.longitude, 0) / cw.length,
      }));

      carriageways.forEach((cw, cwIdx) => {
        const explicitDir = cw.find((m) => m.explicitDirection)?.explicitDirection;
        const dir = explicitDir
          ? normalizeDirectionValue(explicitDir)
          : cwIdx === 0
            ? 'aligned'
            : cwIdx === 1
              ? 'opposite'
              : String(cwIdx + 1);
        const dirLabel = formatDirectionLabel(dir);

        // Determine outer (driving/vozni = Lane 1) vs inner (overtaking/pretjecajni = Lane 2)
        // using distance from the nearest opposing carriageway centroid when available
        const opposingCentroid =
          cwCentroids.length > 1 ? cwCentroids[cwIdx === 0 ? 1 : 0] : null;

        const sortedLanes = cw.slice().sort((a, b) => {
          if (a.explicitLane && b.explicitLane && a.explicitLane !== b.explicitLane) {
            return Number(normalizeLaneValue(a.explicitLane)) - Number(normalizeLaneValue(b.explicitLane));
          }
          if (opposingCentroid) {
            const distA = haversineMeters(
              a.latitude,
              a.longitude,
              opposingCentroid.lat,
              opposingCentroid.lon
            );
            const distB = haversineMeters(
              b.latitude,
              b.longitude,
              opposingCentroid.lat,
              opposingCentroid.lon
            );
            if (Math.abs(distA - distB) > 0.3) {
              // Further from median = outer driving lane (Trak 1 - Vozni)
              return distB - distA;
            }
          }
          return a.counterId.localeCompare(b.counterId);
        });

        sortedLanes.forEach((m, laneIdx) => {
          const lane = m.explicitLane
            ? normalizeLaneValue(m.explicitLane)
            : sortedLanes.length === 1
              ? '1'
              : String(laneIdx + 1);
          result.set(m.counterId, {
            counterId: m.counterId,
            locationId,
            siteName,
            direction: dir,
            directionLabel: dirLabel,
            lane,
            laneLabel: formatLaneDisplayLabel(dirLabel, lane),
          });
        });
      });
    }
  }

  return result;
}
