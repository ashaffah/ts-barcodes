/**
 * Data Matrix detection in images. Two ways find the corners: the solid L of
 * the finder pattern, traced as two straight edges meeting at about a right
 * angle (after zxing-cpp's edge tracer), and, after ZXing's
 * WhiteRectangleDetector, a rectangle grown from a few seed points until its
 * borders are light, whose dark outline gives the corners. The L has few
 * colour changes along it and fixes the orientation, the timing patterns on
 * the other two sides give the number of columns and rows, and the transform
 * is refined against the timing modules before sampling. This finds rotated
 * and tilted symbols among other content; strong perspective is read less
 * often than by zxing-cpp.
 */

import { DecodeError, type Decoded } from "../common/decode.js";
import {
  type Binary,
  Outcome,
  Perspective,
  type Point,
  attempt,
  dist,
  fitLine,
  intersect,
  round,
  toIndex,
} from "../common/scan.js";
import { RECTANGLE, SQUARE } from "./datamatrix.js";
import { decodeDataMatrixModules } from "./datamatrix-decode.js";

/** Most outline points collected (row and column extremes). */
const MAX_POINTS = 4096;

type Box = [number, number, number, number];

/**
 * Grows a rectangle from (`x`, `y`) until none of its borders has a dark
 * pixel. Returns [left, top, right, bottom], or `undefined` if it reaches the
 * image edge or never meets a dark pixel.
 */
function whiteRect(bin: Binary, x: number, y: number): Box | undefined {
  const w = bin.width;
  const h = bin.height;
  const r0 = 5;
  if (x < r0 || y < r0) return undefined;
  let l = x - r0;
  let t = y - r0;
  let r = x + r0;
  let b = y + r0;
  if (r >= w || b >= h) return undefined;
  const colDark = (cx: number) => {
    for (let yy = t; yy <= b; yy++) if (bin.dark(cx, yy)) return true;
    return false;
  };
  const rowDark = (ry: number) => {
    for (let xx = l; xx <= r; xx++) if (bin.dark(xx, ry)) return true;
    return false;
  };
  let seen = false;
  for (;;) {
    let grew = false;
    while (colDark(r)) {
      r++;
      grew = true;
      if (r >= w) return undefined;
    }
    while (rowDark(b)) {
      b++;
      grew = true;
      if (b >= h) return undefined;
    }
    while (colDark(l)) {
      if (l === 0) return undefined;
      l--;
      grew = true;
    }
    while (rowDark(t)) {
      if (t === 0) return undefined;
      t--;
      grew = true;
    }
    seen ||= grew;
    if (!grew) break;
  }
  return seen ? [l, t, r, b] : undefined;
}

