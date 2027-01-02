import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { codeownersText } from "../templates/github.js";
import { codeOfConductContact } from "../templates/coc.js";
import { fundingYmlText } from "../templates/funding.js";
import { securityReportingText } from "../templates/security.js";
import { findContactPlaceholders, isReservedEmailDomain } from "../utils/contacts.js";
import { buildScaffoldFiles, type ScaffoldFile } from "../templates/index.js";
import type { ScaffoldOptions } from "../templates/types.js";
import { assertValidEmail, normalizeOptionalEmail } from "../utils/email.js";
import { pathExists, writeFileSafe } from "../utils/fs.js";
import {
  ADD_LINKS_COMMAND,
  GITHUB_OWNER_RE,
  githubOwnerFromUrl,
  githubRepoFromUrl,
  githubRepoName,
  gitRemoteUrl,
  inferGithubOwnerFromGit,
} from "../utils/github.js";
import {
  BADGES_WRITE_COMMAND,
  detectBadges,
  findRootReadme,
  upsertBadgeBlock,
  type UpsertAction,
} from "./badges.js";
import type { DoctorReport } from "./doctor.js";
import { linkUrl, readPackageJson, type PackageJson } from "./packageJson.js";

export { githubOwnerFromUrl, githubRepoFromUrl } from "../utils/github.js";

/**
 * Scaffold files that satisfy each doctor check. Most checks map to one file;
 * issue templates ship as a set (bug, feature, and the chooser config), and
 * AGENTS.md comes with the Copilot instructions file that points to it.
 * The package.json publish-readiness checks, the GitHub Actions version
 * check, the README badge check, and the managed-files check are handled
 * separately (see planFix and doctorCommand).
 */
export const FIX_FILES: Readonly<Record<string, readonly string[]>> = {
  readme: ["README.md"],
  license: ["LICENSE"],
  "code-of-conduct": ["CODE_OF_CONDUCT.md"],
  contributing: ["CONTRIBUTING.md"],
  security: ["SECURITY.md"],
  "issue-templates": [
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/feature_request.yml",
    ".github/ISSUE_TEMPLATE/config.yml",
  ],
  "pr-template": [".github/PULL_REQUEST_TEMPLATE.md"],
  ci: [".github/workflows/ci.yml"],
  support: ["SUPPORT.md"],
  changelog: ["CHANGELOG.md"],
  codeowners: [".github/CODEOWNERS"],
  dependabot: [".github/dependabot.yml"],
  codeql: [".github/workflows/codeql.yml"],
  scorecard: [".github/workflows/scorecard.yml"],
  funding: [".github/FUNDING.yml"],
  citation: ["CITATION.cff"],
  editorconfig: [".editorconfig"],
  gitignore: [".gitignore"],
  "agents-md": ["AGENTS.md", ".github/copilot-instructions.md"],
};

export interface FixFlags {
  /** Override the GitHub owner inferred from package.json / git remote */
  githubOwner?: string;
  /** Override the author / copyright holder inferred from package.json */
  author?: string;
  /** Override the license inferred from package.json (mit | apache-2.0) */
  license?: string;
  /** Code of Conduct contact email (default: GitHub owner link, or none) */
  cocEmail?: string;
  /** Optional private security contact email for SECURITY.md */
  securityEmail?: string;
  /** List what would be written without touching disk */
  dryRun?: boolean;
}

