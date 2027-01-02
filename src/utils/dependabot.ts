/**
 * Dependabot configuration as GitHub reads it, for the `dependabot-rules`
 * doctor check. The `dependabot` check passes as soon as
 * `.github/dependabot.yml` or `.yaml` exists; this check reads the file and
 * flags configurations GitHub rejects or cannot run.
 *
 * Uses the line-based YAML reader shared with the issue template checks (no
 * YAML dependency), and also reads flow-style values such as
 * `schedule: { interval: weekly }` and `directories: ["/", "/docs"]`.
 *
 * https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { mappingAt, unquote, yamlLines, type Entry, type Line } from "./issueTemplates.js";

/** Values of `package-ecosystem` listed by GitHub's Dependabot options reference. */
export const DEPENDABOT_ECOSYSTEMS = [
  "apm",
  "bazel",
  "bun",
  "bundler",
  "cargo",
  "composer",
  "conda",
  "deno",
  "devcontainers",
  "docker",
  "docker-compose",
  "dotnet-sdk",
  "elm",
  "github-actions",
  "gitsubmodule",
  "gomod",
  "gradle",
  "helm",
  "julia",
  "maven",
  "mix",
  "nix",
  "npm",
  "nuget",
  "opentofu",
  "pip",
  "pre-commit",
  "pub",
  "rust-toolchain",
  "sbt",
  "swift",
  "terraform",
  "uv",
  "vcpkg",
];

export const DEPENDABOT_INTERVALS = ["daily", "weekly", "monthly", "quarterly", "semiannually", "yearly", "cron"];
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// enable-beta-ecosystems is a legacy key that GitHub still documents ("Not currently in use").
const TOP_LEVEL = ["version", "updates", "registries", "multi-ecosystem-groups", "enable-beta-ecosystems"];

/** Package managers whose Dependabot ecosystem is named differently. */
const ECOSYSTEM_HINTS: Record<string, string> = {
  "pip-compile": "pip",
  pipenv: "pip",
  poetry: "pip",
  pnpm: "npm",
  yarn: "npm",
};

export interface DependabotProblem {
  /** Repo-relative file */
  file: string;
  /** 1-based line number, when the problem is on one line */
  line?: number;
  kind:
    | "invalid-document"
    | "invalid-version"
    | "invalid-updates"
    | "invalid-entry"
    | "invalid-ecosystem"
    | "invalid-directory"
    | "invalid-schedule"
    | "invalid-day"
    | "duplicate-update"
    | "unknown-key"
    | "unreadable";
  /** What is wrong and what GitHub does about it, in a few words (Markdown) */
  message: string;
}

export type DependabotRulesStatus =
  | {
      status: "checked";
      /** Repo-relative config file */
      file: string;
      /** Number of entries in `updates` */
      updates: number;
      problems: DependabotProblem[];
    }
  | { status: "skipped"; reason: string };

type Node =
  | { kind: "map"; line: number; fields: Field[] }
  | { kind: "seq"; line: number; items: Node[] }
  | { kind: "scalar"; line: number; value: string; quoted: boolean }
  | { kind: "null"; line: number }
  | { kind: "unknown"; line: number };

interface Field {
  key: string;
  line: number;
  node: Node;
}

const isDash = (text: string) => text === "-" || /^-\s/.test(text);
const isQuoted = (text: string) =>
  text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")));
const isFlow = (text: string) => text.startsWith("[") || text.startsWith("{");

function field(node: Node | undefined, key: string): Field | undefined {
  return node?.kind === "map" ? node.fields.find((f) => f.key === key) : undefined;
}

function textOf(node: Node | undefined): string {
  return node?.kind === "scalar" ? node.value.trim() : "";
}

function plainNull(text: string): boolean {
  return text === "" || /^(?:~|null|Null|NULL)$/.test(text);
}

