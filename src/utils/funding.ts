/**
 * `.github/FUNDING.yml` as GitHub reads it, for the `funding-links` doctor
 * check. The file can exist (so the `funding` check passes) and still show no
 * Sponsor button: every platform commented out, as in the file `ossready init`
 * writes without a GitHub owner, or keys and values GitHub cannot use. Only
 * the flat `platform: value` / `platform: [a, b]` / `- item` shapes the file
 * takes are parsed; no YAML library is needed. Pure: no I/O.
 *
 * Syntax: https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/displaying-a-sponsor-button-in-your-repository
 */

import { GITHUB_OWNER_RE } from "./github.js";

/** Where GitHub reads the funding file from, in this order. */
export const FUNDING_FILES: readonly string[] = [".github/FUNDING.yml", ".github/FUNDING.yaml"];

/** Platforms that take one username or project name. */
const SINGLE_PLATFORMS = [
  "community_bridge",
  "issuehunt",
  "ko_fi",
  "liberapay",
  "open_collective",
  "patreon",
  "tidelift",
  "polar",
  "buy_me_a_coffee",
  "thanks_dev",
  // Listed in older GitHub docs (LFX Crowdfunding); still accepted.
  "lfx_crowdfunding",
];

/** Every key GitHub accepts, with how many values it takes. */
const PLATFORM_LIMITS: ReadonlyMap<string, number> = new Map([
  ["github", 4],
  ["custom", 4],
  ...SINGLE_PLATFORMS.map((p) => [p, 1] as [string, number]),
]);

/** Hints for keys people commonly write instead of the supported ones (compared without `-` / `_`). */
const KEY_SUGGESTIONS: Readonly<Record<string, string>> = {
  paypal: "; put PayPal links under `custom`",
  buymeacoffee: "; use `buy_me_a_coffee`",
  kofi: "; use `ko_fi`",
  opencollective: "; use `open_collective`",
  githubsponsors: "; use `github`",
  sponsors: "; use `github`",
  thanksdev: "; use `thanks_dev`",
  communitybridge: "; use `community_bridge`",
};

/** Tidelift `platform-name/package-name` platform names. */
const TIDELIFT_PLATFORMS = ["npm", "pypi", "rubygems", "maven", "packagist", "nuget"];

/** One entry GitHub cannot use as written. */
export interface FundingProblem {
  /** 1-based line number */
  line: number;
  kind:
    | "unknown-platform"
    | "duplicate-platform"
    | "too-many-values"
    | "placeholder-value"
    | "invalid-username"
    | "invalid-url"
    | "invalid-tidelift"
    | "unparsed-line";
  /** The key, value or line at fault, as written */
  value: string;
  /** Why GitHub cannot use it, in a few words */
  reason: string;
}

export interface FundingAnalysis {
  /** `platform:` entries written, including empty ones and unsupported keys */
  entries: number;
  /** Supported platforms that have at least one usable value, in file order */
  platforms: string[];
  problems: FundingProblem[];
}

/** Drop a YAML comment: `#` at the start or after whitespace, outside quotes. */
function stripComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1).trim();
  }
  return v;
}