export interface FixPlan {
  /** Files that would be (or were) created */
  create: string[];
  /** Files skipped because something already exists at that path */
  existing: string[];
  /** Check ids that could not be fixed automatically, with the reason */
  skipped: { id: string; reason: string }[];
  /** package.json fields that would be (or were) added; existing values are never changed */
  packageJson?: { path: "package.json"; add: string[] };
  /**
   * Root README badge block that would be (or was) written with `ossready badges`'s
   * builder, after the other files. `path` is the README's own name (`README.md`,
   * or e.g. `readme.md`). `action` is set once it has been written.
   */
  readmeBadges?: { path: string; action?: UpsertAction };
  /**
   * Stale ossready-managed files that would be (or were) updated, exactly as
   * `ossready sync --write` does (never --force, never --add-missing). Set by
   * `doctorCommand` when the managed-files check fails.
   */
  managedFiles?: { update: string[] };
  /**
   * CODEOWNERS file with no rules that gets a catch-all `* @owner` rule (set
   * only when the GitHub owner is known). ossready's own no-owner placeholder
   * file is rewritten as the owner template; any other rule-less file keeps its
   * text and gets the rule appended.
   */
  codeowners?: { path: string; owner: string };
  /**
   * Funding file with no platform entries (only comments or blank lines) that
   * gets `github: [owner]` (set only when the GitHub owner is known).
   * ossready's own no-owner placeholder is rewritten as the owner template; any
   * other such file keeps its text and gets the line appended.
   */
  fundingLinks?: { path: string; owner: string };
  /**
   * Code of Conduct / security policy whose ossready placeholder contacts get
   * replaced (the `conduct@example.com` contact, and SECURITY.md's no-owner
   * `OWNER` reporting block), with what replaces them.
   */
  reportContacts?: { path: string; contact: string }[];
  /** Options inferred from the repo and flags */
  options: ScaffoldOptions;
}

interface PackageJsonLike {
  name?: unknown;
  description?: unknown;
  license?: unknown;
  author?: unknown;
  repository?: unknown;
  bugs?: unknown;
  homepage?: unknown;
  packageManager?: unknown;
}

/** Map an SPDX id to a license ossready can scaffold; undefined when unknown. */
export function scaffoldLicense(spdx: string | undefined): ScaffoldOptions["license"] | undefined {
  const v = spdx?.trim().toLowerCase();
  if (v === "mit") return "mit";
  if (v === "apache-2.0" || v === "apache 2.0" || v === "apache2") return "apache-2.0";
  return undefined;
}

function authorName(author: unknown): string | undefined {
  if (typeof author === "string") {
    // "Name <email> (url)" → "Name": keep everything before the email / url part
    const name = (author.split(/[<(]/, 1)[0] ?? "").trim();
    return name || undefined;
  }
  if (author && typeof author === "object" && "name" in author) {
    const name = (author as { name?: unknown }).name;
    return typeof name === "string" && name.trim() ? name.trim() : undefined;
  }
  return undefined;
}

async function readJson(path: string): Promise<PackageJsonLike | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as PackageJsonLike;
  } catch {
    return undefined;
  }
}

/**
 * Whether package.json's Corepack `packageManager` field pins a pnpm release
 * (`pnpm@<version>[+<hash>]`), the form pnpm/action-setup reads its version from.
 */
export function pinsPnpmVersion(field: unknown): boolean {
  return typeof field === "string" && /^pnpm@\S/.test(field.trim());
}

/** Package manager from package.json's Corepack `packageManager` field (e.g. `yarn@4.6.0`). */
export function packageManagerFromField(field: unknown): ScaffoldOptions["packageManager"] | undefined {
  if (typeof field !== "string") return undefined;
  const pm = field.trim().split("@", 1)[0]?.toLowerCase();
  return pm === "npm" || pm === "pnpm" || pm === "yarn" || pm === "bun" ? pm : undefined;
}

