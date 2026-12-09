/**
 * QR Code detection in images, after ZXing's FinderPatternFinder and
 * Detector: finder patterns (1:1:3:1:1 across, cross-checked down and across
 * again) are collected over the whole image, the three that form the symbol's
 * corner give its size, the bottom-right alignment pattern is located when the
 * version has one, and a perspective transform samples the modules. This finds
 * rotated, tilted and moderately perspective-distorted symbols among other
 * content.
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
  patternModule,
  round,
  toIndex,
} from "../common/scan.js";
import { decodeQrGrid } from "./qrcode-decode.js";

const FINDER = [1, 1, 3, 1, 1];
const MAX_FINDERS = 32;
/**
 * Sample positions, in modules from the centre, tried when the data of a
 * symbol has too many errors at the centres.
 */
const DAMAGED_SAMPLE_OFFSETS: readonly (readonly [number, number])[] = [
  [-0.25, 0],
  [0.25, 0],
  [0, -0.25],
  [0, 0.25],
  [-0.25, -0.25],
  [0.25, -0.25],
  [-0.25, 0.25],
  [0.25, 0.25],
];

interface Finder {
  x: number;
  y: number;
  module: number;
  count: number;
}

/**
 * Confirms a finder centred near (`x`, `y`) by its runs down and across.
 * Returns the refined centre and module size.
 */
function confirm(
  bin: Binary,
  x: number,
  y: number,
  module: number,
): [number, number, number] | undefined {
  const max = toIndex(module * 4 * 1.5 + 2);
  const xi = toIndex(x);
  const yi = toIndex(y);
  const v = crossCheck(bin, xi, yi, 0, 1, max, 5);
  if (!v) return undefined;
  const mv = patternModule(v[0], FINDER);
  if (mv === undefined) return undefined;
  const cy = yi + 0.5 + v[1];
  const h = crossCheck(bin, xi, toIndex(cy), 1, 0, max, 5);
  if (!h) return undefined;
  const mh = patternModule(h[0], FINDER);
  if (mh === undefined) return undefined;
  const cx = xi + 0.5 + h[1];
  // The diagonal rules out patterns that only look right across and down.
  const d = crossCheck(bin, toIndex(cx), toIndex(cy), 1, 1, max, 5);
  if (!d || patternModule(d[0], FINDER) === undefined) return undefined;
  if (Math.abs(mv - mh) > 0.5 * Math.max(mv, mh)) return undefined;
  return [cx, cy, (mv + mh) / 2];
}

/** Finder pattern candidates across the image, merged when they coincide. */
function findFinders(bin: Binary): Finder[] {
  const out: Finder[] = [];
  const h = bin.height;
  for (let y = 1; y < h; y += 2) {
    const [runs, firstDark] = allRuns(bin, y);
    let start = 0;
    for (let i = 0; i < runs.length; i++) {
      const dark = (i % 2 === 0) === firstDark;
      if (dark && i + 5 <= runs.length) {
        const w = runs.slice(i, i + 5);
        const m = patternModule(w, FINDER);
        if (m !== undefined) {
          const cx = start + w[0] + w[1] + w[2] / 2;
          const c = confirm(bin, cx, y + 0.5, m);
          if (c) {
            const [x, fy, fm] = c;
            const near = out.find(
              (f) => Math.abs(f.x - x) <= f.module * 2 && Math.abs(f.y - fy) <= f.module * 2,
            );
            if (near) {
              const n = near.count;
              near.x = (near.x * n + x) / (n + 1);
              near.y = (near.y * n + fy) / (n + 1);
              near.module = (near.module * n + fm) / (n + 1);
              near.count++;
            } else if (out.length < MAX_FINDERS) {
              out.push({ x, y: fy, module: fm, count: 1 });
            }
          }
        }
      }
      start += runs[i];
    }
  }
  return out;
}

/**
 * Alignment pattern candidates (a dark module in a light ring in a dark ring)
 * within `radius` pixels of `est`, nearest first. Data modules can look the
 * same, so the caller tries each.
 */
