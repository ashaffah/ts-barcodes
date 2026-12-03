/**
 * Aztec Code detection in images. The bull's-eye is found by its concentric
 * runs (cross-checked down, across and diagonally), rays from its centre trace
 * the inner edge of a dark ring (radius 4 in compact symbols, 6 in full-range
 * ones), straight lines fitted to the four sides of that square give its
 * corners, the orientation marks fix which corner is which, and a perspective
 * transform samples the whole symbol for the module decoder. This finds
 * rotated and moderately tilted symbols among other content.
 */

import { DecodeError, type Decoded } from "../common/decode.js";
import {
  type Binary,
  Outcome,
  Perspective,
  type Point,
  allRuns,
  attempt,
  crossCheck,
  dist,
  fitLine,
  intersect,
  patternModule,
  toIndex,
} from "../common/scan.js";
import { decodeAztecModules } from "./aztec-decode.js";

const RING = [1, 1, 1, 1, 1, 1, 1];
const MAX_CENTRES = 16;
const RAYS = 180;
/** Grid sampled around a full-range centre: 32 layers plus a margin. */
const FULL_HALF = 77;
/** Grid sampled around a compact centre: 4 layers plus a margin. */
const COMPACT_HALF = 15;

type Centre = [Point, number];

/**
 * Bull's-eye centres across the image with their module size along the image
 * axes, merged when they coincide.
 */
function findCentres(bin: Binary): Centre[] {
  const out: Centre[] = [];
  const scores: number[] = [];
  for (let y = 1; y < bin.height; y += 2) {
    const [runs, firstDark] = allRuns(bin, y);
    let start = 0;
    for (let i = 0; i < runs.length; i++) {
      const light = (i % 2 === 0) !== firstDark;
      if (
        light &&
        i + 7 <= runs.length &&
        patternModule(runs.slice(i, i + 7), RING) !== undefined
      ) {
        const cx = start + runs[i] + runs[i + 1] + runs[i + 2] + (runs[i + 3] >> 1);
        const c = confirm(bin, cx, y);
        if (c) {
          const [p, m, score] = c;
          // Of candidates close together keep the most even one.
          const k = out.findIndex((o) => dist(o[0], p) < 3 * o[1]);
          if (k >= 0) {
            if (score < scores[k]) {
              out[k] = [p, m];
              scores[k] = score;
            }
          } else if (out.length < MAX_CENTRES) {
            out.push([p, m]);
            scores.push(score);
          }
        }
      }
      start += runs[i];
    }
  }
  return out;
}

/** How unevenly the rings were crossed: near the true centre all lines see runs of equal width. */
function spread(c: readonly number[]): number {
  const mean = c.reduce((a, b) => a + b, 0) / 7;
  return c.reduce((s, x) => s + Math.abs(x - mean), 0) / mean;
}

/**
 * Confirms a bull's-eye at (`x`, `y`) down, across and diagonally. The centre
 * is refined down and across a few times: off-centre lines cross a rotated
 * ring unevenly, so one pass can stop short.
 */
function confirm(bin: Binary, x: number, y: number): [Point, number, number] | undefined {
  const max = 0xffff;
  let xc = x + 0.5;
  let yc = y + 0.5;
  let mv = 0;
  let mh = 0;
  for (let k = 0; k < 3; k++) {
    const v = crossCheck(bin, toIndex(xc), toIndex(yc), 0, 1, max, 7);
    if (!v) return undefined;
    const mvk = patternModule(v[0], RING);
    if (mvk === undefined) return undefined;
    mv = mvk;
    yc = toIndex(yc) + 0.5 + v[1];
    const h = crossCheck(bin, toIndex(xc), toIndex(yc), 1, 0, max, 7);
    if (!h) return undefined;
    const mhk = patternModule(h[0], RING);
    if (mhk === undefined) return undefined;
    mh = mhk;
    xc = toIndex(xc) + 0.5 + h[1];
  }
  const d1 = crossCheck(bin, toIndex(xc), toIndex(yc), 1, 1, max, 7);
  const d2 = crossCheck(bin, toIndex(xc), toIndex(yc), 1, -1, max, 7);
  if (!d1 || !d2) return undefined;
  if (patternModule(d1[0], RING) === undefined || patternModule(d2[0], RING) === undefined) {
    return undefined;
  }
  if (Math.abs(mv - mh) > 0.5 * Math.max(mv, mh)) return undefined;
  return [[xc, yc], (mv + mh) / 2, spread(d1[0]) + spread(d2[0])];
}