/** The items of a YAML flow sequence body (`a, "b", c`), splitting on commas outside quotes. */
function flowItems(body: string): string[] {
  const items: string[] = [];
  let quote: string | undefined;
  let current = "";
  for (const c of body) {
    if (quote) {
      if (c === quote) quote = undefined;
      current += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      current += c;
    } else if (c === ",") {
      items.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  items.push(current);
  return items.map(unquote).filter((v) => v !== "");
}

function isEmptyScalar(v: string): boolean {
  return v === "" || v === "~" || v.toLowerCase() === "null";
}

/** Values copied from GitHub's docs or templates without filling them in. */
const PLACEHOLDER_VALUES = new Set([
  "USERNAME",
  "OWNER",
  "ORG",
  "PROJECT-NAME",
  "PLATFORM-NAME/PACKAGE-NAME",
  "u/gh/USERNAME",
]);

/** Template text left in place of a value: `YOUR_GITHUB_USERNAME`, `USERNAME`, `<owner>`, `LINK1`, ... */
export function isFundingPlaceholder(value: string): boolean {
  const v = value.trim();
  if (PLACEHOLDER_VALUES.has(v)) return true;
  if (/^<[^>]*>$/.test(v) || /^\[[^\]]*\]$/.test(v)) return true;
  if (/^(?:YOUR[-_A-Z0-9]*|your[-_][-_a-z0-9]+|yourname|yourusername|yourorg)$/.test(v)) return true;
  if (/^LINK\d*$/.test(v)) return true;
  return /^https?:\/\/(?:www\.)?example\.(?:com|org|net)(?:[/?#]\S*)?$/i.test(v);
}

function valueProblem(platform: string, value: string): Pick<FundingProblem, "kind" | "reason"> | undefined {
  if (isFundingPlaceholder(value)) {
    return {
      kind: "placeholder-value",
      reason: "is a template placeholder, not an account or link",
    };
  }
  if (platform === "github" && !GITHUB_OWNER_RE.test(value)) {
    return {
      kind: "invalid-username",
      reason: "is not a GitHub username (letters, digits and hyphens, up to 39 characters, starting with a letter or digit, no `@`)",
    };
  }
  if (platform === "custom" && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(value)) {
    return {
      kind: "invalid-url",
      reason: "is not a complete `http://` or `https://` URL, so GitHub treats it as a path on github.com",
    };
  }
  if (platform === "tidelift") {
    const [name, ...rest] = value.split("/");
    if (!name || !TIDELIFT_PLATFORMS.includes(name) || rest.join("/") === "") {
      return {
        kind: "invalid-tidelift",
        reason: `is not \`platform-name/package-name\` with a Tidelift platform (${TIDELIFT_PLATFORMS.join(", ")})`,
      };
    }
  }
  return undefined;
}

/**
 * Parse a FUNDING.yml and list what keeps GitHub from showing its links: keys
 * that are not platforms GitHub supports, repeated keys, more values than a
 * platform takes (four for `github` and `custom`, one for the rest), template
 * placeholders, malformed GitHub usernames, `custom` links that are not full
 * URLs, Tidelift values without a `platform/package` form, and lines that are
 * not `platform: value`. `platforms` lists the supported platforms left with
 * a usable value; an empty list means GitHub shows no Sponsor button.
 */
export function analyzeFunding(text: string): FundingAnalysis {
  const problems: FundingProblem[] = [];
  const entries: {
    key: string;
    line: number;
    values: { value: string; line: number }[];
  }[] = [];
  let current: (typeof entries)[number] | undefined;

  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = i + 1;
      const body = stripComment(raw).replace(/\s+$/, "");
      if (!body.trim() || body.trim() === "---") return;
      const item = /^\s*-\s*(.*)$/.exec(body);
      if (item && current) {
        const value = unquote(item[1] ?? "");
        if (!isEmptyScalar(value)) current.values.push({ value, line });
        return;
      }
      const pair = /^(["']?)([A-Za-z0-9_-]+)\1\s*:(?:\s+(.*))?$/.exec(body);
      if (!pair) {
        current = undefined;
        problems.push({
          line,
          kind: "unparsed-line",
          value: body.trim(),
          reason: "is not a `platform: value` line, so GitHub cannot read the file",
        });
        return;
      }
      const key = pair[2] ?? "";
      const rest = (pair[3] ?? "").trim();
      current = { key, line, values: [] };
      entries.push(current);
      if (rest.startsWith("[")) {
        const close = rest.lastIndexOf("]");
        const inner = close > 0 ? rest.slice(1, close) : rest.slice(1);
        for (const value of flowItems(inner)) current.values.push({ value, line });
      } else {
        const value = unquote(rest);
        if (!isEmptyScalar(value)) current.values.push({ value, line });
      }
    });

  const seen = new Set<string>();
  const platforms: string[] = [];
  for (const entry of entries) {
    const limit = PLATFORM_LIMITS.get(entry.key);
    if (limit === undefined) {
      const lower = entry.key.toLowerCase();
      const hint = PLATFORM_LIMITS.has(lower)
        ? `; keys are lowercase (\`${lower}\`)`
        : (KEY_SUGGESTIONS[lower.replace(/[-_]/g, "")] ?? "");
      problems.push({
        line: entry.line,
        kind: "unknown-platform",
        value: entry.key,
        reason: `is not a platform GitHub supports${hint}`,
      });
      continue;
    }
    if (seen.has(entry.key)) {
      problems.push({
        line: entry.line,
        kind: "duplicate-platform",
        value: entry.key,
        reason: "is listed twice; put every value in one entry",
      });
      continue;
    }
    seen.add(entry.key);
    if (entry.values.length > limit) {
      problems.push({
        line: entry.line,
        kind: "too-many-values",
        value: entry.key,
        reason:
          limit === 1
            ? `has ${entry.values.length} values but takes one ${entry.key === "tidelift" ? "package" : "username"}`
            : `has ${entry.values.length} values but GitHub takes at most ${limit}`,
      });
    }
    let usable = 0;
    for (const { value, line } of entry.values) {
      const p = valueProblem(entry.key, value);
      if (p) problems.push({ line, value, ...p });
      else usable++;
    }
    if (usable > 0) platforms.push(entry.key);
  }
  problems.sort((a, b) => a.line - b.line);
  return { entries: entries.length, platforms, problems };
}

/** `line 2: @octocat is not a GitHub username (...)` */
export function formatFundingProblem(p: FundingProblem): string {
  switch (p.kind) {
    case "unknown-platform":
    case "duplicate-platform":
    case "too-many-values":
      return `line ${p.line}: key ${p.value} ${p.reason}`;
    case "unparsed-line":
      return `line ${p.line}: \`${p.value}\` ${p.reason}`;
    default:
      return `line ${p.line}: ${p.value} ${p.reason}`;
  }
}
