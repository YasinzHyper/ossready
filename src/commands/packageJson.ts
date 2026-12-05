import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkInfo } from "../checks.js";
import { ADD_LINKS_COMMAND, githubRepoFromUrl, gitRemoteUrls } from "../utils/github.js";
import { npmNameProblem, suggestNpmName } from "../utils/npmName.js";
import { parseNodeRange, parseNodeVersionFile, rangeAllows } from "../utils/nodeRange.js";

/**
 * npm publish-readiness checks for `ossready doctor`. They only run when the
 * audited directory has a package.json that is not `"private": true`.
 */

export type PackageJson = Record<string, unknown>;

export type PackageJsonState =
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | { kind: "ok"; pkg: PackageJson; text: string };

/** Whether the publish-readiness checks ran, and why not when they were skipped. */
export type PackageJsonStatus = { status: "checked" } | { status: "skipped"; reason: string };

export interface PackageJsonCheckDef {
  /** Stable identifier (useful for --json consumers) */
  id: string;
  label: string;
  /** Generic advice; failing results carry a more specific `detail` */
  hint: string;
}

/** Labels come from the check catalogue (src/checks.ts). */
export const PACKAGE_JSON_CHECKS: readonly PackageJsonCheckDef[] = [
  {
    id: "pkg-name-version",
    label: checkInfo("pkg-name-version").title,
    hint: 'Set "name" and a semver "version" (e.g. "0.1.0").',
  },
  {
    id: "pkg-description",
    label: checkInfo("pkg-description").title,
    hint: 'Add a one-line "description"; npm search and the package page show it.',
  },
  {
    id: "pkg-license",
    label: checkInfo("pkg-license").title,
    hint: 'Set "license" to the SPDX id of your LICENSE file (e.g. "MIT").',
  },
  {
    id: "pkg-links",
    label: checkInfo("pkg-links").title,
    hint: `Add "repository", "bugs" and "homepage" so npm links back to your repo (\`${ADD_LINKS_COMMAND}\` adds them).`,
  },
  {
    id: "pkg-engines",
    label: checkInfo("pkg-engines").title,
    hint: 'Declare the supported Node.js range in "engines": { "node": ">=22.12" }, and keep .nvmrc / .node-version inside it.',
  },
  {
    id: "pkg-files",
    label: checkInfo("pkg-files").title,
    hint: 'Add a "files" allowlist (e.g. ["dist"]) or an .npmignore so npm publish does not ship everything.',
  },
  {
    id: "pkg-entry",
    label: checkInfo("pkg-entry").title,
    hint: 'Point "main" / "exports" (libraries) or "bin" (CLIs) at built files that get published.',
  },
  {
    id: "pkg-types",
    label: checkInfo("pkg-types").title,
    hint: 'Ship .d.ts files for library entry points: a "types" condition in each "exports" subpath, or "types" next to "main".',
  },
  {
    id: "pkg-bin",
    label: checkInfo("pkg-bin").title,
    hint: 'Start every "bin" script with "#!/usr/bin/env node" (LF line ending, no BOM), or the shell cannot run it.',
  },
  {
    id: "pkg-prepack",
    label: checkInfo("pkg-prepack").title,
    hint: 'Entry points in a git-ignored build directory need a build before packing; add "prepack": "npm run build" to "scripts".',
  },
  {
    id: "pkg-install-scripts",
    label: checkInfo("pkg-install-scripts").title,
    hint: 'preinstall / install / postinstall scripts run for everyone who installs the package; move development setup to "prepare".',
  },
  {
    id: "pkg-publish-access",
    label: checkInfo("pkg-publish-access").title,
    hint: 'Scoped packages publish as restricted by default; set "publishConfig": { "access": "public" }.',
  },
  {
    id: "pkg-citation",
    label: checkInfo("pkg-citation").title,
    hint: "Keep CITATION.cff `version`, `license` and `repository-code` in step with package.json; bump `version` and `date-released` when you release.",
  },
];

export interface PackageJsonOutcome {
  ok: boolean;
  /** What satisfied the check (when ok) */
  foundAt?: string;
  /** Actionable reason (when failing) */
  detail?: string;
}

export async function readPackageJson(root: string): Promise<PackageJsonState> {
  let text: string;
  try {
    text = await readFile(join(root, "package.json"), "utf8");
  } catch {
    return { kind: "missing" };
  }
  try {
    const pkg: unknown = JSON.parse(text);
    if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
      return { kind: "invalid", error: "package.json is not a JSON object" };
    }
    return { kind: "ok", pkg: pkg as PackageJson, text };
  } catch (err) {
    return {
      kind: "invalid",
      error: `package.json is not valid JSON (${err instanceof Error ? err.message : String(err)})`,
    };
  }
}

/** Decide whether the checks apply; returns the skip reason when they do not. */
export function packageJsonSkipReason(state: PackageJsonState): string | undefined {
  if (state.kind === "missing") return "no package.json";
  if (state.kind === "invalid") return state.error;
  if (state.pkg.private === true) return '"private": true, so this package is not published to npm';
  return undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

/** A `repository` / `bugs` value: a non-empty string, or an object with a non-empty `url`. */
export function linkUrl(v: unknown): string | undefined {
  if (nonEmpty(v)) return v.trim();
  if (isObject(v) && nonEmpty(v.url)) return v.url.trim();
  return undefined;
}

function sameGithubRepo(a: { owner: string; repo: string }, b: { owner: string; repo: string }): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}

