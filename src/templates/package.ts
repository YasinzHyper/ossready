import { githubRepoName } from "../utils/github.js";
import { pmRun, YARN_VERSION, type ScaffoldOptions } from "./types.js";

export function gitignoreText(): string {
  return `# Dependencies
node_modules/

# Build
dist/
build/
*.tsbuildinfo

# Test / coverage
coverage/
.vitest/
.nyc_output/

# Logs
*.log
npm-debug.log*
pnpm-debug.log*
yarn-debug.log*
yarn-error.log*

# Yarn (Berry): keep patches, plugins, releases, sdks and versions
.pnp.*
.yarn/*
!.yarn/patches
!.yarn/plugins
!.yarn/releases
!.yarn/sdks
!.yarn/versions

# Environment
.env
.env.*
!.env.example

# OS / editor
.DS_Store
Thumbs.db
*.swp
*.swo
.idea/
.vscode/
*.code-workspace

# Temp / misc
tmp/
temp/
*.tmp
*.tgz
`;
}

export function nvmrcText(): string {
  // Pin a concrete Node major for nvm / fnm / asdf; keep in sync with engines.node
  return "22\n";
}

export function prettierRcText(): string {
  return (
    JSON.stringify(
      {
        semi: true,
        singleQuote: false,
        trailingComma: "all",
        printWidth: 100,
        tabWidth: 2,
        useTabs: false,
        arrowParens: "always",
        endOfLine: "lf",
      },
      null,
      2,
    ) + "\n"
  );
}

export function prettierIgnoreText(): string {
  return `node_modules
dist
build
coverage
.vitest
.nyc_output
*.tsbuildinfo
package-lock.json
pnpm-lock.yaml
yarn.lock
bun.lock
bun.lockb
.yarn
.pnp.*
*.tgz
`;
}

export function eslintConfigText(): string {
  return `import eslint from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  eslintConfigPrettier,
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", ".yarn/**", ".pnp.*", "*.tgz"],
  },
);
`;
}

export function changelogText(opts: ScaffoldOptions): string {
  return `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Initial project scaffold via [ossready](https://github.com/YasinzHyper/ossready)

## [0.1.0] - ${opts.year}-01-01

### Added

- First public release placeholder — update the date when you ship
`;
}

export function packageJsonText(opts: ScaffoldOptions): string {
  const { name, description, license, githubOwner, packageManager } = opts;
  const author = opts.author?.trim();
  const licenseField = license === "mit" ? "MIT" : "Apache-2.0";
  const owner = githubOwner?.trim();
  const pkg: Record<string, unknown> = {
    name,
    version: "0.1.0",
    description,
    type: "module",
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    exports: {
      ".": {
        types: "./dist/index.d.ts",
        import: "./dist/index.js",
      },
    },
    files: ["dist", "LICENSE", "README.md", "CHANGELOG.md"],
    publishConfig: {
      access: "public",
    },
    scripts: {
      build: "tsc",
      // npm / pnpm / Yarn / Bun run this before pack and publish, so a publish
      // from a clean checkout (dist/ is git-ignored) still ships dist/.
      prepack: pmRun(packageManager, "build"),
      test: "vitest run",
      "test:coverage": "vitest run --coverage",
      lint: "eslint .",
      typecheck: "tsc --noEmit",
      format: "prettier --write .",
      "format:check": "prettier --check .",
    },
    engines: {
      node: ">=22.12",
    },
    keywords: [],
    // npm shows this on the package page, and `doctor --fix` / the init
    // prompts read it back as the copyright holder. Only an explicit --author
    // is written; the project-name fallback is not a person.
    ...(author ? { author } : {}),
    // Corepack reads this to run the pinned modern Yarn (Berry) release.
    ...(packageManager === "yarn" ? { packageManager: `yarn@${YARN_VERSION}` } : {}),
    license: licenseField,
    devDependencies: {
      "@eslint/js": "^9.17.0",
      "@types/node": "^22.20.5",
      "@vitest/coverage-v8": "^5.0.3",
      eslint: "^9.17.0",
      "eslint-config-prettier": "^9.1.0",
      prettier: "^3.4.2",
      typescript: "^5.7.2",
      "typescript-eslint": "^8.18.0",
      // Vitest 5 needs `vite` as a peer. npm, pnpm and bun install peers
      // automatically; Yarn does not, so yarn scaffolds list it explicitly.
      ...(packageManager === "yarn" ? { vite: "^8.0.0" } : {}),
      vitest: "^5.0.3",
    },
  };

  if (owner) {
    const repoUrl = `https://github.com/${owner}/${githubRepoName(name)}`;
    pkg.repository = {
      type: "git",
      url: `git+${repoUrl}.git`,
    };
    pkg.bugs = {
      url: `${repoUrl}/issues`,
    };
    pkg.homepage = `${repoUrl}#readme`;
  }

  return JSON.stringify(pkg, null, 2) + "\n";
}

/**
 * Yarn (Berry) config for yarn scaffolds. The node-modules linker keeps ESLint,
 * Vitest and TypeScript working without Plug'n'Play editor/SDK setup.
 */
export function yarnrcText(): string {
  return "nodeLinker: node-modules\n";
}

/**
 * Emit tsconfig.json already matching Prettier's json parser
 * (printWidth 100 keeps short include/exclude arrays on one line).
 * Do not use JSON.stringify here — it expands those arrays to multi-line
 * form and freshly scaffolded `format:check` fails.
 */
export function tsconfigText(): string {
  return `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "**/*.test.ts"]
}
`;
}

export {
  srcIndexText,
  vitestConfigText,
  srcTestText,
} from "./srcScaffold.js";
