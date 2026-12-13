/**
 * Relative links in a Markdown file, and whether they resolve in the repo, for
 * the `readme-links` doctor check.
 *
 * Reads inline links and images (`[text](path)`, `![alt](path)`), reference
 * definitions (`[label]: path`) and HTML `href` / `src` attributes. Fenced code
 * blocks, inline code spans and `<!-- -->` comments are ignored. Absolute URLs
 * (`https:`, `mailto:`, `//host`) are not followed, and neither are links that
 * climb above the repo root (`../../issues`, which GitHub resolves to the repo's
 * own pages). A target must exist with the exact case, as on GitHub. A `#fragment`
 * in a Markdown link to a Markdown file (or a bare `#fragment`) must match a
 * heading slug (GitHub's rules) or an explicit `id` / `name` anchor in that file;
 * fragments in HTML attributes are not checked.
 */

import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";

export interface MarkdownLink {
  /** 1-based line in the file */
  line: number;
  /** The link destination as written */
  target: string;
  /** True for HTML `href` / `src` attributes (their `#fragments` are not checked) */
  html?: boolean;
}

export type LinkProblem =
  | { kind: "missing"; line: number; target: string; path: string }
  | { kind: "case"; line: number; target: string; path: string; actual: string }
  | { kind: "anchor"; line: number; target: string; path: string; fragment: string };

/** Blank out text but keep newlines, so line numbers stay right. */
function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

/** Remove fenced code blocks, HTML comments and inline code spans (keeping line breaks). */
export function stripMarkdownCode(text: string): string {
  const lines = text.split("\n");
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = undefined;
      lines[i] = "";
      continue;
    }
    if (m) {
      fence = m[1]!;
      lines[i] = "";
    }
  }
  return lines
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(`+)(?!`)(?:[^\n]|\n(?![ \t]*\n))*?[^`]\1(?!`)/g, blank);
}

/** Read a link destination starting at `start` (just after `(`), allowing balanced parentheses. */
function readDestination(s: string, start: number): string | undefined {
  let i = start;
  while (s[i] === " " || s[i] === "\t") i++;
  if (s[i] === "<") {
    const end = s.indexOf(">", i + 1);
    return end === -1 ? undefined : s.slice(i + 1, end);
  }
  let depth = 0;
  let out = "";
  for (; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "\\" && i + 1 < s.length) {
      out += s[++i];
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (depth === 0) break;
      depth--;
    } else if (/\s/.test(ch)) break;
    out += ch;
  }
  return out;
}

