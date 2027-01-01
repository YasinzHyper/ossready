import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { findingsFor } from "../src/commands/sarif.js";
import { bugReportTemplate, featureRequestTemplate, issueTemplateConfigText } from "../src/templates/github.js";
import {
  analyzeIssueConfig,
  analyzeIssueForm,
  analyzeMarkdownTemplate,
  checkIssueTemplateRules,
} from "../src/utils/issueTemplates.js";

const DIR = ".github/ISSUE_TEMPLATE";

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-issue-templates-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

async function templateResult(files: Record<string, string>) {
  const dir = await repoWith(files);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "issue-template-rules");
  return { r, report, dir };
}

const kinds = (problems: { kind: string }[]) => problems.map((p) => p.kind);

/** The bug report example from GitHub's "Syntax for issue forms" page. */
const GITHUB_EXAMPLE_FORM = [
  "name: Bug Report",
  "description: File a bug report.",
  'title: "[Bug]: "',
  'labels: ["bug", "triage"]',
  'projects: ["octo-org/1", "octo-org/44"]',
  "assignees:",
  "  - octocat",
  "type: bug",
  "body:",
  "  - type: markdown",
  "    attributes:",
  "      value: |",
  "        Thanks for taking the time to fill out this bug report!",
  "  - type: input",
  "    id: contact",
  "    attributes:",
  "      label: Contact Details",
  "      placeholder: ex. email@example.com",
  "    validations:",
  "      required: false",
  "  - type: textarea",
  "    id: what-happened",
  "    attributes:",
  "      label: What happened?",
  '      value: "A bug happened!"',
  "    validations:",
  "      required: true",
  "  - type: dropdown",
  "    id: version",
  "    attributes:",
  "      label: Version",
  "      options:",
  "        - 1.0.2 (Default)",
  "        - 1.0.3 (Edge)",
  "      default: 0",
  "  - type: checkboxes",
  "    id: terms",
  "    attributes:",
  "      label: Code of Conduct",
  "      options:",
  "        - label: I agree to follow this project's Code of Conduct",
  "          required: true",
  "  - type: upload",
  "    id: screenshots",
  "    attributes:",
  "      label: Upload screenshots",
].join("\n");

