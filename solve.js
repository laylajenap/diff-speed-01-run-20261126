// solve.js — a fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns the makefun-diff/1 patch of the input { old, new }:
// two texts diffed line by line. (main.ts carries that patch as one JSON
// string value per case in answers.json, which is what the scorer compares.)
//
// Lines: a text is cut after every \n, the only separator (\r is part of
// its line); a last line with no \n is a line too. Two lines are equal
// only when they are the same code units, newline or its absence included.
//
// Edit script: the common prefix of lines is kept, then the common suffix
// of the lines left; between them, Myers's greedy search from the first
// lines, keeping on each diagonal the path reaching furthest into the old
// text and, when a deletion and an insertion reach the same point, taking
// the deletion's; no edge diagonal is pruned, and every run of lines equal
// in both texts is followed as far as it goes. The first path to reach
// both ends is the script.
//
// Patch: a line `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`,
// then per hunk a line `@ os ol ns nl` (os one more than the old lines
// before the hunk, ol the old lines it covers, ns and nl the same in the
// new text) and one line per line it covers: `=` if kept, `-` if deleted,
// `+` if inserted. Each run of changes lists its deletions before its
// insertions and shows up to 3 kept lines before and after it; two runs at
// most 6 kept lines apart share a hunk. A line that ends its text with no
// newline is written with one added and followed by a line `%`. Identical
// texts are the header line alone.
//
// Speed: lines are interned to integer ids once per case, Myers runs on
// Int32Arrays with its per-level furthest-x arrays kept in a trace for the
// backtrack, and the patch string is built in a single pass.

const CONTEXT = 3;
const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Split `text` into lines, interning each into `idsByLine`/`lineById`. */
function splitLines(text, idsByLine, lineById, out) {
  let start = 0;
  const len = text.length;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < len) {
        const line = text.slice(start);
        let id = idsByLine.get(line);
        if (id === undefined) {
          id = lineById.length;
          idsByLine.set(line, id);
          lineById.push(line);
        }
        out.push(id);
      }
      return;
    }
    const line = text.slice(start, nl + 1);
    let id = idsByLine.get(line);
    if (id === undefined) {
      id = lineById.length;
      idsByLine.set(line, id);
      lineById.push(line);
    }
    out.push(id);
    start = nl + 1;
  }
}

/**
 * Myers on the middle region A[a0 .. a0+n), B[b0 .. b0+m).
 * Returns a Uint8Array of op types (0 keep, 1 delete, 2 insert), forward.
 *
 * The furthest-x trace is one Int32Array per level, kept for the backtrack.
 * The inner loop walks its source and store indices two steps at a time,
 * and the snake needs a single bounds check: As[xx] is a number while
 * xx < n, Bs[yy] is undefined past the end, and the x check short-circuits
 * before both can be undefined.
 */