/**
 * Distances from `c` along direction (`ux`, `uy`) to the first colour changes
 * (up to 8), starting inside the dark centre module, found before `limit`.
 */
function rayChanges(bin: Binary, c: Point, ux: number, uy: number, limit: number): number[] {
  const changes: number[] = [];
  let colour = true;
  for (let t = 0; t < limit && changes.length < 8; t += 0.5) {
    if (bin.darkAt(c[0] + ux * t, c[1] + uy * t) !== colour) {
      colour = !colour;
      changes.push(t);
    }
  }
  return changes;
}

/**
 * The four corners, clockwise, of the square traced by `pts` around `c`:
 * rough corners from the farthest points, then the intersections of lines
 * fitted to the points along each side.
 */
function squareCorners(c: Point, pts: readonly Point[]): Point[] | undefined {
  const far = (from: Point) => {
    let best = from;
    let bd = 0;
    for (const p of pts) {
      const d = dist(p, from);
      if (d > bd) [best, bd] = [p, d];
    }
    return best;
  };
  const c1 = far(c);
  const c3 = far(c1);
  const side = (p: Point) => (c3[0] - c1[0]) * (p[1] - c1[1]) - (c3[1] - c1[1]) * (p[0] - c1[0]);
  const pick = (sign: number) => {
    let best = c1;
    let bs = 0;
    for (const p of pts) {
      if (side(p) * sign > bs) [best, bs] = [p, side(p) * sign];
    }
    return best;
  };
  const c2 = pick(1);
  const c4 = pick(-1);
  // Clockwise in image coordinates (y down): c1, then the corner on the left
  // of the diagonal from c1 to c3.
  const rough = [c1, c4, c3, c2];
  const lines: [Point, Point][] = [];
  for (let k = 0; k < 4; k++) {
    const a = rough[k];
    const b = rough[(k + 1) % 4];
    const len = dist(a, b);
    const sidePts: Point[] = [];
    for (const p of pts) {
      // Points close to the segment a-b, away from its ends.
      const abx = (b[0] - a[0]) / len;
      const aby = (b[1] - a[1]) / len;
      const t = (p[0] - a[0]) * abx + (p[1] - a[1]) * aby;
      const off = Math.abs((p[0] - a[0]) * aby - (p[1] - a[1]) * abx);
      if (t > 0.15 * len && t < 0.85 * len && off < 0.15 * len) sidePts.push(p);
    }
    const line = fitLine(sidePts);
    if (!line) return undefined;
    lines.push(line);
  }
  const corners: Point[] = [];
  for (let k = 0; k < 4; k++) {
    const p = intersect(lines[(k + 3) % 4], lines[k]);
    if (!p) return undefined;
    corners.push(p);
  }
  return corners;
}

/**
 * Orientation marks around the bull's-eye at `r` modules from the centre
 * module (relative module coordinates) and whether each is dark.
 */
function marks(r: number): [number, number, boolean][] {
  return [
    [-r, -r, true],
    [-r + 1, -r, true],
    [-r, -r + 1, true],
    [r, -r, true],
    [r - 1, -r, false],
    [r, -r + 1, true],
    [r, r, false],
    [r, r - 1, true],
    [r - 1, r, false],
    [-r, r, false],
    [-r + 1, r, false],
    [-r, r - 1, false],
  ];
}

/** The bull's-eye traced around a centre. */
interface Traced {
  /** Corners (clockwise) of the middle line of dark ring 4. */
  compact?: Point[];
  /**
   * Corners of the middle line of dark ring 6, when rings 4 to 6 continue
   * evenly on enough rays.
   */
  full?: Point[];
  /** Share of the rays on which they do. Compact symbols have data at radius 5, so few do. */
  fullShare: number;
}

