import { access, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BADGES_START, detectBadges, runBadges } from "../src/commands/badges.js";
import { inferScaffoldOptions } from "../src/commands/fix.js";
import { initCommand } from "../src/commands/init.js";

async function makeTempDir() {
  return mkdtemp(join(tmpdir(), "ossready-"));
}

describe("ossready init", () => {
  it("creates expected scaffold files in a temp directory", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, {
      name: "demo-app",
      description: "A demo application",
      license: "mit",
      packageManager: "npm",
    });

    const expected = [
      "LICENSE",
      "README.md",
      "SECURITY.md",
      "SUPPORT.md",
      "CODE_OF_CONDUCT.md",
      ".gitignore",
      ".nvmrc",
      ".editorconfig",
      ".ossreadyrc",
      "eslint.config.js",
      "package.json",
      "tsconfig.json",
      "vitest.config.ts",
      "CONTRIBUTING.md",
      "CHANGELOG.md",
      "src/index.ts",
      "src/index.test.ts",
      ".github/workflows/ci.yml",
      ".github/workflows/release.yml",
      ".github/workflows/codeql.yml",
      ".github/workflows/dependency-review.yml",
      ".github/workflows/scorecard.yml",
      ".github/workflows/stale.yml",
      ".github/workflows/publish.yml",
      ".github/ISSUE_TEMPLATE/bug_report.yml",
      ".github/ISSUE_TEMPLATE/feature_request.yml",
      ".github/ISSUE_TEMPLATE/config.yml",
      ".github/PULL_REQUEST_TEMPLATE.md",
      ".github/CODEOWNERS",
      ".github/dependabot.yml",
      ".github/FUNDING.yml",
      "CITATION.cff",
    ];

    for (const rel of expected) {
      const content = await readFile(join(dir, rel), "utf8");
      expect(content.length).toBeGreaterThan(0);
    }

    const nvmrc = await readFile(join(dir, ".nvmrc"), "utf8");
    expect(nvmrc.trim()).toBe("22");

    const security = await readFile(join(dir, "SECURITY.md"), "utf8");
    expect(security).toContain("demo-app");
    expect(security).toMatch(/vulnerabilit/i);

    const support = await readFile(join(dir, "SUPPORT.md"), "utf8");
    expect(support).toContain("demo-app");
    expect(support).toMatch(/support/i);
    expect(support).toContain("SECURITY.md");

    const coc = await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8");
    expect(coc).toContain("Contributor Covenant");
    expect(coc).toContain("demo-app");
    expect(coc).toContain("conduct@example.com");

    const contributing = await readFile(join(dir, "CONTRIBUTING.md"), "utf8");
    expect(contributing).toContain("CODE_OF_CONDUCT.md");

    const ci = await readFile(join(dir, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("- run: npm install");
    expect(ci).not.toContain("- run: npm ci");
    // cache: npm must not be a setup-node with: key (comment may mention it)
    expect(ci).not.toMatch(/^\s+cache: npm\s*$/m);
    expect(ci).toMatch(/lockfile/i);
    expect(ci).toContain("- run: npm run lint");
    expect(ci).toContain("- run: npm run format:check");

    const editorconfig = await readFile(join(dir, ".editorconfig"), "utf8");
    expect(editorconfig).toContain("root = true");
    expect(editorconfig).toContain("indent_size = 2");
    expect(editorconfig).toContain("end_of_line = lf");

    const ossreadyrc = JSON.parse(await readFile(join(dir, ".ossreadyrc"), "utf8"));
    expect(ossreadyrc).toEqual({
      $schema:
        "https://raw.githubusercontent.com/YasinzHyper/ossready/main/schema/ossreadyrc.schema.json",
    });

    const codeql = await readFile(join(dir, ".github/workflows/codeql.yml"), "utf8");
    expect(codeql).toContain("github/codeql-action");
    expect(codeql).toContain("javascript-typescript");
    expect(codeql).toContain("security-events: write");

    const depReview = await readFile(
      join(dir, ".github/workflows/dependency-review.yml"),
      "utf8",
    );
    expect(depReview).toContain("actions/dependency-review-action@v5");
    expect(depReview).toContain("pull_request");
    expect(depReview).toContain("contents: read");

    const scorecard = await readFile(
      join(dir, ".github/workflows/scorecard.yml"),
      "utf8",
    );
    expect(scorecard).toContain("ossf/scorecard-action@v2.6.0");
    expect(scorecard).toContain("publish_results: true");
    expect(scorecard).toContain("id-token: write");
    expect(scorecard).toContain("permissions: read-all");

    const stale = await readFile(
      join(dir, ".github/workflows/stale.yml"),
      "utf8",
    );
    expect(stale).toContain("actions/stale@v11");
    expect(stale).toContain('cron: "37 1 * * *"');
    expect(stale).toContain("issues: write");
    expect(stale).toContain("pull-requests: write");
    expect(stale).toContain("exempt-all-milestones: true");

    const publish = await readFile(
      join(dir, ".github/workflows/publish.yml"),
      "utf8",
    );
    expect(publish).toContain("name: Publish");
    expect(publish).toContain("types: [published]");
    expect(publish).toContain("id-token: write");
    expect(publish).toContain("npm publish --access public --provenance");
    expect(publish).toContain("secrets.NPM_TOKEN");

    const dependabot = await readFile(join(dir, ".github/dependabot.yml"), "utf8");
    expect(dependabot).toContain("package-ecosystem: npm");
    expect(dependabot).toContain("interval: weekly");
    expect(dependabot).toContain("production-dependencies:");
    expect(dependabot).toContain("development-dependencies:");
    expect(dependabot).toContain("dependency-type: production");
    expect(dependabot).toContain("dependency-type: development");
    expect(dependabot).toContain("package-ecosystem: github-actions");
    expect(dependabot).toMatch(/groups:\n\s+github-actions:\n\s+patterns:\n\s+- "\*"/);
    expect(dependabot).toContain('dependency-name: "@types/node"');
    expect(dependabot).toContain("version-update:semver-major");

    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.name).toBe("demo-app");
    expect(pkg.scripts.build).toBeDefined();
    expect(pkg.scripts.test).toContain("vitest");
    expect(pkg.scripts.lint).toBe("eslint .");
    expect(pkg.scripts.typecheck).toBe("tsc --noEmit");
    expect(pkg.devDependencies?.vitest).toBeDefined();
    expect(pkg.devDependencies?.eslint).toBeDefined();
    expect(pkg.publishConfig?.access).toBe("public");
    expect(pkg.files).toContain("CHANGELOG.md");
    expect(pkg.engines?.node).toBe(">=22.12");

    const year = String(new Date().getFullYear());
    const license = await readFile(join(dir, "LICENSE"), "utf8");
    expect(license).toContain(year);
    expect(license).toContain("demo-app");
    expect(license).toContain("MIT License");

    const readme = await readFile(join(dir, "README.md"), "utf8");
    expect(readme).toContain("# demo-app");
    // The managed badge block sits right after the H1, before the description.
    expect(readme.startsWith(`# demo-app\n\n${BADGES_START}\n`)).toBe(true);
    expect(readme.indexOf("<!-- ossready:badges:end -->")).toBeLessThan(readme.indexOf("A demo application"));
    expect(readme).toContain("A demo application");
    expect(readme).toContain("Code of Conduct");
    expect(readme).toContain("CodeQL");
    expect(readme).toContain("Dependency Review");
    expect(readme).toContain("OpenSSF Scorecard");
    expect(readme).toContain("Stale workflow");
    expect(readme).toContain("FUNDING.yml");
    expect(readme).toContain("CITATION.cff");
    expect(readme).toContain("SUPPORT.md");
    expect(readme).toContain("npm Publish");
    expect(readme).toContain("EditorConfig");
    expect(readme).toContain("ESLint");
    expect(readme).toContain(".nvmrc");
  });

  it("scaffolds the README badge block exactly as `ossready badges` builds it", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, { name: "badge-app", githubOwner: "octo", license: "apache-2.0" });
    const readme = await readFile(join(dir, "README.md"), "utf8");

    const detected = await detectBadges(dir, { noGitConfig: true });
    expect(detected).toMatchObject({ owner: "octo", repo: "badge-app", needsOwner: [] });
    expect(detected.badges.map((b) => b.id)).toEqual([
      "ci",
      "npm-version",
      "npm-downloads",
      "license",
      "scorecard",
      "codeql",
    ]);
    expect(readme.startsWith(`# badge-app\n\n${detected.markdown}\n\nA production-ready`)).toBe(true);
    expect(readme).toContain(
      "[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-yellow.svg)](LICENSE)",
    );
    expect(readme).toContain(
      "[![CI](https://github.com/octo/badge-app/actions/workflows/ci.yml/badge.svg)](https://github.com/octo/badge-app/actions/workflows/ci.yml)",
    );
    expect(readme).not.toContain("OWNER");

    // `badges --write` on a fresh scaffold is a no-op.
    const again = await runBadges(dir, { noGitConfig: true, write: true });
    expect(again.readme).toMatchObject({ action: "unchanged", written: false });
    expect(await readFile(join(dir, "README.md"), "utf8")).toBe(readme);
  });

  it("uses --coc-email in CODE_OF_CONDUCT.md", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, {
      name: "coc-app",
      cocEmail: "mods@example.org",
      license: "mit",
    });

    const coc = await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8");
    expect(coc).toContain("mods@example.org");
    expect(coc).toContain("coc-app");
    expect(coc).not.toContain("conduct@example.com");
  });

  it("uses --author as LICENSE copyright holder", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, {
      name: "authored-app",
      author: "Jane Doe",
      license: "mit",
    });

    const year = String(new Date().getFullYear());
    const license = await readFile(join(dir, "LICENSE"), "utf8");
    expect(license).toContain(`Copyright (c) ${year} Jane Doe`);
    expect(license).not.toMatch(/Copyright \(c\) \d+ authored-app/);
  });

  it("writes --author to package.json so doctor --fix infers the same holder", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, {
      name: "authored-pkg",
      author: "  Jane Doe  ",
      license: "mit",
    });

    const raw = await readFile(join(dir, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    expect(pkg.author).toBe("Jane Doe");
    // npm's conventional order: keywords, author, license
    const keys = Object.keys(pkg);
    expect(keys.indexOf("author")).toBe(keys.indexOf("keywords") + 1);
    expect(keys.indexOf("license")).toBe(keys.indexOf("author") + 1);

    const { options } = await inferScaffoldOptions(dir);
    expect(options.author).toBe("Jane Doe");
    expect(options.copyrightHolder).toBe("Jane Doe");
  });

  it("omits package.json author when --author is not given", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, { name: "anon-pkg", license: "mit" });

    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(pkg).not.toHaveProperty("author");
  });

  it("writes Apache-2.0 license when requested", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, {
      name: "apache-demo",
      license: "apache-2.0",
    });
    const year = String(new Date().getFullYear());
    const license = await readFile(join(dir, "LICENSE"), "utf8");
    expect(license).toContain("Apache License");
    expect(license).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
    expect(license).toContain(`Copyright ${year} apache-demo`);
  });

  it("refuses non-empty directory without --force", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, "existing.txt"), "keep me", "utf8");

    await expect(
      initCommand(dir, { name: "blocked", force: false }),
    ).rejects.toThrow(/not empty/i);
  });

  it("overwrites with --force", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, "README.md"), "old content", "utf8");
    await initCommand(dir, {
      name: "forced-app",
      description: "forced",
      force: true,
    });
    const readme = await readFile(join(dir, "README.md"), "utf8");
    expect(readme).toContain("# forced-app");
    expect(readme).not.toBe("old content");
  });

  it("dry-run plans files without writing anything", async () => {
    const dir = await makeTempDir();
    await initCommand(dir, {
      name: "dry-demo",
      description: "dry run only",
      dryRun: true,
    });

    const entries = await readdir(dir);
    expect(entries).toEqual([]);

    await expect(access(join(dir, "package.json"))).rejects.toThrow();
    await expect(access(join(dir, "LICENSE"))).rejects.toThrow();
  });

  it("dry-run still validates license and package manager", async () => {
    const dir = await makeTempDir();
    await expect(
      initCommand(dir, {
        name: "bad-license",
        license: "gpl-3.0",
        dryRun: true,
      }),
    ).rejects.toThrow(/Invalid --license/i);

    await expect(
      initCommand(dir, {
        name: "bad-pm",
        packageManager: "deno",
        dryRun: true,
      }),
    ).rejects.toThrow(/Invalid --package-manager/i);
  });
});