describe("analyzeIssueForm", () => {
  it("accepts GitHub's documented example form", () => {
    expect(analyzeIssueForm(GITHUB_EXAMPLE_FORM)).toEqual({ name: "Bug Report", nameLine: 1, problems: [] });
  });

  it("accepts body items written at the key's indentation, comments, a document start and block scalars", () => {
    const text = [
      "# Managed by someone",
      "---",
      "name: 'Feature request' # quoted",
      "description: >-",
      "  Suggest an idea",
      "  for this project",
      "body:",
      "- type: markdown",
      "  attributes:",
      "    value: |",
      "      name: not a top-level key",
      "      body: neither",
      "-",
      "  type: textarea",
      "  attributes:",
      "    label: Idea",
    ].join("\n");
    expect(analyzeIssueForm(text)).toEqual({ name: "Feature request", nameLine: 3, problems: [] });
  });

  it("accepts the forms ossready scaffolds", () => {
    expect(analyzeIssueForm(bugReportTemplate()).problems).toEqual([]);
    expect(analyzeIssueForm(featureRequestTemplate()).problems).toEqual([]);
  });

  it("flags missing name, description and body", () => {
    const { problems } = analyzeIssueForm("title: '[bug] '\nlabels: [bug]\n");
    expect(kinds(problems)).toEqual(["missing-key", "missing-key", "missing-key"]);
    expect(problems.map((p) => p.message.match(/`(\w+)`/)?.[1])).toEqual(["name", "description", "body"]);
    expect(problems.every((p) => p.line === undefined)).toBe(true);
  });

  it("flags empty name and description, and names of 3 characters or fewer", () => {
    const empty = analyzeIssueForm('name: ""\ndescription: ~\nbody:\n  - type: input\n    attributes:\n      label: A\n');
    expect(empty.problems).toEqual([
      expect.objectContaining({ kind: "empty-value", line: 1 }),
      expect.objectContaining({ kind: "empty-value", line: 2 }),
    ]);
    expect(empty.name).toBeUndefined();
    const short = analyzeIssueForm("name: Bug\ndescription: d\nbody:\n  - type: input\n    attributes:\n      label: A\n");
    expect(short.problems).toEqual([expect.objectContaining({ kind: "short-name", line: 1 })]);
    expect(short.problems[0]!.message).toContain("longer than 3 characters");
    expect(analyzeIssueForm("name: Bugs\ndescription: d\nbody:\n  - type: input\n    attributes:\n      label: A\n").problems).toEqual([]);
  });

  it("flags top-level keys issue forms do not allow", () => {
    const { problems } = analyzeIssueForm(
      "name: Bug report\nabout: old Markdown key\ndescription: d\nbody:\n  - type: input\n    attributes:\n      label: A\n",
    );
    expect(problems).toEqual([expect.objectContaining({ kind: "unknown-key", line: 2 })]);
    expect(problems[0]!.message).toContain("`about`");
  });

  it("flags an empty body and a body that is not a list", () => {
    expect(analyzeIssueForm("name: Bug report\ndescription: d\nbody: []\n").problems).toEqual([
      expect.objectContaining({ kind: "empty-body", line: 3 }),
    ]);
    expect(analyzeIssueForm("name: Bug report\ndescription: d\nbody:\n").problems).toEqual([
      expect.objectContaining({ kind: "empty-body", line: 3 }),
    ]);
    expect(analyzeIssueForm("name: Bug report\ndescription: d\nbody:\n  type: input\n").problems).toEqual([
      expect.objectContaining({ kind: "empty-body", line: 3 }),
    ]);
  });

  it("flags a body with only markdown fields", () => {
    const text = [
      "name: Question",
      "description: Ask us",
      "body:",
      "  - type: markdown",
      "    attributes:",
      "      value: Please use Discussions.",
      "  - type: markdown",
      "    attributes:",
      "      value: Thanks!",
    ].join("\n");
    const { problems } = analyzeIssueForm(text);
    expect(problems).toEqual([expect.objectContaining({ kind: "markdown-only-body", line: 3 })]);
    expect(problems[0]!.message).toContain("at least one input field");
  });

  it("flags fields without a supported type or the attribute GitHub requires", () => {
    const text = [
      "name: Bug report",
      "description: d",
      "body:",
      "  - attributes:", // 4: no type
      "      label: A",
      "  - type: text", // 6: unsupported type
      "    attributes:",
      "      label: B",
      "  - type: textarea", // 9: no attributes
      "  - type: input", // 10
      "    attributes:",
      "      description: no label", // 12
      "  - type: markdown", // 13
      "    attributes:",
      "      label: markdown needs value",
      "  - type: dropdown",
      "    attributes:",
      '      label: ""', // 18: empty label
    ].join("\n");
    const { problems } = analyzeIssueForm(text);
    expect(problems.map((p) => [p.kind, p.line])).toEqual([
      ["missing-type", 4],
      ["invalid-type", 6],
      ["missing-attribute", 9],
      ["missing-attribute", 11],
      ["missing-attribute", 14],
      ["missing-attribute", 18],
    ]);
    expect(problems[1]!.message).toContain("body[1] type `text` is not one GitHub supports");
    expect(problems[3]!.message).toContain("body[3] (input) has no `attributes.label`");
    expect(problems[4]!.message).toContain("`attributes.value`");
  });

  it("flags duplicate and malformed ids", () => {
    const text = [
      "name: Bug report",
      "description: d",
      "body:",
      "  - type: input",
      "    id: version",
      "    attributes:",
      "      label: Version",
      "  - type: input",
      "    id: version",
      "    attributes:",
      "      label: Other version",
      "  - type: input",
      '    id: "node version"',
      "    attributes:",
      "      label: Node",
      "  - type: input",
      "    id: node_version-2",
      "    attributes:",
      "      label: Node 2",
    ].join("\n");
    const { problems } = analyzeIssueForm(text);
    expect(problems.map((p) => [p.kind, p.line])).toEqual([
      ["duplicate-id", 9],
      ["invalid-id", 13],
    ]);
    expect(problems[0]!.message).toContain("already used on line 5");
  });

  it("does not check a body written as a flow sequence field by field", () => {
    expect(analyzeIssueForm("name: Bug report\ndescription: d\nbody: [{type: input}]\n").problems).toEqual([]);
  });
});

