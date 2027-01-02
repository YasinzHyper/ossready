/**
 * The `ossready doctor` check catalogue: one entry per check, in report order.
 *
 * It is the single source for each check's id, title, level, description and
 * `--fix` support. `ossready doctor` takes its ids, labels and levels from it,
 * `ossready doctor --list` prints it, and `npm run docs:gen` renders it into
 * docs/checks.md. Text uses Markdown backticks for code; terminal output
 * strips them (see `plainText`). Pure data, no imports.
 */

export type DoctorLevel = "required" | "recommended";

/** Whether `ossready doctor --fix` can fix a failing check. */
export type FixSupport = "yes" | "partial" | "no";

/** Checks that run only when they apply (see `CheckInfo.runsWhen`). */
export type CheckGroup =
  | "package-json"
  | "workflow-actions"
  | "codeowners-rules"
  | "funding-links"
  | "issue-template-rules"
  | "dependabot-rules"
  | "report-contacts"
  | "gitignore-rules"
  | "tracked-files"
  | "readme-links"
  | "readme-badges"
  | "managed-files";

export interface CheckInfo {
  /** Stable identifier, as in `doctor --json` results */
  id: string;
  /** Human-readable label, as in the doctor report */
  title: string;
  level: DoctorLevel;
  /** One sentence: what the check wants to find */
  description: string;
  fixable: FixSupport;
  /** What `ossready doctor --fix` does for it, or why it can't */
  fix: string;
  /** The files or fields the check inspects */
  looksAt: string;
  /** Set on checks that run only when they apply */
  group?: CheckGroup;
  /** When a grouped check runs (otherwise it always runs) */
  runsWhen?: string;
}

const PACKAGE_JSON_RUNS = 'only when a `package.json` exists, is valid JSON and is not `"private": true`';
const BY_HAND = "Report only: edit `package.json` by hand.";

