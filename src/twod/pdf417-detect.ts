/**
 * PDF417 detection in images, after ZXing's PDF417 Detector: rows across the
 * image are searched for the start pattern (8, 1, 1, 1, 1, 1, 1, 3) and the
 * stop pattern (7, 1, 1, 3, 1, 1, 1, 2, 1); lines fitted to the left edge of
 * the start patterns and the right edge of the stop patterns give the four
 * corners. Rows are sampled through a perspective transform, each sampled row
 * is matched against the three codeword clusters, rows that fall between two
 * symbol rows are dropped, and each symbol row is passed on once with clean
 * start and stop patterns. Quarter turns are tried, so rotated symbols are
 * read as well as tilted ones.
 */

import { DecodeError, type Decoded } from "../common/decode.js";
import {
  type Binary,
  Outcome,
  Perspective,
  type Point,
  allRuns,
  attempt,
  dist,
  fitLine,
  patternModule,
  round,
} from "../common/scan.js";
import { decodePdf417Modules } from "./pdf417-decode.js";
import { CODEWORD_TABLE } from "./pdf417-table.js";

const START = [8, 1, 1, 1, 1, 1, 1, 3];
const STOP = [7, 1, 1, 3, 1, 1, 1, 2, 1];
const START_PATTERN = 0x1fea8;
const STOP_PATTERN = 0x3fa29;
const MAX_COLS = 30;
const MAX_WIDTH = 17 * (MAX_COLS + 3) + 18;
const MAX_ROWS = 90;
const MAX_HITS = 1024;
/** Cells of the fixed buffer for sampled rows in the Rust version. */
const SAMPLED_CELLS = Math.floor((MAX_WIDTH * 2 * 3 * MAX_ROWS) / 4);

const CLUSTERS = CODEWORD_TABLE.map((t) => new Set(t));

/** Where a row crosses a start or stop pattern: the outer edge and the module size. */
interface Hit {
  edge: Point;
  module: number;
}

/** Start and stop pattern crossings on every other row. */
function findHits(bin: Binary): [Hit[], Hit[]] {
  const starts: Hit[] = [];
  const stops: Hit[] = [];
  for (let y = 0; y < bin.height; y += 2) {
    const [runs, firstDark] = allRuns(bin, y);
    const n = runs.length;
    let x = 0;
    for (let i = 0; i < n; i++) {
      if ((i % 2 === 0) === firstDark) {
        if (i + 8 <= n && starts.length < MAX_HITS) {
          const m = patternModule(runs.slice(i, i + 8), START);
          // A quiet zone before it (the run before a dark run is light).
          if (m !== undefined && (i === 0 || runs[i - 1] >= 2 * m)) {
            starts.push({ edge: [x, y + 0.5], module: m });
          }
        }
        if (i + 9 <= n && stops.length < MAX_HITS) {
          const seg = runs.slice(i, i + 9);
          const m = patternModule(seg, STOP);
          if (m !== undefined && (i + 9 === n || runs[i + 9] >= 2 * m)) {
            stops.push({ edge: [x + seg.reduce((a, b) => a + b, 0), y + 0.5], module: m });
          }
        }
      }
      x += runs[i];
    }
  }
  return [starts, stops];
}

/**
 * Fits a line to the hits, dropping those more than two modules off it, and
 * returns the end points of the inliers along it (top first) and their mean
 * module size.
 */
