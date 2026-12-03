import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { doctorCommand, runDoctor } from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { githubRepoFromUrl, gitRemoteUrls } from "../src/utils/github.js";

const LINKS = {
  repository: { type: "git", url: "git+https://github.com/octo/links-lib.git" },
  bugs: { url: "https://github.com/octo/links-lib/issues" },
  homepage: "https://github.com/octo/links-lib#readme",
};

const BASE = {
  name: "links-lib",
  version: "1.0.0",
  description: "x",
  license: "MIT",
  files: ["dist"],
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
  engines: { node: ">=22.12" },
};

/** A temp repo with package.json and, optionally, a .git/config with these remotes. */
async function repo(pkg: Record<string, unknown>, remotes?: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-pkg-links-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ ...BASE, ...pkg }, null, 2) + "\n", "utf8");
  if (remotes) {
    await mkdir(join(dir, ".git"));
    const sections = Object.entries(remotes).map(
      ([name, url]) => `[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${name}/*\n`,
    );
    await writeFile(
      join(dir, ".git", "config"),
      `[core]\n\trepositoryformatversion = 0\n\tbare = false\n${sections.join("")}[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n`,
      "utf8",
    );
  }
  return dir;
}

async function linksResult(pkg: Record<string, unknown>, remotes?: Record<string, string>) {
  const dir = await repo(pkg, remotes);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "pkg-links");
  if (!r) throw new Error("pkg-links did not run");
  return { r, report, dir };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("doctor: pkg-links points at the right repository", () => {
  it("passes when the links match the origin remote (https, ssh, case and .git ignored)", async () => {
    for (const url of [
      "https://github.com/octo/links-lib.git",
      "https://github.com/Octo/Links-Lib",
      "git@github.com:octo/links-lib.git",
      "ssh://git@github.com/octo/links-lib.git",
    ]) {
      const { r } = await linksResult(LINKS, { origin: url });
      expect(r.ok, url).toBe(true);
    }
  });

  it("passes without a .git directory, or when no remote is on github.com", async () => {
    expect((await linksResult(LINKS)).r.ok).toBe(true);
    expect((await linksResult(LINKS, { origin: "https://gitlab.com/someone/else.git" })).r.ok).toBe(true);
    expect((await linksResult(LINKS, { origin: "git@github-work:someone/else.git" })).r.ok).toBe(true);
  });

  it("fails when repository names another GitHub repo than the origin remote", async () => {
    const { r } = await linksResult(LINKS, { origin: "https://github.com/new-owner/links-lib.git" });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(
      '"repository" is github.com/octo/links-lib but the origin git remote is github.com/new-owner/links-lib',
    );
    expect(r.detail).toContain("npm publish --provenance");
    expect(r.detail).toContain('update "repository", "bugs" and "homepage"');
  });

  it("passes in a fork clone whose upstream remote is the package's repository", async () => {
    const { r } = await linksResult(LINKS, {
      origin: "https://github.com/contributor/links-lib.git",
      upstream: "https://github.com/octo/links-lib.git",
    });
    expect(r.ok).toBe(true);
  });

  it("names the first GitHub remote when there is no origin", async () => {
    const { r } = await linksResult(LINKS, { mirror: "https://github.com/elsewhere/copy.git" });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("the mirror git remote is github.com/elsewhere/copy");
  });

  it("fails when bugs or homepage point at a different repo than repository", async () => {
    const { r } = await linksResult({
      ...LINKS,
      bugs: "https://github.com/template-org/starter/issues",
      homepage: "https://github.com/template-org/starter#readme",
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toBe(
      '"bugs" points at github.com/template-org/starter but "repository" is github.com/octo/links-lib; ' +
        '"homepage" points at github.com/template-org/starter but "repository" is github.com/octo/links-lib',
    );
  });

  it("does not compare links that are not GitHub repo URLs", async () => {
    const { r } = await linksResult(
      { ...LINKS, homepage: "https://links-lib.dev", bugs: { email: "a@b.c", url: "https://example.com/issues" } },
      { origin: "https://github.com/octo/links-lib.git" },
    );
    expect(r.ok).toBe(true);
    // A monorepo package: links into a subdirectory of the same repo.
    const mono = await linksResult(
      {
        repository: { type: "git", url: "https://github.com/octo/mono.git", directory: "packages/links-lib" },
        bugs: "https://github.com/octo/mono/issues",
        homepage: "https://github.com/octo/mono/tree/main/packages/links-lib#readme",
      },
      { origin: "git@github.com:octo/mono.git" },
    );
    expect(mono.r.ok).toBe(true);
  });

  it("reports missing links first, without comparing the rest", async () => {
    const { r } = await linksResult(
      { repository: LINKS.repository },
      { origin: "https://github.com/someone/else.git" },
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('add "bugs", "homepage" to package.json');
    expect(r.detail).not.toContain("someone/else");
  });

  it("--fix leaves wrong links alone and says to edit them by hand", async () => {
    const { report, dir } = await linksResult(LINKS, { origin: "https://github.com/new-owner/links-lib.git" });
    const before = await readFile(join(dir, "package.json"), "utf8");
    const plan = await planFix(report);
    expect(plan.packageJson).toBeUndefined();
    const skipped = plan.skipped.find((s) => s.id === "pkg-links");
    expect(skipped?.reason).toContain("edit package.json by hand (existing links are never changed)");
    expect(skipped?.reason).toContain("the origin git remote is github.com/new-owner/links-lib");

    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await doctorCommand(dir, { fix: true, json: true });
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(before);
  });
});

describe("gitRemoteUrls / githubRepoFromUrl", () => {
  it("lists every remote in file order", async () => {
    const dir = await repo({}, { origin: "git@github.com:a/b.git", upstream: "https://github.com/c/d" });
    expect(await gitRemoteUrls(dir)).toEqual([
      { name: "origin", url: "git@github.com:a/b.git" },
      { name: "upstream", url: "https://github.com/c/d" },
    ]);
    expect(await gitRemoteUrls(await repo({}))).toEqual([]);
  });

  it("parses owner and repo from the URL shapes package.json and git use", () => {
    expect(githubRepoFromUrl("git+https://github.com/octo/x.js.git")).toEqual({ owner: "octo", repo: "x.js" });
    expect(githubRepoFromUrl("github:octo/x")).toEqual({ owner: "octo", repo: "x" });
    expect(githubRepoFromUrl("https://github.com/octo/x/issues")).toEqual({ owner: "octo", repo: "x" });
    expect(githubRepoFromUrl("https://gitlab.com/octo/x")).toBeUndefined();
  });
});