/** Cross product of (b - a) and (c - a). */
function cross(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Convex hull (Andrew's monotone chain) of `pts`, which is sorted in place. */
function convexHull(pts: Point[]): Point[] {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const hull: Point[] = [];
  for (const p of pts) {
    while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) {
      hull.pop();
    }
    hull.push(p);
  }
  const lower = hull.length + 1;
  for (let i = pts.length - 2; i >= 0; i--) {
    const p = pts[i];
    while (hull.length >= lower && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) {
      hull.pop();
    }
    hull.push(p);
  }
  hull.pop();
  return hull;
}

/**
 * The four corners (clockwise in image coordinates) of the quadrilateral
 * outlined by `hull`: rough corners from the farthest points, then the
 * intersections of lines fitted to the outline points along each side.
 */
function corners(
  centre: Point,
  hull: readonly Point[],
  outline: readonly Point[],
): Point[] | undefined {
  const far = (from: Point) => {
    let best = from;
    let bd = 0;
    for (const p of hull) {
      const d = dist(p, from);
      if (d > bd) [best, bd] = [p, d];
    }
    return best;
  };
  const c1 = far(centre);
  const c3 = far(c1);
  const pick = (sign: number) => {
    let best = c1;
    let bs = 0;
    for (const p of hull) {
      const s = cross(c1, c3, p) * sign;
      if (s > bs) [best, bs] = [p, s];
    }
    return best;
  };
  const rough = [c1, pick(-1), c3, pick(1)];
  const lines: [Point, Point][] = [];
  for (let k = 0; k < 4; k++) {
    const a = rough[k];
    const b = rough[(k + 1) % 4];
    const len = dist(a, b);
    if (len < 4) return undefined;
    let line: [Point, Point] = [a, [(b[0] - a[0]) / len, (b[1] - a[1]) / len]];
    // Outline points on the outer edge of this side, away from its ends (a
    // corner of the outline can be cut off by one module). The rough corners
    // can be off, so the band starts wide and the line is refitted to the
    // points near the previous fit.
    for (const band of [4, 2, 1.2]) {
      const [[px, py], [ux, uy]] = line;
      const side: Point[] = [];
      for (const p of outline) {
        const along = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
        const off = (p[0] - px) * uy - (p[1] - py) * ux;
        if (along > 0.1 * len && along < 0.9 * len && Math.abs(off) < band) side.push(p);
      }
      if (side.length < 3) break;
      const fit = fitLine(side);
      if (!fit) return undefined;
      line = fit;
    }
    lines.push(line);
  }
  const out: Point[] = [];
  for (let k = 0; k < 4; k++) {
    const p = intersect(lines[(k + 3) % 4], lines[k]);
    if (!p) return undefined;
    out.push(p);
  }
  return out;
}

/**
 * Colour changes along the side from `a` to `b`, sampled `inset` pixels
 * towards `centre`; the number of modules the side spans if those runs are a
 * timing pattern (its length over the median run); and the share of runs
 * within 40% of the median, which is high on a timing pattern.
 */
function changesAlong(
  bin: Binary,
  a: Point,
  b: Point,
  centre: Point,
  inset: number,
): [number, number, number] {
  const len = dist(a, b);
  const ux = (b[0] - a[0]) / len;
  const uy = (b[1] - a[1]) / len;
  // Normal pointing to the centre.
  let nx = -uy;
  let ny = ux;
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if ((centre[0] - mid[0]) * nx + (centre[1] - mid[1]) * ny < 0) [nx, ny] = [-nx, -ny];
  const steps = toIndex(len * 2);
  let last: boolean | undefined;
  const runs = new Array<number>(512).fill(0);
  let n = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const d = bin.darkAt(
      a[0] + (b[0] - a[0]) * t + nx * inset,
      a[1] + (b[1] - a[1]) * t + ny * inset,
    );
    if (last !== undefined && last !== d && n + 1 < runs.length) n++;
    runs[n]++;
    last = d;
  }
  const changes = n;
  // The first and last runs are cut by the corners.
  const inner = runs.slice(1, Math.max(n, 1));
  if (inner.length < 3) return [changes, changes + 1, 0];
  inner.sort((x, y) => x - y);
  const median = Math.max(inner[inner.length >> 1], 1);
  const even = inner.filter((r) => Math.abs(r - median) <= 0.4 * median).length;
  return [changes, round((len * 2) / median), even / inner.length];
}

/**
 * The centroid of the dark pixels within `r` pixels of `p`, if most of that
 * neighbourhood's centre is dark.
 */
function darkCentroid(bin: Binary, p: Point, r: number): Point | undefined {
  let sx = 0;
  let sy = 0;
  let n = 0;
  const ri = Math.trunc(r) + 1;
  for (let dy = -ri; dy <= ri; dy++) {
    for (let dx = -ri; dx <= ri; dx++) {
      const x = p[0] + dx;
      const y = p[1] + dy;
      if (dx * dx + dy * dy <= r * r && bin.darkAt(x, y)) {
        sx += Math.trunc(x) + 0.5;
        sy += Math.trunc(y) + 0.5;
        n++;
      }
    }
  }
  return n > 0 && bin.darkAt(p[0], p[1]) ? [sx / n, sy / n] : undefined;
}

/**
 * Refines `t` (module coordinates to pixels) with the timing patterns: the
 * dark modules along the top row (even columns) and right column (odd rows
 * from the bottom) are located by their centroids near where `t` puts them,
 * and the transform is fitted to them and the three corners of the L. The
 * modules near the L come first and the fit moves towards the fourth corner,
 * which may start well off under perspective.
 */