function myersMiddle(A, a0, n, B, b0, m) {
  if (n === 0) {
    const ops = new Uint8Array(m);
    ops.fill(INS);
    return ops;
  }
  if (m === 0) {
    const ops = new Uint8Array(n);
    ops.fill(DEL);
    return ops;
  }
  // Views, so the snake loop indexes As[xx] / Bs[yy] directly.
  const As = A.subarray(a0, a0 + n);
  const Bs = B.subarray(b0, b0 + m);

  const trace = [];
  // d = 0: the opening snake from (0, 0).
  let x = 0;
  let y = 0;
  while (x < n && As[x] === Bs[y]) {
    x++;
    y++;
  }
  let vPrev = new Int32Array(1);
  vPrev[0] = x;
  trace.push(vPrev);
  if (x === n && y === m) return new Uint8Array(n); // all kept

  let D = 0;
  let done = false;
  for (let d = 1; !done; d++) {
    const vCur = new Int32Array(2 * d + 1);
    // k = -d: insertion only, from diagonal -(d-1) at vPrev[0].
    let xx = vPrev[0];
    let yy = xx + d;
    while (xx < n && As[xx] === Bs[yy]) {
      xx++;
      yy++;
    }
    vCur[0] = xx;
    if (xx >= n && yy >= m) {
      D = d;
      break;
    }
    // Middle diagonals: insertion only when it reaches strictly further;
    // a tie, or a deletion reaching further, takes the deletion.
    // iDel / iIns / iStore walk the arrays two steps at a time.
    let iDel = 0;
    let iIns = 2;
    let iStore = 2;
    for (let k = -d + 2; k <= d - 2; k += 2) {
      const del = vPrev[iDel] + 1;
      const ins = vPrev[iIns];
      xx = del < ins ? ins : del;
      yy = xx - k;
      while (xx < n && As[xx] === Bs[yy]) {
        xx++;
        yy++;
      }
      vCur[iStore] = xx;
      if (xx >= n && yy >= m) {
        D = d;
        done = true;
        break;
      }
      iDel += 2;
      iIns += 2;
      iStore += 2;
    }
    if (done) break;
    // k = d: deletion only, from diagonal d-1 at vPrev[2d-2].
    xx = vPrev[2 * d - 2] + 1;
    yy = xx - d;
    while (xx < n && As[xx] === Bs[yy]) {
      xx++;
      yy++;
    }
    vCur[2 * d] = xx;
    if (xx >= n && yy >= m) {
      D = d;
      done = true;
    }
    trace.push(vCur);
    vPrev = vCur;
  }

  // Backtrack from (n, m), collecting ops in reverse.
  const rev = [];
  x = n;
  y = m;
  for (let d = D; d >= 1; d--) {
    const vp = trace[d - 1];
    const off = d - 1;
    const k = x - y;
    let prevK;
    if (k === -d) {
      prevK = k + 1;
    } else if (k === d) {
      prevK = k - 1;
    } else {
      const del = vp[k - 1 + off] + 1;
      const ins = vp[k + 1 + off];
      prevK = del < ins ? k + 1 : k - 1;
    }
    const px = vp[prevK + off];
    const py = px - prevK;
    const isIns = prevK === k + 1;
    // The single step lands on (sx, sy); the snake runs to (x, y).
    const sx = isIns ? px : px + 1;
    const sy = isIns ? py + 1 : py;
    while (x > sx && y > sy) {
      rev.push(KEEP);
      x--;
      y--;
    }
    if (isIns) {
      rev.push(INS);
      y--;
    } else {
      rev.push(DEL);
      x--;
    }
  }
  // The opening snake, from (0, 0) to where the backtrack stopped.
  while (x > 0 && y > 0) {
    rev.push(KEEP);
    x--;
    y--;
  }
  const ops = new Uint8Array(rev.length);
  for (let i = 0; i < rev.length; i++) ops[i] = rev[rev.length - 1 - i];
  return ops;
}

