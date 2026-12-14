import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { applyFix, planFix } from "../src/commands/fix.js";
import { initCommand } from "../src/commands/init.js";
import { findingsFor } from "../src/commands/sarif.js";
import { codeOfConductText, securityMdText } from "../src/templates/index.js";
import { findContactPlaceholders, isReservedEmailDomain } from "../src/utils/contacts.js";

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-contacts-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

async function contactsResult(files: Record<string, string>) {
  const dir = await repoWith(files);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "report-contacts");
  return { r, report, dir };
}

const PKG = JSON.stringify({ name: "sec-app", version: "0.1.0" });

describe("isReservedEmailDomain", () => {
  it("knows the RFC 2606 / 6761 documentation and test domains", () => {
    for (const d of ["example.com", "EXAMPLE.ORG", "example.net", "mail.example.com", "acme.example", "x.invalid", "a.test", "localhost", "dev.localhost"]) {
      expect(isReservedEmailDomain(d), d).toBe(true);
    }
  });

  it("does not flag real domains that merely look similar", () => {
    for (const d of ["acme.dev", "example.co", "examples.com", "myexample.com", "test.io", "contest.org", "invalid.dev"]) {
      expect(isReservedEmailDomain(d), d).toBe(false);
    }
  });
});

describe("findContactPlaceholders", () => {
  it("finds placeholder emails, Contributor Covenant fill-ins and OWNER links with their lines", () => {
    const text = [
      "# Code of Conduct",
      "Report to **conduct@example.com** or [INSERT CONTACT METHOD].",
      "Old: [INSERT EMAIL ADDRESS]",
      "[Report](https://github.com/OWNER/app/security/advisories/new) or https://github.com/<owner>/app/issues",
      "Real: mods@acme.dev, https://github.com/octocat/app",
    ].join("\n");
    expect(findContactPlaceholders(text)).toEqual([
      { line: 2, kind: "placeholder-email", value: "conduct@example.com" },
      { line: 2, kind: "placeholder-text", value: "[INSERT CONTACT METHOD]" },
      { line: 3, kind: "placeholder-text", value: "[INSERT EMAIL ADDRESS]" },
      { line: 4, kind: "placeholder-link", value: "github.com/OWNER/" },
      { line: 4, kind: "placeholder-link", value: "github.com/<owner>/" },
    ]);
  });

  it("ignores HTML comments but keeps line numbers after them", () => {
    const text = "<!--\nTODO: replace security@example.com\n-->\nsend to `sec@example.org`\n";
    expect(findContactPlaceholders(text)).toEqual([{ line: 4, kind: "placeholder-email", value: "sec@example.org" }]);
  });

  it("passes the files ossready writes with an owner or real emails", () => {
    expect(findContactPlaceholders(codeOfConductText({ name: "x", cocEmail: "", githubOwner: "octocat" }))).toEqual([]);
    expect(findContactPlaceholders(codeOfConductText({ name: "x", cocEmail: "mods@acme.dev" }))).toEqual([]);
    expect(findContactPlaceholders(securityMdText({ name: "x", githubOwner: "octocat" }))).toEqual([]);
    expect(
      findContactPlaceholders(securityMdText({ name: "x", githubOwner: "octocat", securityEmail: "sec@acme.dev" })),
    ).toEqual([]);
  });
});