function githubSlug(r: { owner: string; repo: string }): string {
  return `github.com/${r.owner}/${r.repo}`;
}

/**
 * `repository`, `bugs` and `homepage` that point at a different GitHub
 * repository than the git remotes, or than each other (a package.json copied
 * from a template or another project, or a repo that moved). Only github.com
 * URLs are compared; a remote that is not on github.com, or no `.git`
 * directory, skips the remote comparison. Any GitHub remote may match, so a
 * fork clone whose `upstream` is the real repo passes.
 */
async function linksMismatch(root: string, pkg: PackageJson): Promise<string[]> {
  const repoUrl = linkUrl(pkg.repository);
  const repo = repoUrl ? githubRepoFromUrl(repoUrl) : undefined;
  if (!repo) return [];
  const problems: string[] = [];

  const remotes = (await gitRemoteUrls(root))
    .map((r) => ({ name: r.name, hit: githubRepoFromUrl(r.url) }))
    .filter((r): r is { name: string; hit: { owner: string; repo: string } } => Boolean(r.hit));
  if (remotes.length && !remotes.some((r) => sameGithubRepo(r.hit, repo))) {
    const remote = remotes.find((r) => r.name === "origin") ?? remotes[0]!;
    problems.push(
      `"repository" is ${githubSlug(repo)} but the ${remote.name} git remote is ${githubSlug(remote.hit)}: npm links to the wrong repo, and \`npm publish --provenance\` (trusted publishing) rejects a "repository" that does not match the repository the workflow runs in; update "repository", "bugs" and "homepage"`,
    );
  }

  const others: [string, string | undefined][] = [
    ["bugs", linkUrl(pkg.bugs)],
    ["homepage", nonEmpty(pkg.homepage) ? pkg.homepage.trim() : undefined],
  ];
  for (const [key, url] of others) {
    const hit = url ? githubRepoFromUrl(url) : undefined;
    if (hit && !sameGithubRepo(hit, repo)) {
      problems.push(`"${key}" points at ${githubSlug(hit)} but "repository" is ${githubSlug(repo)}`);
    }
  }
  return problems;
}

const LICENSE_FILE_RE = /^(licen[cs]e|copying)(\.(md|txt))?$/i;

async function licenseFile(root: string): Promise<{ name: string; text: string } | undefined> {
  let names: string[] = [];
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isFile() && LICENSE_FILE_RE.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return undefined;
  }
  const name = names[0];
  if (!name) return undefined;
  try {
    return { name, text: await readFile(join(root, name), "utf8") };
  } catch {
    return undefined;
  }
}

/** SPDX id of a LICENSE text when it is recognisable (MIT or Apache-2.0); undefined otherwise. */
export function detectLicenseSpdx(text: string): string | undefined {
  if (/^\s*MIT License/i.test(text) || /Permission is hereby granted, free of charge/i.test(text)) {
    return "MIT";
  }
  if (/Apache License/i.test(text) && /Version 2\.0/i.test(text)) return "Apache-2.0";
  return undefined;
}

/** Files npm always publishes, whatever `files` says. */
const ALWAYS_PUBLISHED = /^(package\.json|readme(\..*)?|licen[cs]e(\..*)?)$/i;

function coveredByFiles(path: string, files: string[]): boolean {
  if (ALWAYS_PUBLISHED.test(path)) return true;
  return files.some((raw) => {
    if (raw.startsWith("!")) return false;
    const f = raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
    if (!f) return false;
    // Globs are matched leniently rather than re-implementing npm's matcher.
    if (f.includes("*")) return true;
    return path === f || path.startsWith(`${f}/`);
  });
}

interface EntryRef {
  field: string;
  path: unknown;
}

function collectExports(v: unknown, field: string, out: EntryRef[]): void {
  if (v === null) return; // `null` blocks a subpath on purpose
  if (Array.isArray(v)) {
    v.forEach((x, i) => collectExports(x, `${field}[${i}]`, out));
  } else if (isObject(v)) {
    for (const [key, x] of Object.entries(v)) collectExports(x, `${field}["${key}"]`, out);
  } else {
    out.push({ field, path: v });
  }
}

function entryRefs(pkg: PackageJson): EntryRef[] {
  const out: EntryRef[] = [];
  if (pkg.main !== undefined) out.push({ field: "main", path: pkg.main });
  if (isObject(pkg.bin)) {
    for (const [key, v] of Object.entries(pkg.bin)) out.push({ field: `bin.${key}`, path: v });
  } else if (pkg.bin !== undefined) {
    out.push({ field: "bin", path: pkg.bin });
  }
  if (pkg.exports !== undefined) collectExports(pkg.exports, "exports", out);
  return out;
}

function entryProblem(ref: EntryRef, files: string[] | undefined): string | undefined {
  const { field, path } = ref;
  if (!nonEmpty(path)) return `"${field}" must be a non-empty path string`;
  const p = path.trim();
  const norm = p.replace(/^\.\//, "");
  if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || norm.split(/[\\/]/).includes("..")) {
    return `"${field}" (${p}) must be a relative path inside the package`;
  }
  if (/\.(ts|tsx|mts|cts)$/i.test(norm) && !/\.d\.(ts|mts|cts)$/i.test(norm)) {
    return `"${field}" (${p}) points at TypeScript source; point it at the built .js output`;
  }
  if (files && files.length > 0 && !coveredByFiles(norm, files)) {
    return `"${field}" (${p}) is not included in "files", so it would be missing from the published package`;
  }
  return undefined;
}