describe("analyzeMarkdownTemplate", () => {
  it("accepts front matter with name and about (GitHub's example)", () => {
    const text = [
      "---",
      "name: 🐞 Bug",
      "about: File a bug/issue",
      "title: '[BUG] <title>'",
      "labels: Bug, Needs Triage",
      "assignees: ''",
      "",
      "---",
      "",
      "### Current Behavior:",
    ].join("\n");
    expect(analyzeMarkdownTemplate(text)).toEqual({ name: "🐞 Bug", nameLine: 2, problems: [] });
  });

  it("accepts CRLF line endings and a byte order mark", () => {
    expect(analyzeMarkdownTemplate("\uFEFF---\r\nname: Bug report\r\nabout: Report a bug\r\n---\r\nBody\r\n").problems).toEqual([]);
  });

  it("flags a template without front matter", () => {
    const { problems } = analyzeMarkdownTemplate("## Describe the bug\n\n---\n");
    expect(problems).toEqual([expect.objectContaining({ kind: "no-front-matter", line: 1 })]);
  });

  it("flags front matter that is never closed", () => {
    expect(analyzeMarkdownTemplate("---\nname: Bug report\nabout: x\n").problems).toEqual([
      expect.objectContaining({ kind: "unclosed-front-matter", line: 1 }),
    ]);
  });

  it("flags missing or empty name and about", () => {
    const missing = analyzeMarkdownTemplate("---\ntitle: '[bug]'\n---\n");
    expect(kinds(missing.problems)).toEqual(["missing-key", "missing-key"]);
    const empty = analyzeMarkdownTemplate("---\nname: Bug report\nabout: ''\n---\n");
    expect(empty.problems).toEqual([expect.objectContaining({ kind: "empty-value", line: 3 })]);
    const short = analyzeMarkdownTemplate("---\nname: Bug\nabout: Report a bug\n---\n");
    expect(short.problems).toEqual([expect.objectContaining({ kind: "short-name", line: 2 })]);
  });
});

describe("analyzeIssueConfig", () => {
  it("accepts GitHub's example config and the one ossready scaffolds", () => {
    const text = [
      "blank_issues_enabled: false",
      "contact_links:",
      "  - name: GitHub Community Support",
      "    url: https://github.com/orgs/community/discussions",
      "    about: Please ask and answer questions here.",
      "  - name: GitHub Security Bug Bounty",
      "    url: https://bounty.github.com/",
      "    about: Please report security vulnerabilities here.",
    ].join("\n");
    expect(analyzeIssueConfig(text)).toEqual([]);
    expect(analyzeIssueConfig(issueTemplateConfigText({ name: "lib", githubOwner: "octocat" }))).toEqual([]);
    expect(analyzeIssueConfig("blank_issues_enabled: true\ncontact_links: []\n")).toEqual([]);
    expect(analyzeIssueConfig("# only comments\n")).toEqual([]);
  });

  it("flags blank_issues_enabled values that are not booleans", () => {
    expect(analyzeIssueConfig('blank_issues_enabled: "false"\n')).toEqual([
      expect.objectContaining({ kind: "invalid-blank-issues", line: 1 }),
    ]);
    expect(analyzeIssueConfig("blank_issues_enabled: 0\n")).toEqual([
      expect.objectContaining({ kind: "invalid-blank-issues", line: 1 }),
    ]);
    expect(analyzeIssueConfig("blank_issues_enabled:\n")[0]!.message).toContain("is empty");
  });

  it("flags contact links without name, url or about, and non-http(s) urls", () => {
    const text = [
      "blank_issues_enabled: false",
      "contact_links:",
      "  - name: Chat",
      "    url: https://discord.gg/example",
      "  - name: Email",
      "    url: mailto:help@example.com",
      "    about: Write to us",
      "  - url: https://example.com",
      "    about: No name",
    ].join("\n");
    const problems = analyzeIssueConfig(text);
    expect(problems.map((p) => [p.kind, p.line])).toEqual([
      ["invalid-contact-link", 3],
      ["invalid-contact-url", 6],
      ["invalid-contact-link", 8],
    ]);
    expect(problems[0]!.message).toContain("contact_links[0] has no `about`");
    expect(problems[1]!.message).toContain("mailto:help@example.com");
    expect(problems[2]!.message).toContain("contact_links[2] has no `name`");
  });
});

