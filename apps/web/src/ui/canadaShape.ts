/**
 * A simplified outline of Canada for the "how it works" onboarding slides: the mainland and the largest islands as
 * [longitude, latitude] rings (hand-simplified, a drawing rather than a survey), projected with Statistics Canada's
 * Lambert conformal conic (standard parallels 49° and 77°) and fitted to a box.
 */
type Ring = [number, number][];

const MAINLAND: Ring = [
  [-141, 69.6], [-136.5, 68.9], [-134.5, 69.6], [-131, 69.9], [-128, 70.2], [-124.5, 69.4], [-121, 69.8], [-117, 69],
  [-114, 68.3], [-110, 68], [-106, 68.6], [-101.5, 67.8], [-98, 67.8], [-96, 68.5], [-95, 71.5], [-93, 70], [-90, 68.5],
  [-86, 68.2], [-84.5, 69.5], [-81.5, 68.5], [-82, 66.8], [-86, 66.3], [-88, 64.2], [-90.5, 63], [-93, 61.5], [-94.5, 59.5],
  [-94.2, 58.7], [-92.5, 57.1], [-90, 57], [-87.5, 55.9], [-85, 55.3], [-82.3, 55.1], [-82.2, 53], [-80.5, 51.4],
  [-79, 51.6], [-78.8, 54.5], [-76.8, 56.3], [-77.2, 58.8], [-78, 60.8], [-77.6, 62.3], [-74, 62.3], [-71, 61.2],
  [-69.6, 59.3], [-67.8, 58.3], [-65.8, 59.4], [-64.5, 60.3], [-63, 58.5], [-61.5, 56.5], [-59.5, 55.2], [-57.5, 54.2],
  [-55.8, 52.6], [-57.2, 51.4], [-60, 50.2], [-64, 50.2], [-66.8, 50], [-68.8, 48.8], [-70.8, 47.2], [-69.6, 47.8],
  [-66.5, 49.1], [-64.3, 48.9], [-65.4, 48], [-64.8, 47], [-64.2, 46.2], [-62, 45.8], [-60.2, 46.4], [-60, 45.6],
  [-62.5, 44.8], [-65.6, 43.5], [-66.1, 44.6], [-64.4, 45.3], [-65.5, 45.4], [-67.1, 45.2], [-67.8, 47.1], [-69.2, 47.4],
  [-71.2, 45.3], [-74.7, 45], [-76.3, 44.2], [-79.2, 43.4], [-79, 42.9], [-82.5, 42], [-82.4, 43], [-81.7, 44.7],
  [-80.3, 45.4], [-82.5, 45.9], [-84.5, 46.5], [-84.8, 47.8], [-88.3, 48.8], [-89.6, 48], [-95.2, 49], [-123, 49],
  [-123.2, 49.8], [-124.9, 50.9], [-127.2, 51.4], [-128.3, 52.7], [-130.2, 54.6], [-130, 55.9], [-132, 57.2],
  [-133.5, 58.8], [-135.5, 59.8], [-137.5, 59.2], [-139, 60.3], [-141, 60.3],
];
const ISLANDS: Ring[] = [
  // Vancouver Island
  [[-123.4, 48.4], [-124.6, 48.6], [-126.5, 49.5], [-128.4, 50.7], [-127.2, 50.8], [-125.2, 50.1], [-124, 49.3]],
  // Newfoundland
  [[-59.3, 47.6], [-58.4, 49.1], [-57.3, 50.6], [-55.6, 51.6], [-55.6, 49.8], [-53.5, 49.2], [-53.1, 48.3], [-52.7, 47.5],
    [-53.6, 46.6], [-54.2, 47.4], [-55.8, 46.9], [-56.2, 47.6]],
  // Baffin Island
  [[-61.8, 66.6], [-64.5, 64.8], [-65.4, 62.9], [-68.3, 62.6], [-71.5, 63.6], [-74.5, 64.6], [-77.8, 64.6], [-73.6, 66.3],
    [-73.3, 68.1], [-77.2, 69.7], [-82.4, 69.9], [-87.5, 70.5], [-89.8, 71.6], [-87.5, 73.4], [-82, 73.8], [-77, 72.8],
    [-71.5, 71.3], [-67.5, 69.7], [-64.4, 67.6]],
  // Victoria Island
  [[-117.5, 69], [-119.2, 71.6], [-117.5, 72.6], [-113.5, 73], [-107.5, 73.4], [-104.7, 72.4], [-101.9, 70.6],
    [-104, 69.6], [-106.5, 69.1], [-110.5, 68.9], [-113.8, 69.3]],
  // Banks Island
  [[-125.2, 71.9], [-124.2, 73.3], [-120.5, 74.3], [-116.5, 73.5], [-117.3, 72.1], [-120.4, 71.2], [-123.5, 71.1]],
  // Ellesmere Island
  [[-79.5, 76.6], [-75.6, 78.2], [-72.8, 79.8], [-66, 80.8], [-62, 82.1], [-70, 83], [-81, 83], [-90.5, 81.3],
    [-92.4, 79.4], [-88.7, 78.1], [-89.2, 76.9], [-85, 76.3]],
  // Devon Island
  [[-80.2, 74.6], [-80.5, 75.9], [-84.9, 76.6], [-90.8, 76.5], [-92, 75.3], [-87, 74.5]],
  // Southampton Island
  [[-80.3, 64.7], [-82.8, 66.1], [-86, 66], [-87.1, 64.9], [-85.2, 63.4], [-83.5, 63.9], [-81, 63.8]],
  // Prince of Wales and Somerset
  [[-95.6, 72.2], [-98.6, 72.8], [-99.6, 71.7], [-97, 71.1], [-95.2, 71.2]],
  [[-90.5, 72.5], [-92.4, 74.1], [-95.4, 73.6], [-94, 72.1]],
  // Melville Island
  [[-104.2, 75.6], [-106.5, 76.1], [-110.5, 75.9], [-116.2, 76.2], [-117.8, 75.3], [-113, 74.7], [-106.8, 75]],
];

