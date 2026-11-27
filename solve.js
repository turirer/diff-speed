// diff-speed: a faster drop-in for makefun-diff 1.0.0.
//
// run({ old, new }) returns exactly makefun-diff 1.0.0's patch string for the two texts:
// the same line cutting (after every "\n"; a last line without one is a line too, and its
// absence is part of the line), the same common prefix/suffix trim, the same greedy Myers
// search (the furthest point per diagonal, a deletion preferred when a deletion and an
// insertion reach the same point, no diagonal pruned, every run of equal lines followed
// to its end), and the same patch format (the "makefun-diff/1 ..." header, "@ os ol ns
// nl" hunks with up to 3 context lines, hunks merged when at most 6 kept lines apart,
// "%" after a line that ends its text without a newline, identical texts the header
// alone).
//
// Where the speed comes from: each distinct line is hashed to a small integer id once
// (a Map from line content, the newline's presence folded into the id), so the search
// compares integers in typed arrays instead of strings; the greedy search keeps only
// the furthest x per (edit count, diagonal) cell in one growable Int32Array and
// recovers the winning path by backtracking, instead of allocating a path object and a
// component object per cell; and the patch is assembled with one array join.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** Split a text into line contents (no "\n"); `bare` says the last line has no "\n". */
function splitText(text) {
  const parts = text.split('\n');
  let n = parts.length;
  let bare = false;
  if (parts[n - 1] === '') n -= 1;
  else bare = true;
  return { parts, n, bare };
}

/** Integer ids for the lines: equal lines (newline presence included) share an id. */
function lineIds(parts, n, bare, idMap, state) {
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = parts[i];
    let base = idMap.get(s);
    if (base === undefined) {
      base = state.next++;
      idMap.set(s, base);
    }
    out[i] = base * 2 + 1;
  }
  if (bare && n > 0) out[n - 1] -= 1;
  return out;
}

/**
 * The greedy Myers search of A into B (both non-empty). Returns the edit runs as
 * parallel arrays { kinds, counts } in order. xs[cell(d, k)] holds the furthest x
 * (old lines consumed) a path of d edits reaches on diagonal k = x - y, after its
 * snake; -1 when no path of d edits reaches k. cell(d, k) = d(d+1)/2 + (k+d)/2.
 */
function myersRuns(A, B, N, M) {
  let cap = 1 << 16;
  let xs = new Int32Array(cap);
  let x = 0;
  while (x < N && x < M && A[x] === B[x]) x++;
  xs[0] = x;
  let D = -1;
  if (x >= N && x >= M) D = 0;
  const maxD = N + M;
  for (let d = 1; D < 0 && d <= maxD; d++) {
    const base = (d * (d + 1)) / 2;
    const prev = base - d;
    if (base + d + 1 > cap) {
      let ncap = cap * 2;
      while (ncap < base + d + 1) ncap *= 2;
      const nxs = new Int32Array(ncap);
      nxs.set(xs);
      xs = nxs;
      cap = ncap;
    }
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      let delX = -1;
      let insX = -1;
      if (j >= 1) {
        const pv = xs[prev + j - 1];
        if (pv >= 0 && pv < N) delX = pv + 1;
      }
      if (j < d) {
        const pv = xs[prev + j];
        if (pv >= 0 && pv - (k + 1) < M) insX = pv;
      }
      if (delX < 0 && insX < 0) {
        xs[base + j] = -1;
        continue;
      }
      // The furthest candidate; a deletion when both reach the same x.
      let cx = delX >= insX ? delX : insX;
      let y = cx - k;
      while (cx < N && y < M && A[cx] === B[y]) {
        cx++;
        y++;
      }
      xs[base + j] = cx;
      if (cx >= N && y >= M) {
        D = d;
        break;
      }
    }
  }
  if (D < 0) throw new Error('diff-speed: the search ended without reaching both ends');
  // Backtrack the winning path from (N, M) to (0, 0), collecting runs in reverse.
  const kinds = [];
  const counts = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = kinds.length - 1;
    if (last >= 0 && kinds[last] === kind) counts[last] += count;
    else {
      kinds.push(kind);
      counts.push(count);
    }
  };
  let bx = N;
  let by = M;
  for (let d = D; d >= 1; d--) {
    const k = bx - by;
    const j = (k + d) / 2;
    const base = (d * (d + 1)) / 2;
    const prev = base - d;
    let delX = -1;
    let insX = -1;
    if (j >= 1) {
      const pv = xs[prev + j - 1];
      if (pv >= 0 && pv < N) delX = pv + 1;
    }
    if (j < d) {
      const pv = xs[prev + j];
      if (pv >= 0 && pv - (k + 1) < M) insX = pv;
    }
    let preX;
    let kind;
    if (delX >= insX) {
      preX = delX;
      kind = DELETE;
    } else {
      preX = insX;
      kind = INSERT;
    }
    pushRun(KEEP, bx - preX);
    pushRun(kind, 1);
    if (kind === DELETE) {
      bx = preX - 1;
      by = preX - k;
    } else {
      bx = preX;
      by = preX - k - 1;
    }
  }
  pushRun(KEEP, bx);
  kinds.reverse();
  counts.reverse();
  return { kinds, counts };
}