const JS_TARGET_RE = /\.(js|mjs|cjs|jsx)$/i;
const DTS_RE = /\.d\.(ts|mts|cts)$/i;

/** `./dist/index.js` -> `dist/index.js` (undefined for non-strings). */
function normPath(v: unknown): string | undefined {
  return nonEmpty(v) ? v.trim().replace(/^\.\//, "") : undefined;
}

/** A JavaScript file TypeScript would need declarations for (patterns and non-JS assets are skipped). */
function isJsTarget(path: string): boolean {
  return !path.includes("*") && (JS_TARGET_RE.test(path) || !/\.[A-Za-z0-9]+$/.test(path.split("/").pop() ?? ""));
}

/** The declaration file TypeScript picks up next to a JavaScript file (`x.js` -> `x.d.ts`, `x.mjs` -> `x.d.mts`). */
export function siblingDeclaration(path: string): string {
  const m = /\.(m|c)?jsx?$/i.exec(path);
  if (!m) return `${path}.d.ts`;
  const flavour = (m[1] ?? "").toLowerCase();
  return `${path.slice(0, m.index)}.d.${flavour}ts`;
}

interface ExportTargets {
  /** Every non-`types` string target under the subpath, with its field path */
  targets: { field: string; path: string }[];
  /** `types` condition values found under the subpath */
  types: { field: string; path: unknown }[];
  /** Condition objects where `types` comes after another condition (it must be first) */
  late: string[];
}

function collectSubpath(v: unknown, field: string, out: ExportTargets): void {
  if (v === null || v === undefined) return;
  if (Array.isArray(v)) {
    v.forEach((x, i) => collectSubpath(x, `${field}[${i}]`, out));
  } else if (isObject(v)) {
    const keys = Object.keys(v);
    const typesAt = keys.findIndex((k) => k === "types" || k.startsWith("types@"));
    if (typesAt > 0) out.late.push(`${field}["${keys[typesAt]}"]`);
    for (const [key, x] of Object.entries(v)) {
      const f = `${field}["${key}"]`;
      if (key === "types" || key.startsWith("types@")) collectTypes(x, f, out);
      else collectSubpath(x, f, out);
    }
  } else if (nonEmpty(v)) {
    out.targets.push({ field, path: v.trim().replace(/^\.\//, "") });
  }
}

function collectTypes(v: unknown, field: string, out: ExportTargets): void {
  if (v === null || v === undefined) return;
  if (isObject(v) || Array.isArray(v)) {
    // Nested conditions under "types" (rare): every string inside is a declaration path.
    const inner: ExportTargets = { targets: [], types: [], late: [] };
    collectSubpath(v, field, inner);
    for (const t of inner.targets) out.types.push({ field: t.field, path: t.path });
    out.types.push(...inner.types);
  } else {
    out.types.push({ field, path: v });
  }
}

/**
 * Split `exports` into subpaths with the field name used in messages:
 * `{ ".": ..., "./x": ... }` gives one per key; strings, arrays and condition
 * maps are the "." subpath written as plain `exports`.
 */
function exportSubpaths(exp: unknown): [field: string, value: unknown][] {
  if (isObject(exp)) {
    const keys = Object.keys(exp);
    if (keys.length > 0 && keys.every((k) => k.startsWith("."))) {
      return Object.entries(exp).map(([k, v]) => [`exports["${k}"]`, v]);
    }
  }
  return [["exports", exp]];
}

function declarationProblem(field: string, path: unknown, files: string[] | undefined): string | undefined {
  if (!nonEmpty(path)) return `"${field}" must be a non-empty path string`;
  const p = path.trim();
  const norm = p.replace(/^\.\//, "");
  if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || norm.split(/[\\/]/).includes("..")) {
    return `"${field}" (${p}) must be a relative path inside the package`;
  }
  if (!norm.includes("*") && !DTS_RE.test(norm)) {
    return `"${field}" (${p}) should point at a .d.ts / .d.mts / .d.cts declaration file`;
  }
  if (files && files.length > 0 && !coveredByFiles(norm, files)) {
    return `"${field}" (${p}) is not included in "files", so TypeScript users would not get it`;
  }
  return undefined;
}

async function exists(root: string, path: string): Promise<boolean> {
  try {
    await access(join(root, path));
    return true;
  } catch {
    return false;
  }
}

/**
 * pkg-types: library entry points (`main`, `exports` JavaScript targets that are
 * not also `bin` scripts) need declarations TypeScript can find.
 */
async function evaluateTypes(
  root: string,
  pkg: PackageJson,
  files: string[] | undefined,
): Promise<PackageJsonOutcome> {
  const binTargets = new Set<string>();
  if (isObject(pkg.bin)) {
    for (const v of Object.values(pkg.bin)) {
      const n = normPath(v);
      if (n) binTargets.add(n);
    }
  } else {
    const n = normPath(pkg.bin);
    if (n) binTargets.add(n);
  }
  const isLibTarget = (path: string) => isJsTarget(path) && !binTargets.has(path);
  const topField = pkg.types !== undefined ? "types" : pkg.typings !== undefined ? "typings" : undefined;
  const topTypes = topField ? pkg[topField] : undefined;
  const problems: string[] = [];

  if (topField) {
    const p = declarationProblem(topField, topTypes, files);
    if (p) problems.push(p);
  }

  let libEntries = 0;
  if (pkg.exports !== undefined && pkg.exports !== null) {
    for (const [field, value] of exportSubpaths(pkg.exports)) {
      const found: ExportTargets = { targets: [], types: [], late: [] };
      collectSubpath(value, field, found);
      for (const t of found.types) {
        const p = declarationProblem(t.field, t.path, files);
        if (p) problems.push(p);
      }
      for (const f of found.late) {
        problems.push(`"${f}" must be the first condition in its object; conditions match in order, so TypeScript never reaches it`);
      }
      const lib = found.targets.filter((t) => isLibTarget(t.path));
      if (lib.length === 0) continue;
      libEntries++;
      if (found.types.length > 0) continue;
      const missing: string[] = [];
      for (const t of lib) {
        if (!(await exists(root, siblingDeclaration(t.path)))) missing.push(t.path);
      }
      if (missing.length === 0) continue;
      const shown = missing[0] ?? "";
      problems.push(
        `"${field}" (${shown}) has no "types" condition and no ${siblingDeclaration(shown)} next to it` +
          (topField ? `; TypeScript ignores top-level "${topField}" for packages with "exports"` : ""),
      );
    }
  } else {
    const main = normPath(pkg.main);
    if (main && isLibTarget(main)) {
      libEntries++;
      if (!topField && !(await exists(root, siblingDeclaration(main)))) {
        problems.push(
          `"main" (${main}) has no type declarations; add "types": "${siblingDeclaration(main)}" (emit it with tsc --declaration)`,
        );
      }
    }
  }

  if (problems.length) {
    return {
      ok: false,
      detail: problems.slice(0, 3).join("; ") + (problems.length > 3 ? ` (+${problems.length - 3} more)` : ""),
    };
  }
  if (libEntries === 0) {
    return {
      ok: true,
      foundAt: binTargets.size > 0 ? "package.json (CLI only, no library entry)" : "package.json (no library entry)",
    };
  }
  return { ok: true, foundAt: "package.json" };
}

/** Built-output directories whose sources usually live under `src/`. */
const OUT_DIR_RE = /^(dist|build|lib|out|bin)\//;
const SOURCE_EXTS = [".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs"];

/**
 * Where the source of a built bin file may live when the build output is not
 * there yet: `dist/cli.js` -> `src/cli.ts` (and `.mts` / `.cts` / `.tsx` / `.js`),
 * plus a TypeScript file next to it (`bin/cli.js` -> `bin/cli.ts`).
 */
export function binSourceCandidates(path: string): string[] {
  const stem = path.replace(/\.(m|c)?jsx?$/i, "");
  const out: string[] = [];
  if (OUT_DIR_RE.test(stem)) {
    const rest = stem.replace(OUT_DIR_RE, "");
    for (const ext of SOURCE_EXTS) out.push(`src/${rest}${ext}`);
  }
  for (const ext of [".ts", ".mts", ".cts", ".tsx"]) out.push(`${stem}${ext}`);
  return [...new Set(out)].filter((c) => c !== path);
}

/** What is wrong with a bin script's first line, or undefined when it is a usable shebang. */
export function shebangProblem(text: string): string | undefined {
  const bom = text.charCodeAt(0) === 0xfeff;
  const body = bom ? text.slice(1) : text;
  const nl = body.indexOf("\n");
  const first = nl === -1 ? body : body.slice(0, nl);
  if (!first.startsWith("#!")) {
    if (bom && body.startsWith("#!")) return "starts with a byte order mark, so the #! line is not recognised";
    return "has no #! line, so the shell would run it as a shell script; add #!/usr/bin/env node as the first line";
  }
  if (bom) return "starts with a byte order mark, so the #! line is not recognised";
  if (first.endsWith("\r")) {
    return 'ends its #! line with a Windows line ending (CRLF), so the shell looks for "node\\r"; save it with LF line endings';
  }
  const parts = first.slice(2).trim().split(/\s+/);
  const interpreter = parts[0] ?? "";
  if (!interpreter) return "has an empty #! line; use #!/usr/bin/env node";
  const base = interpreter.split("/").pop() ?? "";
  if (/^node(js)?$/.test(base) && interpreter.includes("/")) {
    return `hard-codes ${interpreter} in its #! line, which breaks where node lives elsewhere (nvm, Homebrew, Windows); use #!/usr/bin/env node`;
  }
  return undefined;
}

async function readText(root: string, path: string): Promise<string | undefined> {
  try {
    return await readFile(join(root, path), "utf8");
  } catch {
    return undefined;
  }
}

/** pkg-bin: every `bin` script starts with a usable `#!` line. */
async function evaluateBin(root: string, pkg: PackageJson): Promise<PackageJsonOutcome> {
  const bins: { field: string; path: string }[] = [];
  if (isObject(pkg.bin)) {
    for (const [key, v] of Object.entries(pkg.bin)) {
      const n = normPath(v);
      if (n) bins.push({ field: `bin.${key}`, path: n });
    }
  } else {
    const n = normPath(pkg.bin);
    if (n) bins.push({ field: "bin", path: n });
  }
  if (bins.length === 0) return { ok: true, foundAt: "package.json (no bin)" };

  const problems: string[] = [];
  const checked: string[] = [];
  const notBuilt: string[] = [];
  const seen = new Set<string>();
  for (const { field, path } of bins) {
    // Absolute / outside-the-package / .ts targets are pkg-entry's job.
    if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.split(/[\\/]/).includes("..")) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    let file = path;
    let text = await readText(root, path);
    if (text === undefined) {
      for (const candidate of binSourceCandidates(path)) {
        text = await readText(root, candidate);
        if (text !== undefined) {
          file = candidate;
          break;
        }
      }
    }
    if (text === undefined) {
      notBuilt.push(path);
      continue;
    }
    const p = shebangProblem(text);
    if (p) problems.push(`"${field}" (${file === path ? path : `${path}, source ${file}`}) ${p}`);
    else checked.push(file);
  }

  if (problems.length) {
    return {
      ok: false,
      detail: problems.slice(0, 3).join("; ") + (problems.length > 3 ? ` (+${problems.length - 3} more)` : ""),
    };
  }
  if (checked.length === 0 && notBuilt.length > 0) {
    return { ok: true, foundAt: `package.json (not built yet: ${notBuilt.join(", ")})` };
  }
  return { ok: true, foundAt: checked.join(", ") || "package.json" };
}

/** Node version manager files `pkg-engines` compares with `engines.node`, in the order nvm / fnm / setup-node users meet them. */
export const NODE_VERSION_FILES = [".nvmrc", ".node-version"] as const;

/**
 * pkg-engines beyond "is it set": npm must be able to read the range (an
 * invalid one such as `22+` fails semver.satisfies for every Node, so every
 * install warns EBADENGINE and `engine-strict` refuses to install), and a Node
 * pinned in `.nvmrc` / `.node-version` must be one the range allows, or
 * `nvm use` and setup-node's `node-version-file` run an unsupported Node.
 */
async function evaluateEngines(root: string, range: string): Promise<PackageJsonOutcome> {
  const parsed = parseNodeRange(range);
  if (!parsed) {
    return {
      ok: false,
      detail: `"engines": { "node": "${range}" } is not a semver range npm understands, so every install warns EBADENGINE (and fails with engine-strict); use e.g. ">=22.12" (combine bounds with a space, alternatives with ||)`,
    };
  }
  const problems: string[] = [];
  const pinned: string[] = [];
  for (const file of NODE_VERSION_FILES) {
    let text: string;
    try {
      text = await readFile(join(root, file), "utf8");
    } catch {
      continue;
    }
    const pin = parseNodeVersionFile(text);
    if (!pin) continue;
    if (rangeAllows(parsed, pin.version)) pinned.push(`matches ${file} ${pin.raw}`);
    else problems.push(`${file} pins Node ${pin.raw}, which "engines.node" (${range}) does not allow`);
  }
  if (problems.length) {
    return {
      ok: false,
      detail: `${problems.join("; ")}, so \`nvm use\` and setup-node's node-version-file pick an unsupported Node; update the file or "engines.node" so they agree`,
    };
  }
  return { ok: true, foundAt: pinned.length ? `package.json (${range}, ${pinned.join(", ")})` : "package.json" };
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Run every publish-readiness check against a parsed package.json. Keyed by check id. */
export async function evaluatePackageJson(
  root: string,
  pkg: PackageJson,
): Promise<Record<string, PackageJsonOutcome>> {
  const out: Record<string, PackageJsonOutcome> = {};
  const fail = (detail: string): PackageJsonOutcome => ({ ok: false, detail });
  const pass = (foundAt = "package.json"): PackageJsonOutcome => ({ ok: true, foundAt });

  // name + version
  const missingNV = ["name", "version"].filter((k) => !nonEmpty(pkg[k]));
  if (missingNV.length) {
    out["pkg-name-version"] = fail(
      `add ${missingNV.map((k) => `"${k}"`).join(" and ")} to package.json; npm cannot publish without them`,
    );
  } else if (typeof pkg.name === "string" && npmNameProblem(pkg.name)) {
    const suggestion = suggestNpmName(pkg.name);
    out["pkg-name-version"] = fail(
      `"name" (${pkg.name}) cannot be published: npm rejects it because ${npmNameProblem(pkg.name)}` +
        (suggestion ? `; use e.g. "${suggestion}"` : ""),
    );
  } else if (!SEMVER_RE.test(String(pkg.version).trim())) {
    out["pkg-name-version"] = fail(`"version" (${String(pkg.version)}) is not semver; use e.g. "0.1.0"`);
  } else {
    out["pkg-name-version"] = pass();
  }

  // description
  out["pkg-description"] = nonEmpty(pkg.description)
    ? pass()
    : fail('add a one-line "description"; npm search and the package page show it');

  // license (and agreement with the LICENSE file when recognisable)
  if (!nonEmpty(pkg.license)) {
    out["pkg-license"] = fail(
      isObject(pkg.license)
        ? '"license" must be an SPDX string such as "MIT" (the object form is deprecated)'
        : 'add "license" with the SPDX id of your LICENSE file (e.g. "MIT" or "Apache-2.0")',
    );
  } else {
    const declared = pkg.license.trim();
    const file = await licenseFile(root);
    const detected = file ? detectLicenseSpdx(file.text) : undefined;
    const isExpression = /\s(OR|AND|WITH)\s|[()]/i.test(declared);
    if (file && detected && !isExpression && declared.toLowerCase() !== detected.toLowerCase()) {
      out["pkg-license"] = fail(
        `package.json says "${declared}" but ${file.name} looks like ${detected}; make them match`,
      );
    } else {
      out["pkg-license"] = pass();
    }
  }

  // repository / bugs / homepage
  const missingLinks: string[] = [];
  if (!linkUrl(pkg.repository)) missingLinks.push("repository");
  if (!linkUrl(pkg.bugs)) missingLinks.push("bugs");
  if (!nonEmpty(pkg.homepage)) missingLinks.push("homepage");
  const wrongLinks = missingLinks.length ? [] : await linksMismatch(root, pkg);
  out["pkg-links"] = missingLinks.length
    ? fail(
        `add ${missingLinks.map((k) => `"${k}"`).join(", ")} to package.json: run \`${ADD_LINKS_COMMAND}\` to fill them (plain \`ossready doctor --fix\` works when the owner can be inferred from existing GitHub links or the origin git remote)`,
      )
    : wrongLinks.length
      ? fail(wrongLinks.join("; "))
      : pass();

  // engines.node
  out["pkg-engines"] =
    isObject(pkg.engines) && nonEmpty(pkg.engines.node)
      ? await evaluateEngines(root, pkg.engines.node)
      : fail('declare the supported Node.js range, e.g. "engines": { "node": ">=22.12" }');

  // files / .npmignore
  const files = Array.isArray(pkg.files)
    ? pkg.files.filter((f): f is string => typeof f === "string")
    : undefined;
  let npmignore = false;
  try {
    npmignore = (await readdir(root)).includes(".npmignore");
  } catch {
    npmignore = false;
  }
  if (files && files.length > 0) out["pkg-files"] = pass("package.json#files");
  else if (npmignore) out["pkg-files"] = pass(".npmignore");
  else {
    out["pkg-files"] = fail(
      'add a "files" allowlist (e.g. ["dist"]) or an .npmignore so npm publish does not ship tests, sources and config',
    );
  }

  // main / exports / bin
  const refs = entryRefs(pkg);
  if (refs.length === 0) {
    out["pkg-entry"] = fail('set "main" / "exports" (library) or "bin" (CLI) so consumers can load the package');
  } else {
    const problems = refs.map((r) => entryProblem(r, files)).filter((p): p is string => Boolean(p));
    out["pkg-entry"] = problems.length
      ? fail(problems.slice(0, 3).join("; ") + (problems.length > 3 ? ` (+${problems.length - 3} more)` : ""))
      : pass();
  }

  // type declarations for library entry points
  out["pkg-types"] = await evaluateTypes(root, pkg, files);

  // #! line on bin scripts
  out["pkg-bin"] = await evaluateBin(root, pkg);

  // build runs before pack / publish when entry points are git-ignored output
  out["pkg-prepack"] = await evaluatePrepack(root, pkg);

  // no install-time lifecycle scripts for consumers
  out["pkg-install-scripts"] = evaluateInstallScripts(pkg);

  // publishConfig.access for scoped names
  const name = nonEmpty(pkg.name) ? pkg.name.trim() : "";
  if (!name.startsWith("@")) {
    out["pkg-publish-access"] = pass("package.json (unscoped name)");
  } else {
    const access = isObject(pkg.publishConfig) ? pkg.publishConfig.access : undefined;
    out["pkg-publish-access"] =
      access === "public" || access === "restricted"
        ? pass()
        : fail(
            `"${name}" is scoped, so npm publishes it as restricted by default; set "publishConfig": { "access": "public" }`,
          );
  }

  // CITATION.cff agrees with package.json
  out["pkg-citation"] = await evaluateCitation(root, pkg);

  return out;
}

/** Top-level CITATION.cff keys `pkg-citation` compares with package.json. */
export interface CitationFields {
  version?: string;
  /** A scalar license, or a list with exactly one entry */
  license?: string;
  "repository-code"?: string;
}

/** Strip matching quotes and a trailing ` # comment` from a plain YAML scalar. */
function yamlScalar(raw: string): string {
  const v = raw.trim();
  const quoted = v.match(/^"((?:[^"\\]|\\.)*)"|^'((?:[^']|'')*)'/);
  if (quoted) return quoted[1] !== undefined ? quoted[1].replace(/\\(.)/g, "$1") : quoted[2]!.replace(/''/g, "'");
  return v.replace(/\s+#.*$/, "").trim();
}

/**
 * The top-level `version`, `license` and `repository-code` of a CITATION.cff.
 * A small line reader rather than a YAML parser (ossready has no YAML
 * dependency): only unindented `key: value` lines count, and a block list is
 * read for `license` (`license:` then `- MIT`), kept only when it has exactly
 * one entry. Flow collections and multi-line scalars are ignored.
 */
export function parseCitationFields(text: string): CitationFields {
  const out: CitationFields = {};
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^(version|license|repository-code)\s*:(.*)$/);
    if (!m) continue;
    const key = m[1] as keyof CitationFields;
    const value = yamlScalar(m[2] ?? "");
    if (value && !/^[[{|>&*!]/.test(value)) {
      out[key] = value;
    } else if (!value && key === "license") {
      const items: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j]!;
        if (!line.trim() || /^\s*#/.test(line)) continue;
        const item = line.match(/^\s*-\s+(.+)$/);
        if (!item) break;
        items.push(yamlScalar(item[1]!));
      }
      if (items.length === 1 && items[0]) out.license = items[0];
    }
  }
  return out;
}

/** `1.2.0` and `v1.2.0` name the same release. */
function sameVersion(a: string, b: string): boolean {
  return a.replace(/^v(?=\d)/i, "") === b.replace(/^v(?=\d)/i, "");
}

/**
 * pkg-citation: GitHub's "Cite this repository" button, Zenodo and citation
 * managers read CITATION.cff, so a `version` or `license` that drifted from
 * package.json (a release bumped one file but not the other) or a
 * `repository-code` left pointing at an old or template repo gets cited as-is.
 * Fields the file leaves out are not required; no CITATION.cff passes.
 */
export async function evaluateCitation(root: string, pkg: PackageJson): Promise<PackageJsonOutcome> {
  const text = await readText(root, "CITATION.cff");
  if (text === undefined) return { ok: true, foundAt: "package.json (no CITATION.cff)" };
  const cff = parseCitationFields(text);
  const problems: string[] = [];

  const version = nonEmpty(pkg.version) ? pkg.version.trim() : undefined;
  if (cff.version && version && !sameVersion(cff.version, version)) {
    problems.push(
      `CITATION.cff "version" is ${cff.version} but package.json is ${version}, so citations name the wrong release; update "version" (and "date-released") in CITATION.cff when you bump package.json`,
    );
  }

  const license = nonEmpty(pkg.license) ? pkg.license.trim() : undefined;
  const isExpression = (v: string) => /\s(OR|AND|WITH)\s|[()]/i.test(v);
  if (
    cff.license &&
    license &&
    !isExpression(license) &&
    !isExpression(cff.license) &&
    cff.license.toLowerCase() !== license.toLowerCase()
  ) {
    problems.push(`CITATION.cff "license" is ${cff.license} but package.json says ${license}; make them match`);
  }

  const repoUrl = linkUrl(pkg.repository);
  const repo = repoUrl ? githubRepoFromUrl(repoUrl) : undefined;
  const cited = cff["repository-code"] ? githubRepoFromUrl(cff["repository-code"]) : undefined;
  if (repo && cited && !sameGithubRepo(repo, cited)) {
    problems.push(
      `CITATION.cff "repository-code" is ${githubSlug(cited)} but package.json "repository" is ${githubSlug(repo)}; point both (and "url") at the same repository`,
    );
  }

  return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, foundAt: "CITATION.cff" };
}

/** Lifecycle scripts npm (and pnpm, Yarn, Bun) run before packing or publishing. */
const PREPACK_SCRIPTS = ["prepack", "prepare", "prepublishOnly"] as const;
/** Build tools a lifecycle script may call directly instead of `run build`. */
const BUILD_TOOL_RE =
  /\b(build|tsc|tsup|tsdown|rollup|esbuild|unbuild|vite|webpack|swc|babel|pkgroll|microbundle|bunchee|parcel|ncc)\b/;

/**
 * Simple root `.gitignore` directory patterns (`dist/`, `/dist`, `dist/**`,
 * `build`). Globs and nested paths are skipped rather than re-implementing
 * git's matcher; a negation (`!dist/keep.js`) drops that directory, since part
 * of it is committed.
 */
export function ignoredDirs(gitignore: string): Set<string> {
  const dirs = new Set<string>();
  const negated = new Set<string>();
  for (const raw of gitignore.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const neg = line.startsWith("!");
    if (neg) line = line.slice(1);
    line = line
      .replace(/^\//, "")
      .replace(/\/\*\*$/, "")
      .replace(/\/+$/, "");
    const top = line.split("/")[0] ?? "";
    if (neg) {
      if (top) negated.add(top);
      continue;
    }
    if (
      !line ||
      line.includes("/") ||
      /[*?[\]]/.test(line) ||
      line.startsWith(".")
    )
      continue;
    dirs.add(line);
  }
  for (const d of negated) dirs.delete(d);
  return dirs;
}

/** True when a lifecycle script looks like it runs the package's build. */
function runsBuild(command: string, scripts: Record<string, unknown>): boolean {
  if (BUILD_TOOL_RE.test(command)) return true;
  const build = scripts.build;
  if (nonEmpty(build) && command.includes(build.trim())) return true;
  // `npm run compile`, `pnpm run bundle`, `yarn compile`: another script that exists.
  for (const m of command.matchAll(
    /(?:\brun\s+|\b(?:yarn|pnpm|bun)\s+)([\w:.-]+)/g,
  )) {
    const name = m[1] ?? "";
    if (
      name &&
      name !== "run" &&
      !/^(test|lint|format|typecheck)(:|$)/.test(name) &&
      nonEmpty(scripts[name])
    ) {
      return true;
    }
  }
  return false;
}

/**
 * pkg-prepack: entry points that live in a git-ignored build directory only
 * exist after a build, so `npm publish` / `npm pack` from a clean checkout must
 * run one through a `prepack`, `prepare` or `prepublishOnly` script.
 */
async function evaluatePrepack(
  root: string,
  pkg: PackageJson,
): Promise<PackageJsonOutcome> {
  let gitignore = "";
  try {
    gitignore = await readFile(join(root, ".gitignore"), "utf8");
  } catch {
    return { ok: true, foundAt: "package.json (no .gitignore)" };
  }
  const dirs = ignoredDirs(gitignore);
  const refs: { field: string; path: string }[] = [];
  for (const r of entryRefs(pkg)) {
    const n = normPath(r.path);
    if (n) refs.push({ field: r.field, path: n });
  }
  for (const field of ["types", "typings"]) {
    const n = normPath(pkg[field]);
    if (n) refs.push({ field, path: n });
  }
  const built = refs.filter(
    (r) => dirs.has(r.path.split("/")[0] ?? "") && r.path.includes("/"),
  );
  if (built.length === 0) {
    return {
      ok: true,
      foundAt: refs.length
        ? "package.json (entry points are committed files)"
        : "package.json (no entry point)",
    };
  }
  const first = built[0] ?? { field: "", path: "" };
  const dir = `${first.path.split("/")[0]}/`;
  const scripts = isObject(pkg.scripts) ? pkg.scripts : {};
  const lifecycle = PREPACK_SCRIPTS.filter((s) => nonEmpty(scripts[s]));
  for (const s of lifecycle) {
    if (runsBuild(String(scripts[s]), scripts))
      return { ok: true, foundAt: `package.json#scripts.${s}` };
  }
  const where = `"${first.field}" (${first.path}) is under ${dir}, which .gitignore excludes`;
  if (lifecycle.length > 0) {
    const shown = lifecycle
      .map((s) => `"${s}": "${String(scripts[s]).trim()}"`)
      .join(", ");
    return {
      ok: false,
      detail: `${where}, and ${shown} does not look like it runs the build; add "prepack": "npm run build" so npm publish from a clean checkout includes it`,
    };
  }
  return {
    ok: false,
    detail: `${where}, but no "prepack", "prepare" or "prepublishOnly" script builds it, so npm publish from a clean checkout ships a package without it; add "prepack": "${nonEmpty(scripts.build) ? "npm run build" : "<your build command>"}" to "scripts"`,
  };
}

/** Lifecycle scripts npm runs on the consumer's machine when the package is installed. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"] as const;
/** Native addon build / prebuilt-binary tools: the legitimate reason for an install script. */
const NATIVE_BUILD_RE =
  /\b(node-gyp|node-gyp-build|prebuild-install|node-pre-gyp|cmake-js|napi-rs|prebuildify-load)\b/;
/** Development tools that belong in `prepare`, with the name shown in the message. */
const DEV_TOOLS: readonly [RegExp, string][] = [
  [/\bhusky\b/, "husky"],
  [/\bsimple-git-hooks\b/, "simple-git-hooks"],
  [/\blefthook\b/, "lefthook"],
  [/\bpatch-package\b/, "patch-package"],
  [/\blerna\b/, "lerna"],
];

/**
 * pkg-install-scripts: `preinstall`, `install` and `postinstall` run on every
 * machine that installs the package from the registry (unlike `prepare`, which
 * npm skips for registry installs). pnpm 10+ and Bun no longer run them for
 * dependencies unless allowlisted, so a published package must not depend on
 * them, and dev setup there breaks or slows down consumers' installs. Native
 * addon builds are the accepted exception.
 */
export function evaluateInstallScripts(pkg: PackageJson): PackageJsonOutcome {
  const scripts = isObject(pkg.scripts) ? pkg.scripts : {};
  const present = INSTALL_SCRIPTS.filter((s) => nonEmpty(scripts[s]));
  if (present.length === 0) return { ok: true, foundAt: "package.json (no install scripts)" };
  const problems: string[] = [];
  for (const name of present) {
    const command = String(scripts[name]).trim();
    if (NATIVE_BUILD_RE.test(command)) continue;
    const shown = `"${name}": "${command}"`;
    const tool = DEV_TOOLS.find(([re]) => re.test(command));
    if (tool) {
      problems.push(
        `${shown} runs ${tool[1]} on every machine that installs this package, though consumers do not need it (and do not get it when it is a devDependency, so their install fails); move it to "prepare", which runs on your own npm install but not when the package is installed from the registry`,
      );
    } else if (BUILD_TOOL_RE.test(command) || /\brun\s+build\b/.test(command)) {
      problems.push(
        `${shown} builds on the consumer's machine, which needs your dev dependencies there; build in "prepack" and publish the output instead`,
      );
    } else {
      problems.push(`${shown} runs on every machine that installs this package from npm`);
    }
  }
  if (problems.length === 0) {
    return { ok: true, foundAt: `package.json#scripts.${present[0]} (native addon build)` };
  }
  return {
    ok: false,
    detail:
      problems.join("; ") +
      "; pnpm 10+ and Bun skip dependency install scripts unless the user allowlists the package, and --ignore-scripts skips them everywhere, so the package must work without them",
  };
}
