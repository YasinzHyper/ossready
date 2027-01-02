import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CHECK_CATALOG,
  CHECK_IDS,
  checkInfo,
  isCheckId,
  plainText,
  type CheckGroup,
  type DoctorLevel,
  type FixSupport,
} from "../checks.js";
import { closest } from "../cliErrors.js";
import { classifyActionRef } from "../templates/actions.js";
import { isManaged } from "../templates/managed.js";
import {
  analyzeCodeowners,
  CODEOWNERS_DIRS,
  formatCodeownersProblem,
  type CodeownersProblem,
} from "../utils/codeowners.js";
import { findContactPlaceholders, formatContactProblem, type ContactProblem } from "../utils/contacts.js";
import { analyzeFunding, formatFundingProblem, type FundingProblem } from "../utils/funding.js";
import { gitignoreGaps, type GitignoreGap } from "../utils/gitignore.js";
import {
  checkIssueTemplateRules,
  formatIssueTemplateProblem,
  type IssueTemplateRulesStatus,
} from "../utils/issueTemplates.js";
import { checkTrackedFiles, formatTrackedFileProblem, type TrackedFilesStatus } from "../utils/trackedFiles.js";
import { checkDependabotRules, formatDependabotProblem, type DependabotRulesStatus } from "../utils/dependabot.js";
import { checkMarkdownLinks, formatLinkProblem, type LinkProblem } from "../utils/markdownLinks.js";
import { GITHUB_OWNER_RE } from "../utils/github.js";
import {
  BADGES_END,
  BADGES_START,
  BADGES_WRITE_COMMAND,
  badgeBlockState,
  detectBadges,
  findRootReadme,
  type BadgeBlockState,
  type BadgeId,
} from "./badges.js";
import { applyFix, formatFixPlan, type FixFlags, type FixPlan } from "./fix.js";
import {
  evaluatePackageJson,
  PACKAGE_JSON_CHECKS,
  packageJsonSkipReason,
  readPackageJson,
  type PackageJsonStatus,
} from "./packageJson.js";
import { runSync, type SyncReport, type SyncStatus } from "./sync.js";
import { loadOssreadyConfig, mergeDoctorFilters, resolveDoctorStrict } from "../config.js";
import { getVersion } from "../version.js";
import { formatDoctorSarif } from "./sarif.js";
import { formatDoctorAnnotations } from "./annotations.js";

export { PACKAGE_JSON_CHECKS, type PackageJsonStatus } from "./packageJson.js";
export type { CheckGroup, DoctorLevel, FixSupport } from "../checks.js";

export interface DoctorCheck {
  /** Stable identifier (useful for --json consumers) */
  id: string;
  /** Human-readable label */
  label: string;
  level: DoctorLevel;
  /** File ossready would scaffold to satisfy this check */
  scaffoldPath: string;
  /** Short reason shown when the check fails */
  hint: string;
  /**
   * Set on checks that only run when they apply: the npm publish-readiness
   * checks (package.json), the GitHub Actions version check (workflows), the
   * README badge check (README.md), and the managed-files check (files with
   * the ossready marker line).
   */
  group?: CheckGroup;
}

export interface DoctorResult extends DoctorCheck {
  ok: boolean;
  /** Relative path that satisfied the check (when ok) */
  foundAt?: string;
  /** Specific, actionable reason a package.json check failed */
  detail?: string;
}

/** One `uses: owner/repo@ref` line in a workflow. */
export interface WorkflowActionUse {
  /** Workflow path relative to the repo root */
  file: string;
  /** 1-based line number */
  line: number;
  action: string;
  ref: string;
}

export interface WorkflowActionFinding extends WorkflowActionUse {
  /** Ref ossready recommends (see src/templates/actions.ts) */
  recommended: string;
}

/** A workflow whose `GITHUB_TOKEN` permissions are not declared everywhere. */
export interface WorkflowPermissionsFinding {
  /** Workflow path relative to the repo root */
  file: string;
  /** Jobs without their own `permissions:`, with the 1-based line of the job key */
  jobs: { name: string; line: number }[];
}

/** An untrusted `${{ }}` value interpolated into a `run:` or `script:` value. */
export interface WorkflowInjectionFinding {
  /** Workflow path relative to the repo root */
  file: string;
  /** 1-based line of the expression */
  line: number;
  /** The key whose value contains it: `run` or `script` */
  key: "run" | "script";
  /** The whole expression, e.g. `${{ github.event.issue.title }}` */
  expression: string;
  /** The untrusted context it reads, e.g. `github.event.issue.title` */
  context: string;
}

/** An `actions/checkout` step that checks out pull request code in a privileged workflow. */
export interface WorkflowCheckoutFinding {
  /** Workflow path relative to the repo root */
  file: string;
  /** 1-based line of the `ref:` / `repository:` input */
  line: number;
  /** The privileged triggers the workflow runs on, e.g. `["pull_request_target"]` */
  triggers: string[];
  /** The checkout input that points at pull request code */
  input: "ref" | "repository";
  /** Its value as written, e.g. `${{ github.event.pull_request.head.sha }}` */
  value: string;
}

/** The repo's Dependabot config, as the `dependabot-actions` check reads it. */
export interface DependabotConfigFinding {
  /** Config path relative to the repo root: `.github/dependabot.yml` or `.yaml` */
  file: string;
  /** Every `package-ecosystem:` value, in file order (duplicates kept once) */
  ecosystems: string[];
  /** Whether one of them is `github-actions` (this passes `dependabot-actions`) */
  coversActions: boolean;
  /** 1-based line of the top-level `updates:` key, when there is one */
  line?: number;
}

export type WorkflowActionsStatus =
  | {
      status: "checked";
      /** Workflow files that were scanned */
      files: string[];
      /** Known actions pinned to an older major than recommended (these fail the check) */
      outdated: WorkflowActionFinding[];
      /** Known actions pinned to a commit SHA: informational only, never failing */
      shaPinned: WorkflowActionFinding[];
      /** Workflows with no top-level `permissions:` and at least one job without its own (these fail `workflow-permissions`) */
      missingPermissions: WorkflowPermissionsFinding[];
      /** Untrusted `${{ }}` values interpolated into scripts (these fail `workflow-injection`) */
      injections: WorkflowInjectionFinding[];
      /** Checkouts of pull request code in `pull_request_target` / `workflow_run` / `issue_comment` workflows (these fail `workflow-untrusted-checkout`) */
      untrustedCheckouts: WorkflowCheckoutFinding[];
      /** The Dependabot config, when `.github/dependabot.yml` / `.yaml` exists (only then does `dependabot-actions` run) */
      dependabot?: DependabotConfigFinding;
    }
  | { status: "skipped"; reason: string };

export type CodeownersRulesStatus =
  | {
      status: "checked";
      /** The CODEOWNERS file GitHub uses: the first of `.github/`, the repo root and `docs/` */
      file: string;
      /** Rules (path pattern lines) in it */
      rules: number;
      /** Rules that assign at least one owner GitHub accepts */
      ownedRules: number;
      /** Lines GitHub cannot apply as written (these fail the check) */
      problems: CodeownersProblem[];
      /** Other CODEOWNERS files GitHub ignores because `file` comes first (these fail the check) */
      shadowed: string[];
    }
  | { status: "skipped"; reason: string };

export type FundingLinksStatus =
  | {
      status: "checked";
      /** The funding file the `funding` check found (repo-relative) */
      file: string;
      /** `platform:` entries written, including empty ones (none: an all-comment file) */
      entries: number;
      /** Supported platforms with at least one usable value, in file order (none: no Sponsor button) */
      platforms: string[];
      /** Entries GitHub cannot use as written (these fail the check) */
      problems: FundingProblem[];
    }
  | { status: "skipped"; reason: string };

export type ReportContactsStatus =
  | {
      status: "checked";
      /** The Code of Conduct and security policy that were read (repo-relative), in that order */
      files: string[];
      /** Placeholder contacts per file (these fail the check) */
      problems: { file: string; problems: ContactProblem[] }[];
    }
  | { status: "skipped"; reason: string };

export type GitignoreRulesStatus =
  | {
      status: "checked";
      /** The root `.gitignore` */
      file: string;
      /** Expected paths the file does not ignore (these fail the check) */
      gaps: GitignoreGap[];
    }
  | { status: "skipped"; reason: string };

export type ReadmeLinksStatus =
  | {
      status: "checked";
      /** The README the `readme` check found */
      file: string;
      /** Relative links that were checked (external URLs are not counted) */
      links: number;
      /** Links that do not resolve (these fail the check) */
      problems: LinkProblem[];
    }
  | { status: "skipped"; reason: string };

export type ReadmeBadgesStatus =
  | {
      status: "checked";
      /** The root README that was read (`README.md`, or e.g. `readme.md` / `Readme.md`) */
      file: string;
      /** `current` passes; `missing` (no markers), `outdated`, and `malformed` (one marker) warn */
      state: BadgeBlockState;
      /** GitHub owner the expected block was built with, when one is known */
      owner?: string;
      /** Badges `ossready badges` would put in the block */
      badges: BadgeId[];
      /** Badges left out because no owner is known */
      needsOwner: BadgeId[];
    }
  | { status: "skipped"; reason: string };

/** One template-owned file as the managed-files check sees it (from `ossready sync`'s comparison). */
export interface ManagedFileState {
  /** Path relative to the repo root */
  path: string;
  /** `ossready sync`'s status: only `outdated` fails the check */
  status: SyncStatus;
  /** Whether the file exists and starts with the ossready marker line */
  managed: boolean;
  /** Why sync skips the file, or why a missing one isn't created */
  reason?: string;
  /** Lines `ossready sync --write` would add / remove (outdated files) */
  added?: number;
  removed?: number;
}

export type ManagedFilesStatus =
  | {
      status: "checked";
      /** Every template-owned file sync looked at, managed or not */
      files: ManagedFileState[];
      /** Managed files that differ from the current template rendering (these fail the check) */
      stale: string[];
    }
  | { status: "skipped"; reason: string };

export interface DoctorFilter {
  /** Check ids from `--check` / config (empty when neither set a check list) */
  check: string[];
  /** Check ids from `--skip` / config (empty when neither skipped anything) */
  skip: string[];
  /** The ids that actually ran, in report order */
  selected: string[];
  /** Config file that contributed check/skip (e.g. `.ossreadyrc` or `package.json#ossready`) */
  config?: string;
}

export interface DoctorReport {
  directory: string;
  results: DoctorResult[];
  passed: number;
  total: number;
  missingRequired: number;
  missingRecommended: number;
  /** Whether the package.json publish-readiness checks ran (skipped without package.json or when private) */
  packageJson: PackageJsonStatus;
  /** Whether the GitHub Actions version check ran (skipped without workflow files) */
  workflowActions: WorkflowActionsStatus;
  /** Whether the CODEOWNERS rules check ran (skipped without a CODEOWNERS file) */
  codeownersRules: CodeownersRulesStatus;
  /** Whether the funding-links check ran (skipped without a FUNDING.yml) */
  fundingLinks: FundingLinksStatus;
  /** Whether the issue-template-rules check ran (skipped without templates in .github/ISSUE_TEMPLATE) */
  issueTemplateRules: IssueTemplateRulesStatus;
  /** Whether the dependabot-rules check ran (skipped without a Dependabot config) */
  dependabotRules: DependabotRulesStatus;
  /** Whether the reporting-contacts check ran (skipped without a Code of Conduct or security policy) */
  reportContacts: ReportContactsStatus;
  /** Whether the gitignore-rules check ran (skipped without a root .gitignore) */
  gitignoreRules: GitignoreRulesStatus;
  /** Whether the tracked-files check ran (skipped outside a git work tree) */
  trackedFiles: TrackedFilesStatus;
  /** Whether the README-links check ran (skipped without a Markdown README) */
  readmeLinks: ReadmeLinksStatus;
  /** Whether the README badge check ran (skipped without a root README.md) */
  readmeBadges: ReadmeBadgesStatus;
  /** Whether the managed-files check ran (skipped when no file carries the ossready marker) */
  managedFiles: ManagedFilesStatus;
  /** Present when `--check` / `--skip` or project config narrowed the audit */
  filter?: DoctorFilter;
  /** True when missing recommended checks also fail the run (`--strict` or config `strict`) */
  strict?: boolean;
  /** Where strict mode came from when on: `--strict` or the config path (e.g. `.ossreadyrc`) */
  strictSource?: string;
}