describe("report-contacts doctor check", () => {
  it("does not run without a Code of Conduct or security policy", async () => {
    const { r, report } = await contactsResult({ "README.md": "# x\n" });
    expect(r).toBeUndefined();
    expect(report.reportContacts).toEqual({ status: "skipped", reason: "no Code of Conduct or security policy" });
    expect(formatDoctorReport(report)).toContain("Reporting contacts: skipped — no Code of Conduct or security policy");
  });

  it("passes real contacts and names the files it read", async () => {
    const { r, report } = await contactsResult({
      "CODE_OF_CONDUCT.md": codeOfConductText({ name: "x", cocEmail: "mods@acme.dev" }),
      ".github/SECURITY.md": securityMdText({ name: "x", githubOwner: "octocat" }),
    });
    expect(r).toMatchObject({ ok: true, foundAt: "CODE_OF_CONDUCT.md, .github/SECURITY.md" });
    expect(report.reportContacts).toEqual({
      status: "checked",
      files: ["CODE_OF_CONDUCT.md", ".github/SECURITY.md"],
      problems: [],
    });
    expect(formatDoctorReport(report)).toContain("✔ Real reporting contacts (no placeholders)");
  });

  it("reads a Code of Conduct named code-of-conduct.md", async () => {
    const { r } = await contactsResult({
      "code-of-conduct.md": "# CoC\n\nReport to [INSERT CONTACT METHOD].\n",
    });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain("code-of-conduct.md line 3: [INSERT CONTACT METHOD] is a template placeholder, not a contact");
  });

  it("fails on placeholders with file and line, in every output format", async () => {
    const { r, report } = await contactsResult({
      "docs/CODE_OF_CONDUCT.md": "# CoC\n\nReport to [INSERT CONTACT METHOD].\n",
      "SECURITY.md": securityMdText({ name: "x" }),
    });
    expect(r?.ok).toBe(false);
    expect(r?.level).toBe("recommended");
    expect(r?.detail).toContain("docs/CODE_OF_CONDUCT.md line 3: [INSERT CONTACT METHOD] is a template placeholder, not a contact");
    expect(r?.detail).toContain("SECURITY.md line 19: github.com/OWNER/ links a placeholder GitHub owner, not a real account");
    expect(r?.detail).toContain(
      "SECURITY.md line 21: security@example.com is a placeholder address on a reserved domain that never receives mail",
    );
    expect(formatDoctorReport(report)).toContain("⚠ Real reporting contacts — 3 placeholders:");
    expect(formatDoctorMarkdown(report)).toContain("report-contacts");
    const findings = findingsFor(r!, report);
    expect(findings.map((f) => [f.path, f.line])).toEqual([
      ["docs/CODE_OF_CONDUCT.md", 3],
      ["SECURITY.md", 19],
      ["SECURITY.md", 21],
    ]);
    expect(findings[0]?.message).not.toContain("`");
    const annotations = doctorAnnotations(report, { cwd: report.directory });
    expect(
      annotations.filter((a) => a.checkId === "report-contacts").map((a) => [a.command, a.file, a.line]),
    ).toEqual([
      ["warning", "docs/CODE_OF_CONDUCT.md", 3],
      ["warning", "SECURITY.md", 19],
      ["warning", "SECURITY.md", 21],
    ]);
  });

  it("fails --strict but not a plain run", async () => {
    const dir = await repoWith({ "CODE_OF_CONDUCT.md": "Email conduct@example.com\n" });
    const report = await runDoctor(dir, { check: "report-contacts" });
    expect(report.missingRequired).toBe(0);
    expect(report.missingRecommended).toBe(1);
  });

  it("can be filtered out like the other conditional checks", async () => {
    const dir = await repoWith({ "CODE_OF_CONDUCT.md": "Email conduct@example.com\n" });
    const report = await runDoctor(dir, { skip: "report-contacts" });
    expect(report.results.some((x) => x.id === "report-contacts")).toBe(false);
    expect(report.reportContacts).toMatchObject({ status: "skipped" });
  });
});

