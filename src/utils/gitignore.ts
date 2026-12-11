/**
 * Root `.gitignore` matching, as git reads it, for the `gitignore-rules` doctor check.
 *
 * Supports comments, trailing spaces, escaped leading `#` / `!`, negation,
 * directory-only patterns (trailing `/`), anchored patterns (a `/` at the
 * start or in the middle), `*`, `?`, `[...]` character classes, and `**`
 * (leading double-star slash, trailing double-star slash, and slash double-star slash for zero or more directories).
 * A path is ignored when the last pattern that matches it, or that matches one
 * of its parent directories, ignores it: git never re-includes a file whose
 * parent directory is ignored. Subdirectory `.gitignore` files, `.git/info/exclude`
 * and the global excludes file are not read.
 */

export interface GitignoreRule {
  /** 1-based line in the file */
  line: number;
  /** Pattern text as written (trimmed) */
  pattern: string;
  negated: boolean;
  regex: RegExp;
  dirOnly: boolean;
}

/** Remove trailing spaces unless escaped with a backslash. */
function trimTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) {
    let slashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === "\\"; i--) slashes++;
    if (slashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

const REGEX_SPECIAL = new Set([".", "+", "^", String.fromCharCode(36), "{", "}", "(", ")", "|", "[", "]", "\\"]);

function escapeChar(ch: string): string {
  return REGEX_SPECIAL.has(ch) ? "\\" + ch : ch;
}

/** Translate one gitignore glob into a regex source matching the whole path. */
function globToRegex(pattern: string): string {
  let p = pattern;
  let anchored = false;
  if (p.startsWith("/")) {
    anchored = true;
    p = p.slice(1);
  }
  // A slash anywhere but the end anchors the pattern to the .gitignore directory.
  if (p.replace(/\/$/, "").includes("/")) anchored = true;
  if (p.endsWith("/")) p = p.slice(0, -1);

  let out = "";
  let i = 0;
  // Unanchored patterns match in any directory.
  if (!anchored) out += "(?:.*/)?";
  while (i < p.length) {
    const ch = p[i]!;
    if (ch === "\\" && i + 1 < p.length) {
      out += escapeChar(p[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === "*") {
      const isDouble = p[i + 1] === "*";
      if (isDouble) {
        const atStart = i === 0;
        const beforeSlash = i === 0 || p[i - 1] === "/";
        let j = i + 2;
        const afterSlash = j === p.length || p[j] === "/";
        if (beforeSlash && afterSlash) {
          if (j === p.length) {
            // trailing /** : everything inside
            if (atStart) out += ".*";
            else {
              // drop the slash already emitted before **
              out = out.slice(0, -1);
              out += "/.*";
            }
            i = j;
            continue;
          }
          // **/ or /**/ : zero or more directories
          out += "(?:.*/)?";
          i = j + 1;
          continue;
        }
        // Other consecutive asterisks act like a single *
        out += "[^/]*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i++;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    if (ch === "[") {
      let j = i + 1;
      let cls = "";
      if (p[j] === "!" || p[j] === "^") {
        cls += "^";
        j++;
      }
      if (p[j] === "]") {
        cls += "\\]";
        j++;
      }
      let closed = false;
      while (j < p.length) {
        if (p[j] === "]") {
          closed = true;
          break;
        }
        if (p[j] === "\\" && j + 1 < p.length) {
          cls += "\\\\" + p[j + 1];
          j += 2;
          continue;
        }
        cls += p[j] === "\\" ? "\\\\" : p[j];
        j++;
      }
      if (!closed) {
        out += "\\[";
        i++;
        continue;
      }
      out += "[" + cls + "]";
      i = j + 1;
      continue;
    }
    out += escapeChar(ch);
    i++;
  }
  return "^" + out + "$";
}

/** Parse a root .gitignore into rules, in file order. */
export function parseGitignore(text: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((raw, idx) => {
    let line = trimTrailingSpaces(raw);
    if (!line || line.startsWith("#")) return;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith("\\#") || line.startsWith("\\!")) {
      line = line.slice(1);
    }
    if (!line) return;
    const dirOnly = /(?:^|[^\\])\/$/.test(line) || line === "/";
    let regex: RegExp;
    try {
      regex = new RegExp(globToRegex(line));
    } catch {
      return;
    }
    rules.push({ line: idx + 1, pattern: raw.trim(), negated, regex, dirOnly });
  });
  return rules;
}

function lastMatch(rules: GitignoreRule[], path: string, isDir: boolean): GitignoreRule | undefined {
  let last: GitignoreRule | undefined;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    if (rule.regex.test(path)) last = rule;
  }
  return last;
}

/**
 * Whether git would ignore `path` (relative, `/`-separated, no trailing slash)
 * because of the root `.gitignore`. `isDir` says whether the path is a directory.
 */
export function isIgnored(rules: GitignoreRule[], path: string, isDir = false): boolean {
  const parts = path.split("/").filter(Boolean);
  // An ignored parent directory ignores everything below it, and a negation
  // cannot re-include it.
  for (let n = 1; n < parts.length; n++) {
    const parent = parts.slice(0, n).join("/");
    const m = lastMatch(rules, parent, true);
    if (m && !m.negated) return true;
  }
  const self = lastMatch(rules, parts.join("/"), isDir);
  return Boolean(self && !self.negated);
}

/** Paths the gitignore-rules check wants the root `.gitignore` to ignore. */
export const GITIGNORE_EXPECTATIONS: readonly { path: string; isDir: boolean; label: string; why: string }[] = [
  {
    path: "node_modules/example-pkg/index.js",
    isDir: false,
    label: "node_modules",
    why: "installed dependencies would be committed",
  },
  {
    path: ".env",
    isDir: false,
    label: ".env",
    why: "local secrets in .env would be committed",
  },
];

export interface GitignoreGap {
  /** What is not ignored: `node_modules` or `.env` */
  label: string;
  why: string;
}

/** Which of the expected paths the root `.gitignore` text does not ignore. */
export function gitignoreGaps(text: string): GitignoreGap[] {
  const rules = parseGitignore(text);
  return GITIGNORE_EXPECTATIONS.filter((e) => !isIgnored(rules, e.path, e.isDir)).map((e) => ({
    label: e.label,
    why: e.why,
  }));
}