export interface DoctorFlags extends Omit<FixFlags, "dryRun"> {
  json?: boolean;
  /** Print the report as GitHub-flavored Markdown (job summaries, PR comments) */
  markdown?: boolean;
  /** Print the report as SARIF 2.1.0 (GitHub code scanning via upload-sarif) */
  sarif?: boolean;
  /** Print GitHub Actions `::error` / `::warning` annotations before the plain report */
  annotations?: boolean;
  strict?: boolean;
  /** Write missing files from ossready's templates (never overwrites) */
  fix?: boolean;
  /** With --fix: show what would be written without touching disk */
  dryRun?: boolean;
  /**
   * Only run these check ids (`--check`, repeatable or comma-separated).
   * cac may pass a string or string[].
   */
  check?: string | string[];
  /**
   * Skip these check ids (`--skip`, repeatable or comma-separated).
   * cac may pass a string or string[].
   */
  skip?: string | string[];
  /** Explicit config file path (`--config`); resolved from cwd */
  config?: string;
  /** Ignore discovered project config (`--ignore-config`); `--config` still wins */
  noConfig?: boolean;
}

export interface RunDoctorOptions {
  /** GitHub owner for the readme-badges check (default: package.json links, then the origin remote) */
  githubOwner?: string;
  /** Only run these check ids (from `--check`) */
  check?: string | string[];
  /** Skip these check ids (from `--skip`) */
  skip?: string | string[];
  /** Explicit config file path (`--config`) */
  config?: string;
  /** Ignore discovered project config (`--ignore-config`) */
  noConfig?: boolean;
  /** `--strict` from the CLI; config `strict` applies when this is not set */
  strict?: boolean;
}

/**
 * GitHub looks for community health files in the repo root, `.github/`, and `docs/`.
 * See https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions
 */
const COMMUNITY_DIRS = ["", ".github", "docs"];

const WORKFLOWS_DIR = ".github/workflows";

type Matcher = (root: string) => Promise<string | undefined>;

interface CheckDef extends DoctorCheck {
  match: Matcher;
}

/** id, label and level of a check, from the catalogue in src/checks.ts. */
function catalogued(id: string): Pick<DoctorCheck, "id" | "label" | "level"> {
  const info = checkInfo(id);
  return { id: info.id, label: info.title, level: info.level };
}

/** Case-insensitive lookup of `names` inside `dirs` (relative to root). Returns the relative path found. */
function anyFile(dirs: string[], names: string[]): Matcher {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  return async (root) => {
    for (const dir of dirs) {
      const entries = await listFiles(join(root, dir));
      const hit = entries.find((e) => wanted.has(e.toLowerCase()));
      if (hit) return dir ? `${dir}/${hit}` : hit;
    }
    return undefined;
  };
}

/** At least one file inside `dir` whose name matches `pattern`. */
function anyFileIn(dir: string, pattern: RegExp): Matcher {
  return async (root) => {
    const entries = await listFiles(join(root, dir));
    const hit = entries.find((e) => pattern.test(e));
    return hit ? `${dir}/${hit}` : undefined;
  };
}

/** A GitHub Actions workflow whose contents match `pattern` (a regex or a predicate). */
function workflowContaining(pattern: RegExp | ((text: string) => boolean)): Matcher {
  const test = typeof pattern === "function" ? pattern : (text: string) => pattern.test(text);
  return async (root) => {
    const dir = WORKFLOWS_DIR;
    const entries = await listFiles(join(root, dir));
    for (const entry of entries.filter((e) => /\.ya?ml$/i.test(e)).sort()) {
      try {
        const text = await readFile(join(root, dir, entry), "utf8");
        if (test(text)) return `${dir}/${entry}`;
      } catch {
        // unreadable file — ignore
      }
    }
    return undefined;
  };
}

function firstOf(...matchers: Matcher[]): Matcher {
  return async (root) => {
    for (const m of matchers) {
      const hit = await m(root);
      if (hit) return hit;
    }
    return undefined;
  };
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return [];
  }
}

const CHECKS: CheckDef[] = [
  {
    ...catalogued("readme"),
    scaffoldPath: "README.md",
    hint: "Explain what the project does and how to use it.",
    match: anyFile(COMMUNITY_DIRS, ["README.md", "README", "README.markdown", "README.rst", "README.txt"]),
  },
  {
    ...catalogued("license"),
    scaffoldPath: "LICENSE",
    hint: "Without a license, nobody can legally reuse your code.",
    match: anyFile([""], ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "LICENCE.md", "COPYING"]),
  },
  {
    ...catalogued("code-of-conduct"),
    scaffoldPath: "CODE_OF_CONDUCT.md",
    hint: "Set community standards (ossready uses Contributor Covenant 2.1).",
    // GitHub also accepts hyphens (code-of-conduct.md, as in chalk/chalk and sindresorhus/.github).
    match: anyFile(COMMUNITY_DIRS, [
      "CODE_OF_CONDUCT.md",
      "CODE_OF_CONDUCT",
      "CODE_OF_CONDUCT.txt",
      "CODE-OF-CONDUCT.md",
      "CODE-OF-CONDUCT",
      "CODE-OF-CONDUCT.txt",
    ]),
  },
  {
    ...catalogued("contributing"),
    scaffoldPath: "CONTRIBUTING.md",
    hint: "Tell contributors how to set up, test, and submit changes.",
    match: anyFile(COMMUNITY_DIRS, ["CONTRIBUTING.md", "CONTRIBUTING", "CONTRIBUTING.txt", "CONTRIBUTING.rst"]),
  },
  {
    ...catalogued("security"),
    scaffoldPath: "SECURITY.md",
    hint: "Explain how to privately report vulnerabilities.",
    match: anyFile(COMMUNITY_DIRS, ["SECURITY.md", "SECURITY", "SECURITY.txt"]),
  },
  {
    ...catalogued("issue-templates"),
    scaffoldPath: ".github/ISSUE_TEMPLATE/bug_report.yml",
    hint: "Structured bug/feature forms keep reports actionable.",
    match: firstOf(
      anyFileIn(".github/ISSUE_TEMPLATE", /^(?!config\.ya?ml$).+\.(ya?ml|md)$/i),
      anyFile(COMMUNITY_DIRS, ["ISSUE_TEMPLATE.md"]),
    ),
  },
  {
    ...catalogued("pr-template"),
    scaffoldPath: ".github/PULL_REQUEST_TEMPLATE.md",
    hint: "Prompt contributors for context, tests, and checklist items.",
    match: firstOf(
      anyFile(COMMUNITY_DIRS, ["PULL_REQUEST_TEMPLATE.md", "pull_request_template.md"]),
      anyFileIn(".github/PULL_REQUEST_TEMPLATE", /\.md$/i),
    ),
  },
  {
    ...catalogued("ci"),
    scaffoldPath: ".github/workflows/ci.yml",
    hint: "Run tests on every push and pull request.",
    match: workflowContaining(isCiWorkflow),
  },
  {
    ...catalogued("support"),
    scaffoldPath: "SUPPORT.md",
    hint: "Point users to the right place for questions and help.",
    match: anyFile(COMMUNITY_DIRS, ["SUPPORT.md", "SUPPORT", "SUPPORT.txt"]),
  },
  {
    ...catalogued("changelog"),
    scaffoldPath: "CHANGELOG.md",
    hint: "Document notable changes per release (Keep a Changelog).",
    match: anyFile(["", "docs"], ["CHANGELOG.md", "CHANGELOG", "HISTORY.md", "CHANGES.md"]),
  },
  {
    ...catalogued("codeowners"),
    scaffoldPath: ".github/CODEOWNERS",
    hint: "Auto-request reviews from maintainers.",
    match: anyFile(COMMUNITY_DIRS, ["CODEOWNERS"]),
  },
  {
    ...catalogued("dependabot"),
    scaffoldPath: ".github/dependabot.yml",
    hint: "Keep dependencies and GitHub Actions up to date automatically.",
    match: anyFile([".github"], ["dependabot.yml", "dependabot.yaml"]),
  },
  {
    ...catalogued("codeql"),
    scaffoldPath: ".github/workflows/codeql.yml",
    hint: "Catch security bugs with GitHub code scanning.",
    // Only init/analyze mean CodeQL actually runs; upload-sarif alone (e.g. Scorecard) does not.
    match: workflowContaining(/github\/codeql-action\/(?:init|analyze)@/),
  },
  {
    ...catalogued("scorecard"),
    scaffoldPath: ".github/workflows/scorecard.yml",
    hint: "Track supply-chain security posture.",
    match: workflowContaining(/ossf\/scorecard-action/),
  },
  {
    ...catalogued("funding"),
    scaffoldPath: ".github/FUNDING.yml",
    hint: "Show a Sponsor button on the repo.",
    match: anyFile([".github"], ["FUNDING.yml", "FUNDING.yaml"]),
  },
  {
    ...catalogued("citation"),
    scaffoldPath: "CITATION.cff",
    hint: 'Enable GitHub\'s "Cite this repository" button.',
    match: anyFile([""], ["CITATION.cff"]),
  },
  {
    ...catalogued("editorconfig"),
    scaffoldPath: ".editorconfig",
    hint: "Consistent indentation and line endings across editors.",
    match: anyFile([""], [".editorconfig"]),
  },
  {
    ...catalogued("gitignore"),
    scaffoldPath: ".gitignore",
    hint: "Keep build output and secrets out of git.",
    match: anyFile([""], [".gitignore"]),
  },
  {
    ...catalogued("agents-md"),
    scaffoldPath: "AGENTS.md",
    hint: "Give AI coding agents your setup, test, and style rules (https://agents.md).",
    match: anyFile([""], ["AGENTS.md"]),
  },
];

/**
 * Public, data-only view of the file checks that always run (without matcher functions).
 * The npm publish-readiness checks are listed separately in `PACKAGE_JSON_CHECKS`,
 * the GitHub Actions version check in `WORKFLOW_ACTIONS_CHECK`, the
 * CODEOWNERS rules check in `CODEOWNERS_RULES_CHECK`, the funding-links check
 * in `FUNDING_LINKS_CHECK`, the issue-template-rules check in
 * `ISSUE_TEMPLATE_RULES_CHECK`, the reporting-contacts
 * check in `REPORT_CONTACTS_CHECK`, the README
 * badge check in `README_BADGES_CHECK`, and the managed-files check in
 * `MANAGED_FILES_CHECK`. Every check's id, label and level come from the
 * catalogue in src/checks.ts (`CHECK_CATALOG`).
 */
export const DOCTOR_CHECKS: readonly DoctorCheck[] = CHECKS.map(
  ({ match: _match, ...check }) => check,
);

/** Recommended check that runs only when `.github/workflows/*.yml|yaml` exist. */
export const WORKFLOW_ACTIONS_CHECK: DoctorCheck = {
  ...catalogued("workflow-actions"),
  scaffoldPath: WORKFLOWS_DIR,
  hint: "Bump these or let Dependabot (github-actions ecosystem) do it.",
  group: "workflow-actions",
};

/** Recommended check that runs only when `.github/workflows/*.yml|yaml` exist. */
export const WORKFLOW_PERMISSIONS_CHECK: DoctorCheck = {
  ...catalogued("workflow-permissions"),
  scaffoldPath: WORKFLOWS_DIR,
  hint: "Add a top-level `permissions: contents: read` and grant write scopes only on the jobs that need them.",
  group: "workflow-actions",
};

/** Recommended check that runs only when `.github/workflows/*.yml|yaml` exist. */
export const WORKFLOW_INJECTION_CHECK: DoctorCheck = {
  ...catalogued("workflow-injection"),
  scaffoldPath: WORKFLOWS_DIR,
  hint: 'Pass each value through `env:` (e.g. `TITLE: ${{ github.event.issue.title }}`) and use `"$TITLE"` in the script, so it is data, not code.',
  group: "workflow-actions",
};

/** Recommended check that runs only when `.github/workflows/*.yml|yaml` exist. */
export const WORKFLOW_UNTRUSTED_CHECKOUT_CHECK: DoctorCheck = {
  ...catalogued("workflow-untrusted-checkout"),
  scaffoldPath: WORKFLOWS_DIR,
  hint: "Build and test pull request code under `pull_request` (read-only token, no secrets) and hand results to the privileged workflow as an artifact; never run checked-out PR code where secrets or a write token are in reach.",
  group: "workflow-actions",
};

/** Recommended check that runs only when workflows and a Dependabot config exist. */
export const DEPENDABOT_ACTIONS_CHECK: DoctorCheck = {
  ...catalogued("dependabot-actions"),
  scaffoldPath: ".github/dependabot.yml",
  hint: 'Add `- package-ecosystem: github-actions` with `directory: "/"` and a weekly `schedule:` under `updates:`, so Dependabot opens pull requests for action pins.',
  group: "workflow-actions",
};

/** Recommended check that runs only when a CODEOWNERS file exists. */
export const CODEOWNERS_RULES_CHECK: DoctorCheck = {
  ...catalogued("codeowners-rules"),
  scaffoldPath: ".github/CODEOWNERS",
  hint: "Start each rule with a path pattern and give it owners GitHub accepts (`@user`, `@org/team` or an email), e.g. `* @octocat`; GitHub lists the lines it skipped on the file's page on github.com.",
  group: "codeowners-rules",
};