function trace(bin: Binary, c: Point, m: number): Traced {
  const limit = 12 * m * 1.5;
  const inner4: Point[] = [];
  const inner6: Point[] = [];
  // Rotate a unit vector by 2π / RAYS each step.
  const step = (2 * Math.PI) / RAYS;
  const s2 = step * step;
  const cs = 1 - s2 / 2 + (s2 * s2) / 24;
  const sn = step - (step * s2) / 6 + (step * s2 * s2) / 120;
  let ux = 1;
  let uy = 0;
  for (let k = 0; k < RAYS; k++) {
    const t = rayChanges(bin, c, ux, uy, limit);
    if (t.length >= 5) {
      // t[3]..t[4] is dark ring 4 and t[5]..t[6] ring 6. Their middle lines
      // are used: thresholding moves both edges of a dark ring outwards by the
      // same amount, but not its middle. A ring that runs into dark modules
      // beyond it is not evenly wide.
      const w = (t[3] - t[1]) / 2;
      const even = (a: number, b: number) => Math.abs(b - a - w) < 0.5 * w;
      if (even(t[3], t[4])) {
        const r = (t[3] + t[4]) / 2;
        inner4.push([c[0] + ux * r, c[1] + uy * r]);
        if (t.length >= 7 && even(t[4], t[5]) && even(t[5], t[6])) {
          const r6 = (t[5] + t[6]) / 2;
          inner6.push([c[0] + ux * r6, c[1] + uy * r6]);
        }
      }
    }
    [ux, uy] = [ux * cs - uy * sn, ux * sn + uy * cs];
  }
  return {
    compact: inner4.length >= RAYS / 3 ? squareCorners(c, inner4) : undefined,
    full: inner6.length >= RAYS / 4 ? squareCorners(c, inner6) : undefined,
    fullShare: inner6.length / RAYS,
  };
}

/**
 * Detects and decodes around one bull's-eye centre: the rings are traced once,
 * the centre moved to the middle of the corners found, and traced again from
 * there. Compact and full-range are both tried, the more likely first.
 */
function decodeAt(bin: Binary, c: Point, m: number): Decoded {
  const first = trace(bin, c, m);
  const corners = first.compact;
  if (!corners) throw DecodeError.notFound();
  const mid: Point = [
    corners.reduce((s, p) => s + p[0], 0) / 4,
    corners.reduce((s, p) => s + p[1], 0) / 4,
  ];
  const out = new Outcome();
  // The re-centred trace first, then the first one.
  for (const t of [trace(bin, mid, m), first]) {
    // [full-range, ring traced, corners]. Ring 4 exists in both kinds, so a
    // full-range symbol whose ring 6 was not traced is still tried.
    const order: [boolean, number, Point[] | undefined][] =
      t.fullShare >= 0.4
        ? [
            [true, 6, t.full],
            [false, 4, t.compact],
            [true, 4, t.compact],
          ]
        : [
            [false, 4, t.compact],
            [true, 6, t.full],
            [true, 4, t.compact],
          ];
    for (const [full, ring, cs] of order) {
      if (!cs) continue;
      const d = out.keep(attempt(() => sampleAndDecode(bin, full, ring, cs)));
      if (d) return d;
    }
  }
  throw out.error;
}

/**
 * Refines `t` (module coordinates relative to the centre module's top-left
 * corner to pixels) for a full-range symbol with its reference grid: lines
 * every 16 modules from the centre, both ways, alternating dark and light
 * with a dark module where they cross. Each crossing is looked for within 1.5
 * modules of where `t` puts it, the transform is fitted to the crossings
 * found, and the search moves 16 modules further out.
 */
function refineWithGrid(bin: Binary, t0: Perspective): Perspective {
  const from: Point[] = [];
  const to: Point[] = [];
  // Points on ring 6 hold for the first transform, which was fitted to the
  // bull's-eye.
  for (const p of [
    [-5.5, -5.5],
    [6.5, -5.5],
    [6.5, 6.5],
    [-5.5, 6.5],
  ] as Point[]) {
    from.push(p);
    to.push(t0.map(p[0], p[1]));
  }
  let t = t0;
  for (let reach = 1; reach <= 4; reach++) {
    const before = from.length;
    for (let k = -reach; k <= reach; k++) {
      for (let l = -reach; l <= reach; l++) {
        if (Math.max(Math.abs(k), Math.abs(l)) !== reach) continue;
        const mx = 16 * k;
        const my = 16 * l;
        // Every offset within about half a module of the crossing scores the
        // same, so the middle of the best ones is taken.
        const scores: number[][] = [];
        for (let i = -6; i <= 6; i++) {
          const row: number[] = [];
          for (let j = -6; j <= 6; j++) {
            const du = i * 0.25;
            const dv = j * 0.25;
            let score = 0;
            for (let s = -4; s <= 4; s++) {
              const expect = s % 2 === 0;
              const [ax, ay] = t.map(mx + s + 0.5 + du, my + 0.5 + dv);
              if (bin.darkAt(ax, ay) === expect) score++;
              if (s !== 0) {
                const [bx, by] = t.map(mx + 0.5 + du, my + s + 0.5 + dv);
                if (bin.darkAt(bx, by) === expect) score++;
              }
            }
            row.push(score);
          }
          scores.push(row);
        }
        const top = Math.max(...scores.flat());
        let su = 0;
        let sv = 0;
        let cnt = 0;
        scores.forEach((row, i) =>
          row.forEach((sc, j) => {
            if (sc === top) {
              su += (i - 6) * 0.25;
              sv += (j - 6) * 0.25;
              cnt++;
            }
          }),
        );
        if (top >= 16 && from.length < 84) {
          from.push([mx + 0.5, my + 0.5]);
          to.push(t.map(mx + 0.5 + su / cnt, my + 0.5 + sv / cnt));
        }
      }
    }
    if (from.length === before) break;
    const f = Perspective.fit(from, to);
    if (f) t = f;
  }
  return t;
}

