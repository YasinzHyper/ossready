import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runDoctor } from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { parseCitationFields } from "../src/commands/packageJson.js";
import { citationCffText } from "../src/templates/citation.js";

const BASE = {
  name: "cite-me",
  version: "1.2.0",
  description: "x",
  license: "MIT",
  repository: { type: "git", url: "git+https://github.com/acme/cite-me.git" },
  files: ["dist"],
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
};

const CFF_HEAD = `cff-version: 1.2.0
message: "If you use this software, please cite it using the metadata from this file."
title: "cite-me"
type: software
authors:
  - name: "Ada"
`;

async function citationResult(cff: string | undefined, pkg: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ossready-citation-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ ...BASE, ...pkg }, null, 2) + "\n", "utf8");
  if (cff !== undefined) await writeFile(join(dir, "CITATION.cff"), cff, "utf8");
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "pkg-citation");
  if (!r) throw new Error("pkg-citation did not run");
  return { r, report, dir };
}

describe("parseCitationFields", () => {
  it("reads top-level version, license and repository-code, quoted or not, ignoring comments", () => {
    expect(
      parseCitationFields(
        `${CFF_HEAD}version: "1.2.0" # bumped by release\nlicense: MIT\nrepository-code: 'https://github.com/acme/cite-me'\n# version: 9.9.9\n`,
      ),
    ).toEqual({ version: "1.2.0", license: "MIT", "repository-code": "https://github.com/acme/cite-me" });
  });

  it("ignores nested keys such as a reference's version", () => {
    const text = `${CFF_HEAD}preferred-citation:\n  type: software\n  version: 0.1.0\n  license: GPL-3.0\n`;
    expect(parseCitationFields(text)).toEqual({});
  });

  it("reads a single-entry license list, but not a multi-license one", () => {
    expect(parseCitationFields(`${CFF_HEAD}license:\n  - Apache-2.0\nversion: 1.0.0\n`)).toEqual({
      license: "Apache-2.0",
      version: "1.0.0",
    });
    expect(parseCitationFields(`${CFF_HEAD}license:\n  - MIT\n  - Apache-2.0\n`)).toEqual({});
    expect(parseCitationFields(`${CFF_HEAD}license: [MIT, Apache-2.0]\n`)).toEqual({});
  });

  it("handles CRLF line endings and a BOM", () => {
    expect(parseCitationFields(`\uFEFFversion: 2.0.0\r\nlicense: MIT\r\n`)).toEqual({ version: "2.0.0", license: "MIT" });
  });
});

describe("doctor: pkg-citation", () => {
  it("passes without a CITATION.cff", async () => {
    const { r } = await citationResult(undefined);
    expect(r).toMatchObject({ ok: true, level: "recommended", group: "package-json", foundAt: "package.json (no CITATION.cff)" });
  });

  it("passes when the fields match (v-prefixed versions and SPDX case included)", async () => {
    const { r } = await citationResult(
      `${CFF_HEAD}version: v1.2.0\nlicense: mit\nrepository-code: "https://github.com/Acme/cite-me"\n`,
    );
    expect(r).toMatchObject({ ok: true, foundAt: "CITATION.cff" });
  });

  it("passes when CITATION.cff leaves the fields out (the ossready template has no version)", async () => {
    const { r } = await citationResult(citationCffText({ name: "cite-me", license: "mit", githubOwner: "acme" }));
    expect(r.ok).toBe(true);
  });

  it("fails when the version drifted from package.json", async () => {
    const { r } = await citationResult(`${CFF_HEAD}version: 1.0.0\ndate-released: 2026-01-01\n`);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('CITATION.cff "version" is 1.0.0 but package.json is 1.2.0');
    expect(r.detail).toContain('"date-released"');
  });

  it("fails on a license mismatch, but does not compare SPDX expressions", async () => {
    const { r } = await citationResult(`${CFF_HEAD}license: Apache-2.0\n`);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('CITATION.cff "license" is Apache-2.0 but package.json says MIT');
    const expr = await citationResult(`${CFF_HEAD}license: Apache-2.0\n`, { license: "(MIT OR Apache-2.0)" });
    expect(expr.r.ok).toBe(true);
  });

  it("fails when repository-code points at another GitHub repository", async () => {
    const { r } = await citationResult(`${CFF_HEAD}repository-code: "https://github.com/template-org/starter"\n`);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(
      'CITATION.cff "repository-code" is github.com/template-org/starter but package.json "repository" is github.com/acme/cite-me',
    );
  });

  it("reports every mismatch in one detail", async () => {
    const { r } = await citationResult(
      `${CFF_HEAD}version: 0.9.0\nlicense: GPL-3.0-only\nrepository-code: https://github.com/old/name\n`,
    );
    expect(r.detail?.split("; CITATION.cff").length).toBe(3);
  });

  it("does not run for private packages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ossready-citation-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ ...BASE, private: true }), "utf8");
    await writeFile(join(dir, "CITATION.cff"), `${CFF_HEAD}version: 0.0.1\n`, "utf8");
    const report = await runDoctor(dir);
    expect(report.results.find((x) => x.id === "pkg-citation")).toBeUndefined();
  });

  it("is report-only under --fix and never touches CITATION.cff", async () => {
    const { report } = await citationResult(`${CFF_HEAD}version: 1.0.0\n`);
    const plan = await planFix(report);
    expect(plan.create).not.toContain("CITATION.cff");
    const skipped = plan.skipped.find((s) => s.id === "pkg-citation");
    expect(skipped?.reason).toMatch(/^edit CITATION\.cff by hand: CITATION\.cff "version" is 1\.0\.0/);
  });
});