export const CHECK_CATALOG: readonly CheckInfo[] = [
  {
    id: "readme",
    title: "README",
    level: "required",
    description: "A README that explains what the project does and how to use it.",
    fixable: "yes",
    fix: "Writes `README.md` from the template, with the badge block.",
    looksAt:
      "`README.md`, `README`, `README.markdown`, `README.rst` or `README.txt` in the repo root, `.github/` or `docs/` (any case)",
  },
  {
    id: "license",
    title: "License",
    level: "required",
    description: "A license file, so others can legally reuse the code.",
    fixable: "partial",
    fix: "Writes `LICENSE` only when the license is known (`MIT` or `Apache-2.0` in `package.json`, or `--license`): picking one is your call.",
    looksAt: "`LICENSE`, `LICENSE.md`, `LICENSE.txt`, `LICENCE`, `LICENCE.md` or `COPYING` in the repo root (any case)",
  },
  {
    id: "code-of-conduct",
    title: "Code of Conduct",
    level: "required",
    description: "A Code of Conduct that sets community standards.",
    fixable: "yes",
    fix: "Writes `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1).",
    looksAt:
      "`CODE_OF_CONDUCT.md`, `CODE_OF_CONDUCT` or `CODE_OF_CONDUCT.txt` (or the same names with hyphens, such as `code-of-conduct.md`) in the repo root, `.github/` or `docs/` (any case)",
  },
  {
    id: "contributing",
    title: "Contributing guide",
    level: "required",
    description: "A guide that tells contributors how to set up, test and submit changes.",
    fixable: "yes",
    fix: "Writes `CONTRIBUTING.md`.",
    looksAt:
      "`CONTRIBUTING.md`, `CONTRIBUTING`, `CONTRIBUTING.txt` or `CONTRIBUTING.rst` in the repo root, `.github/` or `docs/` (any case)",
  },
  {
    id: "security",
    title: "Security policy",
    level: "required",
    description: "A security policy that explains how to report vulnerabilities privately.",
    fixable: "yes",
    fix: "Writes `SECURITY.md` (with `--security-email` when given).",
    looksAt: "`SECURITY.md`, `SECURITY` or `SECURITY.txt` in the repo root, `.github/` or `docs/` (any case)",
  },
  {
    id: "issue-templates",
    title: "Issue templates",
    level: "required",
    description: "Issue templates or Issue Forms that keep bug reports and feature requests actionable.",
    fixable: "yes",
    fix: "Writes the bug report and feature request Issue Forms plus `config.yml`.",
    looksAt:
      "a `.yml`, `.yaml` or `.md` file in `.github/ISSUE_TEMPLATE/` other than `config.yml`, or `ISSUE_TEMPLATE.md` in the repo root, `.github/` or `docs/`",
  },
  {
    id: "pr-template",
    title: "Pull request template",
    level: "required",
    description: "A pull request template that asks for context, tests and a checklist.",
    fixable: "yes",
    fix: "Writes `.github/PULL_REQUEST_TEMPLATE.md`.",
    looksAt:
      "`PULL_REQUEST_TEMPLATE.md` or `pull_request_template.md` in the repo root, `.github/` or `docs/`, or a `.md` file in `.github/PULL_REQUEST_TEMPLATE/`",
  },
  {
    id: "ci",
    title: "CI workflow",
    level: "required",
    description: "A GitHub Actions workflow that runs on every push or pull request.",
    fixable: "yes",
    fix: "Writes `.github/workflows/ci.yml`; review it before pushing, since it runs the lint, format:check, test and build scripts.",
    looksAt:
      "the contents of `.github/workflows/*.yml` and `*.yaml`: a `pull_request` trigger, or a `push` trigger that is not limited to tags, under `on:`, in a workflow that does more than scan (CodeQL-, Scorecard- or Dependency Review-only workflows and tag-only release workflows do not count)",
  },
  {
    id: "support",
    title: "Support resources",
    level: "recommended",
    description: "Support resources that point users to the right place for questions and help.",
    fixable: "yes",
    fix: "Writes `SUPPORT.md`.",
    looksAt: "`SUPPORT.md`, `SUPPORT` or `SUPPORT.txt` in the repo root, `.github/` or `docs/` (any case)",
  },
  {
    id: "changelog",
    title: "Changelog",
    level: "recommended",
    description: "A changelog that records notable changes per release (Keep a Changelog).",
    fixable: "yes",
    fix: "Writes `CHANGELOG.md`.",
    looksAt: "`CHANGELOG.md`, `CHANGELOG`, `HISTORY.md` or `CHANGES.md` in the repo root or `docs/` (any case)",
  },
  {
    id: "codeowners",
    title: "CODEOWNERS",
    level: "recommended",
    description: "A CODEOWNERS file, so maintainers are asked for reviews automatically.",
    fixable: "yes",
    fix: "Writes `.github/CODEOWNERS` (with the GitHub owner when known).",
    looksAt: "`CODEOWNERS` in the repo root, `.github/` or `docs/`",
  },
  {
    id: "dependabot",
    title: "Dependabot config",
    level: "recommended",
    description: "Dependabot config that keeps dependencies and GitHub Actions up to date.",
    fixable: "yes",
    fix: "Writes `.github/dependabot.yml` (npm and GitHub Actions, weekly).",
    looksAt: "`.github/dependabot.yml` or `.github/dependabot.yaml`",
  },
  {
    id: "codeql",
    title: "CodeQL code scanning",
    level: "recommended",
    description: "CodeQL code scanning that catches security bugs.",
    fixable: "yes",
    fix: "Writes `.github/workflows/codeql.yml`.",
    looksAt:
      "the contents of `.github/workflows/*.yml` and `*.yaml`: a `github/codeql-action/init` or `analyze` step (an `upload-sarif` step alone does not count)",
  },
  {
    id: "scorecard",
    title: "OpenSSF Scorecard",
    level: "recommended",
    description: "An OpenSSF Scorecard workflow that tracks supply-chain security.",
    fixable: "yes",
    fix: "Writes `.github/workflows/scorecard.yml`.",
    looksAt: "the contents of `.github/workflows/*.yml` and `*.yaml`: `ossf/scorecard-action`",
  },
  {
    id: "funding",
    title: "Funding links",
    level: "recommended",
    description: "Funding links that show a Sponsor button on the repo.",
    fixable: "yes",
    fix: "Writes `.github/FUNDING.yml` (with the GitHub owner when known).",
    looksAt: "`.github/FUNDING.yml` or `.github/FUNDING.yaml`",
  },
  {
    id: "citation",
    title: "Citation metadata",
    level: "recommended",
    description: "Citation File Format metadata for GitHub's Cite this repository button.",
    fixable: "yes",
    fix: "Writes `CITATION.cff`.",
    looksAt: "`CITATION.cff` in the repo root",
  },
  {
    id: "editorconfig",
    title: "EditorConfig",
    level: "recommended",
    description: "An EditorConfig file for consistent indentation and line endings across editors.",
    fixable: "yes",
    fix: "Writes `.editorconfig`.",
    looksAt: "`.editorconfig` in the repo root",
  },
  {
    id: "gitignore",
    title: ".gitignore",
    level: "recommended",
    description: "A `.gitignore` that keeps build output and secrets out of git.",
    fixable: "yes",
    fix: "Writes `.gitignore`.",
    looksAt: "`.gitignore` in the repo root",
  },
  {
    id: "agents-md",
    title: "AI agent instructions",
    level: "recommended",
    description: "An `AGENTS.md` that gives AI coding agents the setup, test and style rules.",
    fixable: "yes",
    fix: "Writes `AGENTS.md` and `.github/copilot-instructions.md` with the detected package manager's commands.",
    looksAt: "`AGENTS.md` in the repo root",
  },
  {
    id: "pkg-name-version",
    title: "package.json name and version",
    level: "recommended",
    description:
      "`package.json` has a `name` npm accepts for a new package (lowercase, URL-safe, `@scope/name`, no leading `.` or `_`, not a core module) and a semver `version`; npm cannot publish without them.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `name` and `version`",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-description",
    title: "package.json description",
    level: "recommended",
    description: "`package.json` has a one-line `description` for npm search and the package page.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `description`",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-license",
    title: "package.json license",
    level: "recommended",
    description:
      "`package.json` `license` is an SPDX id that matches the LICENSE / COPYING file when that file is a recognisable licence text (MIT, MIT-0, Apache-2.0, ISC, 0BSD, BSD-2/3/4-Clause, GPL-2.0/3.0, LGPL-2.0/2.1/3.0, AGPL-3.0, MPL-2.0, Unlicense, BSL-1.0, CC0-1.0). GNU `-only` / `-or-later` forms match their text, and SPDX expressions and `SEE LICENSE IN` are not compared.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `license` and the `LICENSE` / `COPYING` file in the repo root",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-links",
    title: "package.json repository, bugs and homepage",
    level: "recommended",
    description:
      "`package.json` has `repository`, `bugs` and `homepage`, so npm links back to the repo. GitHub links must point at the same repository as each other and as a GitHub git remote (any remote, so a fork clone with an `upstream` passes): a stale `repository` sends npm users to the wrong repo, and `npm publish --provenance` (trusted publishing) rejects it.",
    fixable: "partial",
    fix: "Adds the missing links when the GitHub owner is known (`--github-owner`, GitHub URLs in `package.json`, or the `origin` remote); existing values are never changed, so links to the wrong repository are fixed by hand.",
    looksAt: "`package.json` `repository`, `bugs` and `homepage`, plus the github.com remotes in `.git/config` (also through the `.git` file of a linked worktree or submodule)",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-engines",
    title: "package.json engines.node",
    level: "recommended",
    description:
      "`package.json` declares the supported Node.js range in `engines.node` as a semver range npm can read (an invalid one such as `22+` or `>=22,<25` makes every install warn `EBADENGINE`, and `engine-strict` installs fail), and a Node version pinned in `.nvmrc` or `.node-version` falls inside it, so `nvm use` and setup-node's `node-version-file` do not pick an unsupported Node. Aliases such as `lts/*` are not compared.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `engines.node`, plus `.nvmrc` and `.node-version` in the repo root",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-files",
    title: "Published files allowlist",
    level: "recommended",
    description: "A `files` allowlist or an `.npmignore`, so npm publish does not ship everything.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `files`, then `.npmignore` in the repo root",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-entry",
    title: "Entry points (main / exports / bin)",
    level: "recommended",
    description:
      "`main`, `exports` or `bin` point at relative paths inside the package, not at `.ts` sources, and are covered by `files`.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `main`, `exports`, `bin` and `files`",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-types",
    title: "TypeScript type declarations",
    level: "recommended",
    description:
      "Library entry points ship type declarations TypeScript can find: a `types` condition (or a sibling `.d.ts`) for every JavaScript `exports` subpath, since `node16` / `bundler` resolution ignores top-level `types` once `exports` is set, or `types` / `typings` (or a sibling `.d.ts`) for `main`. Declaration paths must be `.d.ts` files covered by `files`, and a `types` condition must come first in its object; CLI-only packages pass.",
    fixable: "no",
    fix: "Report only: emit declarations (`tsc --declaration`, or `--allowJs --emitDeclarationOnly` for JavaScript) and point `types` at them.",
    looksAt:
      "`package.json` `main`, `exports`, `types` / `typings`, `bin` and `files`, plus `.d.ts` files next to JavaScript entry points",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-bin",
    title: "CLI bin scripts (shebang)",
    level: "recommended",
    description:
      "Every `bin` script starts with a `#!` line such as `#!/usr/bin/env node`, without a byte order mark or a Windows line ending on that line, and does not hard-code the path to `node`. Without one, npm links the file as a command and the shell runs JavaScript as shell script. When the built file is missing, the matching source (`dist/cli.js` -> `src/cli.ts`) is checked instead, since `tsc` and bundlers keep the line.",
    fixable: "no",
    fix: "Report only: put `#!/usr/bin/env node` as the very first line of the bin script (or its TypeScript source), saved with LF line endings and no BOM.",
    looksAt:
      "`package.json` `bin`, then the first line of each bin file, or of its source under `src/` (`.ts`, `.mts`, `.cts`, `.tsx` or `.js`) when the file is not built yet",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-prepack",
    title: "Build before pack / publish",
    level: "recommended",
    description:
      "When `main`, `exports`, `bin` or `types` point into a directory `.gitignore` excludes (such as `dist/`), a `prepack`, `prepare` or `prepublishOnly` script runs the build, so `npm publish` or `npm pack` from a clean checkout does not ship a package without its entry points.",
    fixable: "no",
    fix: "Report only: add `\"prepack\": \"npm run build\"` (or your package manager's equivalent) to `scripts`.",
    looksAt:
      "`package.json` `main`, `exports`, `bin`, `types` / `typings` and `scripts` (`prepack`, `prepare`, `prepublishOnly`), plus the root `.gitignore`",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-install-scripts",
    title: "No install scripts for consumers",
    level: "recommended",
    description:
      "`package.json` has no `preinstall`, `install` or `postinstall` script unless it builds a native addon. Those scripts run on every machine that installs the package from the registry (pnpm 10+ and Bun skip them unless the user allowlists the package, and `--ignore-scripts` skips them everywhere), so development setup such as `husky` or `patch-package` belongs in `prepare`, which runs on your own `npm install` but not when the package is installed from the registry.",
    fixable: "no",
    fix: "Report only: move development setup (`husky`, `simple-git-hooks`, `lefthook`, `patch-package`, builds) to `prepare`, ship built files instead of building on install, and print messages in your README rather than from `postinstall`.",
    looksAt:
      "`package.json` `scripts` (`preinstall`, `install`, `postinstall`); native addon builds (`node-gyp`, `prebuild-install`, `node-gyp-build`, `node-pre-gyp`, `cmake-js`) pass",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-publish-access",
    title: "publishConfig.access for scoped packages",
    level: "recommended",
    description: "Scoped packages set `publishConfig.access`, since npm publishes them as restricted by default.",
    fixable: "no",
    fix: BY_HAND,
    looksAt: "`package.json` `name` and `publishConfig.access`",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "pkg-citation",
    title: "CITATION.cff agrees with package.json",
    level: "recommended",
    description:
      "When a `CITATION.cff` sets `version`, `license` or `repository-code`, they match `package.json` `version`, `license` and the GitHub `repository`. GitHub's Cite this repository button, Zenodo and reference managers copy the file as-is, so a release that bumped `package.json` but not `CITATION.cff` gets cited under the old version. Fields the file leaves out are not required, and no `CITATION.cff` passes.",
    fixable: "no",
    fix: "Report only: edit `CITATION.cff` (bump `version` and `date-released` with each release).",
    looksAt:
      "`CITATION.cff` `version`, `license` and `repository-code` in the repo root, and `package.json` `version`, `license` and `repository`",
    group: "package-json",
    runsWhen: PACKAGE_JSON_RUNS,
  },
  {
    id: "workflow-actions",
    title: "Current GitHub Action versions",
    level: "recommended",
    description:
      "Known actions are not pinned to an older major than ossready's templates use; commit-SHA pins are info only.",
    fixable: "no",
    fix: "Report only: bump the pins or let Dependabot do it; `ossready sync --write` updates ossready-managed workflows.",
    looksAt: "`uses:` lines in `.github/workflows/*.yml` and `*.yaml`, compared with `src/templates/actions.ts`",
    group: "workflow-actions",
    runsWhen: "only when `.github/workflows/*.yml` or `*.yaml` files exist",
  },
  {
    id: "workflow-permissions",
    title: "Workflow token permissions",
    level: "recommended",
    description:
      "Every workflow declares `permissions:` for its `GITHUB_TOKEN`, at the top level or on every job, instead of inheriting the repository default (often read-write).",
    fixable: "no",
    fix: "Report only: add a top-level `permissions: contents: read` (or `read-all`) and grant writes per job; `ossready sync --write` updates ossready-managed workflows.",
    looksAt: "the top-level and per-job `permissions:` keys in `.github/workflows/*.yml` and `*.yaml`",
    group: "workflow-actions",
    runsWhen: "only when `.github/workflows/*.yml` or `*.yaml` files exist",
  },
  {
    id: "workflow-injection",
    title: "Workflow script injection",
    level: "recommended",
    description:
      "`run:` scripts and `actions/github-script` `script:` inputs do not interpolate attacker-controlled `${{ }}` values (issue, pull request and comment text, commit messages, branch names), which run as code.",
    fixable: "no",
    fix: "Report only: move each value into an `env:` variable and read it as `\"$VAR\"` in the script (`process.env.VAR` in `github-script`).",
    looksAt:
      "`${{ }}` expressions inside `run:` and `script:` values in `.github/workflows/*.yml` and `*.yaml`, matched against GitHub's list of untrusted `github.event` fields and `github.head_ref`",
    group: "workflow-actions",
    runsWhen: "only when `.github/workflows/*.yml` or `*.yaml` files exist",
  },
  {
    id: "workflow-untrusted-checkout",
    title: "Untrusted checkout in privileged workflows",
    level: "recommended",
    description:
      "Workflows triggered by `pull_request_target`, `workflow_run` or `issue_comment` (which run with secrets and a write-capable token, even for pull requests from forks) do not check out the pull request's code with `actions/checkout`, since building or testing it hands that code the secrets and token (a \"pwn request\").",
    fixable: "no",
    fix: "Report only: build and test pull request code in a `pull_request` workflow (read-only token, no secrets) and pass results to the privileged workflow as an artifact; if a privileged job must read the code, set `persist-credentials: false` and never run its scripts or install its dependencies.",
    looksAt:
      "the `on:` triggers and the `ref:` / `repository:` inputs of `actions/checkout` steps in `.github/workflows/*.yml` and `*.yaml`, matched against pull request head refs (`github.event.pull_request.head.*`, `github.head_ref`, `github.event.workflow_run.head_*`, `refs/pull/…`)",
    group: "workflow-actions",
    runsWhen: "only when `.github/workflows/*.yml` or `*.yaml` files exist",
  },
  {
    id: "dependabot-actions",
    title: "Dependabot updates for GitHub Actions",
    level: "recommended",
    description:
      "A repo with workflows and a Dependabot config lists the `github-actions` ecosystem in it, so action pins (including commit-SHA pins) get update pull requests instead of going stale.",
    fixable: "no",
    fix: 'Report only: add `- package-ecosystem: github-actions` with `directory: "/"` and a `schedule:` under `updates:`; `ossready sync --write` updates an ossready-managed `dependabot.yml`.',
    looksAt: "the `package-ecosystem:` entries in `.github/dependabot.yml` or `.github/dependabot.yaml`",
    group: "workflow-actions",
    runsWhen:
      "only when `.github/workflows/*.yml` or `*.yaml` files and a `.github/dependabot.yml` or `.yaml` exist (without a config the `dependabot` check fails instead)",
  },
  {
    id: "codeowners-rules",
    title: "CODEOWNERS rules GitHub can apply",
    level: "recommended",
    description:
      "The CODEOWNERS file assigns reviewers with rules GitHub accepts: a path pattern, then `@user`, `@org/team` or email owners.",
    fixable: "partial",
    fix: "Adds a catch-all `* @owner` rule to a CODEOWNERS file with no rules (such as the one `ossready init` writes without `--github-owner`) when the GitHub owner is known; other problems are left for you to fix.",
    looksAt:
      "the CODEOWNERS file GitHub uses (`.github/`, then the repo root, then `docs/`): lines with no path pattern, malformed or placeholder owners (`@YOUR_GITHUB_USERNAME`), `!` / `[ ]` / `\\#` patterns CODEOWNERS does not support, no rule with an owner, and other CODEOWNERS files GitHub ignores",
    group: "codeowners-rules",
    runsWhen: "only when a CODEOWNERS file exists in the repo root, `.github/` or `docs/` (without one the `codeowners` check fails instead)",
  },
  {
    id: "funding-links",
    title: "Funding links GitHub can show",
    level: "recommended",
    description:
      "The funding file lists at least one platform GitHub supports with a real account or link, so the repo shows a Sponsor button; an all-commented file (such as the one `ossready init` writes without `--github-owner`) shows nothing.",
    fixable: "partial",
    fix: "Adds `github: [owner]` to a funding file with no platforms (ossready's no-owner placeholder is rewritten as the owner template) when the GitHub owner is known; other problems are left for you to fix.",
    looksAt:
      "the `.github/FUNDING.yml` the `funding` check found: no platform with a value, keys GitHub does not support (`paypal`, `Github`), repeated keys, more than four `github` / `custom` values or more than one for other platforms, template placeholders (`YOUR_GITHUB_USERNAME`, `USERNAME`), malformed GitHub usernames (`@octocat`), `custom` links that are not full `http(s)://` URLs, Tidelift values without `platform-name/package-name`, and lines that are not `platform: value`",
    group: "funding-links",
    runsWhen: "only when `.github/FUNDING.yml` or `.yaml` exists (without one the `funding` check fails instead)",
  },
  {
    id: "issue-template-rules",
    title: "Issue templates GitHub can show",
    level: "recommended",
    description:
      "Every issue template in `.github/ISSUE_TEMPLATE/` is one GitHub can list in the New issue chooser. GitHub silently leaves out issue forms and Markdown templates it cannot read, and cannot use a malformed `config.yml`, while the `issue-templates` check still passes.",
    fixable: "no",
    fix: "Report only: add the missing keys or fields GitHub needs to each template and to `config.yml`.",
    looksAt:
      "the `.yml` / `.yaml` issue forms, `.md` templates and `config.yml` directly in `.github/ISSUE_TEMPLATE/`: forms need a non-empty `name` (longer than 3 characters), `description` and `body`, only allowed top-level keys, at least one non-`markdown` field, a supported `type` and a `label` (`value` for `markdown`) on each field, and unique, valid `id`s; Markdown templates need front matter with `name` and `about`; template names must be unique; `config.yml` needs a boolean `blank_issues_enabled` and `name`, an http(s) `url` and `about` on each contact link",
    group: "issue-template-rules",
    runsWhen: "only when `.github/ISSUE_TEMPLATE/` has a template or `config.yml` (without a template the `issue-templates` check fails instead)",
  },
  {
    id: "dependabot-rules",
    title: "Dependabot config GitHub can run",
    level: "recommended",
    description: "The Dependabot configuration is one GitHub can run. GitHub rejects or ignores configurations with a missing or invalid `version`, `updates`, `package-ecosystem`, directory or schedule, while the `dependabot` check still passes.",
    fixable: "no",
    fix: "Report only: correct the reported lines in `.github/dependabot.yml` or `.github/dependabot.yaml` by hand.",
    looksAt: "`.github/dependabot.yml` or `.github/dependabot.yaml`: `version: 2`, a non-empty `updates` list, only known top-level keys, and for each entry a supported `package-ecosystem`, exactly one of `directory` or `directories`, a supported `schedule.interval` (`cron` needs `cronjob`), an optional valid `schedule.day`, and no duplicate ecosystem, directory and target-branch combination",
    group: "dependabot-rules",
    runsWhen: "only when `.github/dependabot.yml` or `.yaml` exists (without one the `dependabot` check fails instead)",
  },
  {
    id: "report-contacts",
    title: "Real reporting contacts",
    level: "recommended",
    description:
      "The Code of Conduct and security policy tell people where to report with a real contact, not a template placeholder, so harassment and vulnerability reports reach a maintainer.",
    fixable: "partial",
    fix: "When the GitHub owner is known (or `--coc-email` / `--security-email` is given), replaces the placeholders `ossready init` writes without `--github-owner`: the `conduct@example.com` contact in the Code of Conduct and the `OWNER` advisory link and `security@example.com` in the security policy; other placeholders are left for you to fix.",
    looksAt:
      "the Code of Conduct and security policy the `code-of-conduct` and `security` checks found: email addresses on reserved domains that never receive mail (`example.com`, `example.org`, `example.net`, `*.example`, `*.invalid`, `*.test`, `localhost`), Contributor Covenant fill-ins (`[INSERT CONTACT METHOD]`), and GitHub links to placeholder owners (`github.com/OWNER/…`); text inside `<!-- -->` comments is ignored",
    group: "report-contacts",
    runsWhen:
      "only when a Code of Conduct or security policy exists (without one the `code-of-conduct` or `security` check fails instead)",
  },
  {
    id: "gitignore-rules",
    title: ".gitignore ignores dependencies and .env",
    level: "recommended",
    description:
      "The root `.gitignore` ignores `node_modules` and `.env`, so installed dependencies and local secrets are not committed. A `.gitignore` can exist and still miss both.",
    fixable: "no",
    fix: "Report only: add `node_modules/` and `.env` to the root `.gitignore`.",
    looksAt:
      "the root `.gitignore`: whether git would ignore `node_modules/example-pkg/index.js` and `.env`, using gitignore rules (comments, negation, directory-only and `**` patterns). Subdirectory `.gitignore` files and global excludes are not read",
    group: "gitignore-rules",
    runsWhen: "only when a root `.gitignore` exists (without one the `gitignore` check fails instead)",
  },
  {
    id: "tracked-files",
    title: "No tracked .env files or node_modules",
    level: "recommended",
    description:
      "Git does not track local `.env` files or installed `node_modules`. Adding an ignore rule later does not untrack a file that is already in the git index.",
    fixable: "no",
    fix: "Report only: stop tracking the files with `git rm --cached`, ignore them, and rotate any secrets that were pushed.",
    looksAt:
      "the names of files in the git index (staged and committed) under the audited directory: `.env`, `.env.*` and `node_modules`. Templates such as `.env.example` are allowed. File contents are not read",
    group: "tracked-files",
    runsWhen: "only when the directory is inside a git work tree and git can list its tracked files",
  },
  {
    id: "readme-links",
    title: "README links resolve",
    level: "recommended",
    description:
      "Relative links and images in the README point at files that exist in the repo, with the exact case GitHub needs, and `#anchors` point at real headings. A moved, renamed or never-created file leaves a 404 on the repo's front page.",
    fixable: "no",
    fix: "Report only: create the missing file or fix the link.",
    looksAt:
      "the Markdown README the `readme` check found: inline links and images, reference definitions and HTML `href` / `src` attributes outside code blocks and `<!-- -->` comments. Absolute URLs and links above the repo root (`../../issues`) are not followed; `#fragments` are checked only on Markdown targets, against GitHub heading slugs and `id` / `name` anchors",
    group: "readme-links",
    runsWhen: "only when the README is Markdown (`.md` or `.markdown`; without a README the `readme` check fails instead)",
  },
  {
    id: "readme-badges",
    title: "README badges",
    level: "recommended",
    description: "The badge block in the root `README.md` matches what `ossready badges` would generate.",
    fixable: "partial",
    fix: "Runs `ossready badges --write` when the GitHub owner is known; a README with only one marker is left for you to fix.",
    looksAt:
      "the `ossready:badges` start and end markers in the root `README.md` (any case, such as `readme.md` or `Readme.md`, or `README.markdown`)",
    group: "readme-badges",
    runsWhen: "only when a root Markdown README exists",
  },
  {
    id: "managed-files",
    title: "ossready-managed files up to date",
    level: "recommended",
    description: "Files that start with the ossready marker line match the current templates.",
    fixable: "yes",
    fix: "Runs `ossready sync --write` for stale marked files (never `--force` or `--add-missing`).",
    looksAt:
      "the files `ossready sync` manages (workflows, `dependabot.yml`, Issue Forms, the PR template and `.editorconfig`)",
    group: "managed-files",
    runsWhen: "only when at least one file carries the ossready marker line",
  },
];

/** Every check id, in report order (same as CHECK_CATALOG). */
export const CHECK_IDS: readonly string[] = CHECK_CATALOG.map((c) => c.id);

const BY_ID = new Map(CHECK_CATALOG.map((c) => [c.id, c]));

/** True when `id` is a known doctor check. */
export function isCheckId(id: string): boolean {
  return BY_ID.has(id);
}

/** The catalogue entry for a check id; throws for an unknown id. */
export function checkInfo(id: string): CheckInfo {
  const info = BY_ID.get(id);
  if (!info) throw new Error(`Unknown doctor check "${id}"`);
  return info;
}

/** Catalogue text for a terminal: Markdown backticks removed. */
export function plainText(text: string): string {
  return text.replace(/`/g, "");
}