function findAlignments(bin: Binary, est: Point, module: number, radius: number): Point[] {
  const max = toIndex(module * 2 + 2);
  const x0 = toIndex(Math.max(est[0] - radius, 0));
  const x1 = Math.min(toIndex(Math.max(est[0] + radius, 0)), bin.width - 1);
  const y0 = toIndex(Math.max(est[1] - radius, 0));
  const y1 = Math.min(toIndex(Math.max(est[1] + radius, 0)), bin.height - 1);
  // Only the light ring and the centre are measured: the outer dark ring
  // merges with any dark modules next to it.
  const fits = (c: number[]) => {
    const m = patternModule(c, [1, 1, 1]);
    return m !== undefined && Math.abs(m - module) <= 0.6 * module;
  };
  const found: Point[] = [];
  const dists: number[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      // The first pixel of each dark run only.
      if (!bin.dark(x, y) || (x > 0 && bin.dark(x - 1, y))) continue;
      const hc = crossCheck(bin, x, y, 1, 0, max, 3);
      if (!hc || !fits(hc[0])) continue;
      const cx = x + 0.5 + hc[1];
      const vc = crossCheck(bin, toIndex(cx), y, 0, 1, max, 3);
      if (!vc || !fits(vc[0])) continue;
      const p: Point = [cx, y + 0.5 + vc[1]];
      if (found.some((q) => dist(q, p) < module)) continue;
      const d = dist(p, est);
      // Keep the 8 nearest, sorted.
      if (found.length === 8 && d >= dists[7]) continue;
      let i = Math.min(found.length, 7);
      if (found.length < 8) {
        found.push(p);
        dists.push(d);
      }
      while (i > 0 && dists[i - 1] > d) {
        found[i] = found[i - 1];
        dists[i] = dists[i - 1];
        i--;
      }
      found[i] = p;
      dists[i] = d;
    }
  }
  return found;
}

/**
 * Distance in pixels from `from` (inside a finder's dark centre) to the third
 * colour change walking towards `to`: the outer edge of the finder, 3.5
 * modules from its centre along that line.
 */
function edgeDistance(bin: Binary, from: Point, to: Point): number | undefined {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  if (steps < 1) return undefined;
  const sx = dx / steps;
  const sy = dy / steps;
  let colour = true;
  let changes = 0;
  for (let k = 0; k < steps; k++) {
    const x = from[0] + sx * k;
    const y = from[1] + sy * k;
    if (bin.darkAt(x, y) !== colour) {
      colour = !colour;
      changes++;
      if (changes === 3) return dist(from, [x, y]);
    }
  }
  return undefined;
}

/**
 * Module size along the line between finder centres `a` and `b` (ZXing's
 * calculateModuleSize): each finder spans 7 modules along any line through
 * its centre, measured both ways from both finders.
 */
function moduleBetween(bin: Binary, a: Point, b: Point): number | undefined {
  const away = (p: Point, q: Point): Point => [2 * p[0] - q[0], 2 * p[1] - q[1]];
  const parts = [
    edgeDistance(bin, a, b),
    edgeDistance(bin, a, away(a, b)),
    edgeDistance(bin, b, a),
    edgeDistance(bin, b, away(b, a)),
  ];
  if (parts.some((p) => p === undefined)) return undefined;
  return (parts as number[]).reduce((s, p) => s + p, 0) / 14;
}

/**
 * Samples and decodes the symbol whose finder centres are `tl`, `tr` and `bl`
 * with `dim` modules per side. The fourth corner is the bottom-right
 * alignment pattern: each candidate near its expected place is tried, nearest
 * first, then the corner of the parallelogram (exact for a symbol seen
 * head-on). With `retryDamaged`, data with too many errors is sampled again
 * off-centre.
 */
function sampleAndDecode(
  bin: Binary,
  tl: Point,
  tr: Point,
  bl: Point,
  module: number,
  dim: number,
  retryDamaged: boolean,
): Decoded {
  const d = dim;
  const brGuess: Point = [tr[0] - tl[0] + bl[0], tr[1] - tl[1] + bl[1]];
  const corners: [Point, number][] = [];
  if (dim >= 25) {
    // The bottom-right alignment pattern's centre is 6.5 modules from the
    // bottom and right edges.
    const k = 1 - 3 / (d - 7);
    const est: Point = [tl[0] + k * (brGuess[0] - tl[0]), tl[1] + k * (brGuess[1] - tl[1])];
    for (const p of findAlignments(bin, est, module, 12 * module)) corners.push([p, d - 6.5]);
  }
  corners.push([brGuess, d - 3.5]);
  // Without a usable alignment pattern the parallelogram corner can be off
  // under perspective; for small symbols, nearby corners are tried too.
  if (dim <= 45) {
    const ux = (tr[0] - tl[0]) / (d - 7);
    const uy = (tr[1] - tl[1]) / (d - 7);
    const vx = (bl[0] - tl[0]) / (d - 7);
    const vy = (bl[1] - tl[1]) / (d - 7);
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        if (i !== 0 || j !== 0) {
          corners.push([[brGuess[0] + i * ux + j * vx, brGuess[1] + i * uy + j * vy], d - 3.5]);
        }
      }
    }
  }
  let error = DecodeError.notFound();
  // The first mapping whose format information read but whose data did not correct.
  let damaged: Perspective | undefined;
  for (const [br, brMod] of corners) {
    const t = Perspective.quadToQuad(
      [
        [3.5, 3.5],
        [d - 3.5, 3.5],
        [brMod, brMod],
        [3.5, d - 3.5],
      ],
      [tl, tr, br, bl],
    );
    if (!t) throw DecodeError.notFound();
    const grid = bin.sampleMapped(t, dim, dim);
    const r = attempt(() => decodeQrGrid((x, y) => grid[y][x], dim));
    if (!(r instanceof DecodeError)) return r;
    if (retryDamaged && r.kind === "TooManyErrors" && !damaged) damaged = t;
    error = r;
  }
  // Dark modules hidden under a logo read light at their centre, but the logo's own ink
  // can cover part of them. Off-centre samples then read some of them dark, which can
  // bring the errors back within what Reed-Solomon corrects; it still checks the result.
  if (damaged) {
    for (const offset of DAMAGED_SAMPLE_OFFSETS) {
      const grid = bin.sampleMapped(damaged, dim, dim, offset);
      const r = attempt(() => decodeQrGrid((x, y) => grid[y][x], dim));
      if (!(r instanceof DecodeError)) return r;
    }
  }
  throw error;
}