function refineWithTiming(bin: Binary, t0: Perspective, cols: number, rows: number): Perspective {
  let t = t0;
  const c = cols;
  const r = rows;
  for (const reach of [0.3, 0.55, 0.8, 1, 1]) {
    const module = Math.min(dist(t.map(0, 0), t.map(1, 0)), dist(t.map(0, 0), t.map(0, 1)));
    const from: Point[] = [];
    const to: Point[] = [];
    for (const p of [
      [0, 0],
      [0, r],
      [c, r],
    ] as Point[]) {
      from.push(p);
      to.push(t.map(p[0], p[1]));
    }
    const marks: Point[] = [];
    for (let x = 0; x < cols; x += 2) if (x + 0.5 <= reach * c) marks.push([x + 0.5, 0.5]);
    for (let y = rows - 1; y >= 0; y -= 2)
      if (y + 0.5 >= (1 - reach) * r) marks.push([c - 0.5, y + 0.5]);
    for (const m of marks) {
      if (from.length === 160) break;
      const q = darkCentroid(bin, t.map(m[0], m[1]), module * 0.45);
      if (q) {
        from.push(m);
        to.push(q);
      }
    }
    const f = Perspective.fit(from, to);
    if (f) t = f;
  }
  return t;
}

/** Detects and decodes the symbol inside the light-bordered rectangle. */
function decodeIn(bin: Binary, [l, t, r, b]: Box): Decoded {
  // Outline points: the outer pixel corners of the first and last dark pixel
  // of each row and column (rows and columns thinned out for large
  // rectangles).
  const pts: Point[] = [];
  const step = Math.max(Math.floor((r - l + b - t) / (MAX_POINTS / 4)), 1);
  for (let y = t; y <= b; y += step) {
    let x0 = l;
    while (x0 <= r && !bin.dark(x0, y)) x0++;
    if (x0 > r) continue;
    let x1 = r;
    while (!bin.dark(x1, y)) x1--;
    if (pts.length + 4 > MAX_POINTS) break;
    pts.push([x0, y + 0.5], [x1 + 1, y + 0.5]);
  }
  for (let x = l; x <= r; x += step) {
    let y0 = t;
    while (y0 <= b && !bin.dark(x, y0)) y0++;
    if (y0 > b) continue;
    let y1 = b;
    while (!bin.dark(x, y1)) y1--;
    if (pts.length + 2 > MAX_POINTS) break;
    pts.push([x + 0.5, y0], [x + 0.5, y1 + 1]);
  }
  if (pts.length < 8) throw DecodeError.notFound();
  const outline = pts.slice();
  const hull = convexHull(pts);
  const k = hull.length;
  const centre: Point = [
    hull.reduce((s, p) => s + p[0], 0) / k,
    hull.reduce((s, p) => s + p[1], 0) / k,
  ];
  const q = corners(centre, hull, outline);
  if (!q) throw DecodeError.notFound();
  return decodeQuad(bin, q);
}

/**
 * Decodes the symbol whose corners are `q` (clockwise in image coordinates,
 * any one first): the L is found from the colour changes along the sides, the
 * timing patterns give the size.
 */
