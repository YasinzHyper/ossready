import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { initCommand } from "../src/commands/init.js";
import { findingsFor } from "../src/commands/sarif.js";
import {
  checkMarkdownLinks,
  findMarkdownLinks,
  formatLinkProblem,
  githubSlug,
  isExternalLink,
  markdownAnchors,
} from "../src/utils/markdownLinks.js";

afterEach(() => {
  vi.restoreAllMocks();
});

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-readme-links-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

async function linksResult(files: Record<string, string>) {
  const dir = await repoWith(files);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "readme-links");
  return { r, report, dir };
}

describe("Markdown link finder", () => {
  it("finds inline links, images, reference definitions and HTML attributes with their lines", () => {
    const text = [
      "# Title",
      "",
      "See [the guide](docs/guide.md) and ![logo](<assets/my logo.png> \"Logo\").",
      '<p align="center"><img src="assets/banner.svg" alt=""></p>',
      "[api]: ./docs/api.md#usage",
      "Parens: [wiki](docs/a_(b).md).",
    ].join("\n");
    expect(findMarkdownLinks(text)).toEqual([
      { line: 3, target: "docs/guide.md" },
      { line: 3, target: "assets/my logo.png" },
      { line: 4, target: "assets/banner.svg", html: true },
      { line: 5, target: "./docs/api.md#usage" },
      { line: 6, target: "docs/a_(b).md" },
    ]);
  });

  it("skips fenced code, inline code and HTML comments, keeping line numbers", () => {
    const text = [
      "```md",
      "[in fence](nope.md)",
      "```",
      "`[in code](nope2.md)` <!-- [in comment](nope3.md) -->",
      "~~~",
      "![tilde fence](nope4.png)",
      "~~~",
      "[real](real.md)",
    ].join("\n");
    expect(findMarkdownLinks(text)).toEqual([{ line: 8, target: "real.md" }]);
  });

  it("treats URLs with a scheme and protocol-relative URLs as external", () => {
    for (const t of ["https://x.dev", "mailto:a@b.dev", "//cdn.example/x.png", "HTTP://X", ""]) {
      expect(isExternalLink(t), t).toBe(true);
    }
    for (const t of ["docs/a.md", "./a", "/a", "#top", "../../issues"]) expect(isExternalLink(t), t).toBe(false);
  });
});

describe("GitHub heading anchors", () => {
  it("slugs headings like github-slugger", () => {
    expect(githubSlug("Persistent `--check` / `--skip` via project config")).toBe(
      "persistent---check----skip-via-project-config",
    );
    expect(githubSlug("What's new in **v2.0**?")).toBe("whats-new-in-v20");
    expect(githubSlug("[Install](https://x.dev) it")).toBe("install-it");
    expect(githubSlug("Markdown Tools [![][AL]](https://x.dev)")).toBe("markdown-tools-");
    expect(githubSlug("Überblick & Ünïcode")).toBe("überblick--ünïcode");
    expect(githubSlug("Use <code>npx</code> <kbd>now</kbd>")).toBe("use-npx-now");
    expect(githubSlug("a < b > c")).toBe("a--b--c");
  });

  it("collects ATX, setext and HTML headings, numbers repeats, and reads id/name anchors", () => {
    const anchors = markdownAnchors(
      [
        "# Usage",
        "## Usage",
        "Setext title",
        "------------",
        "## snake_case_option",
        '<a name="legacy-anchor"></a>',
        '<h2 id="custom">Html heading</h2>',
        "```",
        "# not a heading",
        "```",
      ].join("\n"),
    );
    for (const a of ["usage", "usage-1", "setext-title", "snake_case_option", "legacy-anchor", "custom", "html-heading"]) {
      expect(anchors.has(a), a).toBe(true);
    }
    expect(anchors.has("not-a-heading")).toBe(false);
  });
});

describe("checkMarkdownLinks", () => {
  it("reports missing files, wrong case and unknown anchors, and skips links above the repo root", async () => {
    const dir = await repoWith({
      "docs/guide.md": "# Guide\n\n## Usage\n",
      "LICENSE": "MIT\n",
      "assets/logo.svg": "<svg/>",
    });
    const readme = [
      "# Demo",
      "",
      "## Install",
      "",
      "[ok](docs/guide.md#usage) [dir](docs/) [lic](/LICENSE) [img](assets/logo.svg?raw=true) [top](#install)",
      "[case](docs/Guide.md) [gone](CONTRIBUTING.md) [anchor](docs/guide.md#setup) [self](#instal)",
      "[issues](../../issues) [actions](../../actions) [ext](https://example.com/missing.md)",
      "[line](LICENSE#L1) [encoded](docs/guide%2Emd)",
    ].join("\n");
    const { links, problems } = await checkMarkdownLinks(dir, "README.md", readme);
    expect(links).toBe(11);
    expect(problems).toEqual([
      { kind: "case", line: 6, target: "docs/Guide.md", path: "docs/Guide.md", actual: "docs/guide.md" },
      { kind: "missing", line: 6, target: "CONTRIBUTING.md", path: "CONTRIBUTING.md" },
      { kind: "anchor", line: 6, target: "docs/guide.md#setup", path: "docs/guide.md", fragment: "setup" },
      { kind: "anchor", line: 6, target: "#instal", path: "README.md", fragment: "instal" },
    ]);
    expect(problems.map(formatLinkProblem)).toEqual([
      "line 6: docs/Guide.md does not exist; the file is docs/guide.md (GitHub paths are case-sensitive)",
      "line 6: CONTRIBUTING.md does not exist",
      "line 6: docs/guide.md#setup matches no heading or anchor in docs/guide.md",
      "line 6: #instal matches no heading or anchor in README.md",
    ]);
  });

  it("resolves links relative to a README in docs/ or .github/", async () => {
    const dir = await repoWith({ "LICENSE": "MIT\n", "docs/usage.md": "# Usage\n" });
    const { problems } = await checkMarkdownLinks(dir, "docs/README.md", "[l](../LICENSE) [u](usage.md) [x](./nope.md)");
    expect(problems.map(formatLinkProblem)).toEqual(["line 1: ./nope.md (docs/nope.md) does not exist"]);
  });

  it("does not check #fragments in HTML attributes (all-contributors tables use them as labels)", async () => {
    const dir = await repoWith({});
    const { problems } = await checkMarkdownLinks(dir, "README.md", '<a href="#code-octocat" title="Code">💻</a>');
    expect(problems).toEqual([]);
  });
});