describe("checkIssueTemplateRules", () => {
  it("skips without a .github/ISSUE_TEMPLATE folder or without templates in it", async () => {
    expect(await checkIssueTemplateRules(await repoWith({ "README.md": "# hi\n" }))).toEqual({
      status: "skipped",
      reason: "no .github/ISSUE_TEMPLATE folder",
    });
    expect(await checkIssueTemplateRules(await repoWith({ [`${DIR}/README.md`]: "How to write templates\n" }))).toEqual({
      status: "skipped",
      reason: "no templates or config.yml in .github/ISSUE_TEMPLATE",
    });
  });

  it("reads forms, then Markdown templates, then the config, and flags duplicate names across them", async () => {
    const dir = await repoWith({
      [`${DIR}/b.md`]: "---\nname: Bug report\nabout: Old template\n---\n",
      [`${DIR}/a.yaml`]: bugReportTemplate(),
      [`${DIR}/config.yaml`]: "blank_issues_enabled: yes\n",
      [`${DIR}/notes.txt`]: "not a template\n",
    });
    const status = await checkIssueTemplateRules(dir);
    expect(status).toEqual({
      status: "checked",
      dir: DIR,
      templates: [`${DIR}/a.yaml`, `${DIR}/b.md`],
      config: `${DIR}/config.yaml`,
      problems: [expect.objectContaining({ file: `${DIR}/b.md`, line: 2, kind: "duplicate-name" })],
    });
    if (status.status === "checked") expect(status.problems[0]!.message).toContain(`also used by ${DIR}/a.yaml`);
  });

  it("checks a folder that only has config.yml", async () => {
    const status = await checkIssueTemplateRules(await repoWith({ [`${DIR}/config.yml`]: "blank_issues_enabled: false\n" }));
    expect(status).toEqual({ status: "checked", dir: DIR, templates: [], config: `${DIR}/config.yml`, problems: [] });
  });
});