function decodeQuad(bin: Binary, q: readonly Point[]): Decoded {
  const centre: Point = [
    (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4,
    (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4,
  ];
  // Each side is read at a few depths. The solid sides of the L have a line
  // with (almost) no changes; on a timing side the line inside the outer row
  // of modules gives the most even runs, and that reading counts its modules.
  const fewest = [Infinity, Infinity, Infinity, Infinity];
  const ch: [number, number, number][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let k = 0; k < 4; k++) {
    const len = dist(q[k], q[(k + 1) % 4]);
    for (const inset of [0.6, 1, 1.5, 2.5, 4, len / 40, len / 20]) {
      const r = changesAlong(bin, q[k], q[(k + 1) % 4], centre, inset);
      fewest[k] = Math.min(fewest[k], r[0]);
      if (r[2] > ch[k][2] || (r[2] === ch[k][2] && r[0] > ch[k][0])) ch[k] = r;
    }
  }
  // The L corner joins the two sides with the fewest changes; it is the
  // bottom left of the symbol, and clockwise from it come top left, top right
  // and bottom right.
  let corner = 0;
  for (let k = 1; k < 4; k++) {
    if (fewest[(k + 3) % 4] + fewest[k] < fewest[(corner + 3) % 4] + fewest[corner]) corner = k;
  }
  const bl = q[corner];
  const tl = q[(corner + 1) % 4];
  const tr = q[(corner + 2) % 4];
  const br = q[(corner + 3) % 4];
  // Timing patterns: the top side (from tl to tr) and the right side (from tr
  // to br).
  const cols = ch[(corner + 1) % 4][1];
  const rows = ch[(corner + 2) % 4][1];
  // Sizes near the counts, closest first. A count spoilt by data can be far
  // off, so square sizes near the other count are tried as well.
  const all = [...SQUARE, ...RECTANGLE];
  const sizes: [number, number][] = [];
  all.forEach((sz, i) => {
    const near = (v: number) => Math.abs(sz.cols - v) <= 4 && Math.abs(sz.rows - v) <= 4;
    const dc = Math.abs(sz.cols - cols);
    const dr = Math.abs(sz.rows - rows);
    const d = Math.min(dc + dr, 2 * dc + 1, 2 * dr + 1);
    const fits = (dc <= 4 && dr <= 4) || (sz.rows === sz.cols && (near(cols) || near(rows)));
    if (fits && sizes.length < 32) sizes.push([d, i]);
  });
  sizes.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let error = DecodeError.notFound();
  for (const [, i] of sizes) {
    const sz = all[i];
    const t0 = Perspective.quadToQuad(
      [
        [0, 0],
        [sz.cols, 0],
        [sz.cols, sz.rows],
        [0, sz.rows],
      ],
      [tl, tr, br, bl],
    );
    if (!t0) throw DecodeError.notFound();
    const t = refineWithTiming(bin, t0, sz.cols, sz.rows);
    const grid = bin.sampleMapped(t, sz.cols, sz.rows);
    const r = attempt(() => decodeDataMatrixModules(grid));
    if (!(r instanceof DecodeError)) return r;
    error = r;
  }
  throw error;
}

/** A straight edge with dark pixels on its right when walking from `a` to `b` (y down). */
interface Edge {
  a: Point;
  b: Point;
}

/**
 * Follows the boundary between light and dark through `p` in both directions
 * while it stays straight and the dark side stays solid for `depth` pixels, as
 * along the L of a Data Matrix. Returns the traced edge, oriented so that the
 * dark side is on its right (in image coordinates).
 */
function traceEdge(bin: Binary, p: Point, depth: number): Edge | undefined {
  // Local normal from the dark pixels around p, pointing into the dark.
  let gx = 0;
  let gy = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (bin.darkAt(p[0] + dx, p[1] + dy)) {
        gx += dx;
        gy += dy;
      }
    }
  }
  const glen = Math.hypot(gx, gy);
  if (glen < 1) return undefined;
  let n: Point = [gx / glen, gy / glen];
  const ends: Point[] = [p, p];
  const pts: Point[] = [];
  const signs = [1, -1];
  for (let side = 0; side < 2; side++) {
    const sign = signs[side];
    let c = p;
    let e: Point = [-n[1] * sign, n[0] * sign];
    let steps = 0;
    // Steps taken past points that did not look like the edge; a few in a row
    // are allowed for noise along it.
    let misses = 0;
    for (;;) {
      const qx = c[0] + e[0] * (misses + 1);
      const qy = c[1] + e[1] * (misses + 1);
      // The light-to-dark change along the normal nearest to q.
      let found: Point | undefined;
      for (let k = 0; k <= 6 && !found; k++) {
        for (const t of [k * 0.5, -k * 0.5]) {
          const at: Point = [qx + n[0] * t, qy + n[1] * t];
          if (
            !bin.darkAt(at[0] - n[0] * 0.5, at[1] - n[1] * 0.5) &&
            bin.darkAt(at[0] + n[0] * 0.5, at[1] + n[1] * 0.5)
          ) {
            found = at;
            break;
          }
        }
      }
      // The dark side must stay solid, the light side light.
      let solid = false;
      if (found) {
        const at = found;
        solid = !bin.darkAt(at[0] - n[0] * 1.5, at[1] - n[1] * 1.5);
        for (let d = 1; d <= Math.trunc(depth) && solid; d++) {
          solid = bin.darkAt(at[0] + n[0] * (d + 0.5), at[1] + n[1] * (d + 0.5));
        }
      }
      if (!found || !solid) {
        misses++;
        if (misses > 2) break;
        continue;
      }
      misses = 0;
      if (pts.length === 2048) break;
      pts.push(found);
      c = found;
      steps++;
      // Re-estimate the direction from the recent points.
      if (steps % 8 === 0 && pts.length >= 8) {
        const fit = fitLine(pts.slice(pts.length - 8));
        if (fit) {
          let d = fit[1];
          if (d[0] * e[0] + d[1] * e[1] < 0) d = [-d[0], -d[1]];
          e = d;
          n = [d[1] * sign, -d[0] * sign];
          if (n[0] * gx + n[1] * gy < 0) n = [-n[0], -n[1]];
        }
      }
    }
    ends[side] = c;
  }
  if (pts.length < 12) return undefined;
  // Straight: every point near the line through the two ends.
  const [a, b] = ends;
  const l = dist(a, b);
  if (l < 12) return undefined;
  const ux = (b[0] - a[0]) / l;
  const uy = (b[1] - a[1]) / l;
  if (pts.some((q) => Math.abs((q[0] - a[0]) * uy - (q[1] - a[1]) * ux) > 2)) return undefined;
  // Dark on the right going from a to b: the right of (ux, uy) is (-uy, ux)
  // with y down.
  return -uy * gx + ux * gy >= 0 ? { a, b } : { a: b, b: a };
}