describe("doctor readme-links check", () => {
  it("passes a README whose links resolve", async () => {
    const { r, report } = await linksResult({
      "README.md": "# Demo\n\nSee [CONTRIBUTING.md](CONTRIBUTING.md) and the [license](LICENSE).\n",
      "CONTRIBUTING.md": "# Contributing\n",
      "LICENSE": "MIT\n",
    });
    expect(r).toMatchObject({ ok: true, foundAt: "README.md", level: "recommended", group: "readme-links" });
    expect(report.readmeLinks).toEqual({ status: "checked", file: "README.md", links: 2, problems: [] });
    expect(formatDoctorReport(report)).toContain("✔ README links resolve (2 relative links)");
  });

  it("is skipped without a README, or when the README is not Markdown", async () => {
    const none = await linksResult({ "LICENSE": "MIT\n" });
    expect(none.r).toBeUndefined();
    expect(none.report.readmeLinks).toEqual({ status: "skipped", reason: "no README" });
    expect(formatDoctorReport(none.report)).toContain("README links: skipped — no README");
    expect(formatDoctorMarkdown(none.report)).toContain("README links (`readme-links`)");
    const rst = await linksResult({ "README.rst": "See `docs <docs/missing.rst>`_\n" });
    expect(rst.r).toBeUndefined();
    expect(rst.report.readmeLinks).toEqual({ status: "skipped", reason: "README.rst is not Markdown" });
  });

  it("fails on broken links and points SARIF and annotations at the README line", async () => {
    const { r, report, dir } = await linksResult({
      "README.md": "# Demo\n\nRead the [guide](docs/guide.md).\n\n![Screenshot](assets/screen.png)\n",
    });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toBe(
      "README.md line 3: docs/guide.md does not exist; README.md line 5: assets/screen.png does not exist. " +
        "Create the missing files or fix the links, so the README has no 404s on GitHub.",
    );
    const text = formatDoctorReport(report);
    expect(text).toContain("README links (README.md, recommended):");
    expect(text).toContain("⚠ README links resolve — 2 broken links:");
    expect(findingsFor(r!, report)).toEqual([
      expect.objectContaining({ path: "README.md", line: 3, key: "missing:3:docs/guide.md" }),
      expect.objectContaining({ path: "README.md", line: 5, key: "missing:5:assets/screen.png" }),
    ]);
    const annotations = doctorAnnotations(report, { cwd: dir }).filter((a) => a.checkId === "readme-links");
    expect(annotations.map((a) => [a.file, a.line])).toEqual([
      ["README.md", 3],
      ["README.md", 5],
    ]);
  });

  it("checks a README found in .github/", async () => {
    const { r } = await linksResult({ ".github/README.md": "[c](../CONTRIBUTING.md)\n" });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(".github/README.md line 1: ../CONTRIBUTING.md (CONTRIBUTING.md) does not exist");
  });

  it("is report-only under doctor --fix", async () => {
    const dir = await repoWith({ "README.md": "[gone](gone.md)\n" });
    const plan = await planFix(await runDoctor(dir), {});
    expect(plan.skipped.find((s) => s.id === "readme-links")?.reason).toContain(
      "create the missing files or fix the README links: README.md line 1: gone.md does not exist",
    );
  });

  it("can be selected and filtered out like other checks", async () => {
    const dir = await repoWith({ "README.md": "[gone](gone.md)\n" });
    const only = await runDoctor(dir, { check: "readme-links" });
    expect(only.results.map((x) => x.id)).toEqual(["readme-links"]);
    const skipped = await runDoctor(dir, { skip: "readme-links" });
    expect(skipped.results.some((x) => x.id === "readme-links")).toBe(false);
    expect(skipped.readmeLinks).toMatchObject({ status: "skipped" });
  });

  it("passes on a fresh ossready init scaffold", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = join(await mkdtemp(join(tmpdir(), "ossready-readme-links-init-")), "app");
    await initCommand(dir, { name: "app", githubOwner: "octocat" });
    const report = await runDoctor(dir);
    expect(report.results.find((x) => x.id === "readme-links")).toMatchObject({ ok: true });
    expect(report.readmeLinks).toMatchObject({ status: "checked", problems: [] });
  });

  it("passes on ossready itself", async () => {
    const report = await runDoctor(process.cwd());
    expect(report.results.find((x) => x.id === "readme-links")).toMatchObject({ ok: true });
  });
});