/**
 * Finds the orientation from the marks and decodes the symbol whose dark ring
 * `ring` has `corners`.
 */
function sampleAndDecode(
  bin: Binary,
  full: boolean,
  ring: number,
  corners: readonly Point[],
): Decoded {
  // The middle line of dark ring `ring`, relative to the centre module's
  // top-left corner, and the radius of the orientation marks.
  const edge = ring - 0.5;
  const r = full ? 7 : 5;
  // Module coordinates relative to the centre module's top-left corner.
  const sq: Point[] = [
    [-edge, -edge],
    [edge + 1, -edge],
    [edge + 1, edge + 1],
    [-edge, edge + 1],
  ];
  let best: [number, Perspective] | undefined;
  for (let shift = 0; shift < 4; shift++) {
    const to = [0, 1, 2, 3].map((i) => corners[(shift + i) % 4]);
    const t = Perspective.quadToQuad(sq, to);
    if (!t) continue;
    let score = 0;
    for (const [x, y, dark] of marks(r)) {
      const [px, py] = t.map(x + 0.5, y + 0.5);
      if (bin.darkAt(px, py) === dark) score++;
    }
    if (!best || score > best[0]) best = [score, t];
  }
  if (!best || best[0] < 10) throw DecodeError.notFound();
  const t = full ? refineWithGrid(bin, best[1]) : best[1];
  const half = full ? FULL_HALF : COMPACT_HALF;
  const size = 2 * half + 1;
  // Compact symbols have no reference grid to refine against, but are small:
  // slightly scaled and shifted grids are tried too, the decoder judging. The
  // unchanged grid comes first.
  const tweaks: [number, number, number][] = full
    ? [[1, 0, 0]]
    : [
        [1, 0, 0],
        [0.97, 0, 0],
        [1.03, 0, 0],
        [1, 0.25, 0],
        [1, -0.25, 0],
        [1, 0, 0.25],
        [1, 0, -0.25],
        [0.97, 0.25, 0.25],
        [0.97, -0.25, -0.25],
        [1.03, 0.25, -0.25],
        [1.03, -0.25, 0.25],
      ];
  let error = DecodeError.notFound();
  const rings = full ? 6 : 4;
  for (const [scale, sx, sy] of tweaks) {
    const grid: boolean[][] = [];
    for (let row = 0; row < size; row++) {
      const line: boolean[] = [];
      for (let col = 0; col < size; col++) {
        const [px, py] = t.map((col - half) * scale + 0.5 + sx, (row - half) * scale + 0.5 + sy);
        line.push(bin.darkAt(px, py));
      }
      grid.push(line);
    }
    // The bull's-eye was already found; write its rings as they must be so a
    // misread module there does not reject the symbol (ZXing does not sample
    // it either). Dark at even distances from the centre.
    for (let row = half - rings; row <= half + rings; row++) {
      for (let col = half - rings; col <= half + rings; col++) {
        grid[row][col] = Math.max(Math.abs(row - half), Math.abs(col - half)) % 2 === 0;
      }
    }
    const d = attempt(() => decodeAztecModules(grid));
    if (!(d instanceof DecodeError)) return d;
    error = d;
  }
  throw error;
}

/** Finds and decodes an Aztec Code anywhere in `bin`. */
export function detectAztec(bin: Binary): Decoded {
  const out = new Outcome();
  for (const [c, m] of findCentres(bin)) {
    const d = out.keep(attempt(() => decodeAt(bin, c, m)));
    if (d) return d;
  }
  throw out.error;
}