/** Finds and decodes a QR Code anywhere in `bin`. */
export function detectQr(bin: Binary): Decoded {
  const f = findFinders(bin);
  if (f.length < 3) throw DecodeError.notFound();
  // Most confirmed first.
  f.sort((a, b) => b.count - a.count);
  const k = Math.min(f.length, 12);
  const out = new Outcome();
  // Triples of similar module size forming a right isosceles triangle, best
  // fitting first.
  const triples: [number, number, number, number][] = [];
  for (let a = 0; a < k; a++) {
    for (let b = a + 1; b < k; b++) {
      for (let c = b + 1; c < k; c++) {
        const ms = [f[a].module, f[b].module, f[c].module];
        const lo = Math.min(...ms);
        const hi = Math.max(...ms);
        if (hi > 1.5 * lo) continue;
        const pa: Point = [f[a].x, f[a].y];
        const pb: Point = [f[b].x, f[b].y];
        const pc: Point = [f[c].x, f[c].y];
        const [s1, s2, long] = [dist(pa, pb), dist(pb, pc), dist(pa, pc)].sort((x, y) => x - y);
        // At least the 21-module symbol: 14 modules between centres.
        if (s1 < 10 * lo) continue;
        const shape =
          Math.abs(s2 - s1) / s2 + Math.abs(long * long - s1 * s1 - s2 * s2) / (long * long);
        if (shape < 0.5 && triples.length < 220) triples.push([shape, a, b, c]);
      }
    }
  }
  triples.sort((x, y) => x[0] - y[0]);
  for (const [i, [, ia, ib, ic]] of triples.slice(0, 6).entries()) {
    const p = [f[ia], f[ib], f[ic]];
    const pt = (i: number): Point => [p[i].x, p[i].y];
    // The top-left finder is opposite the longest side.
    const d01 = dist(pt(0), pt(1));
    const d12 = dist(pt(1), pt(2));
    const d02 = dist(pt(0), pt(2));
    let [a, b, c] =
      d12 >= d01 && d12 >= d02
        ? [pt(1), pt(0), pt(2)]
        : d02 >= d01 && d02 >= d12
          ? [pt(0), pt(1), pt(2)]
          : [pt(0), pt(2), pt(1)];
    // Order so that a is bottom left and c top right (image y is down).
    if ((c[0] - b[0]) * (a[1] - b[1]) - (c[1] - b[1]) * (a[0] - b[0]) < 0) [a, c] = [c, a];
    const [bl, tl, tr] = [a, b, c];
    // Module size along the symbol's sides; the finders' own runs were
    // measured across the image axes, too wide for a rotated symbol.
    const m1 = moduleBetween(bin, tl, tr);
    const m2 = moduleBetween(bin, tl, bl);
    const module =
      m1 !== undefined && m2 !== undefined
        ? (m1 + m2) / 2
        : (p[0].module + p[1].module + p[2].module) / 3;
    const modules = (dist(tl, tr) + dist(tl, bl)) / 2 / module;
    const est = round(modules) + 7;
    // Dimensions are 4v + 17; try the nearest ones.
    const v = round((est - 17) / 4);
    for (const [j, ver] of [v, v + 1, Math.max(v - 1, 0)].entries()) {
      if (ver < 1 || ver > 40) continue;
      // Off-centre sampling only for the best fitting triple at its estimated size:
      // the other candidates are mostly wrong, and retrying each of them doubled the
      // time spent on unreadable images.
      const retryDamaged = i === 0 && j === 0;
      const d = out.keep(
        attempt(() => sampleAndDecode(bin, tl, tr, bl, module, 4 * ver + 17, retryDamaged)),
      );
      if (d) return d;
    }
  }
  throw out.error;
}
