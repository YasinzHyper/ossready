import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDoctor } from "../src/commands/doctor.js";
import { initCommand, isValidProjectName } from "../src/commands/init.js";
import { inferPromptDefaults, promptInitFlags } from "../src/prompts.js";
import { npmNameProblem, suggestNpmName } from "../src/utils/npmName.js";

async function tempDir(prefix = "ossready-npm-name-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("npm package name rules", () => {
  it.each([
    "my-lib",
    "my.lib",
    "my_lib",
    "lib2",
    "@octo/my-lib",
    "@octo-org/lib.js",
    "test", // node:test is only reachable with the node: prefix, so npm allows it
    "x".repeat(214),
  ])("accepts %j", (name) => {
    expect(npmNameProblem(name)).toBeUndefined();
    expect(isValidProjectName(name)).toBe(true);
  });

  it.each([
    ["", "empty"],
    [" my-lib", "spaces"],
    ["MyLib", "capital letters"],
    ["@Octo/lib", "capital letters"],
    [".hidden", "period"],
    ["_private", "underscore"],
    ["@octo/.lib", "period or underscore"],
    ["node_modules", "reserved"],
    ["favicon.ico", "reserved"],
    ["http", "core module"],
    ["fs", "core module"],
    ["wow!", "~ ' ! ( ) *"],
    ["(lib)", "~ ' ! ( ) *"],
    ["my lib", "capital letters|URL-safe"],
    ["a/b", "URL-safe"],
    ["@scope", "@scope/name"],
    ["@a/b/c", "@scope/name"],
    ["café", "URL-safe"],
    ["x".repeat(215), "214"],
    [".", "period"],
    ["..", "period"],
  ])("rejects %j", (name, reason) => {
    expect(npmNameProblem(name)).toMatch(new RegExp(reason.replace(/[()*]/g, "\\$&")));
    expect(isValidProjectName(name)).toBe(false);
  });

  it("suggests a valid name from a folder-style name", () => {
    expect(suggestNpmName("MyLib")).toBe("mylib");
    expect(suggestNpmName("My Cool Lib")).toBe("my-cool-lib");
    expect(suggestNpmName("Café Lib")).toBe("cafe-lib");
    expect(suggestNpmName("@Octo/My Lib")).toBe("@octo/my-lib");
    expect(suggestNpmName("_private")).toBe("private");
    expect(suggestNpmName("http")).toBeUndefined();
    expect(suggestNpmName("!!!")).toBeUndefined();
  });
});

describe("ossready init: project names npm would refuse", () => {
  it("rejects a capitalised --name with npm's reason and a suggestion, before writing anything", async () => {
    const dir = await tempDir();
    await expect(initCommand(dir, { name: "MyLib", yes: true })).rejects.toThrow(
      'Invalid project name "MyLib": npm would reject it because it contains capital letters. Pass --name mylib',
    );
    await expect(access(join(dir, "package.json"))).rejects.toThrow();
  });

  it("rejects a name taken from a capitalised directory and points at --name", async () => {
    const parent = await tempDir();
    const dir = join(parent, "My Project");
    await expect(initCommand(dir, { yes: true })).rejects.toThrow(
      /"My Project" \(from the directory name\): npm would reject it because it contains capital letters\. Pass --name my-project/,
    );
    await expect(access(dir)).rejects.toThrow();

    vi.spyOn(console, "log").mockImplementation(() => {});
    await initCommand(dir, { yes: true, name: "my-project" });
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.name).toBe("my-project");
  });

  it("still scaffolds scoped names", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = await tempDir();
    await initCommand(dir, { yes: true, name: "@octo/my-lib" });
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.name).toBe("@octo/my-lib");
  });

  it("prompt defaults to a valid name for a capitalised folder and re-asks on invalid input", async () => {
    const parent = await tempDir();
    const dir = join(parent, "My Lib");
    await mkdir(dir);
    expect((await inferPromptDefaults(dir, {})).name).toBe("my-lib");

    const input = new PassThrough();
    const output = new PassThrough();
    let text = "";
    output.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
    });
    input.end(["BadName", ...Array<string>(12).fill("")].map((a) => `${a}\n`).join(""));
    const result = await promptInitFlags(dir, {}, { input, output, terminal: false }, {});
    expect(text).toContain('Invalid project name "BadName": npm would reject it because it contains capital letters. Try "badname".');
    expect(result.name).toBe("my-lib");
  });
});

describe("doctor pkg-name-version: unpublishable names", () => {
  it("fails with npm's reason and a suggestion", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "My-Lib", version: "1.0.0" }), "utf8");
    const report = await runDoctor(dir);
    const r = report.results.find((x) => x.id === "pkg-name-version");
    expect(r).toMatchObject({
      ok: false,
      detail: '"name" (My-Lib) cannot be published: npm rejects it because it contains capital letters; use e.g. "my-lib"',
    });
  });

  it("passes valid unscoped and scoped names", async () => {
    for (const name of ["my-lib", "@octo/my-lib"]) {
      const dir = await tempDir();
      await writeFile(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }), "utf8");
      const report = await runDoctor(dir);
      expect(report.results.find((x) => x.id === "pkg-name-version")?.ok).toBe(true);
    }
  });
});