export function run(input) {
  const oldText = input.old;
  const newText = input.new;

  const idsByLine = new Map();
  const lineById = [];
  const oldIds = [];
  const newIds = [];
  splitLines(oldText, idsByLine, lineById, oldIds);
  splitLines(newText, idsByLine, lineById, newIds);
  const A = Int32Array.from(oldIds);
  const B = Int32Array.from(newIds);
  const nOld = A.length;
  const nNew = B.length;

  // Common prefix, then common suffix of what is left.
  let p = 0;
  const pMax = nOld < nNew ? nOld : nNew;
  while (p < pMax && A[p] === B[p]) p++;
  let s = 0;
  while (
    s < nOld - p &&
    s < nNew - p &&
    A[nOld - 1 - s] === B[nNew - 1 - s]
  ) {
    s++;
  }
  const n = nOld - p - s;
  const m = nNew - p - s;
  const mid = myersMiddle(A, p, n, B, p, m);

  // Full op list: p keeps, the middle script, s keeps.
  const total = p + mid.length + s;
  const ops = new Uint8Array(total);
  ops.set(mid, p);

  // Old/new line counts consumed before each op, plus change totals.
  const oldAt = new Int32Array(total + 1);
  const newAt = new Int32Array(total + 1);
  let deleted = 0;
  let inserted = 0;
  let o = 0;
  let w = 0;
  for (let i = 0; i < total; i++) {
    const t = ops[i];
    if (t === KEEP) {
      o++;
      w++;
    } else if (t === DEL) {
      o++;
      deleted++;
    } else {
      w++;
      inserted++;
    }
    oldAt[i + 1] = o;
    newAt[i + 1] = w;
  }

  // Change runs: [start, end) op-index pairs, flat.
  const runs = [];
  let i = 0;
  while (i < total) {
    if (ops[i] !== KEEP) {
      const start = i;
      while (i < total && ops[i] !== KEEP) i++;
      runs.push(start, i);
    } else {
      i++;
    }
  }
  const runCount = runs.length / 2;

  // Merge runs into hunks: two runs at most 2*CONTEXT kept lines apart
  // share a hunk; a hunk shows up to CONTEXT kept lines around its runs.
  const hunks = []; // flat [startOp, endOp) pairs
  for (let r = 0; r < runCount; r++) {
    const rStart = runs[2 * r];
    const rEnd = runs[2 * r + 1];
    if (hunks.length > 0) {
      const prevRunEnd = runs[2 * (r - 1) + 1];
      if (rStart - prevRunEnd <= 2 * CONTEXT) {
        // Extend the open hunk: its end moves past this run (trailing
        // context is fixed when the hunk finally closes).
        hunks[hunks.length - 1] = rEnd;
        continue;
      }
      // Close the previous hunk with its trailing context.
      const gapAfter = rStart - prevRunEnd;
      const trail = gapAfter < CONTEXT ? gapAfter : CONTEXT;
      hunks[hunks.length - 1] = prevRunEnd + trail;
    }
    const gapBefore = r === 0 ? rStart : rStart - runs[2 * (r - 1) + 1];
    const lead = gapBefore < CONTEXT ? gapBefore : CONTEXT;
    hunks.push(rStart - lead, rEnd);
  }
  if (hunks.length > 0) {
    const lastRunEnd = runs[runs.length - 1];
    const gapAfter = total - lastRunEnd;
    const trail = gapAfter < CONTEXT ? gapAfter : CONTEXT;
    hunks[hunks.length - 1] = lastRunEnd + trail;
  }
  const hunkCount = hunks.length / 2;

  // Build the patch in one pass.
  const parts = [];
  parts.push(
    `makefun-diff/1 old=${nOld} new=${nNew} hunks=${hunkCount} deleted=${deleted} inserted=${inserted}\n`,
  );
  for (let h = 0; h < hunkCount; h++) {
    const hs = hunks[2 * h];
    const he = hunks[2 * h + 1];
    const os = oldAt[hs] + 1;
    const ol = oldAt[he] - oldAt[hs];
    const ns = newAt[hs] + 1;
    const nl = newAt[he] - newAt[hs];
    parts.push(`@ ${os} ${ol} ${ns} ${nl}\n`);
    let j = hs;
    while (j < he) {
      const t = ops[j];
      if (t === KEEP) {
        const line = lineById[A[oldAt[j]]];
        parts.push(
          line.charCodeAt(line.length - 1) === 10
            ? `=${line}`
            : `=${line}\n%\n`,
        );
        j++;
      } else {
        // One change run: its deletions first, then its insertions.
        let k = j;
        while (k < he && ops[k] !== KEEP) k++;
        for (let q = j; q < k; q++) {
          if (ops[q] === DEL) {
            const line = lineById[A[oldAt[q]]];
            parts.push(
              line.charCodeAt(line.length - 1) === 10
                ? `-${line}`
                : `-${line}\n%\n`,
            );
          }
        }
        for (let q = j; q < k; q++) {
          if (ops[q] === INS) {
            const line = lineById[B[newAt[q]]];
            parts.push(
              line.charCodeAt(line.length - 1) === 10
                ? `+${line}`
                : `+${line}\n%\n`,
            );
          }
        }
        j = k;
      }
    }
  }
  return parts.join('');
}
