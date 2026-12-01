import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDoctor } from "../src/commands/doctor.js";
import { initCommand } from "../src/commands/init.js";
import { runSync } from "../src/commands/sync.js";
import { githubRepoName } from "../src/utils/github.js";

const FILES_WITH_URLS = [
  "README.md",
  "package.json",
  "SECURITY.md",
  "SUPPORT.md",
  "CITATION.cff",
  ".github/ISSUE_TEMPLATE/config.yml",
];

async function makeTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ossready-scoped-"));
}

async function scaffold(githubOwner?: string): Promise<string> {
  const dir = await makeTempDir();
  await initCommand(dir, {
    name: "@octo/my-lib",
    description: "Scoped demo",
    license: "mit",
    packageManager: "npm",
    githubOwner,
    yes: true,
  });
  return dir;
}

beforeEach(async () => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(await makeTempDir(), "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("githubRepoName", () => {
  it("drops the npm scope and leaves unscoped names alone", () => {
    expect(githubRepoName("@octo/my-lib")).toBe("my-lib");
    expect(githubRepoName("  @octo/my-lib ")).toBe("my-lib");
    expect(githubRepoName("my-lib")).toBe("my-lib");
    expect(githubRepoName("@octo")).toBe("@octo");
  });
});

describe("ossready init with a scoped package name", () => {
  it("points every GitHub URL at the unscoped repo name", async () => {
    const dir = await scaffold("octo");
    for (const file of FILES_WITH_URLS) {
      const text = await readFile(join(dir, file), "utf8");
      expect(text, file).not.toMatch(/github\.com\/[^/\s]+\/@/);
      expect(text, file).toContain("github.com/octo/my-lib");
    }

    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.name).toBe("@octo/my-lib");
    expect(pkg.repository.url).toBe("git+https://github.com/octo/my-lib.git");
    expect(pkg.bugs.url).toBe("https://github.com/octo/my-lib/issues");
    expect(pkg.homepage).toBe("https://github.com/octo/my-lib#readme");

    const cff = await readFile(join(dir, "CITATION.cff"), "utf8");
    expect(cff).toContain('title: "@octo/my-lib"');
    expect(cff).toContain('repository-code: "https://github.com/octo/my-lib"');

    // npm links keep the scope; only GitHub repo URLs drop it.
    const readme = await readFile(join(dir, "README.md"), "utf8");
    expect(readme).toContain("https://www.npmjs.com/package/@octo/my-lib");
    expect(readme).toContain("# @octo/my-lib");
  });

  it("uses the unscoped name in placeholder URLs without an owner", async () => {
    const dir = await scaffold();
    for (const file of ["SECURITY.md", "SUPPORT.md", "CITATION.cff", ".github/ISSUE_TEMPLATE/config.yml"]) {
      const text = await readFile(join(dir, file), "utf8");
      expect(text, file).not.toMatch(/github\.com\/[^/\s]+\/@/);
      expect(text, file).toMatch(/github\.com\/(OWNER|YOUR_GITHUB_USERNAME)\/my-lib/);
    }
  });

  it("is in sync and fully ready straight after init", async () => {
    const dir = await scaffold("octo");
    const sync = await runSync(dir);
    expect(sync.options.githubOwner).toBe("octo");
    expect(sync.pending).toBe(0);

    const report = await runDoctor(dir);
    expect(report.passed).toBe(report.total);
  });
});