/**
 * Walks from `from` along `dir` while the pixel just inside (along `n`) is
 * dark and the one just outside light, allowing short gaps. Returns the last
 * point where both held.
 */
function extend(bin: Binary, from: Point, dir: Point, n: Point): Point {
  let last = from;
  let misses = 0;
  for (let k = 1; ; k++) {
    const p: Point = [from[0] + dir[0] * k, from[1] + dir[1] * k];
    if (p[0] < 0 || p[1] < 0 || p[0] >= bin.width || p[1] >= bin.height) break;
    const edge =
      bin.darkAt(p[0] + n[0], p[1] + n[1]) && !bin.darkAt(p[0] - n[0] * 1.5, p[1] - n[1] * 1.5);
    if (edge) {
      last = p;
      misses = 0;
    } else {
      misses++;
      if (misses > 3) break;
    }
  }
  return last;
}

type L = [Point, Point, Point];

/**
 * Finds L patterns: two long straight solid edges whose ends meet at about a
 * right angle with the dark side inside. Returns them as (corner, end of the
 * edge leading in, end of the edge leading out) clockwise.
 */
function findLs(bin: Binary): L[] {
  const w = bin.width;
  const h = bin.height;
  const edges: Edge[] = [];
  const lines = 24;
  for (let k = 1; k < lines; k++) {
    for (const horizontal of [true, false]) {
      const len = horizontal ? w : h;
      const fixed = horizontal ? Math.floor((h * k) / lines) : Math.floor((w * k) / lines);
      const at = (i: number) => (horizontal ? bin.dark(i, fixed) : bin.dark(fixed, i));
      for (let i = 1; i < len; i++) {
        if (at(i) === at(i - 1)) continue;
        const p: Point = horizontal ? [i, fixed + 0.5] : [fixed + 0.5, i];
        const known = edges.some((e) => {
          const l = dist(e.a, e.b);
          const ux = (e.b[0] - e.a[0]) / l;
          const uy = (e.b[1] - e.a[1]) / l;
          const along = (p[0] - e.a[0]) * ux + (p[1] - e.a[1]) * uy;
          const off = (p[0] - e.a[0]) * uy - (p[1] - e.a[1]) * ux;
          return Math.abs(off) < 3 && along > -3 && along < l + 3;
        });
        if (!known && edges.length < 64) {
          const e = traceEdge(bin, p, 1);
          if (e && dist(e.a, e.b) >= 20) edges.push(e);
        }
      }
    }
  }
  // Pairs: edge e1 ends where e2 starts (walking clockwise around the dark
  // symbol, the dark side on the right), turning by about 90°.
  const found: L[] = [];
  for (let i = 0; i < edges.length; i++) {
    for (let j = 0; j < edges.length; j++) {
      if (i === j || found.length === 8) continue;
      const e1 = edges[i];
      const e2 = edges[j];
      const l1 = dist(e1.a, e1.b);
      const l2 = dist(e2.a, e2.b);
      const shorter = Math.min(l1, l2);
      if (dist(e1.b, e2.a) > 1.5 * shorter + 3) continue;
      const u1: Point = [(e1.b[0] - e1.a[0]) / l1, (e1.b[1] - e1.a[1]) / l1];
      const u2: Point = [(e2.b[0] - e2.a[0]) / l2, (e2.b[1] - e2.a[1]) / l2];
      const cos = u1[0] * u2[0] + u1[1] * u2[1];
      // A clockwise turn in image coordinates, between 50° and 130°.
      const turn = u1[0] * u2[1] - u1[1] * u2[0];
      if (Math.abs(cos) > 0.65 || turn <= 0) continue;
      // Traces can stop short of the corner and of the far ends, so each side
      // is followed further along its line both ways.
      const n1: Point = [-u1[1], u1[0]];
      const n2: Point = [-u2[1], u2[0]];
      const c1 = extend(bin, e1.b, u1, n1);
      const c2 = extend(bin, e2.a, [-u2[0], -u2[1]], n2);
      if (dist(c1, c2) > 0.25 * shorter + 4) continue;
      const meet = intersect([e1.a, u1], [e2.a, u2]);
      const corner: Point =
        meet && dist(meet, c1) + dist(meet, c2) < 0.3 * shorter + 6
          ? meet
          : [(c1[0] + c2[0]) / 2, (c1[1] + c2[1]) / 2];
      const end1 = extend(bin, e1.a, [-u1[0], -u1[1]], n1);
      const end2 = extend(bin, e2.b, u2, n2);
      found.push([corner, end1, end2]);
    }
  }
  return found;
}