/** Recommended check that runs only when `.github/FUNDING.yml` exists. */
export const FUNDING_LINKS_CHECK: DoctorCheck = {
  ...catalogued("funding-links"),
  scaffoldPath: ".github/FUNDING.yml",
  hint: "List at least one platform GitHub supports with your account, e.g. `github: [octocat]` or `custom: [\"https://www.paypal.me/octocat\"]` (`ossready doctor --fix --github-owner <you>` adds `github: [<you>]` to a file with none).",
  group: "funding-links",
};

/** Recommended check that runs only when `.github/ISSUE_TEMPLATE/` has a template or config. */
export const ISSUE_TEMPLATE_RULES_CHECK: DoctorCheck = {
  ...catalogued("issue-template-rules"),
  scaffoldPath: ".github/ISSUE_TEMPLATE/bug_report.yml",
  hint: "GitHub leaves templates it cannot read out of the New issue chooser: give each issue form a `name` (more than 3 characters), `description` and a `body` with at least one input field (`textarea`, `input`, `dropdown`, `checkboxes` or `upload`), start each Markdown template with `---` front matter holding `name` and `about`, and give each `config.yml` contact link a `name`, an `https://` `url` and `about`.",
  group: "issue-template-rules",
};

/** Recommended check that runs only when a Dependabot config exists. */
export const DEPENDABOT_RULES_CHECK: DoctorCheck = {
  ...catalogued("dependabot-rules"),
  scaffoldPath: ".github/dependabot.yml",
  hint: "Set `version: 2` and give each `updates` entry a supported `package-ecosystem`, either `directory` or `directories`, and a `schedule.interval` (with `cronjob` for `cron`); see https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference",
  group: "dependabot-rules",
};

/** Recommended check that runs only when a Code of Conduct or security policy exists. */
export const REPORT_CONTACTS_CHECK: DoctorCheck = {
  ...catalogued("report-contacts"),
  scaffoldPath: "CODE_OF_CONDUCT.md",
  hint: "Replace each placeholder with an address or link a maintainer reads (`ossready doctor --fix --github-owner <you>` does this for the placeholders `ossready init` writes without an owner).",
  group: "report-contacts",
};

/** Recommended check that runs only when a root `.gitignore` exists. */
export const GITIGNORE_RULES_CHECK: DoctorCheck = {
  ...catalogued("gitignore-rules"),
  scaffoldPath: ".gitignore",
  hint: "Add `node_modules/` and `.env` to `.gitignore` so installed dependencies and local secrets stay out of git.",
  group: "gitignore-rules",
};

/** Recommended check that runs only inside a git work tree. */
export const TRACKED_FILES_CHECK: DoctorCheck = {
  ...catalogued("tracked-files"),
  scaffoldPath: ".gitignore",
  hint: "Stop tracking them with `git rm -r --cached -- <path>` (local copies stay on disk) and add them to `.gitignore`. Rotate any secrets that were pushed: removing the file does not remove it from git history.",
  group: "tracked-files",
};

/** Recommended check that runs only when the README is Markdown. */
export const README_LINKS_CHECK: DoctorCheck = {
  ...catalogued("readme-links"),
  scaffoldPath: "README.md",
  hint: "Create the missing files or fix the links, so the README has no 404s on GitHub.",
  group: "readme-links",
};

/** Recommended check that runs only when a root `README.md` exists. */
export const README_BADGES_CHECK: DoctorCheck = {
  ...catalogued("readme-badges"),
  scaffoldPath: "README.md",
  hint: "Keep the README badge block current with `ossready badges --write`.",
  group: "readme-badges",
};

/** Recommended check that runs only when at least one file carries the ossready marker line. */
export const MANAGED_FILES_CHECK: DoctorCheck = {
  ...catalogued("managed-files"),
  scaffoldPath: ".github",
  hint: "Preview with `ossready sync`, then apply with `ossready sync --write` or `ossready doctor --fix`.",
  group: "managed-files",
};

/**
 * The `package-ecosystem:` values in a Dependabot config (each once, in file
 * order) and the line of its top-level `updates:` key. Comments are ignored.
 * Pure.
 */
export function dependabotEcosystems(text: string): { ecosystems: string[]; updatesLine?: number } {
  const ecosystems: string[] = [];
  let updatesLine: number | undefined;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (updatesLine === undefined && /^updates:\s*(#.*)?$/.test(raw)) updatesLine = i + 1;
    const m = /^\s*(?:-\s+)?["']?package-ecosystem["']?:\s*["']?([A-Za-z0-9_.-]+)["']?\s*(?:#.*)?$/.exec(raw);
    const value = m?.[1]?.toLowerCase();
    if (value && !ecosystems.includes(value)) ecosystems.push(value);
  });
  return updatesLine === undefined ? { ecosystems } : { ecosystems, updatesLine };
}

/** The repo's `.github/dependabot.yml` (or `.yaml`), parsed; undefined when there is none. */
export async function readDependabotConfig(root: string): Promise<DependabotConfigFinding | undefined> {
  for (const name of ["dependabot.yml", "dependabot.yaml"]) {
    let text: string;
    try {
      text = await readFile(join(root, ".github", name), "utf8");
    } catch {
      continue;
    }
    const { ecosystems, updatesLine } = dependabotEcosystems(text);
    return {
      file: `.github/${name}`,
      ecosystems,
      coversActions: ecosystems.includes("github-actions"),
      ...(updatesLine !== undefined ? { line: updatesLine } : {}),
    };
  }
  return undefined;
}

/** `.github/dependabot.yml has no github-actions entry (ecosystems: npm)` */
export function formatDependabotFinding(f: DependabotConfigFinding): string {
  const found = f.ecosystems.length ? `ecosystems: ${f.ecosystems.join(", ")}` : "no package-ecosystem entries";
  return `${f.file} has no github-actions entry (${found})`;
}

/**
 * Every `uses: owner/repo[/path]@ref` line in a workflow, with 1-based line numbers.
 * Local (`./`) and `docker://` actions are skipped. Pure.
 */
export function findActionUses(text: string): { line: number; action: string; ref: string }[] {
  const out: { line: number; action: string; ref: string }[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const value = /^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/.exec(raw)?.[1];
    if (!value || value.startsWith("./") || value.startsWith("../") || value.startsWith("docker://")) {
      return;
    }
    const at = value.lastIndexOf("@");
    if (at <= 0 || at === value.length - 1) return;
    const action = value.slice(0, at);
    if (!action.includes("/")) return;
    out.push({ line: i + 1, action, ref: value.slice(at + 1) });
  });
  return out;
}

