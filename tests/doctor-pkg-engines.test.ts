import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { initCommand } from "../src/commands/init.js";
import { PACKAGE_MANAGERS } from "../src/templates/types.js";

const BASE = {
  name: "lib-tool",
  version: "1.0.0",
  description: "x",
  license: "MIT",
  files: ["dist"],
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
};

async function enginesResult(node: string | undefined, extra: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ossready-engines-"));
  const pkg = node === undefined ? BASE : { ...BASE, engines: { node } };
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");
  for (const [file, text] of Object.entries(extra)) await writeFile(join(dir, file), text, "utf8");
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "pkg-engines");
  if (!r) throw new Error("pkg-engines did not run");
  return { r, report };
}

describe("doctor: pkg-engines", () => {
  it("still fails when engines.node is missing", async () => {
    const { r } = await enginesResult(undefined);
    expect(r).toMatchObject({ ok: false, level: "recommended" });
    expect(r.detail).toContain('"engines": { "node": ">=22.12" }');
  });

  it("passes a valid range without a version manager file", async () => {
    const { r } = await enginesResult(">=22.12");
    expect(r).toMatchObject({ ok: true, foundAt: "package.json" });
  });

  it.each(["22+", ">=22,<25", "node >= 22", "lts"])("fails %j, which npm cannot read", async (range) => {
    const { r, report } = await enginesResult(range);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(`"engines": { "node": "${range}" } is not a semver range npm understands`);
    expect(r.detail).toContain("EBADENGINE");
    expect(formatDoctorReport(report)).toContain("⚠ package.json engines.node");
  });

  it("passes when .nvmrc pins a Node the range allows", async () => {
    const { r } = await enginesResult(">=22.12", { ".nvmrc": "22\n" });
    expect(r).toMatchObject({ ok: true, foundAt: "package.json (>=22.12, matches .nvmrc 22)" });
  });

  it("fails when .nvmrc pins an older major than engines.node allows", async () => {
    const { r } = await enginesResult(">=22.12", { ".nvmrc": "20\n" });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('.nvmrc pins Node 20, which "engines.node" (>=22.12) does not allow');
    expect(r.detail).toContain("nvm use");
    expect(r.detail).toContain("node-version-file");
  });

  it("fails on a patch below the minimum and on a major above an upper bound", async () => {
    expect((await enginesResult(">=22.12", { ".nvmrc": "v22.11.0\n" })).r.ok).toBe(false);
    expect((await enginesResult("^20 || ^22", { ".node-version": "24\n" })).r.detail).toContain(
      '.node-version pins Node 24, which "engines.node" (^20 || ^22) does not allow',
    );
  });

  it("reports both files when both disagree", async () => {
    const { r } = await enginesResult(">=22.12", { ".nvmrc": "18\n", ".node-version": "20.1.0\n" });
    expect(r.detail).toContain(".nvmrc pins Node 18");
    expect(r.detail).toContain(".node-version pins Node 20.1.0");
  });

  it("does not compare aliases such as lts/* or node", async () => {
    expect((await enginesResult(">=22.12", { ".nvmrc": "lts/*\n" })).r).toMatchObject({ ok: true, foundAt: "package.json" });
    expect((await enginesResult(">=22.12", { ".node-version": "node\n" })).r.ok).toBe(true);
  });

  it.each(PACKAGE_MANAGERS)("passes on a fresh %s scaffold (.nvmrc and engines.node agree)", async (pm) => {
    const parent = await mkdtemp(join(tmpdir(), "ossready-engines-init-"));
    const dir = join(parent, "demo");
    await initCommand(dir, { yes: true, packageManager: pm, githubOwner: "octo" });
    const nvmrc = (await readFile(join(dir, ".nvmrc"), "utf8")).trim();
    const report = await runDoctor(dir);
    const r = report.results.find((x) => x.id === "pkg-engines");
    expect(r).toMatchObject({ ok: true, foundAt: `package.json (>=22.12, matches .nvmrc ${nvmrc})` });
  });
});