/** Split flow content at commas (or a mapping pair at its colon), outside quotes and nested collections. */
function splitFlow(text: string, pair = false): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? "";
    if (quote) {
      if (quote === '"' && c === String.fromCharCode(92)) i++;
      else if (c === quote) quote = "";
      continue;
    }
    if ((c === '"' || c === "'") && (i === 0 || /[\s[{,]/.test(text[i - 1] ?? ""))) {
      quote = c;
    } else if (c === "[" || c === "{") {
      depth++;
    } else if (c === "]" || c === "}") {
      depth--;
    } else if (depth === 0) {
      if (!pair && c === ",") {
        out.push(text.slice(start, i).trim());
        start = i + 1;
      } else if (pair && c === ":" && (i === text.length - 1 || /\s/.test(text[i + 1] ?? "") || /^["']/.test(text))) {
        return [text.slice(0, start === 0 ? i : i).trim(), text.slice(i + 1).trim()];
      }
    }
  }
  const last = text.slice(start).trim();
  if (pair) return [last];
  if (last || !out.length) out.push(last);
  return out;
}

/** Parse a Dependabot file into a tree with line numbers. */
function parseDependabot(text: string): {
  root: Node;
  errors: { line: number; message: string }[];
} {
  const anchors = new Map<string, Node>();
  const errors: { line: number; message: string }[] = [];

  const alias = (v: string, line: number): Node => {
    const found = anchors.get(v.slice(1));
    if (found) return found;
    return { kind: "unknown", line };
  };

  const anchored = (v: string, parse: (rest: string) => Node): Node => {
    const m = /^&([^\s,[\]{}]+)\s*(.*)$/.exec(v);
    if (!m) return parse(v);
    const node = parse((m[2] ?? "").trim());
    anchors.set(m[1] ?? "", node);
    return node;
  };

  const scalarNode = (v: string, line: number): Node => {
    if (plainNull(v)) return { kind: "null", line };
    if (v.startsWith("*")) return alias(v, line);
    return { kind: "scalar", line, value: unquote(v), quoted: isQuoted(v) };
  };

  const flow = (raw: string, line: number): Node =>
    anchored(raw.trim(), (v) => {
      if (!isFlow(v)) return scalarNode(v, line);
      const close = v[0] === "[" ? "]" : "}";
      if (!v.endsWith(close)) {
        errors.push({ line, message: "has an unclosed flow collection" });
        return { kind: "unknown", line };
      }
      const inner = v.slice(1, -1).trim();
      const parts = inner ? splitFlow(inner) : [];
      if (v[0] === "[") return { kind: "seq", line, items: parts.map((p) => flow(p, line)) };
      const fields: Field[] = [];
      for (const p of parts) {
        const kv = splitFlow(p, true);
        if (kv.length < 2) {
          errors.push({
            line,
            message: "has a flow mapping entry that is not a `key: value` pair",
          });
          continue;
        }
        fields.push({
          key: unquote(kv[0] ?? ""),
          line,
          node: flow(kv[1] ?? "", line),
        });
      }
      return merge({ kind: "map", line, fields });
    });

  const merge = (node: Node): Node => {
    if (node.kind !== "map") return node;
    const m = node.fields.find((f) => f.key === "<<");
    if (!m) return node;
    const sources = m.node.kind === "seq" ? m.node.items : [m.node];
    const fields = node.fields.filter((f) => f !== m);
    for (const src of sources) {
      if (src.kind === "map") {
        for (const f of src.fields) if (!fields.some((x) => x.key === f.key)) fields.push({ ...f, line: m.line });
      }
    }
    return { ...node, fields };
  };

  const value = (v: string, children: Line[], line: number): Node =>
    anchored(v, (rest) => {
      if (rest === "") {
        return children.length ? block(children) : { kind: "null", line };
      }
      if (isFlow(rest)) return flow([rest, ...children.map((c) => c.text)].join(" "), line);
      if (/^[|>][-+0-9]*$/.test(rest)) {
        const s = children
          .map((c) => c.text)
          .join(" ")
          .trim();
        return { kind: "scalar", line, value: s, quoted: true };
      }
      if (children.length && !rest.startsWith("*")) {
        return scalarNode([rest, ...children.map((c) => c.text)].join(" "), line);
      }
      return scalarNode(rest, line);
    });

  const block = (input: Line[]): Node => {
    const first = input[0];
    if (!first) return { kind: "null", line: 1 };
    if (first.text.startsWith("&") && input.length > 1) {
      return anchored(first.text, () => block(input.slice(1)));
    }
    if (isFlow(first.text)) return flow(input.map((l) => l.text).join(" "), first.no);
    if (isDash(first.text)) {
      const items: Node[] = [];
      let dash: Line | undefined;
      let children: Line[] = [];
      const flush = () => {
        if (!dash) return;
        const rest = dash.text.slice(1);
        const inner = rest.trimStart();
        const indent = dash.indent + 1 + (rest.length - inner.length);
        if (!inner) items.push(children.length ? block(children) : { kind: "null", line: dash.no });
        else {
          const own: Line = { no: dash.no, indent, text: inner };
          const startsMapping = mappingAt([own], indent).length > 0;
          if (startsMapping || isDash(inner)) items.push(block([own, ...children]));
          else items.push(value(inner, children, dash.no));
        }
        children = [];
      };
      for (const l of input) {
        if (l.indent === first.indent && isDash(l.text)) {
          flush();
          dash = l;
        } else if (dash) {
          children.push(l);
        }
      }
      flush();
      return { kind: "seq", line: first.no, items };
    }
    const entries: Entry[] = mappingAt(input, first.indent);
    if (entries.length && entries[0]?.line === first.no) {
      return merge({
        kind: "map",
        line: first.no,
        fields: entries.map((e) => ({
          key: e.key,
          line: e.line,
          node: value(e.value, e.children, e.line),
        })),
      });
    }
    return value(first.text, input.slice(1), first.no);
  };

  const all = yamlLines(text);
  const lines = all.filter(
    (l, i) => !(l.indent === 0 && (l.text === "---" || l.text === "..." || (i === 0 && l.text.startsWith("%")))),
  );
  const root: Node = lines.length ? block(lines) : { kind: "null", line: 1 };
  return { root, errors };
}

/** Normalize a directory for duplicate detection: `/app/` and `/app` are the same location. */
function normalizeDir(dir: string): string {
  const d = dir.replace(/\/{2,}/g, "/").replace(/^(?:\.\/)/, "");
  if (d === "." || d === "./") return "/";
  const absolute = d.startsWith("/") ? d : "/" + d;
  return absolute.length > 1 ? absolute.replace(/\/+$/, "") : absolute;
}

/** Check a Dependabot configuration the way GitHub validates it. */
export function analyzeDependabot(text: string): {
  updates: number;
  problems: Omit<DependabotProblem, "file">[];
} {
  const { root, errors } = parseDependabot(text);
  const problems: Omit<DependabotProblem, "file">[] = [];
  const add = (kind: DependabotProblem["kind"], message: string, line?: number) => {
    problems.push({ ...(line !== undefined ? { line } : {}), kind, message });
  };
  for (const e of errors) add("invalid-document", e.message, e.line);

  if (root.kind === "null") {
    add("invalid-version", "has no top-level `version`; GitHub requires `version: 2`");
    add("invalid-updates", "has no top-level `updates`; GitHub requires a non-empty list of update entries");
    return { updates: 0, problems };
  }
  if (root.kind !== "map") {
    add("invalid-document", "is not a YAML mapping; GitHub needs top-level `version` and `updates` keys", root.line);
    return { updates: 0, problems };
  }

  for (const f of root.fields) {
    if (!TOP_LEVEL.includes(f.key)) {
      add(
        "unknown-key",
        `top-level key \`${f.key}\` is not a Dependabot option (version, updates, registries, multi-ecosystem-groups), so GitHub rejects the configuration`,
        f.line,
      );
    }
  }

  const version = field(root, "version");
  if (!version) {
    add("invalid-version", "has no top-level `version\`; GitHub requires \`version: 2`");
  } else if (version.node.kind !== "unknown" && textOf(version.node) !== "2") {
    const shown = textOf(version.node);
    add(
      "invalid-version",
      `\`version\` is ${shown ? JSON.stringify(shown) : "empty or not a number"}; GitHub requires \`version: 2\``,
      version.line,
    );
  }

  const checkSchedule = (schedule: Field | undefined, at: string, line: number, fallback?: Field): void => {
    const inherited = !schedule && fallback ? fallback : undefined;
    const s = schedule ?? fallback;
    if (!s) {
      add("invalid-schedule", `${at} has no \`schedule.interval\`; GitHub requires an update interval`, line);
      return;
    }
    if (s.node.kind === "unknown") return;
    if (inherited) return; // the group's own schedule is validated separately
    if (s.node.kind !== "map") {
      add("invalid-schedule", `${at} \`schedule\` must be a mapping with an \`interval\``, s.line);
      return;
    }
    const interval = field(s.node, "interval");
    const iv = textOf(interval?.node);
    if (interval?.node.kind !== "unknown") {
      if (!interval || !iv) {
        add(
          "invalid-schedule",
          `${at} has no \`schedule.interval\`; GitHub requires an update interval`,
          interval?.line ?? s.line,
        );
      } else if (!DEPENDABOT_INTERVALS.includes(iv)) {
        add(
          "invalid-schedule",
          `${at} \`schedule.interval\` "${iv}" is not supported (${DEPENDABOT_INTERVALS.join(", ")})`,
          interval.line,
        );
      } else if (iv === "cron") {
        const cron = field(s.node, "cronjob");
        if (cron?.node.kind !== "unknown" && !textOf(cron?.node)) {
          add(
            "invalid-schedule",
            `${at} uses \`schedule.interval: cron\` without \`schedule.cronjob\`; GitHub needs a cron expression`,
            cron?.line ?? interval.line,
          );
        }
      }
    }
    const day = field(s.node, "day");
    if (day && day.node.kind !== "unknown" && !DAYS.includes(textOf(day.node))) {
      const shown = textOf(day.node);
      add(
        "invalid-day",
        `${at} \`schedule.day\` ${shown ? JSON.stringify(shown) : "(empty)"} is not supported (${DAYS.join(", ")})`,
        day.line,
      );
    }
  };

  const groups = field(root, "multi-ecosystem-groups")?.node;
  if (groups?.kind === "map") {
    for (const g of groups.fields) {
      const s = field(g.node, "schedule");
      if (s) checkSchedule(s, `multi-ecosystem-groups.${g.key}`, g.line);
    }
  }

  const updates = field(root, "updates");
  if (!updates) {
    add("invalid-updates", "has no top-level `updates`; GitHub requires a non-empty list of update entries");
    return { updates: 0, problems };
  }
  if (updates.node.kind === "unknown") return { updates: 0, problems };
  if (updates.node.kind !== "seq" || !updates.node.items.length) {
    add(
      "invalid-updates",
      updates.node.kind === "seq" || updates.node.kind === "null"
        ? "`updates` is empty; GitHub requires at least one update entry"
        : "`updates` is not a list; GitHub requires at least one update entry",
      updates.line,
    );
    return { updates: 0, problems };
  }

  const seen = new Map<string, { line: number; index: number }>();
  updates.node.items.forEach((item, index) => {
    const at = `updates[${index}]`;
    if (item.kind === "unknown") return;
    if (item.kind !== "map") {
      add(
        "invalid-entry",
        `${at} is not a mapping; GitHub needs \`package-ecosystem\`, a directory and a \`schedule\``,
        item.line,
      );
      return;
    }

    const ecosystem = field(item, "package-ecosystem");
    const eco = textOf(ecosystem?.node);
    if (ecosystem?.node.kind !== "unknown") {
      if (!ecosystem || !eco) {
        add(
          "invalid-ecosystem",
          `${at} has no \`package-ecosystem\`; GitHub requires one on every update entry`,
          ecosystem?.line ?? item.line,
        );
      } else if (!DEPENDABOT_ECOSYSTEMS.includes(eco)) {
        const hint = Object.hasOwn(ECOSYSTEM_HINTS, eco) ? `; use "${ECOSYSTEM_HINTS[eco]}" instead` : "";
        add(
          "invalid-ecosystem",
          `${at} \`package-ecosystem\` "${eco}" is not one GitHub supports${hint}`,
          ecosystem.line,
        );
      }
    }

    const directory = field(item, "directory");
    const directories = field(item, "directories");
    const dirs: { value: string; line: number }[] = [];
    if (!directory && !directories) {
      add(
        "invalid-directory",
        `${at} has neither \`directory\` nor \`directories\`; GitHub requires one of them`,
        item.line,
      );
    } else if (directory && directories) {
      add(
        "invalid-directory",
        `${at} has both \`directory\` and \`directories\`; use only one of them`,
        directories.line,
      );
    }
    if (directory && directory.node.kind !== "unknown") {
      const d = textOf(directory.node);
      if (!d) add("invalid-directory", `${at} \`directory\` must be a non-empty directory path`, directory.line);
      else dirs.push({ value: d, line: directory.line });
    }
    if (directories && directories.node.kind !== "unknown") {
      if (directories.node.kind !== "seq" || !directories.node.items.length) {
        add("invalid-directory", `${at} \`directories\` must be a non-empty list of directory paths`, directories.line);
      } else {
        for (const d of directories.node.items) {
          if (d.kind === "unknown") continue;
          const v = textOf(d);
          if (!v)
            add("invalid-directory", `${at} \`directories\` contains an empty or non-text directory path`, d.line);
          else dirs.push({ value: v, line: d.line });
        }
      }
    }

    const group = field(item, "multi-ecosystem-group");
    const groupNode = group ? field(groups, textOf(group.node))?.node : undefined;
    checkSchedule(field(item, "schedule"), at, item.line, field(groupNode, "schedule"));

    if (eco) {
      const target = field(item, "target-branch");
      const branch = target && target.node.kind !== "null" ? textOf(target.node) : null;
      const local = new Set<string>();
      for (const d of dirs) {
        const key = JSON.stringify([eco, normalizeDir(d.value), branch]);
        if (local.has(key)) continue;
        local.add(key);
        const other = seen.get(key);
        if (other) {
          add(
            "duplicate-update",
            `${at} duplicates updates[${other.index}] (line ${other.line}): both update "${eco}" in "${d.value}" ${branch === null ? "on the default branch" : `on target branch "${branch}"`}`,
            d.line,
          );
        } else {
          seen.set(key, { line: item.line, index });
        }
      }
    }
  });

  return { updates: updates.node.items.length, problems };
}

export function formatDependabotProblem(p: DependabotProblem): string {
  return `${p.file}${p.line !== undefined ? ` line ${p.line}` : ""}: ${p.message}`;
}

/** Read and check `.github/dependabot.yml` or `.github/dependabot.yaml`; skipped when neither exists. */
export async function checkDependabotRules(root: string): Promise<DependabotRulesStatus> {
  let names: string[];
  try {
    names = await readdir(join(root, ".github"));
  } catch {
    names = [];
  }
  const name = ["dependabot.yml", "dependabot.yaml"].find((n) => names.includes(n));
  if (!name)
    return {
      status: "skipped",
      reason: "no .github/dependabot.yml or .github/dependabot.yaml",
    };
  const file = `.github/${name}`;
  try {
    const result = analyzeDependabot(await readFile(join(root, file), "utf8"));
    return {
      status: "checked",
      file,
      updates: result.updates,
      problems: result.problems.map((p) => ({ file, ...p })),
    };
  } catch {
    return {
      status: "checked",
      file,
      updates: 0,
      problems: [
        {
          file,
          kind: "unreadable",
          message: "could not be read; GitHub needs a readable Dependabot configuration",
        },
      ],
    };
  }
}