/** Every link destination in a Markdown file, in file order. */
export function findMarkdownLinks(text: string): MarkdownLink[] {
  const src = stripMarkdownCode(text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (index: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const found: { index: number; target: string; html?: boolean }[] = [];
  // Inline links and images: `](` then the destination.
  for (const m of src.matchAll(/\]\(/g)) {
    const index = m.index ?? 0;
    if (index > 0 && src[index - 1] === "\\") continue;
    const target = readDestination(src, index + 2);
    if (target !== undefined) found.push({ index, target });
  }
  // Reference definitions: `[label]: destination` at the start of a line.
  for (const m of src.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*(<[^>\n]*>|\S+)/gm)) {
    const raw = m[1]!;
    found.push({ index: m.index ?? 0, target: raw.startsWith("<") ? raw.slice(1, -1) : raw });
  }
  // HTML attributes.
  for (const m of src.matchAll(/<[a-zA-Z][^>]*?\s(?:href|src)\s*=\s*("[^"]*"|'[^']*')/g)) {
    const raw = m[1]!;
    found.push({ index: (m.index ?? 0) + m[0].length - raw.length, target: raw.slice(1, -1), html: true });
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => ({ line: lineOf(f.index), target: f.target.trim(), ...(f.html ? { html: true } : {}) }));
}

/** True for destinations doctor does not follow: URLs with a scheme, protocol-relative URLs, empty ones. */
export function isExternalLink(target: string): boolean {
  return target === "" || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith("//");
}

/**
 * Heading text without inline HTML tags (`<code>x</code>` → `x`). Only used to
 * compute anchor slugs, never to produce HTML; any `<` / `>` left behind is
 * dropped by the slug's punctuation filter anyway.
 */
function dropHtmlTags(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    // A tag starts with `<` then a letter or `/` (`a < b` is text, as in Markdown).
    const close = text[i] === "<" && /[a-zA-Z/]/.test(text[i + 1] ?? "") ? text.indexOf(">", i + 1) : -1;
    if (close > i + 1) {
      i = close + 1;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
}

/**
 * GitHub's heading anchor for `text` (github-slugger): Markdown formatting
 * removed, lowercased, punctuation dropped, spaces turned into hyphens.
 */
export function githubSlug(text: string, keepEmphasis = false): string {
  const plain = text
    .trim()
    // Images render no text; links keep their text (inline `(url)` or reference `[label]`).
    .replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, "")
    .replace(/\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1")
    .replace(/`/g, "");
  const textOnly = dropHtmlTags(plain);
  return (keepEmphasis ? textOnly : textOnly.replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]*?\S)\1/g, "$2"))
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

/** Every anchor a Markdown file defines: heading slugs (with GitHub's `-1`, `-2` suffixes) and HTML `id` / `name` attributes. */
export function markdownAnchors(text: string): Set<string> {
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // Code spans are kept here: heading text keeps their content.
  const lines = src.split("\n");
  const headings: string[] = [];
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length) fence = undefined;
      continue;
    }
    if (f) {
      fence = f[1]!;
      continue;
    }
    const atx = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (atx) {
      headings.push(atx[1] ?? "");
      continue;
    }
    const next = lines[i + 1];
    if (next !== undefined && line.trim() && /^ {0,3}(=+|-+)[ \t]*$/.test(next) && !/^ {0,3}([-*+]|\d+[.)])\s/.test(line)) {
      headings.push(line.trim());
      i++;
      continue;
    }
    for (const m of line.matchAll(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi)) headings.push(m[1]!);
  }
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  for (const h of headings) {
    const base = githubSlug(h);
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    anchors.add(n === 0 ? base : `${base}-${n}`);
    // Underscores inside words (`snake_case`) are not emphasis: accept the slug that keeps them too.
    const literal = githubSlug(h, true);
    if (literal !== base) anchors.add(n === 0 ? literal : `${literal}-${n}`);
  }
  for (const m of stripMarkdownCode(src).matchAll(/\s(?:id|name)\s*=\s*["']([^"']+)["']/g)) anchors.add(m[1]!);
  return anchors;
}

/** Find `rel` (a repo-relative POSIX path) on disk with exact case. Returns the real path, or undefined. */
async function realCase(root: string, rel: string): Promise<{ exact: boolean; actual: string } | undefined> {
  const parts = rel.split("/").filter(Boolean);
  const actual: string[] = [];
  let exact = true;
  for (const part of parts) {
    let names: string[];
    try {
      names = await readdir(join(root, ...actual));
    } catch {
      return undefined;
    }
    const hit = names.includes(part) ? part : names.find((n) => n.toLowerCase() === part.toLowerCase());
    if (hit === undefined) return undefined;
    if (hit !== part) exact = false;
    actual.push(hit);
  }
  return { exact, actual: actual.join("/") };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd)$/i;

/**
 * Check the relative links in `file` (repo-relative, POSIX) against the files
 * under `root`. `text` is the file's contents.
 */
export async function checkMarkdownLinks(root: string, file: string, text: string): Promise<{ links: number; problems: LinkProblem[] }> {
  const dir = posix.dirname(file);
  const problems: LinkProblem[] = [];
  const anchorCache = new Map<string, Set<string> | undefined>();
  const anchorsOf = async (path: string): Promise<Set<string> | undefined> => {
    if (!anchorCache.has(path)) {
      let content: string | undefined;
      try {
        content = path === file ? text : await readFile(join(root, path), "utf8");
      } catch {
        content = undefined;
      }
      anchorCache.set(path, content === undefined ? undefined : markdownAnchors(content));
    }
    return anchorCache.get(path);
  };
  let links = 0;
  for (const { line, target, html } of findMarkdownLinks(text)) {
    if (isExternalLink(target)) continue;
    const hash = target.indexOf("#");
    const beforeHash = hash === -1 ? target : target.slice(0, hash);
    const fragment = hash === -1 ? "" : safeDecode(target.slice(hash + 1));
    const pathPart = safeDecode(beforeHash.split("?")[0]!);
    let path: string;
    if (pathPart === "") {
      path = file;
    } else {
      const joined = pathPart.startsWith("/") ? posix.normalize(pathPart.slice(1)) : posix.join(dir, pathPart);
      if (joined === ".." || joined.startsWith("../")) continue;
      path = joined === "." ? "" : joined.replace(/\/$/, "");
    }
    links++;
    if (path !== "" && path !== file) {
      const found = await realCase(root, path);
      if (!found) {
        problems.push({ kind: "missing", line, target, path });
        continue;
      }
      if (!found.exact) {
        problems.push({ kind: "case", line, target, path, actual: found.actual });
        continue;
      }
    }
    // HTML `href="#..."` fragments are skipped: generated tables (all-contributors) use them as inert labels.
    if (fragment && !html && MARKDOWN_EXT.test(path)) {
      const anchors = await anchorsOf(path);
      const wanted = fragment.replace(/^user-content-/, "").toLowerCase();
      if (anchors && ![...anchors].some((a) => a.toLowerCase() === wanted)) {
        problems.push({ kind: "anchor", line, target, path, fragment });
      }
    }
  }
  return { links, problems };
}

/** `line 12: docs/guide.md does not exist`, and the case / anchor variants. */
export function formatLinkProblem(p: LinkProblem): string {
  const written = p.target.split(/[?#]/)[0]!.replace(/^(\.\/|\/)+/, "").replace(/\/$/, "");
  const resolved = written === p.path ? "" : ` (${p.path})`;
  switch (p.kind) {
    case "missing":
      return `line ${p.line}: ${p.target}${resolved} does not exist`;
    case "case":
      return `line ${p.line}: ${p.target}${resolved} does not exist; the file is ${p.actual} (GitHub paths are case-sensitive)`;
    case "anchor":
      return `line ${p.line}: ${p.target} matches no heading or anchor in ${p.path}`;
  }
}
