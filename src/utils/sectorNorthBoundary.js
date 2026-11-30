/**
 * Optional cartographic refinement for the northern edge of the West-sea and
 * East-sea ATC sector *draft* polygons.
 *
 * This does NOT define official ATC boundaries. The public KR_MDL layer is
 * used solely for the terrestrial MDL segment. The maritime NLL is left as
 * originally drawn pending a validated aeronautical/official vector source.
 *
 * Original coordinate vertices are never overwritten; a shared junction at
 * [38.3388889, 127.6644444] stays fixed in both polygons. Fail closed: when
 * source data cannot be fetched/validated, unchanged sector geometry is used.
 */
const WEST_JUNCTION = [38.3388889, 127.6644444];
const EAST_ENDPOINT = [38.6333333, 128.3666667];
const WEST_SEA_NLL_START = [38, 124.85];

const near = (a, b, epsilon = 0.00005) =>
  Math.abs(a[0] - b[0]) < epsilon && Math.abs(a[1] - b[1]) < epsilon;

function distanceKm(a, b) {
  const lat = (a[0] + b[0]) / 2 * Math.PI / 180;
  return Math.hypot((a[0] - b[0]) * 111.1, (a[1] - b[1]) * 111.1 * Math.cos(lat));
}

function nearestIndex(points, target) {
  let index = 0;
  let distance = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = distanceKm(points[i], target);
    if (d < distance) { distance = d; index = i; }
  }
  return { index, distance };
}

function simplify(points, thresholdKm = 0.32) {
  // Keep a turn if its deviation from the last kept point to the next exceeds
  // the threshold; source endpoints are always preserved.
  if (points.length < 3) return points;
  const result = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = result[result.length - 1];
    const b = points[i];
    const c = points[i + 1];
    const ax = a[1] * Math.cos(a[0] * Math.PI / 180);
    const bx = b[1] * Math.cos(b[0] * Math.PI / 180);
    const cx = c[1] * Math.cos(c[0] * Math.PI / 180);
    const vx = cx - ax; const vy = c[0] - a[0];
    const t = Math.max(0, Math.min(1, ((bx - ax) * vx + (b[0] - a[0]) * vy) / (vx * vx + vy * vy || 1)));
    const deviation = Math.hypot(bx - ax - t * vx, b[0] - a[0] - t * vy) * 111.1;
    if (deviation >= thresholdKm || distanceKm(a, b) > 2) result.push(b);
  }
  result.push(points[points.length - 1]);
  return result;
}

function getLines(geojson) {
  const features = geojson.type === 'FeatureCollection' ? geojson.features : [geojson];
  const lines = [];
  for (const item of features) {
    const geometry = item.geometry || item;
    if (geometry.type === 'LineString') lines.push(geometry.coordinates);
    if (geometry.type === 'MultiLineString') lines.push(...geometry.coordinates);
  }
  return lines.map(line => line.map(([lon, lat]) => [lat, lon]))
    .filter(line => line.length > 5 && line.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1])));
}

function selectMdlLine(geojson) {
  const lines = getLines(geojson);
  // Select a line spanning the *existing* inland junction and eastern endpoint.
  const candidates = lines.filter(line => {
    const west = nearestIndex(line, WEST_JUNCTION);
    const east = nearestIndex(line, EAST_ENDPOINT);
    return west.distance < 18 && east.distance < 18 && Math.abs(west.index - east.index) > 5;
  });
  if (!candidates.length) throw new Error('MDL line does not span the expected junction and endpoint');
  const line = candidates.sort((a, b) => b.length - a.length)[0];
  return line[0][1] > line[line.length - 1][1] ? [...line].reverse() : line;
}

export function refineNorthernSectorGroups(groups, geojson) {
  const mdl = selectMdlLine(geojson);
  const junction = nearestIndex(mdl, WEST_JUNCTION);
  const endpoint = nearestIndex(mdl, EAST_ENDPOINT);
  // western terminal of the public MDL line should be inland near the coast;
  // do not mistake a short piece or a wildly offset feature for the MDL.
  const westEnd = mdl[0];
  if (westEnd[1] < 126.1 || westEnd[1] > 127.4 ||
      junction.index <= 0 || endpoint.index <= junction.index ||
      junction.distance > 18 || endpoint.distance > 18) {
    throw new Error('MDL geometry does not match the current sector layout');
  }
  const westernMdl = simplify(mdl.slice(0, junction.index + 1));
  const easternMdl = simplify(mdl.slice(junction.index, endpoint.index + 1));
  const westIndex = groups.findIndex(g => g.id === 'west-sea');
  const eastIndex = groups.findIndex(g => g.id === 'east-sea');
  if (westIndex < 0 || eastIndex < 0) return groups;
  const westRing = groups[westIndex].polygons_latlon[0];
  const eastRing = groups[eastIndex].polygons_latlon[0];
  if (!near(westRing[1], WEST_SEA_NLL_START) || !near(westRing[2], WEST_JUNCTION) ||
      !near(eastRing[0], WEST_JUNCTION) || !near(eastRing[1], EAST_ENDPOINT)) return groups;

  // West Sea: preserve the NLL-start vertex, then connect to the inland MDL
  // terminal and follow the vector MDL toward the fixed sector junction.
  // The NLL-to-MDL terminal connector remains provisional (not NLL geometry).
  const westNewRing = [westRing[0], westRing[1], ...westernMdl, WEST_JUNCTION, ...westRing.slice(3)];
  // East Sea: the *same* fixed junction and the portion of the same MDL line
  // east of it, then the fixed east endpoint, so no gap along the shared seam.
  const eastNewRing = [WEST_JUNCTION, ...easternMdl, EAST_ENDPOINT, ...eastRing.slice(2)];
  return groups.map((group, i) => {
    if (i === westIndex) return { ...group, polygons_latlon: [westNewRing, ...group.polygons_latlon.slice(1)] };
    if (i === eastIndex) return { ...group, polygons_latlon: [eastNewRing, ...group.polygons_latlon.slice(1)] };
    return group;
  });
}