describe("doctor --fix and report-contacts", () => {
  it("replaces ossready's no-owner placeholders when the owner is known", async () => {
    const dir = await repoWith({
      "package.json": PKG,
      "CODE_OF_CONDUCT.md": codeOfConductText({ name: "sec-app", cocEmail: "conduct@example.com" }),
      "SECURITY.md": securityMdText({ name: "sec-app" }),
    });
    const plan = await applyFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(plan.reportContacts).toEqual([
      { path: "CODE_OF_CONDUCT.md", contact: "@octocat" },
      { path: "SECURITY.md", contact: "GitHub Security Advisories for octocat" },
    ]);
    expect(plan.skipped.some((s) => s.id === "report-contacts")).toBe(false);
    expect(await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8")).toBe(
      codeOfConductText({ name: "sec-app", cocEmail: "", githubOwner: "octocat" }),
    );
    expect(await readFile(join(dir, "SECURITY.md"), "utf8")).toBe(securityMdText({ name: "sec-app", githubOwner: "octocat" }));
    expect((await runDoctor(dir)).results.find((x) => x.id === "report-contacts")?.ok).toBe(true);
  });

  it("uses --coc-email and keeps a real security email from the no-owner block", async () => {
    const dir = await repoWith({
      "package.json": PKG,
      "CODE_OF_CONDUCT.md": codeOfConductText({ name: "sec-app", cocEmail: "conduct@example.com" }),
      "SECURITY.md": securityMdText({ name: "sec-app", securityEmail: "sec@acme.dev" }),
    });
    await applyFix(await runDoctor(dir), { githubOwner: "octocat", cocEmail: "mods@acme.dev" });
    expect(await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8")).toBe(
      codeOfConductText({ name: "sec-app", cocEmail: "mods@acme.dev" }),
    );
    expect(await readFile(join(dir, "SECURITY.md"), "utf8")).toBe(
      securityMdText({ name: "sec-app", githubOwner: "octocat", securityEmail: "sec@acme.dev" }),
    );
  });

  it("replaces the Code of Conduct placeholder with --coc-email even without an owner", async () => {
    const dir = await repoWith({
      "package.json": PKG,
      "CODE_OF_CONDUCT.md": codeOfConductText({ name: "sec-app", cocEmail: "conduct@example.com" }),
    });
    const plan = await applyFix(await runDoctor(dir), { cocEmail: "mods@acme.dev" });
    expect(plan.reportContacts).toEqual([{ path: "CODE_OF_CONDUCT.md", contact: "mods@acme.dev" }]);
    expect(await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8")).toContain("enforcement at **mods@acme.dev**.");
  });

  it("does not write in a dry run, and says how to pass the owner when it is unknown", async () => {
    const coc = codeOfConductText({ name: "sec-app", cocEmail: "conduct@example.com" });
    const dir = await repoWith({ "package.json": PKG, "CODE_OF_CONDUCT.md": coc });
    const dry = await applyFix(await runDoctor(dir), { githubOwner: "octocat", dryRun: true });
    expect(dry.reportContacts).toEqual([{ path: "CODE_OF_CONDUCT.md", contact: "@octocat" }]);
    expect(await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8")).toBe(coc);
    const plan = await planFix(await runDoctor(dir));
    expect(plan.reportContacts).toBeUndefined();
    expect(plan.skipped.find((s) => s.id === "report-contacts")?.reason).toBe(
      "could not infer the GitHub owner — pass --github-owner <you> (and --coc-email / --security-email) to replace the placeholder contacts in CODE_OF_CONDUCT.md",
    );
  });

  it("leaves placeholders it did not write for the maintainer", async () => {
    const dir = await repoWith({
      "package.json": PKG,
      "CODE_OF_CONDUCT.md": "# CoC\n\nReport to [INSERT CONTACT METHOD].\n",
      "SECURITY.md": "# Security\n\nMail security@example.org.\n",
    });
    const plan = await planFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(plan.reportContacts).toBeUndefined();
    expect(plan.skipped.find((s) => s.id === "report-contacts")?.reason).toMatch(
      /^edit CODE_OF_CONDUCT\.md and SECURITY\.md by hand: /,
    );
  });
});

describe("ossready init and report-contacts", () => {
  it("a scaffold with an owner and no --coc-email passes, without example.com contacts", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = join(await mkdtemp(join(tmpdir(), "ossready-contacts-init-")), "app");
    await initCommand(dir, { name: "app", githubOwner: "octocat" });
    const report = await runDoctor(dir);
    expect(report.results.find((x) => x.id === "report-contacts")?.ok).toBe(true);
    expect(await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8")).toContain(
      "(currently [@octocat](https://github.com/octocat))",
    );
  });
});