function edgeLine(hits: readonly Hit[]): [Point, Point, number] | undefined {
  const keep = hits.map(() => true);
  let line: [Point, Point, number] | undefined;
  for (let pass = 0; pass < 3; pass++) {
    const kept = hits.filter((_, i) => keep[i]);
    if (kept.length < 4) return undefined;
    const fit = fitLine(kept.map((h) => h.edge));
    if (!fit) return undefined;
    const [[px, py], [dx, dy]] = fit;
    const m = kept.reduce((s, h) => s + h.module, 0) / kept.length;
    hits.forEach((h, i) => {
      keep[i] = Math.abs((h.edge[0] - px) * dy - (h.edge[1] - py) * dx) <= 2 * m;
    });
    line = [fit[0], fit[1], m];
  }
  if (!line) return undefined;
  const [[px, py], [dx, dy], m] = line;
  // Ends: the extreme inliers projected on the line.
  let lo = Number.MAX_VALUE;
  let hi = -Number.MAX_VALUE;
  hits.forEach((h, i) => {
    if (keep[i]) {
      const t = (h.edge[0] - px) * dx + (h.edge[1] - py) * dy;
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
  });
  const a: Point = [px + dx * lo, py + dy * lo];
  const b: Point = [px + dx * hi, py + dy * hi];
  return a[1] <= b[1] ? [a, b, m] : [b, a, m];
}

function patternOf(row: readonly boolean[], x: number, n: number): number {
  let v = 0;
  for (let i = x; i < x + n; i++) v = v * 2 + (row[i] ? 1 : 0);
  return v;
}

/**
 * Builds clean symbol rows from sampled rows of `width` modules: each sampled
 * row takes the cluster most of its codewords belong to; rows where under
 * half do are dropped (they straddle two symbol rows); neighbouring rows of
 * the same cluster are merged.
 */
function cleanRows(sampled: readonly boolean[][], width: number): boolean[][] | undefined {
  const cols = (width - 69) / 17;
  const words = cols + 2;
  const rows: boolean[][] = [];
  let lastCluster: number | undefined;
  const known = new Array<boolean>(words).fill(false);
  for (const row of sampled) {
    let best = [0, 0];
    CLUSTERS.forEach((set, cluster) => {
      let found = 0;
      for (let w = 0; w < words; w++) if (set.has(patternOf(row, 17 * (w + 1), 17))) found++;
      if (found > best[1]) best = [cluster, found];
    });
    if (best[1] * 2 < words) continue;
    const cluster = best[0];
    if (lastCluster !== cluster) {
      if (rows.length === MAX_ROWS) return undefined;
      // A new symbol row: start and stop patterns, then the sampled codewords.
      const out = row.slice();
      for (let i = 0; i < 17; i++) out[i] = ((START_PATTERN >> (16 - i)) & 1) === 1;
      for (let i = 0; i < 18; i++) out[width - 18 + i] = ((STOP_PATTERN >> (17 - i)) & 1) === 1;
      for (let w = 0; w < words; w++)
        known[w] = CLUSTERS[cluster].has(patternOf(row, 17 * (w + 1), 17));
      rows.push(out);
      lastCluster = cluster;
    } else {
      // The same symbol row again: fill in codewords not read yet.
      const out = rows[rows.length - 1];
      for (let w = 0; w < words; w++) {
        const x = 17 * (w + 1);
        if (!known[w] && CLUSTERS[cluster].has(patternOf(row, x, 17))) {
          for (let i = x; i < x + 17; i++) out[i] = row[i];
          known[w] = true;
        }
      }
    }
  }
  return rows;
}

/** Finds and decodes a PDF417 symbol in `bin` (as seen, not turned). */
function detectUpright(bin: Binary): Decoded {
  const [starts, stops] = findHits(bin);
  const s = edgeLine(starts);
  const t = edgeLine(stops);
  if (!s || !t) throw DecodeError.notFound();
  const [sTop, sBottom, ms] = s;
  const [tTop, tBottom, mt] = t;
  const m = (ms + mt) / 2;
  const span = (dist(sTop, tTop) + dist(sBottom, tBottom)) / 2;
  const c = round((span / m - 69) / 17);
  const height = (dist(sTop, sBottom) + dist(tTop, tBottom)) / 2;
  // Sampled rows: about two per module, so a 3-module symbol row is seen at
  // least once away from its edges.
  const count0 = Math.min(Math.max(round((height / m) * 2), 3), 2 * 3 * MAX_ROWS);
  let error = DecodeError.notFound();
  for (const cc of [c, c + 1, Math.max(c - 1, 0)]) {
    if (cc < 1 || cc > MAX_COLS) continue;
    const width = 17 * cc + 69;
    const count = Math.min(count0, Math.floor(SAMPLED_CELLS / width));
    const tr = Perspective.quadToQuad(
      [
        [0, 0],
        [width, 0],
        [width, count],
        [0, count],
      ],
      [sTop, tTop, tBottom, sBottom],
    );
    if (!tr) throw DecodeError.notFound();
    const rows = cleanRows(bin.sampleMapped(tr, width, count), width);
    if (!rows) continue;
    const r = attempt(() => decodePdf417Modules(rows));
    if (!(r instanceof DecodeError)) return r;
    error = r;
  }
  throw error;
}

/** Finds and decodes a PDF417 symbol in `bin` in any quarter turn. */
export function detectPdf417(bin: Binary): Decoded {
  const out = new Outcome();
  for (let turns = 0; turns < 4; turns++) {
    const d = out.keep(attempt(() => detectUpright(bin.turned(turns))));
    if (d) return d;
  }
  throw out.error;
}
