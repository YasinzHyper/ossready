import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { evaluateInstallScripts } from "../src/commands/packageJson.js";
import { packageJsonText } from "../src/templates/package.js";

const BASE = {
  name: "lib-tool",
  version: "1.0.0",
  description: "x",
  license: "MIT",
  files: ["dist"],
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
};

async function installScriptsResult(pkg: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "ossready-install-scripts-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ ...BASE, ...pkg }, null, 2) + "\n", "utf8");
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "pkg-install-scripts");
  if (!r) throw new Error("pkg-install-scripts did not run");
  return { r, report };
}

describe("doctor: pkg-install-scripts", () => {
  it("passes without install scripts (prepare, prepack and build are fine)", async () => {
    const { r } = await installScriptsResult({
      scripts: { build: "tsc", prepare: "husky", prepack: "npm run build", test: "vitest run" },
    });
    expect(r).toMatchObject({ ok: true, level: "recommended", foundAt: "package.json (no install scripts)" });
  });

  it("passes without a scripts object at all", () => {
    expect(evaluateInstallScripts({ name: "x" })).toEqual({
      ok: true,
      foundAt: "package.json (no install scripts)",
    });
  });

  it("fails on the classic postinstall husky hook and points at prepare", async () => {
    const { r, report } = await installScriptsResult({
      scripts: { postinstall: "husky install" },
      devDependencies: { husky: "^9.0.0" },
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('"postinstall": "husky install" runs husky on every machine that installs this package');
    expect(r.detail).toContain('move it to "prepare"');
    expect(r.detail).toContain("pnpm 10+ and Bun skip dependency install scripts");
    expect(formatDoctorReport(report)).toContain("⚠ No install scripts for consumers");
  });

  it.each([
    ["simple-git-hooks", "simple-git-hooks"],
    ["npx lefthook install", "lefthook"],
    ["patch-package", "patch-package"],
    ["lerna bootstrap", "lerna"],
  ])("names the development tool in %j", (command, tool) => {
    const r = evaluateInstallScripts({ scripts: { postinstall: command } });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(`runs ${tool} on every machine`);
  });

  it("flags building on install and suggests building in prepack instead", () => {
    for (const command of ["npm run build", "tsc -p tsconfig.build.json"]) {
      const r = evaluateInstallScripts({ scripts: { build: "tsc", install: command } });
      expect(r.ok, command).toBe(false);
      expect(r.detail).toContain("builds on the consumer's machine");
      expect(r.detail).toContain('build in "prepack"');
    }
  });

  it("flags other install scripts (telemetry, thank-you banners) generically", () => {
    const r = evaluateInstallScripts({
      scripts: { preinstall: "node ./scripts/check-env.js", postinstall: "node ./scripts/thanks.js" },
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('"preinstall": "node ./scripts/check-env.js" runs on every machine that installs this package from npm');
    expect(r.detail).toContain('"postinstall": "node ./scripts/thanks.js"');
  });

  it.each(["node-gyp rebuild", "prebuild-install || node-gyp rebuild", "node-gyp-build", "node-pre-gyp install --fallback-to-build", "cmake-js compile"])(
    "passes a native addon build: %j",
    (command) => {
      expect(evaluateInstallScripts({ scripts: { install: command } })).toEqual({
        ok: true,
        foundAt: "package.json#scripts.install (native addon build)",
      });
    },
  );

  it("still flags a dev tool next to a native addon build", () => {
    const r = evaluateInstallScripts({ scripts: { install: "node-gyp rebuild", postinstall: "husky install" } });
    expect(r.ok).toBe(false);
    expect(r.detail).not.toContain("node-gyp");
    expect(r.detail).toContain('"postinstall": "husky install"');
  });

  it("ignores empty install scripts", () => {
    expect(evaluateInstallScripts({ scripts: { postinstall: "  " } }).ok).toBe(true);
  });

  it("does not run for private packages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ossready-install-scripts-"));
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ ...BASE, private: true, scripts: { postinstall: "husky install" } }),
      "utf8",
    );
    const report = await runDoctor(dir);
    expect(report.results.some((x) => x.id === "pkg-install-scripts")).toBe(false);
  });

  it.each(["npm", "pnpm", "yarn", "bun"] as const)("a fresh %s scaffold's package.json passes", (pm) => {
    const pkg = JSON.parse(
      packageJsonText({
        name: "demo",
        description: "d",
        license: "mit",
        packageManager: pm,
        githubOwner: "octo",
        year: 2026,
      } as Parameters<typeof packageJsonText>[0]),
    ) as Record<string, unknown>;
    expect(evaluateInstallScripts(pkg)).toEqual({ ok: true, foundAt: "package.json (no install scripts)" });
  });
});