describe("doctor issue-template-rules check", () => {
  it("passes the templates ossready scaffolds", async () => {
    const { r, report } = await templateResult({
      [`${DIR}/bug_report.yml`]: bugReportTemplate(),
      [`${DIR}/feature_request.yml`]: featureRequestTemplate(),
      [`${DIR}/config.yml`]: issueTemplateConfigText({ name: "lib", githubOwner: "octocat" }),
    });
    expect(r).toMatchObject({ ok: true, level: "recommended", foundAt: `${DIR} (3 files)` });
    expect(formatDoctorReport(report)).toContain("✔ Issue templates GitHub can show (3 files)");
  });

  it("is skipped, and not counted, without templates", async () => {
    const { r, report } = await templateResult({ "README.md": "# hi\n" });
    expect(r).toBeUndefined();
    expect(report.issueTemplateRules).toEqual({ status: "skipped", reason: "no .github/ISSUE_TEMPLATE folder" });
    expect(formatDoctorReport(report)).toContain("Issue templates: skipped — no .github/ISSUE_TEMPLATE folder");
    expect(formatDoctorMarkdown(report)).toContain("- Issue templates (`issue-template-rules`): no .github/ISSUE_TEMPLATE folder");
  });

  it("fails while the required issue-templates check passes, and reports every problem with its file and line", async () => {
    const { r, report } = await templateResult({
      [`${DIR}/bug.md`]: "## Describe the bug\n",
      [`${DIR}/question.yml`]: "name: Question\ndescription: Ask\nbody:\n  - type: markdown\n    attributes:\n      value: Use Discussions\n",
    });
    expect(report.results.find((x) => x.id === "issue-templates")?.ok).toBe(true);
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(`${DIR}/question.yml line 3: \`body\` has only \`markdown\` fields`);
    expect(r?.detail).toContain(`${DIR}/bug.md line 1: has no YAML front matter`);
    expect(r?.detail).toContain("GitHub leaves templates it cannot read out of the New issue chooser");
    expect(report.missingRecommended).toBeGreaterThan(0);
    const text = formatDoctorReport(report);
    expect(text).toContain("Issue templates (.github/ISSUE_TEMPLATE, recommended):");
    expect(text).toContain("⚠ Issue templates GitHub can show — 2 problems:");
    expect(formatDoctorMarkdown(report)).toContain("| ⚠️ | Issue templates GitHub can show (`issue-template-rules`) | recommended |");
    const json = JSON.parse(JSON.stringify(report)) as { issueTemplateRules: { status: string; problems: unknown[] } };
    expect(json.issueTemplateRules.status).toBe("checked");
    expect(json.issueTemplateRules.problems).toHaveLength(2);
  });

  it("points SARIF findings and annotations at each file and line", async () => {
    const { r, report } = await templateResult({
      [`${DIR}/bug.yml`]: "name: Bug report\ndescription: d\nbody:\n  - type: input\n    id: a\n    attributes:\n      label: A\n  - type: input\n    id: a\n    attributes:\n      label: B\n",
      [`${DIR}/config.yml`]: "contact_links:\n  - name: Chat\n    url: discord.gg/x\n    about: Talk to us\n",
    });
    const findings = findingsFor(r!, report);
    expect(findings).toEqual([
      expect.objectContaining({ path: `${DIR}/bug.yml`, line: 9 }),
      expect.objectContaining({ path: `${DIR}/config.yml`, line: 3 }),
    ]);
    expect(findings.every((f) => !f.message.includes("`"))).toBe(true);
    expect(new Set(findings.map((f) => f.key)).size).toBe(2);
    const annotations = doctorAnnotations(report, { cwd: report.directory }).filter(
      (a) => a.checkId === "issue-template-rules",
    );
    expect(annotations).toEqual([
      expect.objectContaining({ command: "warning", file: `${DIR}/bug.yml`, line: 9 }),
      expect.objectContaining({ command: "warning", file: `${DIR}/config.yml`, line: 3 }),
    ]);
  });

  it("gives problems without a line a SARIF location without a line", async () => {
    const { r, report } = await templateResult({ [`${DIR}/bug.yml`]: "title: bug\n" });
    const findings = findingsFor(r!, report);
    expect(findings).toHaveLength(3);
    expect(findings.every((f) => f.path === `${DIR}/bug.yml` && f.line === undefined)).toBe(true);
  });

  it("can be filtered out like the other conditional checks", async () => {
    const dir = await repoWith({ [`${DIR}/bug.md`]: "no front matter\n" });
    const report = await runDoctor(dir, { skip: "issue-template-rules" });
    expect(report.results.some((x) => x.id === "issue-template-rules")).toBe(false);
    expect(report.issueTemplateRules).toMatchObject({ status: "skipped" });
  });

  it("is report-only: --fix leaves the templates alone", async () => {
    const dir = await repoWith({ [`${DIR}/bug.md`]: "no front matter\n" });
    const plan = await planFix(await runDoctor(dir));
    expect(plan.skipped.find((s) => s.id === "issue-template-rules")?.reason).toMatch(
      /^fix the issue templates by hand so GitHub can show them: /,
    );
    expect(plan.files.some((f) => f.path.startsWith(DIR))).toBe(false);
    expect(await readFile(join(dir, DIR, "bug.md"), "utf8")).toBe("no front matter\n");
    expect(await readdir(join(dir, DIR))).toEqual(["bug.md"]);
  });
});