const rad = Math.PI / 180;
const P1 = 49 * rad, P2 = 77 * rad, P0 = 63.390675 * rad, L0 = -91.866667 * rad;
const t = (p: number) => Math.tan(Math.PI / 4 + p / 2);
const N = Math.log(Math.cos(P1) / Math.cos(P2)) / Math.log(t(P2) / t(P1));
const F = (Math.cos(P1) * Math.pow(t(P1), N)) / N;
const R0 = F / Math.pow(t(P0), N);

function project([lng, lat]: [number, number]): [number, number] {
  const r = F / Math.pow(t(lat * rad), N);
  const a = N * (lng * rad - L0);
  return [r * Math.sin(a), -(R0 - r * Math.cos(a))];
}

/** The outline fitted into a w by h box (keeping its proportions, centred), as SVG path data, plus a projector for points. */
export function canada(w: number, h: number, pad = 0) {
  const rings = [MAINLAND, ...ISLANDS].map((r) => r.map(project));
  const xs = rings.flat().map((p) => p[0]), ys = rings.flat().map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const k = Math.min((w - 2 * pad) / (x1 - x0), (h - 2 * pad) / (y1 - y0));
  const ox = (w - k * (x1 - x0)) / 2, oy = (h - k * (y1 - y0)) / 2;
  const fit = ([x, y]: [number, number]): [number, number] => [ox + k * (x - x0), oy + k * (y - y0)];
  // each ring is drawn through the midpoints of its edges with the vertices as control points: a smooth, clean
  // silhouette instead of a jagged polygon
  const f = (v: number) => v.toFixed(1);
  const d = rings.map((r) => {
    const q = r.map(fit);
    const mid = (a: [number, number], b: [number, number]) => `${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)}`;
    let out = `M${mid(q[q.length - 1], q[0])}`;
    for (let i = 0; i < q.length; i++) out += `Q${f(q[i][0])} ${f(q[i][1])} ${mid(q[i], q[(i + 1) % q.length])}`;
    return out + 'Z';
  }).join('');
  return { d, at: (lng: number, lat: number) => fit(project([lng, lat])) };
}