/** A YAML mapping key on one line (quotes stripped), or undefined for blanks, comments and other lines. */
function yamlKey(raw: string): { indent: number; key: string } | undefined {
  if (/^\s*(#|$)/.test(raw)) return undefined;
  const m = /^( *)("[^"]*"|'[^']*'|[^\s#:"'][^:#]*):(?:\s|$)/.exec(raw);
  if (!m) return undefined;
  return { indent: m[1]!.length, key: m[2]!.trim().replace(/^["']|["']$/g, "") };
}

/**
 * How a workflow declares `GITHUB_TOKEN` permissions: whether it has a
 * top-level `permissions:` key, and each job (name, 1-based line of its key)
 * with whether it has its own direct `permissions:` child. Workflows written
 * in flow style (`jobs: {…}`) report no jobs. Line-based, no YAML parser:
 * lines inside block scalars such as `run: |` and step inputs are indented
 * deeper than a job's keys, so they never count. Pure.
 */
export function workflowPermissions(text: string): {
  topLevel: boolean;
  jobs: { name: string; line: number; permissions: boolean }[];
} {
  let topLevel = false;
  const jobs: { name: string; line: number; permissions: boolean }[] = [];
  let inJobs = false;
  let jobIndent = -1;
  let childIndent = -1;
  text.split(/\r?\n/).forEach((raw, i) => {
    const k = yamlKey(raw);
    if (!k) return;
    if (k.indent === 0) {
      inJobs = k.key === "jobs";
      if (k.key === "permissions") topLevel = true;
      jobIndent = -1;
      return;
    }
    if (!inJobs) return;
    if (jobIndent < 0) jobIndent = k.indent;
    if (k.indent === jobIndent) {
      jobs.push({ name: k.key, line: i + 1, permissions: false });
      childIndent = -1;
      return;
    }
    const job = jobs[jobs.length - 1];
    if (!job || k.indent < jobIndent) return;
    if (childIndent < 0) childIndent = k.indent;
    if (k.indent === childIndent && k.key === "permissions") job.permissions = true;
  });
  return { topLevel, jobs };
}

/**
 * `github` context fields an outside contributor controls (GitHub Security
 * Lab's "untrusted input" list): issue, pull request, discussion, comment and
 * review text, commit messages and authors, page names, and branch names.
 * `.*` and `[n]` stand for any array element.
 */
const UNTRUSTED_CONTEXTS: readonly RegExp[] = [
  /^github\.head_ref$/,
  /^github\.event\.(?:issue|pull_request|discussion)\.(?:title|body)$/,
  /^github\.event\.(?:comment|review|review_comment)\.body$/,
  /^github\.event\.pages\.[^.]+\.page_name$/,
  /^github\.event\.(?:commits\.[^.]+|head_commit|workflow_run\.head_commit)\.(?:message|(?:author|committer)\.(?:email|name))$/,
  /^github\.event\.pull_request\.head\.(?:ref|label|repo\.default_branch)$/,
  /^github\.event\.workflow_run\.(?:head_branch|display_title|pull_requests\.[^.]+\.head\.ref)$/,
];

/** Untrusted `github` context paths read by one expression body, in order. Pure. */
export function untrustedContexts(expression: string): string[] {
  const out: string[] = [];
  // Dotted paths, with `[0]` / `['x']` / `.*` element access normalised to `.x`.
  for (const m of expression.matchAll(/\bgithub(?:\s*(?:\.\s*[A-Za-z_*][\w-]*|\[\s*(?:\d+|\*|'[^']*'|"[^"]*")\s*\]))+/g)) {
    const path = m[0]
      .replace(/\s+/g, "")
      .replace(/\[(?:'([^']*)'|"([^"]*)"|([^\]]*))\]/g, (_x, a, b, c) => `.${a ?? b ?? c}`);
    if (UNTRUSTED_CONTEXTS.some((re) => re.test(path)) && !out.includes(path)) out.push(path);
  }
  return out;
}

/**
 * Untrusted `${{ }}` expressions inside `run:` and `script:` values, with
 * 1-based lines. Handles inline values and block scalars (`run: |`, `>-`, …):
 * a block runs until a non-blank line indented no deeper than its key.
 * Line-based, no YAML parser; expressions elsewhere (`if:`, `env:`, `with:`
 * inputs of other actions) are not judged, since those are the safe places
 * to put untrusted values. Pure.
 */
export function findScriptInjections(text: string): Omit<WorkflowInjectionFinding, "file">[] {
  const out: Omit<WorkflowInjectionFinding, "file">[] = [];
  let block: { key: "run" | "script"; indent: number } | undefined;
  const scan = (segment: string, line: number, key: "run" | "script") => {
    for (const m of segment.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
      for (const context of untrustedContexts(m[1]!)) out.push({ line, key, expression: m[0], context });
    }
  };
  text.split(/\r?\n/).forEach((raw, i) => {
    if (block) {
      const indent = /^ */.exec(raw)![0].length;
      if (raw.trim() === "" || indent > block.indent) {
        scan(raw, i + 1, block.key);
        return;
      }
      block = undefined;
    }
    const m = /^( *(?:- +)?)(run|script|"run"|"script"|'run'|'script'):(?:\s+(.*))?$/.exec(raw);
    if (!m) return;
    const key = m[2]!.replace(/["']/g, "") as "run" | "script";
    const value = m[3] ?? "";
    if (/^[|>][0-9+-]*\s*(?:#.*)?$/.test(value)) {
      block = { key, indent: m[1]!.length };
      return;
    }
    if (value.startsWith("#")) return;
    scan(value, i + 1, key);
  });
  return out;
}

/** Events that make a workflow run on every push or pull request. */
const CI_TRIGGERS: readonly string[] = ["push", "pull_request"];

/**
 * Actions that scan, report on or tidy a repository without building or
 * testing it. A workflow made only of these (CodeQL, Scorecard and friends)
 * still runs on `push` / `pull_request`, but it is not CI.
 */
const NON_CI_ACTIONS: readonly RegExp[] = [
  /^actions\/checkout$/,
  /^actions\/(?:upload|download)-artifact$/,
  /^actions\/dependency-review-action$/,
  /^actions\/stale$/,
  /^dessant\/lock-threads$/,
  /^github\/codeql-action(?:\/[\w-]+)?$/,
  /^ossf\/scorecard-action$/,
];

/**
 * True when a workflow's `on: push:` filters on `tags` / `tags-ignore` but not
 * on `branches` / `branches-ignore`. GitHub then runs it for tag pushes only,
 * never for commits (`paths` filters do not change that), like the release workflow `ossready
 * init` writes. Reads the block form (`push:` with indented filter keys) and a
 * one-line flow map (`push: { tags: [v*] }`). Line-based, no YAML parser. Pure.
 */
export function pushRunsOnlyOnTags(text: string): boolean {
  const lines = text.split(/\r?\n/);
  const onIndex = lines.findIndex((raw) => /^(?:on|"on"|'on'|true):\s*(?:#.*)?$/.test(raw));
  if (onIndex < 0) return false;
  let eventIndent = -1;
  for (let i = onIndex + 1; i < lines.length; i++) {
    const raw = lines[i]!;
    if (/^\s*(#|$)/.test(raw)) continue;
    const indent = /^ */.exec(raw)![0].length;
    if (indent === 0) break;
    if (eventIndent < 0) eventIndent = indent;
    if (indent !== eventIndent) continue;
    const k = yamlKey(raw);
    if (!k || k.key !== "push") continue;
    const inline = stripComment(raw.slice(raw.indexOf(":") + 1));
    const filters: string[] = [];
    if (inline.startsWith("{")) {
      for (const km of inline.matchAll(/(?:^\{|,)\s*("[^"]*"|'[^']*'|[\w-]+)\s*:/g)) filters.push(unquote(km[1]!));
    } else if (!inline) {
      let filterIndent = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const child = lines[j]!;
        if (/^\s*(#|$)/.test(child)) continue;
        const childIndent = /^ */.exec(child)![0].length;
        if (childIndent <= eventIndent) break;
        if (filterIndent < 0) filterIndent = childIndent;
        if (childIndent !== filterIndent) continue;
        const ck = yamlKey(child);
        if (ck) filters.push(ck.key);
      }
    }
    return (
      filters.some((f) => f === "tags" || f === "tags-ignore") &&
      !filters.some((f) => f === "branches" || f === "branches-ignore")
    );
  }
  return false;
}

/**
 * True when a workflow counts as CI for the `ci` check: its top-level `on:`
 * lists `pull_request`, or `push` for commits rather than only tags (a `push:`
 * key elsewhere, such as the `with:` input of `docker/build-push-action`, does
 * not count), and it does more than
 * scan the repository. A workflow with no `run:` step, no local, Docker or
 * reusable-workflow `uses:`, and only actions from `NON_CI_ACTIONS` (such as
 * the CodeQL and Scorecard workflows `ossready init` writes) is not CI.
 * Line-based, no YAML parser. Pure.
 */
export function isCiWorkflow(text: string): boolean {
  const triggers = workflowTriggers(text).filter(
    (t) => CI_TRIGGERS.includes(t) && !(t === "push" && pushRunsOnlyOnTags(text)),
  );
  if (triggers.length === 0) return false;
  const lines = text.split(/\r?\n/);
  if (lines.some((raw) => /^\s*(?:-\s+)?(?:run|"run"|'run'):(?:\s|$)/.test(raw))) return true;
  const uses = lines
    .map((raw) => /^\s*(?:-\s+)?(?:uses|"uses"|'uses'):\s*["']?([^\s"'#]+)/.exec(raw)?.[1])
    .filter((u): u is string => u !== undefined);
  if (uses.length === 0) return true;
  return uses.some((u) => {
    const at = u.lastIndexOf("@");
    const action = (at > 0 ? u.slice(0, at) : u).toLowerCase();
    return !NON_CI_ACTIONS.some((re) => re.test(action));
  });
}

/** Triggers that run with the base repository's secrets and a write-capable token, even for fork pull requests. */
export const PRIVILEGED_TRIGGERS: readonly string[] = ["pull_request_target", "workflow_run", "issue_comment"];

function unquote(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "");
}

/** Drop a trailing ` # comment` (YAML comments need whitespace before `#`). */
function stripComment(value: string): string {
  return value.replace(/(^|\s)#.*$/, "").trim();
}

/**
 * The events a workflow's top-level `on:` lists, in file order: a scalar
 * (`on: push`), a flow list or map (`on: [push, pull_request]`), or a block
 * of keys / list items. Line-based, no YAML parser. Pure.
 */
export function workflowTriggers(text: string): string[] {
  const out: string[] = [];
  const add = (name: string) => {
    const n = unquote(name);
    if (/^[a-z_]+$/.test(n) && !out.includes(n)) out.push(n);
  };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:on|"on"|'on'|true):(?:\s+(.*))?$/.exec(lines[i]!);
    if (!m) continue;
    const value = stripComment(m[1] ?? "");
    if (value.startsWith("[")) {
      for (const part of value.replace(/^\[|\]$/g, "").split(",")) add(part);
    } else if (value.startsWith("{")) {
      for (const km of value.matchAll(/(?:^\{|,)\s*("[^"]*"|'[^']*'|[\w-]+)\s*:/g)) add(km[1]!);
    } else if (value) {
      add(value);
    } else {
      let childIndent = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const raw = lines[j]!;
        if (/^\s*(#|$)/.test(raw)) continue;
        const indent = /^ */.exec(raw)![0].length;
        if (indent === 0) break;
        if (childIndent < 0) childIndent = indent;
        if (indent !== childIndent) continue;
        const item = /^ *- +(.+)$/.exec(raw);
        if (item) add(stripComment(item[1]!));
        else {
          const k = yamlKey(raw);
          if (k) add(k.key);
        }
      }
    }
    break;
  }
  return out;
}

/**
 * Pull request code an outside contributor controls, as `actions/checkout`'s
 * `ref:` / `repository:` would name it (after `[x]` → `.x` normalisation).
 */
const PR_HEAD_REFS: readonly RegExp[] = [
  /\bgithub\.event\.pull_request\.head\.(?:sha|ref|label|repo\.full_name)\b/,
  /\bgithub\.event\.pull_request\.merge_commit_sha\b/,
  /\bgithub\.head_ref\b/,
  /\bgithub\.event\.workflow_run\.(?:head_sha|head_branch|head_repository\.full_name|pull_requests)\b/,
  /\brefs\/pull\//,
];

/**
 * `actions/checkout` steps whose `with:` `ref:` or `repository:` points at
 * pull request code, in a workflow triggered by `pull_request_target`,
 * `workflow_run` or `issue_comment` (GitHub Security Lab's "pwn request").
 * Workflows without those triggers return nothing. A step spans the lines
 * after its `uses:` that are indented at least as deep as the `uses` key (and
 * the lines before it back to the step's `- ` item). Line-based, no YAML
 * parser. Pure.
 */
export function findUntrustedCheckouts(text: string): Omit<WorkflowCheckoutFinding, "file">[] {
  const triggers = workflowTriggers(text).filter((t) => PRIVILEGED_TRIGGERS.includes(t));
  if (!triggers.length) return [];
  const lines = text.split(/\r?\n/);
  const out: Omit<WorkflowCheckoutFinding, "file">[] = [];
  const indentOf = (raw: string) => /^ */.exec(raw)![0].length;
  const isBlank = (raw: string) => /^\s*(#|$)/.test(raw);
  for (const use of findActionUses(text)) {
    if (use.action.toLowerCase() !== "actions/checkout") continue;
    const usesLine = lines[use.line - 1]!;
    const keyCol = usesLine.indexOf("uses");
    // The step's lines: back to its `- ` item, forward until a shallower line or the next item.
    let start = use.line - 1;
    if (!/^ *- +/.test(usesLine)) {
      for (let j = use.line - 2; j >= 0; j--) {
        const raw = lines[j]!;
        if (isBlank(raw)) continue;
        const item = /^( *- +)/.exec(raw);
        if (item && item[1]!.length === keyCol) {
          start = j;
          break;
        }
        if (indentOf(raw) < keyCol) break;
        start = j;
      }
    }
    let end = use.line - 1;
    for (let j = use.line; j < lines.length; j++) {
      const raw = lines[j]!;
      if (isBlank(raw)) continue;
      if (indentOf(raw) < keyCol) break;
      end = j;
    }
    let parent = "";
    for (let j = start; j <= end; j++) {
      const raw = lines[j]!;
      if (isBlank(raw)) continue;
      const stepKey = /^ *(?:- +)?("[^"]*"|'[^']*'|[\w-]+):/.exec(raw);
      const col = j === start && /^ *- +/.test(raw) ? /^ *- +/.exec(raw)![0].length : indentOf(raw);
      if (stepKey && col === keyCol) {
        parent = unquote(stepKey[1]!);
        continue;
      }
      if (parent !== "with" || col <= keyCol) continue;
      const input = /^ *(ref|repository|"ref"|"repository"|'ref'|'repository'):(?:\s+(.*))?$/.exec(raw);
      if (!input) continue;
      const value = stripComment(input[2] ?? "");
      const normalised = value
        .replace(/\s+/g, "")
        .replace(/\[(?:'([^']*)'|"([^"]*)")\]/g, (_x, a, b) => `.${a ?? b}`);
      if (!PR_HEAD_REFS.some((re) => re.test(normalised))) continue;
      out.push({ line: j + 1, triggers, input: unquote(input[1]!) as "ref" | "repository", value: unquote(value) });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

/** `ref: ${{ github.event.pull_request.head.sha }} on pull_request_target (.github/workflows/preview.yml:14)` */
export function formatCheckoutFinding(f: WorkflowCheckoutFinding): string {
  return `${f.input}: ${f.value} on ${f.triggers.join(" / ")} (${f.file}:${f.line})`;
}

/**
 * Scan `.github/workflows/*.yml|yaml` for known actions pinned to an outdated
 * major, workflows whose jobs inherit the default token permissions, and
 * untrusted values interpolated into scripts, and pull request code checked
 * out by privileged workflows.
 */
export async function scanWorkflowActions(root: string): Promise<WorkflowActionsStatus> {
  const names = (await listFiles(join(root, WORKFLOWS_DIR))).filter((e) => /\.ya?ml$/i.test(e)).sort();
  if (!names.length) {
    return { status: "skipped", reason: `no ${WORKFLOWS_DIR}/*.yml files` };
  }
  const files: string[] = [];
  const outdated: WorkflowActionFinding[] = [];
  const shaPinned: WorkflowActionFinding[] = [];
  const missingPermissions: WorkflowPermissionsFinding[] = [];
  const injections: WorkflowInjectionFinding[] = [];
  const untrustedCheckouts: WorkflowCheckoutFinding[] = [];
  for (const name of names) {
    const file = `${WORKFLOWS_DIR}/${name}`;
    let text: string;
    try {
      text = await readFile(join(root, WORKFLOWS_DIR, name), "utf8");
    } catch {
      continue; // unreadable file — ignore
    }
    files.push(file);
    for (const use of findActionUses(text)) {
      const status = classifyActionRef(use.action, use.ref);
      if (status.kind === "outdated") outdated.push({ file, ...use, recommended: status.recommended });
      else if (status.kind === "sha") shaPinned.push({ file, ...use, recommended: status.recommended });
    }
    const perms = workflowPermissions(text);
    const uncovered = perms.topLevel ? [] : perms.jobs.filter((j) => !j.permissions);
    if (uncovered.length) {
      missingPermissions.push({ file, jobs: uncovered.map((j) => ({ name: j.name, line: j.line })) });
    }
    for (const f of findScriptInjections(text)) injections.push({ file, ...f });
    for (const f of findUntrustedCheckouts(text)) untrustedCheckouts.push({ file, ...f });
  }
  const dependabot = await readDependabotConfig(root);
  return {
    status: "checked",
    files,
    outdated,
    shaPinned,
    missingPermissions,
    injections,
    untrustedCheckouts,
    ...(dependabot ? { dependabot } : {}),
  };
}

/** `.github/workflows/ci.yml (jobs build:4, test:9)` */
export function formatPermissionsFinding(f: WorkflowPermissionsFinding): string {
  return `${f.file} (job${f.jobs.length === 1 ? "" : "s"} ${f.jobs.map((j) => `${j.name}:${j.line}`).join(", ")})`;
}

/** `github.event.issue.title in run: (.github/workflows/triage.yml:14)` */
export function formatInjectionFinding(f: WorkflowInjectionFinding): string {
  return `${f.context} in ${f.key}: (${f.file}:${f.line})`;
}

/** `actions/checkout@v4 → v7 (.github/workflows/ci.yml:12)` */
export function formatActionFinding(f: WorkflowActionFinding): string {
  return `${f.action}@${f.ref} → ${f.recommended} (${f.file}:${f.line})`;
}

/**
 * Read the CODEOWNERS file GitHub uses (`.github/`, then the repo root, then
 * `docs/`; the first one found wins) and check that its rules can request
 * reviews: every line has a path pattern, owners are `@user`, `@org/team` or an
 * email (not a template placeholder), patterns avoid the gitignore syntax
 * CODEOWNERS lacks, at least one rule has an owner, and no second CODEOWNERS
 * file is silently ignored.
 */
export async function checkCodeownersRules(root: string): Promise<CodeownersRulesStatus> {
  const found: string[] = [];
  for (const dir of CODEOWNERS_DIRS) {
    const hit = (await listFiles(join(root, dir))).find((e) => e.toLowerCase() === "codeowners");
    if (hit) found.push(dir ? `${dir}/${hit}` : hit);
  }
  const [file, ...shadowed] = found;
  if (!file) return { status: "skipped", reason: "no CODEOWNERS file" };
  let text: string;
  try {
    text = await readFile(join(root, file), "utf8");
  } catch {
    return { status: "skipped", reason: `${file} could not be read` };
  }
  const { rules, ownedRules, problems } = analyzeCodeowners(text);
  return { status: "checked", file, rules, ownedRules, problems, shadowed };
}

/** Whether the CODEOWNERS rules check passes. */
export function codeownersRulesOk(s: Extract<CodeownersRulesStatus, { status: "checked" }>): boolean {
  return s.ownedRules > 0 && s.problems.length === 0 && s.shadowed.length === 0;
}

/** Each reason the CODEOWNERS rules check failed, without the hint. */
export function codeownersRulesFindings(s: Extract<CodeownersRulesStatus, { status: "checked" }>): string[] {
  const out = s.problems.map((p) => `${s.file} ${formatCodeownersProblem(p)}`);
  if (s.ownedRules === 0) {
    out.push(
      s.rules === 0
        ? `${s.file} has no rules (only comments or blank lines), so GitHub requests no reviews`
        : `${s.file} has no rule with a valid owner, so GitHub requests no reviews`,
    );
  }
  for (const other of s.shadowed) {
    out.push(`${other} is ignored because GitHub uses ${s.file} first; merge its rules and delete it`);
  }
  return out;
}

/**
 * Read the funding file the `funding` check found and check that GitHub can
 * show a Sponsor button from it: at least one supported platform with a usable
 * value, and no keys, values or lines GitHub cannot use.
 */
export async function checkFundingLinks(root: string, file: string | undefined): Promise<FundingLinksStatus> {
  if (!file) return { status: "skipped", reason: "no .github/FUNDING.yml" };
  let text: string;
  try {
    text = await readFile(join(root, file), "utf8");
  } catch {
    return { status: "skipped", reason: `${file} could not be read` };
  }
  const { entries, platforms, problems } = analyzeFunding(text);
  return { status: "checked", file, entries, platforms, problems };
}

/** Whether the funding-links check passes. */
export function fundingLinksOk(s: Extract<FundingLinksStatus, { status: "checked" }>): boolean {
  return s.platforms.length > 0 && s.problems.length === 0;
}

/** Each reason the funding-links check failed, without the hint. */
export function fundingLinksFindings(s: Extract<FundingLinksStatus, { status: "checked" }>): string[] {
  const out = s.problems.map((p) => `${s.file} ${formatFundingProblem(p)}`);
  if (!s.platforms.length) {
    out.push(`${s.file} lists no funding platform with a value, so GitHub shows no Sponsor button`);
  }
  return out;
}


/** Read the root .gitignore and see whether it ignores node_modules and .env. */
export async function checkGitignoreRules(root: string, file: string | undefined): Promise<GitignoreRulesStatus> {
  if (!file) return { status: "skipped", reason: "no .gitignore" };
  let text: string;
  try {
    text = await readFile(join(root, file), "utf8");
  } catch {
    return { status: "skipped", reason: `${file} could not be read` };
  }
  return { status: "checked", file, gaps: gitignoreGaps(text) };
}

/** Each reason the gitignore-rules check failed, without the hint. */
export function gitignoreRulesFindings(s: Extract<GitignoreRulesStatus, { status: "checked" }>): string[] {
  return s.gaps.map((g) => `${s.file} does not ignore ${g.label}, so ${g.why}`);
}

/** Read the Markdown README the `readme` check found and check its relative links. */
export async function checkReadmeLinks(root: string, file: string | undefined): Promise<ReadmeLinksStatus> {
  if (!file) return { status: "skipped", reason: "no README" };
  if (!/\.(md|markdown)$/i.test(file)) return { status: "skipped", reason: `${file} is not Markdown` };
  let text: string;
  try {
    text = await readFile(join(root, file), "utf8");
  } catch {
    return { status: "skipped", reason: `${file} could not be read` };
  }
  const { links, problems } = await checkMarkdownLinks(root, file, text);
  return { status: "checked", file, links, problems };
}

/** Each broken link the readme-links check found, without the hint. */
export function readmeLinksFindings(s: Extract<ReadmeLinksStatus, { status: "checked" }>): string[] {
  return s.problems.map((p) => `${s.file} ${formatLinkProblem(p)}`);
}

/**
 * Read the Code of Conduct and security policy the file checks found and list
 * every placeholder contact in them (reserved example domains, Contributor
 * Covenant `[INSERT ...]` fill-ins, `github.com/OWNER/` links).
 */
export async function checkReportContacts(root: string, files: string[]): Promise<ReportContactsStatus> {
  if (!files.length) return { status: "skipped", reason: "no Code of Conduct or security policy" };
  const read: string[] = [];
  const problems: { file: string; problems: ContactProblem[] }[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await readFile(join(root, file), "utf8");
    } catch {
      continue;
    }
    read.push(file);
    const found = findContactPlaceholders(text);
    if (found.length) problems.push({ file, problems: found });
  }
  if (!read.length) return { status: "skipped", reason: `${files.join(" and ")} could not be read` };
  return { status: "checked", files: read, problems };
}

/** Each placeholder the reporting-contacts check found, without the hint. */
export function reportContactsFindings(s: Extract<ReportContactsStatus, { status: "checked" }>): string[] {
  return s.problems.flatMap((f) => f.problems.map((p) => `${f.file} ${formatContactProblem(p)}`));
}

/**
 * Compare README.md's badge block with what `ossready badges` would generate.
 * The owner comes from `githubOwner`, else package.json GitHub links, else the
 * repo's own origin remote: the same sources `doctor --fix` uses.
 */
export async function checkReadmeBadges(root: string, githubOwner?: string): Promise<ReadmeBadgesStatus> {
  const file = await findRootReadme(root);
  let text: string;
  try {
    if (!file) throw new Error("no README");
    text = await readFile(join(root, file), "utf8");
  } catch {
    return { status: "skipped", reason: "no README.md" };
  }
  const detected = await detectBadges(root, { githubOwner, noGitConfig: true, noParent: true });
  return {
    status: "checked",
    file,
    state: badgeBlockState(text, detected.markdown),
    ...(detected.owner ? { owner: detected.owner } : {}),
    badges: detected.badges.map((b) => b.id),
    needsOwner: detected.needsOwner,
  };
}

/** Actionable reason the readme-badges check failed. */
export function readmeBadgesDetail(status: Extract<ReadmeBadgesStatus, { status: "checked" }>): string {
  const file = status.file;
  if (status.state === "malformed") {
    return `${file} has only one of ${BADGES_START} / ${BADGES_END} — fix the markers by hand, then run \`ossready badges --write\`.`;
  }
  const what =
    status.state === "missing"
      ? `${file} has no ${BADGES_START} … ${BADGES_END} badge block`
      : `${file}'s badge block doesn't match what \`ossready badges\` generates`;
  const how = status.owner
    ? "run `ossready badges --write` or `ossready doctor --fix`"
    : `run \`${BADGES_WRITE_COMMAND}\``;
  return `${what} — ${how}.`;
}

const NO_MANAGED_FILES = "no files carry the ossready marker line";

/**
 * Compare the template-owned files with the current templates, using
 * `ossready sync`'s own comparison (a dry run, same inference, same owner
 * rules). Only files that start with the ossready marker count: missing and
 * unmarked files are reported but never fail the check, and when no file
 * carries the marker the check is skipped.
 */
export async function checkManagedFiles(root: string, githubOwner?: string): Promise<ManagedFilesStatus> {
  let sync: SyncReport;
  try {
    sync = await runSync(root, { githubOwner });
  } catch (err) {
    return {
      status: "skipped",
      reason: `could not render the templates: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const files: ManagedFileState[] = [];
  for (const f of sync.files) {
    // Without --force, sync reports `up-to-date` / `outdated` only for marked files.
    let managed = f.status === "up-to-date" || f.status === "outdated";
    if (f.status === "skipped") {
      try {
        managed = isManaged(await readFile(join(root, f.path), "utf8"));
      } catch {
        managed = false;
      }
    }
    files.push({
      path: f.path,
      status: f.status,
      managed,
      ...(f.reason ? { reason: f.reason } : {}),
      ...(f.status === "outdated" ? { added: f.added ?? 0, removed: f.removed ?? 0 } : {}),
    });
  }
  if (!files.some((f) => f.managed)) return { status: "skipped", reason: NO_MANAGED_FILES };
  return {
    status: "checked",
    files,
    stale: files.filter((f) => f.status === "outdated").map((f) => f.path),
  };
}

/** Actionable reason the managed-files check failed. */
export function managedFilesDetail(stale: readonly string[]): string {
  const n = stale.length;
  return `${n} ossready-managed file${n === 1 ? "" : "s"} differ${n === 1 ? "s" : ""} from the current templates (${stale.join(", ")}) — preview with \`ossready sync\`, apply with \`ossready sync --write\` or \`ossready doctor --fix\`.`;
}

function normalizeOwner(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  const owner = String(raw).trim();
  if (!GITHUB_OWNER_RE.test(owner)) {
    throw new Error(
      `Invalid --github-owner "${String(raw)}". Use a GitHub username or org (letters, digits, hyphen; 1–39 characters).`,
    );
  }
  return owner;
}

/** Audit `directory` for OSS-readiness files. Pure (no console output). */
/**
 * Flatten `--check` / `--skip` values from cac (a string, an array, or
 * comma-separated tokens) into a de-duplicated list that keeps first-seen order.
 */
export function normalizeCheckIdList(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((s) => String(s).split(","));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** One unknown `--check` / `--skip` id, with a did-you-mean suggestion when close. */
export function unknownCheckIdMessage(id: string): string {
  const suggestion = closest(id, CHECK_IDS);
  const hint = suggestion ? ` Did you mean \`${suggestion}\`?` : "";
  return `Unknown doctor check \`${id}\`.${hint} Run \`ossready doctor --list\` to see every id.`;
}

/**
 * Resolve `--check` / `--skip` into the ordered set of ids that should run.
 * Throws for unknown ids, an empty `--check`, or when the filters leave nothing.
 */
export function resolveCheckSelection(options: {
  check?: string | string[];
  skip?: string | string[];
}): { check: string[]; skip: string[]; selected: string[]; active: boolean } {
  const check = normalizeCheckIdList(options.check);
  const skip = normalizeCheckIdList(options.skip);
  const unknown = [...check, ...skip].filter((id) => !isCheckId(id));
  if (unknown.length) {
    throw new Error(unknown.map(unknownCheckIdMessage).join("\n"));
  }
  if (options.check !== undefined && check.length === 0) {
    throw new Error(
      "`--check` needs at least one check id (repeat the flag or pass a comma-separated list). Run `ossready doctor --list` to see every id.",
    );
  }
  const active = check.length > 0 || skip.length > 0;
  const base = check.length > 0 ? check : [...CHECK_IDS];
  const skipSet = new Set(skip);
  const selected = base.filter((id) => !skipSet.has(id));
  if (selected.length === 0) {
    throw new Error(
      "No doctor checks left to run after applying `--check` / `--skip`. Run `ossready doctor --list` to see every id.",
    );
  }
  // Keep report order (CHECK_IDS), even when --check was given out of order.
  const order = new Map(CHECK_IDS.map((id, i) => [id, i]));
  selected.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return { check, skip, selected, active };
}

const FILTERED_OUT: { status: "skipped"; reason: string } = {
  status: "skipped",
  reason: "filtered out by --check/--skip or config",
};

export async function runDoctor(directory: string, options: RunDoctorOptions = {}): Promise<DoctorReport> {

  const root = resolve(process.cwd(), directory);
  let isDir = false;
  try {
    isDir = (await stat(root)).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new Error(`Directory "${root}" does not exist or is not a directory.`);
  }
  const githubOwner = normalizeOwner(options.githubOwner);

  const results: DoctorResult[] = [];
  for (const { match, ...check } of CHECKS) {
    const foundAt = await match(root);
    results.push({ ...check, ok: Boolean(foundAt), ...(foundAt ? { foundAt } : {}) });
  }

  const pkgState = await readPackageJson(root);
  const skipReason = packageJsonSkipReason(pkgState);
  let packageJson: PackageJsonStatus;
  if (skipReason !== undefined || pkgState.kind !== "ok") {
    packageJson = { status: "skipped", reason: skipReason ?? "package.json could not be read" };
  } else {
    packageJson = { status: "checked" };
    const outcomes = await evaluatePackageJson(root, pkgState.pkg);
    for (const def of PACKAGE_JSON_CHECKS) {
      const o = outcomes[def.id] ?? { ok: false, detail: def.hint };
      results.push({
        ...def,
        level: checkInfo(def.id).level,
        scaffoldPath: "package.json",
        group: "package-json",
        ok: o.ok,
        ...(o.ok ? { foundAt: o.foundAt ?? "package.json" } : { detail: o.detail ?? def.hint }),
      });
    }
  }

  let workflowActions = await scanWorkflowActions(root);
  if (workflowActions.status === "checked") {
    const ok = workflowActions.outdated.length === 0;
    results.push({
      ...WORKFLOW_ACTIONS_CHECK,
      ok,
      ...(ok
        ? { foundAt: WORKFLOWS_DIR }
        : {
            detail: `${workflowActions.outdated.map(formatActionFinding).join("; ")}. ${WORKFLOW_ACTIONS_CHECK.hint}`,
          }),
    });
    const missing = workflowActions.missingPermissions;
    results.push({
      ...WORKFLOW_PERMISSIONS_CHECK,
      ok: missing.length === 0,
      ...(missing.length === 0
        ? { foundAt: WORKFLOWS_DIR }
        : {
            detail: `No top-level \`permissions:\` and jobs without their own: ${missing.map(formatPermissionsFinding).join("; ")}. ${WORKFLOW_PERMISSIONS_CHECK.hint}`,
          }),
    });
    const injections = workflowActions.injections;
    results.push({
      ...WORKFLOW_INJECTION_CHECK,
      ok: injections.length === 0,
      ...(injections.length === 0
        ? { foundAt: WORKFLOWS_DIR }
        : {
            detail: `Untrusted values interpolated into scripts: ${injections.map(formatInjectionFinding).join("; ")}. ${WORKFLOW_INJECTION_CHECK.hint}`,
          }),
    });
    const checkouts = workflowActions.untrustedCheckouts;
    results.push({
      ...WORKFLOW_UNTRUSTED_CHECKOUT_CHECK,
      ok: checkouts.length === 0,
      ...(checkouts.length === 0
        ? { foundAt: WORKFLOWS_DIR }
        : {
            detail: `Pull request code checked out in privileged workflows: ${checkouts.map(formatCheckoutFinding).join("; ")}. ${WORKFLOW_UNTRUSTED_CHECKOUT_CHECK.hint}`,
          }),
    });
    const dependabot = workflowActions.dependabot;
    if (dependabot) {
      results.push({
        ...DEPENDABOT_ACTIONS_CHECK,
        ok: dependabot.coversActions,
        ...(dependabot.coversActions
          ? { foundAt: dependabot.file }
          : { detail: `${formatDependabotFinding(dependabot)}. ${DEPENDABOT_ACTIONS_CHECK.hint}` }),
      });
    }
  }

  let codeownersRules = await checkCodeownersRules(root);
  if (codeownersRules.status === "checked") {
    const ok = codeownersRulesOk(codeownersRules);
    results.push({
      ...CODEOWNERS_RULES_CHECK,
      ok,
      ...(ok
        ? { foundAt: codeownersRules.file }
        : {
            detail: `${codeownersRulesFindings(codeownersRules).join("; ")}. ${CODEOWNERS_RULES_CHECK.hint}`,
          }),
    });
  }

  let fundingLinks = await checkFundingLinks(root, results.find((r) => r.id === "funding")?.foundAt);
  if (fundingLinks.status === "checked") {
    const ok = fundingLinksOk(fundingLinks);
    results.push({
      ...FUNDING_LINKS_CHECK,
      ok,
      ...(ok
        ? { foundAt: fundingLinks.file }
        : { detail: `${fundingLinksFindings(fundingLinks).join("; ")}. ${FUNDING_LINKS_CHECK.hint}` }),
    });
  }

  let issueTemplateRules = await checkIssueTemplateRules(root);
  if (issueTemplateRules.status === "checked") {
    const ok = issueTemplateRules.problems.length === 0;
    const files = issueTemplateRules.templates.length + (issueTemplateRules.config ? 1 : 0);
    results.push({
      ...ISSUE_TEMPLATE_RULES_CHECK,
      ok,
      ...(ok
        ? { foundAt: `${issueTemplateRules.dir} (${files} file${files === 1 ? "" : "s"})` }
        : {
            detail: `${issueTemplateRules.problems.map(formatIssueTemplateProblem).join("; ")}. ${ISSUE_TEMPLATE_RULES_CHECK.hint}`,
          }),
    });
  }

  let dependabotRules = await checkDependabotRules(root);
  if (dependabotRules.status === "checked") {
    const ok = dependabotRules.problems.length === 0;
    results.push({
      ...DEPENDABOT_RULES_CHECK,
      ok,
      ...(ok
        ? { foundAt: dependabotRules.file }
        : {
            detail: `${dependabotRules.problems.map(formatDependabotProblem).join("; ")}. ${DEPENDABOT_RULES_CHECK.hint}`,
          }),
    });
  }

  const contactFiles = ["code-of-conduct", "security"]
    .map((id) => results.find((r) => r.id === id)?.foundAt)
    .filter((f): f is string => Boolean(f));
  let reportContacts = await checkReportContacts(root, contactFiles);
  if (reportContacts.status === "checked") {
    const ok = reportContacts.problems.length === 0;
    results.push({
      ...REPORT_CONTACTS_CHECK,
      ok,
      ...(ok
        ? { foundAt: reportContacts.files.join(", ") }
        : { detail: `${reportContactsFindings(reportContacts).join("; ")}. ${REPORT_CONTACTS_CHECK.hint}` }),
    });
  }

  let gitignoreRules = await checkGitignoreRules(root, results.find((r) => r.id === "gitignore")?.foundAt);
  if (gitignoreRules.status === "checked") {
    const ok = gitignoreRules.gaps.length === 0;
    results.push({
      ...GITIGNORE_RULES_CHECK,
      ok,
      ...(ok
        ? { foundAt: gitignoreRules.file }
        : { detail: `${gitignoreRulesFindings(gitignoreRules).join("; ")}. ${GITIGNORE_RULES_CHECK.hint}` }),
    });
  }

  let trackedFiles = await checkTrackedFiles(root);
  if (trackedFiles.status === "checked") {
    const ok = trackedFiles.problems.length === 0;
    const shown = trackedFiles.problems.slice(0, 10).map(formatTrackedFileProblem);
    const more = trackedFiles.problems.length - shown.length;
    const count = String(trackedFiles.files) + (trackedFiles.files === 1 ? " tracked file" : " tracked files");
    results.push({
      ...TRACKED_FILES_CHECK,
      ok,
      ...(ok
        ? { foundAt: count }
        : { detail: shown.join("; ") + (more > 0 ? "; and " + String(more) + " more" : "") + ". " + TRACKED_FILES_CHECK.hint }),
    });
  }

  let readmeLinks = await checkReadmeLinks(root, results.find((r) => r.id === "readme")?.foundAt);
  if (readmeLinks.status === "checked") {
    const ok = readmeLinks.problems.length === 0;
    results.push({
      ...README_LINKS_CHECK,
      ok,
      ...(ok
        ? { foundAt: readmeLinks.file }
        : { detail: `${readmeLinksFindings(readmeLinks).join("; ")}. ${README_LINKS_CHECK.hint}` }),
    });
  }

  let readmeBadges = await checkReadmeBadges(root, githubOwner);
  if (readmeBadges.status === "checked") {
    const ok = readmeBadges.state === "current";
    results.push({
      ...README_BADGES_CHECK,
      ok,
      ...(ok ? { foundAt: readmeBadges.file } : { detail: readmeBadgesDetail(readmeBadges) }),
    });
  }

  let managedFiles = await checkManagedFiles(root, githubOwner);
  if (managedFiles.status === "checked") {
    const ok = managedFiles.stale.length === 0;
    const count = managedFiles.files.filter((f) => f.managed).length;
    results.push({
      ...MANAGED_FILES_CHECK,
      ok,
      ...(ok
        ? { foundAt: `${count} managed file${count === 1 ? "" : "s"}` }
        : { detail: managedFilesDetail(managedFiles.stale) }),
    });
  }

  const loaded = await loadOssreadyConfig(root, {
    config: options.config,
    noConfig: options.noConfig,
  });
  const merged = mergeDoctorFilters(
    { check: options.check, skip: options.skip },
    loaded,
  );
  const selection = resolveCheckSelection({ check: merged.check, skip: merged.skip });
  const strict = resolveDoctorStrict(options.strict, loaded);
  const selected = new Set(selection.selected);
  const filtered = results.filter((r) => selected.has(r.id));

  // Conditional groups whose checks were filtered out should not look "checked"
  // with an empty section in the report.
  if (packageJson.status === "checked" && !filtered.some((r) => r.group === "package-json")) {
    packageJson = FILTERED_OUT;
  }
  if (workflowActions.status === "checked" && !filtered.some((r) => r.group === "workflow-actions")) {
    workflowActions = FILTERED_OUT;
  }
  if (codeownersRules.status === "checked" && !filtered.some((r) => r.group === "codeowners-rules")) {
    codeownersRules = FILTERED_OUT;
  }
  if (fundingLinks.status === "checked" && !filtered.some((r) => r.group === "funding-links")) {
    fundingLinks = FILTERED_OUT;
  }
  if (issueTemplateRules.status === "checked" && !filtered.some((r) => r.group === "issue-template-rules")) {
    issueTemplateRules = FILTERED_OUT;
  }
  if (dependabotRules.status === "checked" && !filtered.some((r) => r.group === "dependabot-rules")) {
    dependabotRules = FILTERED_OUT;
  }
  if (reportContacts.status === "checked" && !filtered.some((r) => r.group === "report-contacts")) {
    reportContacts = FILTERED_OUT;
  }
  if (gitignoreRules.status === "checked" && !filtered.some((r) => r.group === "gitignore-rules")) {
    gitignoreRules = FILTERED_OUT;
  }
  if (trackedFiles.status === "checked" && !filtered.some((r) => r.id === "tracked-files")) {
    trackedFiles = FILTERED_OUT;
  }
  if (readmeLinks.status === "checked" && !filtered.some((r) => r.group === "readme-links")) {
    readmeLinks = FILTERED_OUT;
  }
  if (readmeBadges.status === "checked" && !filtered.some((r) => r.group === "readme-badges")) {
    readmeBadges = FILTERED_OUT;
  }
  if (managedFiles.status === "checked" && !filtered.some((r) => r.group === "managed-files")) {
    managedFiles = FILTERED_OUT;
  }

  const passed = filtered.filter((r) => r.ok).length;
  return {
    directory: root,
    results: filtered,
    passed,
    total: filtered.length,
    missingRequired: filtered.filter((r) => !r.ok && r.level === "required").length,
    missingRecommended: filtered.filter((r) => !r.ok && r.level === "recommended").length,
    packageJson,
    workflowActions,
    codeownersRules,
    fundingLinks,
    issueTemplateRules,
    dependabotRules,
    reportContacts,
    gitignoreRules,
    trackedFiles,
    readmeLinks,
    readmeBadges,
    managedFiles,
    strict: strict.strict,
    ...(strict.source ? { strictSource: strict.source } : {}),
    ...(selection.active
      ? {
          filter: {
            check: selection.check,
            skip: selection.skip,
            selected: selection.selected,
            ...(merged.configPath ? { config: merged.configPath } : {}),
          },
        }
      : {}),
  };
}

/** Render a human-readable report. */
export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`\nossready doctor → ${report.directory}\n`);

  for (const level of ["required", "recommended"] as const) {
    const group = report.results.filter((r) => r.level === level && !r.group);
    // With --check/--skip the file-check groups can be empty; omit the heading then.
    if (group.length === 0) continue;
    lines.push(`  ${level === "required" ? "Required" : "Recommended"}:`);
    for (const r of group) {
      if (r.ok) {
        lines.push(`    ✔ ${r.label} (${r.foundAt})`);
      } else {
        const mark = level === "required" ? "✖" : "⚠";
        lines.push(`    ${mark} ${r.label} — missing ${r.scaffoldPath}. ${r.hint}`);
      }
    }
    lines.push("");
  }

  const pj = report.packageJson;
  if (pj?.status === "checked") {
    lines.push("  npm publish readiness (package.json, recommended):");
    for (const r of report.results.filter((x) => x.group === "package-json")) {
      lines.push(r.ok ? `    ✔ ${r.label} (${r.foundAt})` : `    ⚠ ${r.label} — ${r.detail ?? r.hint}`);
    }
    lines.push("");
  } else if (pj?.status === "skipped") {
    lines.push(`  npm publish readiness (package.json): skipped — ${pj.reason}`);
    lines.push("");
  }

  const wa = report.workflowActions;
  if (wa?.status === "checked") {
    lines.push("  GitHub Actions workflows (recommended):");
    const ran = new Set(report.results.filter((x) => x.group === "workflow-actions").map((x) => x.id));
    if (ran.has(WORKFLOW_ACTIONS_CHECK.id)) {
      if (wa.outdated.length === 0) {
        lines.push(
          `    ✔ ${WORKFLOW_ACTIONS_CHECK.label} (${wa.files.length} workflow file${wa.files.length === 1 ? "" : "s"})`,
        );
      } else {
        lines.push(`    ⚠ ${WORKFLOW_ACTIONS_CHECK.label} — ${wa.outdated.length} outdated:`);
        for (const f of wa.outdated) lines.push(`      ${formatActionFinding(f)}`);
        lines.push(`      ${WORKFLOW_ACTIONS_CHECK.hint}`);
      }
      if (wa.shaPinned.length) {
        lines.push(
          `    ℹ ${wa.shaPinned.length} SHA-pinned action${wa.shaPinned.length === 1 ? "" : "s"} not version-checked (fine; keep them updated with Dependabot)`,
        );
      }
    }
    if (ran.has(WORKFLOW_PERMISSIONS_CHECK.id)) {
      const n = wa.missingPermissions.length;
      if (n === 0) {
        lines.push(
          `    ✔ ${WORKFLOW_PERMISSIONS_CHECK.label} (${wa.files.length} workflow file${wa.files.length === 1 ? "" : "s"})`,
        );
      } else {
        lines.push(`    ⚠ ${WORKFLOW_PERMISSIONS_CHECK.label} — ${n} workflow${n === 1 ? "" : "s"} without permissions:`);
        for (const f of wa.missingPermissions) lines.push(`      ${formatPermissionsFinding(f)}`);
        lines.push(`      ${WORKFLOW_PERMISSIONS_CHECK.hint}`);
      }
    }
    if (ran.has(WORKFLOW_INJECTION_CHECK.id)) {
      const n = wa.injections.length;
      if (n === 0) {
        lines.push(
          `    ✔ ${WORKFLOW_INJECTION_CHECK.label} (${wa.files.length} workflow file${wa.files.length === 1 ? "" : "s"})`,
        );
      } else {
        lines.push(`    ⚠ ${WORKFLOW_INJECTION_CHECK.label} — ${n} untrusted value${n === 1 ? "" : "s"} in scripts:`);
        for (const f of wa.injections) lines.push(`      ${formatInjectionFinding(f)}`);
        lines.push(`      ${WORKFLOW_INJECTION_CHECK.hint}`);
      }
    }
    if (ran.has(WORKFLOW_UNTRUSTED_CHECKOUT_CHECK.id)) {
      const n = wa.untrustedCheckouts.length;
      if (n === 0) {
        lines.push(
          `    ✔ ${WORKFLOW_UNTRUSTED_CHECKOUT_CHECK.label} (${wa.files.length} workflow file${wa.files.length === 1 ? "" : "s"})`,
        );
      } else {
        lines.push(
          `    ⚠ ${WORKFLOW_UNTRUSTED_CHECKOUT_CHECK.label} — ${n} checkout${n === 1 ? "" : "s"} of pull request code:`,
        );
        for (const f of wa.untrustedCheckouts) lines.push(`      ${formatCheckoutFinding(f)}`);
        lines.push(`      ${WORKFLOW_UNTRUSTED_CHECKOUT_CHECK.hint}`);
      }
    }
    if (ran.has(DEPENDABOT_ACTIONS_CHECK.id) && wa.dependabot) {
      if (wa.dependabot.coversActions) {
        lines.push(`    ✔ ${DEPENDABOT_ACTIONS_CHECK.label} (${wa.dependabot.file})`);
      } else {
        lines.push(`    ⚠ ${DEPENDABOT_ACTIONS_CHECK.label} — ${formatDependabotFinding(wa.dependabot)}`);
        lines.push(`      ${DEPENDABOT_ACTIONS_CHECK.hint}`);
      }
    }
    lines.push("");
  } else if (wa?.status === "skipped") {
    lines.push(`  GitHub Actions workflows: skipped — ${wa.reason}`);
    lines.push("");
  }

  const co = report.codeownersRules;
  if (co?.status === "checked") {
    lines.push(`  CODEOWNERS (${co.file}, recommended):`);
    if (codeownersRulesOk(co)) {
      lines.push(
        `    ✔ ${CODEOWNERS_RULES_CHECK.label} (${co.ownedRules} rule${co.ownedRules === 1 ? "" : "s"} with owners)`,
      );
    } else {
      const findings = codeownersRulesFindings(co);
      lines.push(`    ⚠ ${CODEOWNERS_RULES_CHECK.label} — ${findings.length} problem${findings.length === 1 ? "" : "s"}:`);
      for (const f of findings) lines.push(`      ${f}`);
      lines.push(`      ${CODEOWNERS_RULES_CHECK.hint}`);
    }
    lines.push("");
  } else if (co?.status === "skipped") {
    lines.push(`  CODEOWNERS rules: skipped — ${co.reason}`);
    lines.push("");
  }

  const fl = report.fundingLinks;
  if (fl?.status === "checked") {
    lines.push(`  Funding links (${fl.file}, recommended):`);
    if (fundingLinksOk(fl)) {
      lines.push(`    ✔ ${FUNDING_LINKS_CHECK.label} (${fl.platforms.join(", ")})`);
    } else {
      const findings = fundingLinksFindings(fl);
      lines.push(`    ⚠ ${FUNDING_LINKS_CHECK.label} — ${findings.length} problem${findings.length === 1 ? "" : "s"}:`);
      for (const f of findings) lines.push(`      ${f}`);
      lines.push(`      ${FUNDING_LINKS_CHECK.hint}`);
    }
    lines.push("");
  } else if (fl?.status === "skipped") {
    lines.push(`  Funding links: skipped — ${fl.reason}`);
    lines.push("");
  }

  const it = report.issueTemplateRules;
  if (it?.status === "checked") {
    lines.push(`  Issue templates (${it.dir}, recommended):`);
    if (!it.problems.length) {
      const files = it.templates.length + (it.config ? 1 : 0);
      lines.push(`    ✔ ${ISSUE_TEMPLATE_RULES_CHECK.label} (${files} file${files === 1 ? "" : "s"})`);
    } else {
      const n = it.problems.length;
      lines.push(`    ⚠ ${ISSUE_TEMPLATE_RULES_CHECK.label} — ${n} problem${n === 1 ? "" : "s"}:`);
      for (const p of it.problems) lines.push(`      ${formatIssueTemplateProblem(p)}`);
      lines.push(`      ${ISSUE_TEMPLATE_RULES_CHECK.hint}`);
    }
    lines.push("");
  } else if (it?.status === "skipped") {
    lines.push(`  Issue templates: skipped — ${it.reason}`);
    lines.push("");
  }

  const db = report.dependabotRules;
  if (db?.status === "checked") {
    lines.push(`  Dependabot config (${db.file}, recommended):`);
    if (!db.problems.length) {
      lines.push(`    ✔ ${DEPENDABOT_RULES_CHECK.label} (${db.updates} update entr${db.updates === 1 ? "y" : "ies"})`);
    } else {
      const n = db.problems.length;
      lines.push(`    ⚠ ${DEPENDABOT_RULES_CHECK.label} — ${n} problem${n === 1 ? "" : "s"}:`);
      for (const p of db.problems) lines.push(`      ${formatDependabotProblem(p)}`);
      lines.push(`      ${DEPENDABOT_RULES_CHECK.hint}`);
    }
    lines.push("");
  } else if (db?.status === "skipped") {
    lines.push(`  Dependabot config: skipped — ${db.reason}`);
    lines.push("");
  }

  const rc = report.reportContacts;
  if (rc?.status === "checked") {
    lines.push(`  Reporting contacts (${rc.files.join(", ")}, recommended):`);
    const findings = reportContactsFindings(rc);
    if (!findings.length) {
      lines.push(`    ✔ ${REPORT_CONTACTS_CHECK.label} (no placeholders)`);
    } else {
      lines.push(`    ⚠ ${REPORT_CONTACTS_CHECK.label} — ${findings.length} placeholder${findings.length === 1 ? "" : "s"}:`);
      for (const f of findings) lines.push(`      ${f}`);
      lines.push(`      ${REPORT_CONTACTS_CHECK.hint}`);
    }
    lines.push("");
  } else if (rc?.status === "skipped") {
    lines.push(`  Reporting contacts: skipped — ${rc.reason}`);
    lines.push("");
  }

  const gi = report.gitignoreRules;
  if (gi?.status === "checked") {
    lines.push(`  .gitignore rules (${gi.file}, recommended):`);
    if (!gi.gaps.length) {
      lines.push(`    ✔ ${GITIGNORE_RULES_CHECK.label} (node_modules, .env)`);
    } else {
      const findings = gitignoreRulesFindings(gi);
      lines.push(`    ⚠ ${GITIGNORE_RULES_CHECK.label} — ${findings.length} problem${findings.length === 1 ? "" : "s"}:`);
      for (const f of findings) lines.push(`      ${f}`);
      lines.push(`      ${GITIGNORE_RULES_CHECK.hint}`);
    }
    lines.push("");
  } else if (gi?.status === "skipped") {
    lines.push(`  .gitignore rules: skipped — ${gi.reason}`);
    lines.push("");
  }

  const tf = report.trackedFiles;
  if (tf?.status === "checked") {
    lines.push("  Tracked files (git index, recommended):");
    if (!tf.problems.length) {
      const count = String(tf.files) + (tf.files === 1 ? " tracked file" : " tracked files");
      lines.push("    ✔ " + TRACKED_FILES_CHECK.label + " (" + count + ")");
    } else {
      const n = tf.problems.length;
      lines.push("    ⚠ " + TRACKED_FILES_CHECK.label + " — " + String(n) + (n === 1 ? " problem:" : " problems:"));
      for (const p of tf.problems.slice(0, 10)) lines.push("      " + formatTrackedFileProblem(p));
      if (n > 10) lines.push("      and " + String(n - 10) + " more");
      lines.push("      " + TRACKED_FILES_CHECK.hint);
    }
    lines.push("");
  } else if (tf?.status === "skipped") {
    lines.push("  Tracked files: skipped — " + tf.reason);
    lines.push("");
  }

  const rl = report.readmeLinks;
  if (rl?.status === "checked") {
    lines.push(`  README links (${rl.file}, recommended):`);
    if (!rl.problems.length) {
      lines.push(`    ✔ ${README_LINKS_CHECK.label} (${rl.links} relative link${rl.links === 1 ? "" : "s"})`);
    } else {
      const findings = readmeLinksFindings(rl);
      lines.push(`    ⚠ ${README_LINKS_CHECK.label} — ${findings.length} broken link${findings.length === 1 ? "" : "s"}:`);
      for (const f of findings) lines.push(`      ${f}`);
      lines.push(`      ${README_LINKS_CHECK.hint}`);
    }
    lines.push("");
  } else if (rl?.status === "skipped") {
    lines.push(`  README links: skipped — ${rl.reason}`);
    lines.push("");
  }

  const rb = report.readmeBadges;
  if (rb?.status === "checked") {
    const r = report.results.find((x) => x.group === "readme-badges");
    lines.push(`  README badges (${rb.file}, recommended):`);
    if (r?.ok) {
      lines.push(
        `    ✔ ${README_BADGES_CHECK.label} (${rb.badges.length} badge${rb.badges.length === 1 ? "" : "s"}, current)`,
      );
    } else {
      lines.push(`    ⚠ ${README_BADGES_CHECK.label} — ${r?.detail ?? README_BADGES_CHECK.hint}`);
    }
    lines.push("");
  } else if (rb?.status === "skipped") {
    lines.push(`  README badges: skipped — ${rb.reason}`);
    lines.push("");
  }

  const mf = report.managedFiles;
  if (mf?.status === "checked") {
    const r = report.results.find((x) => x.group === "managed-files");
    const count = mf.files.filter((f) => f.managed).length;
    lines.push("  ossready-managed files (recommended):");
    if (r?.ok) {
      lines.push(
        `    ✔ ${MANAGED_FILES_CHECK.label} (${count} file${count === 1 ? "" : "s"} with the ossready marker)`,
      );
    } else {
      lines.push(`    ⚠ ${MANAGED_FILES_CHECK.label} — ${mf.stale.length} stale:`);
      for (const f of mf.files.filter((x) => x.status === "outdated")) {
        lines.push(`      ${f.path} (+${f.added ?? 0} -${f.removed ?? 0})`);
      }
      lines.push(`      ${MANAGED_FILES_CHECK.hint}`);
    }
    lines.push("");
  } else if (mf?.status === "skipped") {
    lines.push(`  ossready-managed files: skipped — ${mf.reason}`);
    lines.push("");
  }

  if (report.filter) {
    const bits: string[] = [];
    if (report.filter.check.length) bits.push(`--check ${report.filter.check.join(",")}`);
    if (report.filter.skip.length) bits.push(`--skip ${report.filter.skip.join(",")}`);
    const via = report.filter.config ? ` via ${report.filter.config}` : "";
    lines.push(
      `  Filter: ${bits.join(" ")}${via} (${report.filter.selected.length} of ${CHECK_IDS.length} checks)`,
    );
  }
  if (report.strict) {
    const via = report.strictSource && report.strictSource !== "--strict" ? ` via ${report.strictSource}` : "";
    lines.push(`  Strict: on${via} (missing recommended checks fail the run)`);
  }
  lines.push(`  Score: ${report.passed}/${report.total} checks passed`);
  if (report.missingRequired === 0 && report.missingRecommended === 0) {
    lines.push("\n✔ Looks open-source ready!\n");
  } else {
    lines.push(
      `  Missing: ${report.missingRequired} required, ${report.missingRecommended} recommended`,
    );
    lines.push(
      "\nTip: `ossready doctor --fix` writes the missing files from ossready's templates (add --dry-run to preview).\n",
    );
  }
  return lines.join("\n");
}

/** Text made safe for one GitHub-flavored Markdown table cell: newlines become spaces; `\\` then `|` are escaped. */
export function markdownCell(text: string): string {
  return text
    .replace(/\s*\r?\n\s*/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .trim();
}

/** The conditional check groups, as the Markdown report names them when they are skipped. */
const MARKDOWN_GROUPS: readonly [
  label: string,
  key:
    | "packageJson"
    | "workflowActions"
    | "codeownersRules"
    | "fundingLinks"
    | "issueTemplateRules"
    | "dependabotRules"
    | "reportContacts"
    | "gitignoreRules"
    | "trackedFiles"
    | "readmeLinks"
    | "readmeBadges"
    | "managedFiles",
][] = [
  ["npm publish readiness (`package.json`)", "packageJson"],
  [
    "GitHub Actions workflows (`workflow-actions`, `workflow-permissions`, `workflow-injection`, `workflow-untrusted-checkout`, `dependabot-actions`)",
    "workflowActions",
  ],
  ["CODEOWNERS rules (`codeowners-rules`)", "codeownersRules"],
  ["Funding links (`funding-links`)", "fundingLinks"],
  ["Issue templates (`issue-template-rules`)", "issueTemplateRules"],
  ["Dependabot config (`dependabot-rules`)", "dependabotRules"],
  ["Reporting contacts (`report-contacts`)", "reportContacts"],
  [".gitignore rules (`gitignore-rules`)", "gitignoreRules"],
  ["Tracked files (`tracked-files`)", "trackedFiles"],
  ["README links (`readme-links`)", "readmeLinks"],
  ["README badges (`readme-badges`)", "readmeBadges"],
  ["ossready-managed files (`managed-files`)", "managedFiles"],
];

/**
 * Render the report as GitHub-flavored Markdown for `$GITHUB_STEP_SUMMARY` or a
 * PR comment: the score as a heading, a one-line verdict, one table row per
 * check (where it was found, or the actionable reason it failed), and the
 * conditional checks that were skipped. The audited directory's absolute path
 * is left out so job summaries don't show runner paths. Pure.
 */
export function formatDoctorMarkdown(report: DoctorReport): string {
  const lines: string[] = [`## ossready doctor: ${report.passed}/${report.total} checks passed`, ""];
  if (report.filter) {
    const bits: string[] = [];
    if (report.filter.check.length) bits.push(`\`--check ${report.filter.check.join(",")}\``);
    if (report.filter.skip.length) bits.push(`\`--skip ${report.filter.skip.join(",")}\``);
    const via = report.filter.config ? ` via \`${report.filter.config}\`` : "";
    lines.push(
      `Filter: ${bits.join(" ")}${via} (${report.filter.selected.length} of ${CHECK_IDS.length} checks).`,
      "",
    );
  }
  if (report.strict) {
    const via =
      report.strictSource && report.strictSource !== "--strict" ? ` via \`${report.strictSource}\`` : "";
    lines.push(`Strict: on${via} (missing recommended checks fail the run).`, "");
  }
  if (report.missingRequired === 0 && report.missingRecommended === 0) {
    lines.push("✅ Looks open-source ready!");
  } else {
    const mark = report.missingRequired > 0 ? "❌" : "⚠️";
    lines.push(
      `${mark} Missing: ${report.missingRequired} required, ${report.missingRecommended} recommended. Run \`ossready doctor --fix\` to write the missing files (add \`--dry-run\` to preview).`,
    );
  }
  lines.push("", "| Status | Check | Level | Details |", "| --- | --- | --- | --- |");
  for (const r of report.results) {
    const status = r.ok ? "✅" : r.level === "required" ? "❌" : "⚠️";
    const details = r.ok
      ? `found: ${r.foundAt ?? r.scaffoldPath}`
      : (r.detail ?? `missing ${r.scaffoldPath}. ${r.hint}`);
    lines.push(`| ${status} | ${markdownCell(r.label)} (\`${r.id}\`) | ${r.level} | ${markdownCell(details)} |`);
  }
  const skipped: string[] = [];
  for (const [label, key] of MARKDOWN_GROUPS) {
    const s = report[key];
    if (s?.status === "skipped") skipped.push(`- ${label}: ${s.reason}`);
  }
  if (skipped.length) lines.push("", "Skipped (not counted):", "", ...skipped);
  return lines.join("\n");
}

/** One check as `ossready doctor --list` shows it (catalogue text without Markdown backticks). */
export interface CheckListEntry {
  id: string;
  title: string;
  level: DoctorLevel;
  description: string;
  fixable: FixSupport;
  /** What `ossready doctor --fix` does for it, or why it can't */
  fix: string;
  /** The files or fields the check inspects */
  looksAt: string;
  /** `always`, or when a conditional check runs */
  runsWhen: string;
  group?: CheckGroup;
}

/** Every doctor check from the catalogue, in report order. Pure. */
export function checkList(): CheckListEntry[] {
  return CHECK_CATALOG.map((c) => ({
    id: c.id,
    title: c.title,
    level: c.level,
    description: plainText(c.description),
    fixable: c.fixable,
    fix: plainText(c.fix),
    looksAt: plainText(c.looksAt),
    runsWhen: plainText(c.runsWhen ?? "always"),
    ...(c.group ? { group: c.group } : {}),
  }));
}

/** Human-readable `ossready doctor --list` output. */
export function formatCheckList(entries: readonly CheckListEntry[] = checkList()): string {
  const lines: string[] = [`\nossready doctor checks (${entries.length})\n`];
  for (const level of ["required", "recommended"] as const) {
    const group = entries.filter((c) => c.level === level);
    lines.push(`  ${level === "required" ? "Required" : "Recommended"} (${group.length}):`);
    for (const c of group) {
      lines.push(`    ${c.id} — ${c.title} [--fix: ${c.fixable}]`);
      lines.push(`      ${c.description}`);
      lines.push(`      Looks at: ${c.looksAt}`);
      if (c.runsWhen !== "always") lines.push(`      Runs ${c.runsWhen}.`);
    }
    lines.push("");
  }
  lines.push("  --fix: yes = ossready doctor --fix fixes it, partial = only in some cases, no = report only.");
  lines.push("  Full reference: docs/checks.md in the ossready repository. Add --json for machine-readable output.\n");
  return lines.join("\n");
}

/**
 * `ossready doctor --list [--json]`: print the check catalogue without auditing
 * anything. Always exits 0.
 */
export function listChecksCommand(flags: { json?: boolean } = {}): CheckListEntry[] {
  const checks = checkList();
  if (flags.json) {
    console.log(JSON.stringify({ total: checks.length, checks }, null, 2));
  } else {
    console.log(formatCheckList(checks));
  }
  return checks;
}

/**
 * `ossready doctor [directory]` — audit an existing repo for missing community
 * health files and automation. With `--fix`, write the missing files from
 * ossready's templates (never overwriting), update stale ossready-managed
 * files the way `ossready sync --write` does, and re-audit. Sets a non-zero
 * exit code when required checks fail (or any check fails with --strict).
 * `--markdown` prints the report as GitHub-flavored Markdown instead, keeping
 * stdout pure Markdown (the `--fix` plan goes to stderr), and `--sarif` prints a
 * SARIF 2.1.0 log for GitHub code scanning the same way. `--annotations` prints
 * GitHub Actions `::error` / `::warning` workflow commands, then the plain report.
 * `--check <id>` runs only the named checks (repeatable or comma-separated);
 * `--skip <id>` drops checks from the run (also repeatable / comma-separated).
 * Project config (`.ossreadyrc` / `package.json#ossready`) can set the same
 * filters persistently (and `"strict": true` turns on `--strict`);
 * `--config` / `--ignore-config` control discovery.
 */
export async function doctorCommand(
  directory: string,
  flags: DoctorFlags = {},
): Promise<DoctorReport> {
  const formats = (["json", "markdown", "sarif", "annotations"] as const).filter((f) => flags[f]).map((f) => `--${f}`);
  if (formats.length === 2) {
    throw new Error(`Use either ${formats[0]} or ${formats[1]}, not both.`);
  }
  if (formats.length > 2) {
    throw new Error("Use only one of --json, --markdown, --sarif or --annotations.");
  }
  const auditOptions: RunDoctorOptions = {
    githubOwner: flags.githubOwner,
    check: flags.check,
    skip: flags.skip,
    config: flags.config === undefined ? undefined : String(flags.config),
    noConfig: Boolean(flags.noConfig),
    strict: Boolean(flags.strict),
  };
  let report = await runDoctor(directory, auditOptions);
  let fix: FixPlan | undefined;
  const dryRun = Boolean(flags.dryRun);

  if (flags.fix) {
    fix = await applyFix(report, {
      githubOwner: flags.githubOwner,
      author: flags.author,
      license: flags.license,
      cocEmail: flags.cocEmail,
      securityEmail: flags.securityEmail,
      dryRun,
    });
    const managed = report.results.find((r) => r.group === "managed-files");
    if (managed && !managed.ok) {
      // `ossready sync --write` without --force or --add-missing: only files that
      // still carry the marker and differ from the template are rewritten.
      const sync = await runSync(report.directory, { write: !dryRun, githubOwner: flags.githubOwner });
      fix.managedFiles = {
        update: sync.files.filter((f) => f.status === "outdated" && f.pending).map((f) => f.path),
      };
    }
    if (!dryRun) report = await runDoctor(directory, auditOptions);
  }

  const failed =
    report.missingRequired > 0 || (Boolean(report.strict) && report.missingRecommended > 0);

  if (flags.json) {
    console.log(JSON.stringify({ ...report, ok: !failed, ...(fix ? { fix } : {}) }, null, 2));
  } else if (flags.sarif) {
    // stdout stays pure SARIF JSON (e.g. `> ossready.sarif`), so the fix plan goes to stderr.
    if (fix) console.error(formatFixPlan(fix, dryRun));
    console.log(JSON.stringify(formatDoctorSarif(report, { version: getVersion() }), null, 2));
  } else if (flags.markdown) {
    // stdout stays pure Markdown (e.g. `>> "$GITHUB_STEP_SUMMARY"`), so the fix plan goes to stderr.
    if (fix) console.error(formatFixPlan(fix, dryRun));
    console.log(formatDoctorMarkdown(report));
  } else if (flags.annotations) {
    // Workflow commands first (the runner hides them from the log and shows them
    // as annotations), then the usual plain report for people reading the log.
    if (fix) console.log(formatFixPlan(fix, dryRun));
    for (const line of formatDoctorAnnotations(report)) console.log(line);
    console.log(formatDoctorReport(report));
  } else {
    if (fix) console.log(formatFixPlan(fix, dryRun));
    console.log(formatDoctorReport(report));
  }

  if (failed) {
    process.exitCode = 1;
  }
  return report;
}
