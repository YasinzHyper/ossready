/**
 * A small, dependency-free reading of npm semver ranges, enough for the
 * `pkg-engines` doctor check: is `engines.node` a range npm understands, and
 * does a Node version pinned in `.nvmrc` / `.node-version` fall inside it?
 *
 * The grammar follows node-semver's (non-loose) range syntax: `||` alternatives
 * of space-separated comparators (`<`, `<=`, `>`, `>=`, `=`), X-ranges
 * (`22`, `22.x`, `*`), tilde (`~22.12`), caret (`^22.12`) and hyphen ranges
 * (`22.12 - 24`). Prerelease tags are accepted and ignored.
 */

/** [major, minor, patch]; `Infinity` stands for "any later minor/patch". */
export type NodeVersion = [number, number, number];

interface Bound {
  v: NodeVersion;
  inclusive: boolean;
}

/** One `||` alternative: versions between `lo` and `hi` (unbounded when absent); `empty` matches nothing. */
interface Interval {
  lo?: Bound;
  hi?: Bound;
  empty?: boolean;
}

export type NodeRange = Interval[];

const XR = "(?:0|[1-9]\\d*|[xX*])";
const PARTIAL = `v?(${XR})(?:\\.(${XR})(?:\\.(${XR})(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?)?)?`;
const COMPARATOR_RE = new RegExp(`^(<=|>=|<|>|=|~>?|\\^)?${PARTIAL}$`);
const PARTIAL_RE = new RegExp(`^${PARTIAL}$`);

/** Leading concrete numbers of a partial version (stops at the first wildcard or missing part). */
function concrete(parts: (string | undefined)[]): number[] {
  const out: number[] = [];
  for (const p of parts) {
    if (p === undefined || /^[xX*]$/.test(p)) break;
    out.push(Number(p));
  }
  return out;
}

function fill(nums: number[]): NodeVersion {
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

/** The first version above a partial: 22 → 23.0.0, 22.12 → 22.13.0. */
function next(nums: number[]): NodeVersion {
  if (nums.length === 1) return [nums[0] + 1, 0, 0];
  return [nums[0], nums[1] + 1, 0];
}

function compare(a: NodeVersion, b: NodeVersion): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

const ANY: Interval = {};

function comparatorInterval(op: string, nums: number[]): Interval {
  const k = nums.length;
  const ge = (v: NodeVersion): Interval => ({ lo: { v, inclusive: true } });
  const lt = (v: NodeVersion): Interval => ({ hi: { v, inclusive: false } });
  const between = (lo: NodeVersion, hi: NodeVersion): Interval => ({
    lo: { v: lo, inclusive: true },
    hi: { v: hi, inclusive: false },
  });
  switch (op) {
    case "":
    case "=":
      if (k === 0) return ANY;
      if (k === 3) return { lo: { v: fill(nums), inclusive: true }, hi: { v: fill(nums), inclusive: true } };
      return between(fill(nums), next(nums));
    case ">=":
      return k === 0 ? ANY : ge(fill(nums));
    case ">":
      if (k === 0) return { empty: true };
      return k === 3 ? { lo: { v: fill(nums), inclusive: false } } : ge(next(nums));
    case "<":
      return k === 0 ? { empty: true } : lt(fill(nums));
    case "<=":
      if (k === 0) return ANY;
      return k === 3 ? { hi: { v: fill(nums), inclusive: true } } : lt(next(nums));
    case "~":
    case "~>":
      if (k === 0) return ANY;
      return between(fill(nums), k === 1 ? next(nums) : next(nums.slice(0, 2)));
    case "^": {
      if (k === 0) return ANY;
      const [major, minor = 0, patch = 0] = nums;
      if (major > 0 || k === 1) return between(fill(nums), [major + 1, 0, 0]);
      if (minor > 0 || k === 2) return between(fill(nums), [0, minor + 1, 0]);
      return between(fill(nums), [0, 0, patch + 1]);
    }
    default:
      return ANY;
  }
}

function intersect(a: Interval, b: Interval): Interval {
  if (a.empty || b.empty) return { empty: true };
  let lo = a.lo;
  if (b.lo && (!lo || compare(b.lo.v, lo.v) > 0 || (compare(b.lo.v, lo.v) === 0 && !b.lo.inclusive))) lo = b.lo;
  let hi = a.hi;
  if (b.hi && (!hi || compare(b.hi.v, hi.v) < 0 || (compare(b.hi.v, hi.v) === 0 && !b.hi.inclusive))) hi = b.hi;
  return { lo, hi };
}

function parseAlternative(raw: string): Interval | undefined {
  // node-semver allows whitespace between an operator and its version (">= 22").
  const text = raw.trim().replace(/(<=|>=|<|>|=|~>?|\^)\s+/g, "$1");
  if (text === "") return ANY;
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
  if (hyphen) {
    const from = PARTIAL_RE.exec(hyphen[1]);
    const to = PARTIAL_RE.exec(hyphen[2]);
    if (!from || !to) return undefined;
    const lo = concrete(from.slice(1, 4));
    const hi = concrete(to.slice(1, 4));
    const low: Interval = lo.length ? { lo: { v: fill(lo), inclusive: true } } : ANY;
    let high: Interval = ANY;
    if (hi.length === 3) high = { hi: { v: fill(hi), inclusive: true } };
    else if (hi.length) high = { hi: { v: next(hi), inclusive: false } };
    return intersect(low, high);
  }
  let interval: Interval = ANY;
  for (const token of text.split(/\s+/)) {
    const m = COMPARATOR_RE.exec(token);
    if (!m) return undefined;
    interval = intersect(interval, comparatorInterval(m[1] ?? "", concrete(m.slice(2, 5))));
  }
  return interval;
}

/** Parse an npm semver range; `undefined` when npm would not understand it (e.g. `22+`, `>=22,<25`, `node >= 22`). */
export function parseNodeRange(range: string): NodeRange | undefined {
  const out: NodeRange = [];
  for (const alt of range.split("||")) {
    const interval = parseAlternative(alt);
    if (!interval) return undefined;
    out.push(interval);
  }
  return out;
}

function within(v: NodeVersion, i: Interval): boolean {
  if (i.empty) return false;
  if (i.lo) {
    const c = compare(v, i.lo.v);
    if (c < 0 || (c === 0 && !i.lo.inclusive)) return false;
  }
  if (i.hi) {
    const c = compare(v, i.hi.v);
    if (c > 0 || (c === 0 && !i.hi.inclusive)) return false;
  }
  return true;
}

/** Whether `version` falls inside the range. */
export function rangeAllows(range: NodeRange, version: NodeVersion): boolean {
  return range.some((i) => within(version, i));
}

/**
 * Read a Node version manager file (`.nvmrc`, `.node-version`). Returns the
 * version nvm / fnm / setup-node would resolve, with unspecified parts as
 * `Infinity` (`22` means the newest 22.x), or `undefined` for aliases such as
 * `lts/*`, `node` or `system`, which track releases instead of pinning one.
 */
export function parseNodeVersionFile(text: string): { raw: string; version: NodeVersion } | undefined {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, "").trim())
    .find((l) => l !== "");
  if (!line) return undefined;
  const m = /^v?(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(line);
  if (!m) return undefined;
  const num = (s: string | undefined) => (s === undefined ? Infinity : Number(s));
  return { raw: line, version: [Number(m[1]), num(m[2]), num(m[3])] };
}
