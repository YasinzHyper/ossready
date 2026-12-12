import { DEFAULT_RUNNER } from "./actions.js";
import { withManagedMarker } from "./managed.js";
import { pmRun, type ScaffoldOptions } from "./types.js";

/**
 * Yarn (Berry) via Corepack. The scaffold pins Yarn in package.json's
 * `packageManager` field, so `corepack enable` provides that exact release.
 * Yarn turns on immutable installs on CI by default, which fails without a
 * committed yarn.lock, so the first install is explicitly mutable.
 */
function yarnInstallSteps(): string {
  return `      - run: corepack enable
      # No yarn.lock is committed yet. After committing one, drop this env so
      # CI uses Yarn's default immutable install.
      - run: yarn install
        env:
          YARN_ENABLE_IMMUTABLE_INSTALLS: "false"`;
}

/**
 * pnpm/action-setup needs a pnpm version: the `version:` input, or package.json's
 * `packageManager` field. Setting both to different values (`9` vs `pnpm@10.x`,
 * or even `9` vs `pnpm@9.15.0`) makes the step throw "Multiple versions of pnpm
 * specified", so a repo that pins pnpm in package.json gets no `version:` input.
 */
function pnpmSetupStep(pinnedInPackageJson: boolean | undefined): string {
  return pinnedInPackageJson
    ? `      # pnpm/action-setup reads the pnpm version from package.json's
      # packageManager field; adding \`version:\` here too fails the step.
      - uses: pnpm/action-setup@v6`
    : `      - uses: pnpm/action-setup@v6
        with:
          version: 9`;
}

export function ciWorkflowText(opts: ScaffoldOptions): string {
  const { packageManager } = opts;
  // Fresh scaffolds have no lockfile. Use plain install (no cache / no frozen
  // lockfile). After committing a lockfile, switch npm to `npm ci` + `cache: npm`
  // (or pnpm/yarn/bun frozen install + cache) for faster, reproducible CI.
  const setupSteps =
    packageManager === "pnpm"
      ? `${pnpmSetupStep(opts.pnpmPinnedInPackageJson)}
      - uses: actions/setup-node@v7
        with:
          node-version: \${{ matrix.node-version }}
      - run: pnpm install`
      : packageManager === "yarn"
        ? `      - uses: actions/setup-node@v7
        with:
          node-version: \${{ matrix.node-version }}
${yarnInstallSteps()}`
        : packageManager === "bun"
          ? `      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest
      - run: bun install`
          : `      - uses: actions/setup-node@v7
        with:
          node-version: \${{ matrix.node-version }}
      # After committing a lockfile, switch to \`npm ci\` and add \`cache: npm\`.
      - run: npm install`;

  const run = (script: string) => pmRun(packageManager, script);
  const runLint = run("lint");
  const runFormatCheck = run("format:check");
  const runTest = packageManager === "npm" ? "npm test" : run("test");
  const runCoverage = run("test:coverage");
  const runBuild = run("build");

  return withManagedMarker(`name: CI

on:
  push:
    branches: [main, master]
  pull_request:
    branches: [main, master]

concurrency:
  group: \${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true

permissions:
  contents: read

jobs:
  build:
    runs-on: ${DEFAULT_RUNNER}
    strategy:
      matrix:
        node-version: [22, 24]
    steps:
      - uses: actions/checkout@v7
${setupSteps}
      - run: ${runLint}
      - run: ${runFormatCheck}
      - run: ${runTest}
      - run: ${runCoverage}
      - run: ${runBuild}
`);
}

export function releaseWorkflowText(): string {
  return withManagedMarker(`name: Release

on:
  push:
    tags:
      - "v*"

permissions:
  contents: write

jobs:
  release:
    runs-on: ${DEFAULT_RUNNER}
    steps:
      - uses: actions/checkout@v7
      - uses: softprops/action-gh-release@v3
        with:
          generate_release_notes: true
`);
}

export function publishWorkflowText(
  packageManager: ScaffoldOptions["packageManager"] = "npm",
): string {
  // Mirrors ossready's dogfood publish.yml. Publishing always uses `npm publish`
  // (npm provenance). Prefer npm Trusted Publishing (OIDC) over a long-lived
  // NPM_TOKEN: configure a GitHub Actions trusted publisher on npmjs.com for
  // this repository and workflow filename `publish.yml`. Keep NODE_AUTH_TOKEN /
  // NPM_TOKEN only as a fallback when no trusted publisher is set. npm / pnpm /
  // bun scaffolds install, test and build with npm; yarn scaffolds use Yarn via
  // Corepack for those steps because setup-node already ships Corepack.
  const steps =
    packageManager === "yarn"
      ? `${yarnInstallSteps()}
      - run: yarn test
      - run: yarn build`
      : `      - run: npm install
      - run: npm test
      - run: npm run build`;
  return withManagedMarker(`name: Publish

on:
  release:
    types: [published]

# Recommended: npm Trusted Publishing (OIDC). On npmjs.com → package Settings →
# Trusted Publisher → GitHub Actions, set this repository and workflow filename
# \`publish.yml\`. That uses \`id-token: write\` below; provenance is attached with
# \`--provenance\`. Fallback: set repository secret \`NPM_TOKEN\` (automation token)
# — \`NODE_AUTH_TOKEN\` is only set when \`NPM_TOKEN\` is non-empty, so an empty
# secret does not block OIDC. Trusted publishing needs npm CLI 11.5.1+; this
# workflow upgrades npm after setup-node (Node 22 ships npm 10.x).
permissions:
  contents: read
  id-token: write

jobs:
  publish:
    runs-on: ${DEFAULT_RUNNER}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
          registry-url: https://registry.npmjs.org
      - name: Install npm 11 (OIDC trusted publishing)
        run: |
          npm install -g npm@^11.5.1
          npm --version
${steps}
      - name: Publish to npm
        run: |
          name="$(node -p "require('./package.json').name")"
          version="$(node -p "require('./package.json').version")"
          if npm view "$name@$version" version >/dev/null 2>&1; then
            echo "$name@$version is already on npm; skipping publish"
            exit 0
          fi
          # An empty NODE_AUTH_TOKEN (missing NPM_TOKEN) makes npm treat auth as
          # configured and skip OIDC. Keep the token only when set; otherwise drop
          # it and any empty _authToken line setup-node wrote for registry-url.
          if [ -n "\${NODE_AUTH_TOKEN:-}" ]; then
            export NODE_AUTH_TOKEN
          else
            unset NODE_AUTH_TOKEN
            npmrc="\${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"
            if [ -f "$npmrc" ]; then
              sed -i.bak '/_authToken/d' "$npmrc" && rm -f "$npmrc.bak"
            fi
          fi
          npm publish --access public --provenance
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
`);
}