/** A line as the patch writes it: op, content, newline, and "%" when the line had no newline. */
function writtenLine(op, parts, i, n, bare) {
  return bare && i === n - 1 ? `${op}${parts[i]}\n%\n` : `${op}${parts[i]}\n`;
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  const oldS = splitText(input.old);
  const newS = splitText(input.new);
  const on = oldS.n;
  const nn = newS.n;
  const idMap = new Map();
  const state = { next: 0 };
  const A = lineIds(oldS.parts, on, oldS.bare, idMap, state);
  const B = lineIds(newS.parts, nn, newS.bare, idMap, state);

  // The common prefix, then the common suffix of what is left.
  const minNM = on < nn ? on : nn;
  let pre = 0;
  while (pre < minNM && A[pre] === B[pre]) pre++;
  let suf = 0;
  const maxSuf = minNM - pre;
  while (suf < maxSuf && A[on - 1 - suf] === B[nn - 1 - suf]) suf++;
  const N = on - pre - suf;
  const M = nn - pre - suf;

  // The full edit script as runs.
  const kinds = [];
  const counts = [];
  if (pre > 0) {
    kinds.push(KEEP);
    counts.push(pre);
  }
  if (N === 0 && M > 0) {
    kinds.push(INSERT);
    counts.push(M);
  } else if (M === 0 && N > 0) {
    kinds.push(DELETE);
    counts.push(N);
  } else if (N > 0 && M > 0) {
    const mid = myersRuns(A.subarray(pre, pre + N), B.subarray(pre, pre + M), N, M);
    for (let i = 0; i < mid.kinds.length; i++) {
      kinds.push(mid.kinds[i]);
      counts.push(mid.counts[i]);
    }
  }
  if (suf > 0) {
    kinds.push(KEEP);
    counts.push(suf);
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const co = [];
  const cp = [];
  const cd = [];
  const ci = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    const cnt = counts[i];
    if (kind === KEEP) {
      o += cnt;
      p += cnt;
      continue;
    }
    const last = co.length - 1;
    if (last < 0 || co[last] + cd[last] !== o || cp[last] + ci[last] !== p) {
      co.push(o);
      cp.push(p);
      cd.push(0);
      ci.push(0);
    }
    const li = co.length - 1;
    if (kind === DELETE) {
      cd[li] += cnt;
      o += cnt;
      deleted += cnt;
    } else {
      ci[li] += cnt;
      p += cnt;
      inserted += cnt;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < co.length; i++) {
    const lh = hunks.length - 1;
    if (lh >= 0 && co[i] - (co[hunks[lh][1]] + cd[hunks[lh][1]]) <= 2 * CONTEXT) hunks[lh][1] = i;
    else hunks.push([i, i]);
  }

  const out = [
    `makefun-diff/1 old=${on} new=${nn} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`,
  ];
  for (const h of hunks) {
    const hi = h[0];
    const hj = h[1];
    const fo = co[hi];
    const fp = cp[hi];
    const lo = co[hj];
    const lp = cp[hj];
    const ld = cd[hj];
    const li = ci[hj];
    const oldStart = Math.max(0, fo - CONTEXT);
    const newStart = fp - (fo - oldStart);
    const after = Math.min(CONTEXT, on - (lo + ld));
    const oldEnd = lo + ld + after;
    const newEnd = lp + li + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let i = hi; i <= hj; i++) {
      for (; at < co[i]; at++) out.push(writtenLine('=', oldS.parts, at, on, oldS.bare));
      for (let t = 0; t < cd[i]; t++) out.push(writtenLine('-', oldS.parts, co[i] + t, on, oldS.bare));
      for (let t = 0; t < ci[i]; t++) out.push(writtenLine('+', newS.parts, cp[i] + t, nn, newS.bare));
      at = co[i] + cd[i];
    }
    for (; at < oldEnd; at++) out.push(writtenLine('=', oldS.parts, at, on, oldS.bare));
  }
  return out.join('');
}