/**
 * Decodes a symbol from an L: corner, the far end of the edge before it and
 * of the edge after it (clockwise). The fourth corner starts as the
 * parallelogram's and is corrected by the timing refinement.
 */
function decodeL(bin: Binary, [corner, before, after]: L): Decoded {
  const fourth: Point = [before[0] + after[0] - corner[0], before[1] + after[1] - corner[1]];
  return decodeQuad(bin, [corner, after, fourth, before]);
}

/**
 * Finds and decodes a Data Matrix in `bin`, from traced L patterns, then by
 * growing light-bordered rectangles from the image centre and eight points
 * around it.
 */
export function detectDm(bin: Binary): Decoded {
  const w = bin.width;
  const h = bin.height;
  const out = new Outcome();
  for (const l of findLs(bin)) {
    const d = out.keep(attempt(() => decodeL(bin, l)));
    if (d) return d;
  }
  const tried: Box[] = [];
  for (const [i, j] of [
    [2, 2],
    [1, 1],
    [3, 1],
    [1, 3],
    [3, 3],
    [2, 1],
    [1, 2],
    [3, 2],
    [2, 3],
  ]) {
    const rect = whiteRect(bin, Math.floor((w * i) / 4), Math.floor((h * j) / 4));
    if (!rect || tried.some((r) => r.every((v, k) => v === rect[k]))) continue;
    tried.push(rect);
    const d = out.keep(attempt(() => decodeIn(bin, rect)));
    if (d) return d;
  }
  throw out.error;
}
