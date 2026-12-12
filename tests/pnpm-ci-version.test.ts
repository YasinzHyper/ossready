import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as prettier from "prettier";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { doctorCommand, runDoctor } from "../src/commands/doctor.js";
import { inferScaffoldOptions, pinsPnpmVersion } from "../src/commands/fix.js";
import { initCommand } from "../src/commands/init.js";
import { runSync, syncCommand } from "../src/commands/sync.js";
import { ciWorkflowText, type ScaffoldOptions } from "../src/templates/index.js";

// pnpm/action-setup throws "Multiple versions of pnpm specified" when the
// workflow's `version:` input and package.json's `packageManager: pnpm@x`
// are both set and differ, so a pinned repo must get a CI workflow without it.

const CI = ".github/workflows/ci.yml";

const BASE: ScaffoldOptions = {
  name: "pnpm-lib",
  description: "pnpm lib",
  license: "mit",
  packageManager: "pnpm",
  year: 2026,
  copyrightHolder: "Octo",
  cocEmail: "",
  githubOwner: "octo",
};

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ossready-pnpm-ci-"));
}

async function setPackageManager(dir: string, packageManager: string): Promise<void> {
  const path = join(dir, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  await writeFile(path, `${JSON.stringify({ ...pkg, packageManager }, null, 2)}\n`, "utf8");
}

function setupStep(ci: string): string {
  const start = ci.indexOf("      - uses: actions/checkout@v7\n");
  const end = ci.indexOf("      - uses: actions/setup-node@v7");
  return ci.slice(start, end);
}

beforeEach(async () => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(await tempDir(), "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

describe("pinsPnpmVersion", () => {
  it("matches only a pnpm@<version> packageManager field", () => {
    expect(pinsPnpmVersion("pnpm@10.0.0")).toBe(true);
    expect(pinsPnpmVersion("pnpm@9.15.0+sha512.abc")).toBe(true);
    expect(pinsPnpmVersion("pnpm")).toBe(false);
    expect(pinsPnpmVersion("pnpm@")).toBe(false);
    expect(pinsPnpmVersion("yarn@4.18.1")).toBe(false);
    expect(pinsPnpmVersion(undefined)).toBe(false);
    expect(pinsPnpmVersion(10)).toBe(false);
  });
});

describe("pnpm CI template", () => {
  it("pins pnpm 9 with `version:` when package.json does not pin pnpm", () => {
    expect(setupStep(ciWorkflowText(BASE))).toBe(
      "      - uses: actions/checkout@v7\n      - uses: pnpm/action-setup@v6\n        with:\n          version: 9\n",
    );
  });

  it("leaves out `version:` when package.json pins pnpm in packageManager", async () => {
    const ci = ciWorkflowText({ ...BASE, pnpmPinnedInPackageJson: true });
    const step = setupStep(ci);
    expect(step).toContain("      - uses: pnpm/action-setup@v6\n");
    expect(step).toContain("# pnpm/action-setup reads the pnpm version from package.json's");
    expect(step).not.toMatch(/^\s+version:/m);
    expect(step).not.toContain("with:");
    expect(await prettier.check(ci, { parser: "yaml" })).toBe(true);
  });

  it("ignores the pin for other package managers", () => {
    for (const packageManager of ["npm", "yarn", "bun"] as const) {
      expect(ciWorkflowText({ ...BASE, packageManager, pnpmPinnedInPackageJson: true })).toBe(
        ciWorkflowText({ ...BASE, packageManager }),
      );
    }
  });
});

describe("pnpm packageManager pin in existing repos", () => {
  it("inferScaffoldOptions reports a pnpm@ packageManager pin", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "package.json"), '{ "name": "a", "packageManager": "pnpm@10.0.0" }\n');
    const { options } = await inferScaffoldOptions(dir);
    expect(options.packageManager).toBe("pnpm");
    expect(options.pnpmPinnedInPackageJson).toBe(true);

    await writeFile(join(dir, "package.json"), '{ "name": "a" }\n');
    await writeFile(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    expect((await inferScaffoldOptions(dir)).options.pnpmPinnedInPackageJson).toBeUndefined();
  });

  it("doctor --fix writes a ci.yml pnpm/action-setup can run", async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, "package.json"),
      '{ "name": "pinned-lib", "version": "1.0.0", "packageManager": "pnpm@10.0.0" }\n',
    );
    await writeFile(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await doctorCommand(dir, { fix: true, githubOwner: "octo" });
    const ci = await readFile(join(dir, CI), "utf8");
    expect(ci).toContain("      - uses: pnpm/action-setup@v6\n");
    expect(ci).not.toMatch(/^\s+version: 9$/m);
    const report = await runDoctor(dir);
    expect(report.results.find((r) => r.id === "managed-files")?.ok).toBe(true);
  });

  it("sync drops `version:` once a pnpm scaffold pins pnpm, and doctor flags it until then", async () => {
    const dir = await tempDir();
    await initCommand(dir, { name: "pnpm-lib", license: "mit", githubOwner: "octo", packageManager: "pnpm" });
    expect(await readFile(join(dir, CI), "utf8")).toContain("          version: 9\n");
    expect((await runSync(dir)).pending).toBe(0);

    // e.g. after `corepack use pnpm@10.0.0`
    await setPackageManager(dir, "pnpm@10.0.0");
    const before = await runSync(dir);
    const ci = before.files.find((f) => f.path === CI);
    expect(before.options.packageManager).toBe("pnpm");
    expect(ci).toMatchObject({ status: "outdated", pending: true });
    expect(ci?.diff).toContain("-          version: 9");
    expect((await runDoctor(dir)).results.find((r) => r.id === "managed-files")?.ok).toBe(false);

    await syncCommand(dir, { write: true });
    const synced = await readFile(join(dir, CI), "utf8");
    expect(synced).not.toMatch(/^\s+version: 9$/m);
    expect(synced).toContain("      - uses: pnpm/action-setup@v6\n");
    expect((await runSync(dir)).pending).toBe(0);
    expect((await runDoctor(dir)).results.find((r) => r.id === "managed-files")?.ok).toBe(true);
  });
});