async function detectPackageManager(
  root: string,
  pkg: PackageJsonLike,
): Promise<ScaffoldOptions["packageManager"]> {
  if (await pathExists(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if ((await pathExists(join(root, "bun.lockb"))) || (await pathExists(join(root, "bun.lock")))) {
    return "bun";
  }
  if ((await pathExists(join(root, "yarn.lock"))) || (await pathExists(join(root, ".yarnrc.yml")))) {
    return "yarn";
  }
  return packageManagerFromField(pkg.packageManager) ?? "npm";
}

/**
 * Infer scaffold options for an existing repo from package.json, lockfiles,
 * and the `origin` git remote. Flags always win over inferred values.
 */
export async function inferScaffoldOptions(
  root: string,
  flags: FixFlags = {},
): Promise<{ options: ScaffoldOptions; licenseKnown: boolean }> {
  const pkg = (await readJson(join(root, "package.json"))) ?? {};

  // Project/brand name for managed files (CoC, SECURITY, issue-template URLs):
  // GitHub repo from package.json links or the origin remote, then the unscoped package name.
  const name = await inferRepoName(root, pkg as PackageJson);
  const description =
    typeof pkg.description === "string" && pkg.description.trim()
      ? pkg.description.trim()
      : `${name} — an open-source project.`;

  const repoUrl = linkUrl(pkg.repository) ?? "";
  const otherUrls = [linkUrl(pkg.bugs), typeof pkg.homepage === "string" ? pkg.homepage : undefined];

  let githubOwner: string | undefined;
  if (flags.githubOwner !== undefined) {
    const trimmed = flags.githubOwner.trim();
    if (!GITHUB_OWNER_RE.test(trimmed)) {
      throw new Error(
        `Invalid --github-owner "${flags.githubOwner}". Use a GitHub username or org (letters, digits, hyphen; 1–39 characters).`,
      );
    }
    githubOwner = trimmed;
  } else {
    githubOwner =
      (repoUrl ? githubOwnerFromUrl(repoUrl) : undefined) ??
      otherUrls.map((u) => (u ? githubOwnerFromUrl(u) : undefined)).find(Boolean) ??
      (await inferGithubOwnerFromGit(root))?.owner;
  }

  let license: ScaffoldOptions["license"] | undefined;
  if (flags.license !== undefined) {
    license = scaffoldLicense(flags.license);
    if (!license) {
      throw new Error(`Invalid --license "${flags.license}". Use: mit | apache-2.0`);
    }
  } else {
    license = scaffoldLicense(typeof pkg.license === "string" ? pkg.license : undefined);
  }

  const author = flags.author?.trim() || authorName(pkg.author);

  let cocEmail = "";
  if (flags.cocEmail !== undefined) {
    const trimmed = flags.cocEmail.trim();
    if (trimmed) {
      cocEmail = assertValidEmail(trimmed, "--coc-email");
    }
  }
  const securityEmail = normalizeOptionalEmail(flags.securityEmail, "--security-email");

  return {
    licenseKnown: Boolean(license),
    options: {
      name,
      description,
      license: license ?? "mit",
      packageManager: await detectPackageManager(root, pkg),
      year: new Date().getFullYear(),
      copyrightHolder: author ?? githubOwner ?? name,
      cocEmail,
      securityEmail,
      githubOwner,
      author,
      ...(pinsPnpmVersion(pkg.packageManager) ? { pnpmPinnedInPackageJson: true } : {}),
    },
  };
}

/** GitHub repo name for package.json links: existing GitHub URLs, then the git remote, then the package name. */
async function inferRepoName(root: string, pkg: PackageJson): Promise<string> {
  const urls = [
    linkUrl(pkg.repository),
    linkUrl(pkg.bugs),
    typeof pkg.homepage === "string" ? pkg.homepage : undefined,
    await gitRemoteUrl(root),
  ];
  for (const url of urls) {
    const hit = url ? githubRepoFromUrl(url) : undefined;
    if (hit) return hit.repo;
  }
  const name = typeof pkg.name === "string" ? pkg.name.trim() : "";
  return (name ? githubRepoName(name) : "") || basename(root);
}

/**
 * Plan the only package.json edit `--fix` makes: add missing `repository`, `bugs`
 * and `homepage` when the GitHub owner is known. Keys that already exist are
 * never touched, even when their value looks wrong.
 */
export async function planPackageJsonLinks(
  root: string,
  owner: string | undefined,
  /** The failing pkg-links detail, shown when every link is set but points at the wrong repository */
  detail?: string,
): Promise<{ add: string[]; content?: string; reason?: string }> {
  const state = await readPackageJson(root);
  if (state.kind !== "ok") return { add: [], reason: "package.json could not be read" };
  if (!owner) {
    return {
      add: [],
      reason: `could not infer the GitHub owner — run \`${ADD_LINKS_COMMAND}\`, set an origin git remote, or add "repository" to package.json`,
    };
  }
  const pkg = state.pkg;
  const base = `https://github.com/${owner}/${await inferRepoName(root, pkg)}`;
  const next: PackageJson = { ...pkg };
  const add: string[] = [];
  if (pkg.repository === undefined) {
    next.repository = { type: "git", url: `git+${base}.git` };
    add.push("repository");
  }
  if (pkg.bugs === undefined) {
    next.bugs = { url: `${base}/issues` };
    add.push("bugs");
  }
  if (pkg.homepage === undefined) {
    next.homepage = `${base}#readme`;
    add.push("homepage");
  }
  if (!add.length) {
    const allSet = Boolean(linkUrl(pkg.repository) && linkUrl(pkg.bugs) && linkUrl(pkg.homepage));
    return {
      add,
      reason:
        allSet && detail
          ? `edit package.json by hand (existing links are never changed): ${detail}`
          : '"repository", "bugs" or "homepage" exists but is empty or malformed — fix it by hand',
    };
  }
  const indent = state.text.match(/^([ \t]+)"/m)?.[1] ?? "  ";
  return { add, content: JSON.stringify(next, null, indent) + "\n" };
}

/** Work out which files `doctor --fix` would write for the failing checks. Pure (no writes). */
export async function planFix(
  report: DoctorReport,
  flags: FixFlags = {},
): Promise<
  FixPlan & {
    files: ScaffoldFile[];
    packageJsonContent?: string;
    codeownersContent?: string;
    fundingContent?: string;
    reportContactsContent?: Map<string, string>;
  }
> {
  const root = report.directory;
  const { options, licenseKnown } = await inferScaffoldOptions(root, flags);
  const templates = new Map(buildScaffoldFiles(options).map((f) => [f.path, f]));

  const create: string[] = [];
  const existing: string[] = [];
  const skipped: FixPlan["skipped"] = [];
  const files: ScaffoldFile[] = [];
  let packageJson: FixPlan["packageJson"];
  let packageJsonContent: string | undefined;
  let readmeBadges: FixPlan["readmeBadges"];
  let codeowners: FixPlan["codeowners"];
  let codeownersContent: string | undefined;
  let fundingLinks: FixPlan["fundingLinks"];
  let fundingContent: string | undefined;
  const reportContacts: NonNullable<FixPlan["reportContacts"]> = [];
  const reportContactsContent = new Map<string, string>();

  for (const result of report.results) {
    if (result.ok) continue;
    if (result.group === "package-json") {
      if (result.id === "pkg-links") {
        const links = await planPackageJsonLinks(root, options.githubOwner, result.detail);
        if (links.content) {
          packageJson = { path: "package.json", add: links.add };
          packageJsonContent = links.content;
        } else {
          skipped.push({ id: result.id, reason: links.reason ?? "nothing to add" });
        }
      } else if (result.id === "pkg-citation") {
        skipped.push({ id: result.id, reason: `edit CITATION.cff by hand: ${result.detail ?? result.hint}` });
      } else {
        skipped.push({ id: result.id, reason: `edit package.json by hand: ${result.detail ?? result.hint}` });
      }
      continue;
    }
    if (result.id === "workflow-permissions") {
      // Report-only: which scopes a job needs is the maintainer's call.
      const count =
        report.workflowActions?.status === "checked" ? report.workflowActions.missingPermissions.length : 0;
      skipped.push({
        id: result.id,
        reason: `${count} workflow${count === 1 ? "" : "s"} without \`permissions:\` — add a top-level \`permissions: contents: read\` and grant writes per job; ossready-managed workflows are updated by \`ossready sync --write\``,
      });
      continue;
    }
    if (result.id === "workflow-injection") {
      // Report-only: moving values into env: means editing the script that reads them.
      const count = report.workflowActions?.status === "checked" ? report.workflowActions.injections.length : 0;
      skipped.push({
        id: result.id,
        reason: `${count} untrusted \`\${{ }}\` value${count === 1 ? "" : "s"} in \`run:\` / \`script:\` — pass each through \`env:\` and read it as \`"$VAR"\` instead`,
      });
      continue;
    }
    if (result.id === "workflow-untrusted-checkout") {
      // Report-only: splitting a privileged workflow is a design change, not a text edit.
      const count =
        report.workflowActions?.status === "checked" ? report.workflowActions.untrustedCheckouts.length : 0;
      skipped.push({
        id: result.id,
        reason: `${count} checkout${count === 1 ? "" : "s"} of pull request code in \`pull_request_target\` / \`workflow_run\` / \`issue_comment\` workflows — build and test it under \`pull_request\` and pass results on as an artifact`,
      });
      continue;
    }
    if (result.id === "dependabot-actions") {
      // Report-only: editing someone's dependabot.yml by hand-rolled YAML surgery is not safe.
      const file =
        (report.workflowActions?.status === "checked" ? report.workflowActions.dependabot?.file : undefined) ??
        ".github/dependabot.yml";
      skipped.push({
        id: result.id,
        reason: `${file} has no \`github-actions\` entry — add \`- package-ecosystem: github-actions\` with \`directory: "/"\` and a \`schedule:\`; an ossready-managed dependabot.yml is updated by \`ossready sync --write\``,
      });
      continue;
    }
    if (result.id === "codeowners-rules") {
      // Only a CODEOWNERS with no rules at all is filled in, and only with the
      // known owner; fixing someone's rules is the maintainer's call.
      const co = report.codeownersRules?.status === "checked" ? report.codeownersRules : undefined;
      const owner = options.githubOwner;
      if (co && owner && co.rules === 0 && co.problems.length === 0 && co.shadowed.length === 0) {
        try {
          const current = await readFile(resolve(root, co.file), "utf8");
          codeownersContent =
            current === codeownersText()
              ? codeownersText({ githubOwner: owner })
              : `${current}${current === "" || current.endsWith("\n") ? "" : "\n"}* @${owner}\n`;
          codeowners = { path: co.file, owner };
          continue;
        } catch {
          // unreadable: fall through to the by-hand reason
        }
      }
      const reason =
        co && co.rules === 0 && co.problems.length === 0 && co.shadowed.length === 0
          ? `could not infer the GitHub owner — pass --github-owner <you> to add \`* @<you>\` to ${co.file}`
          : `edit CODEOWNERS by hand: ${result.detail ?? result.hint}`;
      skipped.push({ id: result.id, reason });
      continue;
    }
    if (result.id === "funding-links") {
      // Only a funding file with no entries at all is filled in, and only with
      // the known owner's GitHub Sponsors; other funding choices are the maintainer's.
      const fl = report.fundingLinks?.status === "checked" ? report.fundingLinks : undefined;
      const owner = options.githubOwner;
      const empty = Boolean(fl && fl.entries === 0 && fl.problems.length === 0);
      if (fl && owner && empty) {
        try {
          const current = await readFile(resolve(root, fl.file), "utf8");
          fundingContent =
            current === fundingYmlText()
              ? fundingYmlText({ githubOwner: owner })
              : `${current}${current === "" || current.endsWith("\n") ? "" : "\n"}github: [${owner}]\n`;
          fundingLinks = { path: fl.file, owner };
          continue;
        } catch {
          // unreadable: fall through to the by-hand reason
        }
      }
      skipped.push({
        id: result.id,
        reason:
          fl && empty
            ? `could not infer the GitHub owner — pass --github-owner <you> to add \`github: [<you>]\` to ${fl.file}`
            : `edit ${fl?.file ?? ".github/FUNDING.yml"} by hand: ${result.detail ?? result.hint}`,
      });
      continue;
    }
    if (result.id === "report-contacts") {
      const rc = report.reportContacts?.status === "checked" ? report.reportContacts : undefined;
      const left: string[] = [];
      for (const { file } of rc?.problems ?? []) {
        let current: string;
        try {
          current = await readFile(resolve(root, file), "utf8");
        } catch {
          left.push(file);
          continue;
        }
        const fixed = replaceReportContacts(current, file, options);
        if (fixed) {
          reportContactsContent.set(file, fixed.content);
          reportContacts.push({ path: file, contact: fixed.contact });
        }
        if (!fixed?.complete) left.push(file);
      }
      if (left.length) {
        skipped.push({
          id: result.id,
          reason: options.githubOwner
            ? `edit ${left.join(" and ")} by hand: ${result.detail ?? result.hint}`
            : `could not infer the GitHub owner — pass --github-owner <you> (and --coc-email / --security-email) to replace the placeholder contacts in ${left.join(" and ")}`,
        });
      }
      continue;
    }
    if (result.id === "readme-links") {
      // Report-only: whether to create the file or change the link is the maintainer's call.
      skipped.push({ id: result.id, reason: `create the missing files or fix the README links: ${result.detail ?? result.hint}` });
      continue;
    }
    if (result.id === "issue-template-rules") {
      // Report-only: what a project's templates ask for is the maintainer's call.
      skipped.push({
        id: result.id,
        reason: `fix the issue templates by hand so GitHub can show them: ${result.detail ?? result.hint}`,
      });
      continue;
    }
    if (result.id === "dependabot-rules") {
      // Report-only: which dependencies to update and when is the maintainer's call.
      skipped.push({
        id: result.id,
        reason: `fix the Dependabot config by hand so GitHub can run it: ${result.detail ?? result.hint}`,
      });
      continue;
    }
    if (result.id === "tracked-files") {
      // Report-only: changing the git index and rotating secrets is the maintainer's call.
      skipped.push({
        id: result.id,
        reason: "stop tracking the files with `git rm -r --cached` by hand: " + (result.detail ?? result.hint),
      });
      continue;
    }
    if (result.id === "gitignore-rules") {
      // Report-only: which paths a project ignores is the maintainer's call.
      skipped.push({
        id: result.id,
        reason: `add \`node_modules/\` and \`.env\` to .gitignore if they should stay out of git: ${result.detail ?? result.hint}`,
      });
      continue;
    }
    if (result.group === "workflow-actions") {
      // Report-only: rewriting someone's workflows is not a safe automatic edit.
      const count = report.workflowActions?.status === "checked" ? report.workflowActions.outdated.length : 0;
      skipped.push({
        id: result.id,
        reason: `${count} outdated action pin${count === 1 ? "" : "s"} — bump these or let Dependabot (github-actions ecosystem) do it; ossready-managed workflows are updated by \`ossready sync --write\``,
      });
      continue;
    }
    if (result.group === "managed-files") {
      // doctorCommand runs the `ossready sync --write` update for these.
      continue;
    }
    if (result.group === "readme-badges") {
      const state = report.readmeBadges?.status === "checked" ? report.readmeBadges.state : undefined;
      const readmeFile = report.readmeBadges?.status === "checked" ? report.readmeBadges.file : "README.md";
      if (state === "malformed") {
        skipped.push({ id: result.id, reason: `${readmeFile} has only one of the ossready badge markers — fix it by hand` });
      } else if (options.githubOwner) {
        // Same as `ossready badges --write`, run after the other files are written.
        readmeBadges = { path: readmeFile };
      } else {
        skipped.push({ id: result.id, reason: `could not infer the GitHub owner — run \`${BADGES_WRITE_COMMAND}\`` });
      }
      continue;
    }
    if (result.id === "license" && !licenseKnown) {
      skipped.push({
        id: result.id,
        reason:
          "choosing a license is your call — set \"license\" in package.json or pass --license mit|apache-2.0",
      });
      continue;
    }
    const paths = FIX_FILES[result.id];
    if (!paths) {
      skipped.push({ id: result.id, reason: "no template for this check" });
      continue;
    }
    for (const path of paths) {
      const file = templates.get(path);
      if (!file) {
        skipped.push({ id: result.id, reason: `no template for ${path}` });
        continue;
      }
      if (create.includes(path) || existing.includes(path)) continue;
      if (await pathExists(resolve(root, path))) {
        existing.push(path);
      } else {
        create.push(path);
        files.push(file);
      }
    }
  }

  // A README written from the template gets the badge block for what the repo
  // actually has once the fix is done (owner-bound badges only with an owner).
  if (create.includes("README.md")) readmeBadges = { path: "README.md" };

  return {
    create,
    existing,
    skipped,
    ...(packageJson ? { packageJson } : {}),
    ...(readmeBadges ? { readmeBadges } : {}),
    ...(codeowners ? { codeowners } : {}),
    ...(fundingLinks ? { fundingLinks } : {}),
    ...(reportContacts.length ? { reportContacts } : {}),
    options,
    files,
    ...(packageJsonContent ? { packageJsonContent } : {}),
    ...(codeownersContent !== undefined ? { codeownersContent } : {}),
    ...(fundingContent !== undefined ? { fundingContent } : {}),
    ...(reportContactsContent.size ? { reportContactsContent } : {}),
  };
}

/** `conduct@example.com` as written in ossready's Code of Conduct: "responsible for enforcement at **…**". */
const COC_EMAIL_CONTACT_RE = / at \*\*([^\s*@]+@([^\s*]+))\*\*/g;
/** The email in SECURITY.md's no-owner block: "send details to `…`". */
const SECURITY_EMAIL_RE = /send details to `([^`\s]+@[^`\s]+)`/;

/**
 * Swap the placeholder contacts ossready itself writes for real ones: the
 * reserved-domain email in a Code of Conduct ("enforcement at **conduct@example.com**")
 * for `--coc-email` or the owner's profile link, and SECURITY.md's no-owner
 * reporting block (the `OWNER` advisory link, plus `security@example.com`
 * without an email) for the owner's block. `complete` is false when other
 * placeholders remain for the maintainer. Undefined when nothing was replaced.
 */
export function replaceReportContacts(
  text: string,
  file: string,
  options: ScaffoldOptions,
): { content: string; contact: string; complete: boolean } | undefined {
  const owner = options.githubOwner;
  const isSecurity = /(^|\/)security(\.[a-z]+)?$/i.test(file);
  let content = text;
  let contact = "";
  if (isSecurity) {
    if (!owner) return undefined;
    const existing = SECURITY_EMAIL_RE.exec(text)?.[1];
    const email =
      options.securityEmail ??
      (existing && !isReservedEmailDomain(existing.split("@")[1] ?? "") ? existing : undefined);
    const placeholders = [
      securityReportingText({ name: options.name }),
      ...(existing ? [securityReportingText({ name: options.name, securityEmail: existing })] : []),
    ];
    const block = placeholders.find((b) => text.includes(b));
    if (!block) return undefined;
    content = text.replace(block, () => securityReportingText({ name: options.name, githubOwner: owner, securityEmail: email }));
    contact = email
      ? `GitHub Security Advisories for ${owner} and ${email}`
      : `GitHub Security Advisories for ${owner}`;
  } else {
    const replacement = codeOfConductContact({ cocEmail: options.cocEmail, githubOwner: owner });
    if (!replacement) return undefined;
    content = text.replace(COC_EMAIL_CONTACT_RE, (whole, _email: string, domain: string) =>
      isReservedEmailDomain(domain) ? replacement : whole,
    );
    if (content === text) return undefined;
    contact = options.cocEmail || `@${owner}`;
  }
  return { content, contact, complete: findContactPlaceholders(content).length === 0 };
}

/**
 * Write missing scaffold files for failing checks, add missing package.json
 * links, then refresh the README badge block. Never overwrites existing files
 * or existing package.json values; in README.md only the text between the
 * ossready badge markers is ever replaced. (Stale ossready-managed files are
 * updated separately by `doctorCommand`, through `ossready sync`.)
 */
export async function applyFix(report: DoctorReport, flags: FixFlags = {}): Promise<FixPlan> {
  const { files, packageJsonContent, codeownersContent, fundingContent, reportContactsContent, ...plan } =
    await planFix(report, flags);
  if (!flags.dryRun) {
    for (const file of files) {
      await writeFileSafe(resolve(report.directory, file.path), file.content, false);
    }
    if (packageJsonContent) {
      await writeFile(resolve(report.directory, "package.json"), packageJsonContent, "utf8");
    }
    if (plan.codeowners && codeownersContent !== undefined) {
      await writeFile(resolve(report.directory, plan.codeowners.path), codeownersContent, "utf8");
    }
    if (plan.fundingLinks && fundingContent !== undefined) {
      await writeFile(resolve(report.directory, plan.fundingLinks.path), fundingContent, "utf8");
    }
    for (const [path, content] of reportContactsContent ?? []) {
      await writeFile(resolve(report.directory, path), content, "utf8");
    }
    if (plan.readmeBadges) {
      const file = (await findRootReadme(report.directory)) ?? plan.readmeBadges.path;
      const path = resolve(report.directory, file);
      try {
        const current = await readFile(path, "utf8");
        const detected = await detectBadges(report.directory, {
          githubOwner: plan.options.githubOwner,
          noGitConfig: true,
          noParent: true,
        });
        const { content, action } = upsertBadgeBlock(current, detected.markdown);
        if (action !== "unchanged") await writeFile(path, content, "utf8");
        plan.readmeBadges = { path: file, action };
      } catch (err) {
        plan.readmeBadges = undefined;
        plan.skipped.push({
          id: "readme-badges",
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  return plan;
}

/** Human-readable summary of a fix run. */
export function formatFixPlan(plan: FixPlan, dryRun: boolean): string {
  const lines: string[] = [];
  const o = plan.options;
  const managedUpdates = plan.managedFiles?.update ?? [];
  lines.push(
    `\nossready doctor --fix${dryRun ? " (dry run)" : ""} — using name "${o.name}", ${o.license === "mit" ? "MIT" : "Apache-2.0"}, ${o.packageManager}${o.githubOwner ? `, owner ${o.githubOwner}` : ", no GitHub owner (placeholders kept)"}\n`,
  );
  if (plan.create.length) {
    lines.push(`  ${dryRun ? "Would create" : "Created"} (${plan.create.length}):`);
    for (const p of plan.create) lines.push(`    + ${p}`);
  } else if (
    !plan.packageJson &&
    !plan.readmeBadges &&
    !plan.codeowners &&
    !plan.fundingLinks &&
    !plan.reportContacts &&
    !managedUpdates.length
  ) {
    lines.push("  Nothing to create.");
  }
  if (plan.packageJson) {
    lines.push(
      `  ${dryRun ? "Would add to" : "Added to"} package.json: ${plan.packageJson.add.join(", ")}`,
    );
  }
  if (plan.codeowners) {
    lines.push(
      `  ${dryRun ? "Would add" : "Added"} \`* @${plan.codeowners.owner}\` to ${plan.codeowners.path} (it had no rules)`,
    );
  }
  if (plan.fundingLinks) {
    lines.push(
      `  ${dryRun ? "Would add" : "Added"} \`github: [${plan.fundingLinks.owner}]\` to ${plan.fundingLinks.path} (it listed no platforms)`,
    );
  }
  for (const rc of plan.reportContacts ?? []) {
    lines.push(
      `  ${dryRun ? "Would replace" : "Replaced"} the placeholder contact in ${rc.path} with ${rc.contact}`,
    );
  }
  if (plan.readmeBadges) {
    const { action, path } = plan.readmeBadges;
    lines.push(
      dryRun
        ? `  Would write the ${path} badge block (as \`ossready badges --write\`)`
        : action === "unchanged"
          ? `  ${path} badge block already up to date`
          : `  ${path} badge block ${action ?? "written"}`,
    );
  }
  if (managedUpdates.length) {
    lines.push(
      `  ${dryRun ? "Would update" : "Updated"} stale ossready-managed files (${managedUpdates.length}, as \`ossready sync --write\`):`,
    );
    for (const p of managedUpdates) lines.push(`    ~ ${p}`);
  }
  if (plan.existing.length) {
    lines.push(`  Left alone (${plan.existing.length}, already exist):`);
    for (const p of plan.existing) lines.push(`    · ${p}`);
  }
  if (plan.skipped.length) {
    lines.push(`  Not fixed automatically (${plan.skipped.length}):`);
    for (const s of plan.skipped) lines.push(`    ✖ ${s.id}: ${s.reason}`);
  }
  if (plan.create.some((p) => p.startsWith(".github/workflows/"))) {
    lines.push(
      "\n  Review new workflows before pushing: the CI template runs lint, format:check, test, and build scripts.",
    );
  }
  lines.push("");
  return lines.join("\n");
}
