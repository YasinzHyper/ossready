/**
 * Issue templates as GitHub reads them, for the `issue-template-rules` doctor
 * check. The `issue-templates` check passes as soon as any template file
 * exists in `.github/ISSUE_TEMPLATE/`, but GitHub silently leaves a template
 * out of the "New issue" chooser when it cannot use it: an issue form without
 * `name`, `description` or a `body` with an input field, a Markdown template
 * without `name` / `about` front matter, or a `config.yml` it cannot read.
 * Only the block-style YAML these files take is parsed (top-level keys, the
 * `body` / `contact_links` sequences and their item keys); no YAML library is
 * needed. The analyzers are pure; `checkIssueTemplateRules` reads the folder.
 *
 * Syntax:
 * - https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms
 * - https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/common-validation-errors-when-creating-issue-forms
 * - https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The only folder GitHub reads issue templates and the chooser config from. */
export const ISSUE_TEMPLATE_DIR = ".github/ISSUE_TEMPLATE";

/** Top-level keys an issue form may use. */
const FORM_KEYS = ["name", "description", "body", "assignees", "labels", "title", "type", "projects"];

/** `body[i].type` values GitHub supports. */
export const FORM_FIELD_TYPES = ["markdown", "input", "textarea", "dropdown", "checkboxes", "upload"];

/** Values a YAML 1.1 parser (GitHub's) reads as booleans. */
const YAML_BOOLEANS = /^(?:true|false|yes|no|on|off|y|n)$/i;

/** One thing in a template or config GitHub cannot use as written. */
export interface IssueTemplateProblem {
  /** Repo-relative file */
  file: string;
  /** 1-based line number, when the problem is on one line */
  line?: number;
  kind:
    | "missing-key"
    | "empty-value"
    | "short-name"
    | "unknown-key"
    | "empty-body"
    | "markdown-only-body"
    | "missing-type"
    | "invalid-type"
    | "missing-attribute"
    | "invalid-id"
    | "duplicate-id"
    | "duplicate-name"
    | "no-front-matter"
    | "unclosed-front-matter"
    | "invalid-blank-issues"
    | "invalid-contact-link"
    | "invalid-contact-url";
  /** What is wrong and what GitHub does about it, in a few words (Markdown) */
  message: string;
}

/** A problem before the file is known. */
export type TemplateProblem = Omit<IssueTemplateProblem, "file">;

export interface TemplateAnalysis {
  /** The template's `name`, when it has a usable one */
  name?: string;
  /** Line of `name` */
  nameLine?: number;
  problems: TemplateProblem[];
}

export type IssueTemplateRulesStatus =
  | {
      status: "checked";
      /** The folder that was read (repo-relative) */
      dir: string;
      /** Issue forms and Markdown templates that were read (repo-relative), in GitHub's order */
      templates: string[];
      /** The chooser config, when there is one (repo-relative) */
      config?: string;
      /** Everything GitHub cannot use as written (these fail the check) */
      problems: IssueTemplateProblem[];
    }
  | { status: "skipped"; reason: string };

/** Drop a YAML comment: `#` at the start or after whitespace, outside quotes. */
function stripComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:[{,]/.test(line[i - 1] ?? "")) quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

export function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

export interface Line {
  /** 1-based line number */
  no: number;
  indent: number;
  /** Text without indentation or comment, trimmed */
  text: string;
}

/** Non-blank, non-comment lines with their indentation. */
export function yamlLines(text: string): Line[] {
  const out: Line[] = [];
  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const indent = raw.length - raw.trimStart().length;
      const body = stripComment(raw.slice(indent)).trim();
      if (body) out.push({ no: i + 1, indent, text: body });
    });
  return out;
}

const KEY_RE = /^("[^"]*"|'[^']*'|[^\s"'#:{}[\],&*!|>%@\x60-][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*))?$/;

export interface Entry {
  key: string;
  line: number;
  /** Inline value after the colon (comment stripped), or "" */
  value: string;
  /** Lines nested under the key, up to the next key at the same indentation */
  children: Line[];
}

/** The `key: value` entries at `indent` in `lines`, with the lines nested under each. */
export function mappingAt(lines: Line[], indent: number): Entry[] {
  const out: Entry[] = [];
  for (const l of lines) {
    const m = l.indent === indent && !l.text.startsWith("- ") && l.text !== "-" ? KEY_RE.exec(l.text) : null;
    if (m) out.push({ key: unquote(m[1] ?? ""), line: l.no, value: (m[2] ?? "").trim(), children: [] });
    else if (out.length && l.indent >= indent) out[out.length - 1]?.children.push(l);
  }
  return out;
}

/** The scalar text of an entry (block scalars and multi-line plain scalars joined), unquoted. */
function scalar(e: Entry): string {
  const v = e.value;
  if (/^[|>][-+0-9]*$/.test(v) || v === "") return e.children.map((c) => c.text).join(" ").trim();
  if (v === "~" || v === "null" || v === "Null" || v === "NULL") return "";
  return unquote(v).trim();
}

interface Item {
  /** 0-based index in the sequence */
  index: number;
  line: number;
  entries: Entry[];
}

/** The items of a block sequence in `lines` (`- key: value` with nested keys). */
function sequenceItems(lines: Line[]): Item[] {
  const first = lines.find((l) => l.text === "-" || l.text.startsWith("- "));
  if (!first) return [];
  const dash = first.indent;
  const items: { line: number; lines: Line[] }[] = [];
  for (const l of lines) {
    if (l.indent === dash && (l.text === "-" || l.text.startsWith("- "))) {
      const rest = l.text.slice(1);
      const inner = rest.trimStart();
      const current = { line: l.no, lines: [] as Line[] };
      if (inner) current.lines.push({ no: l.no, indent: dash + 1 + (rest.length - inner.length), text: inner });
      items.push(current);
    } else if (l.indent > dash) {
      items[items.length - 1]?.lines.push(l);
    }
  }
  return items.map((it, index) => {
    const keyIndent = it.lines[0]?.indent ?? 0;
    return { index, line: it.line, entries: mappingAt(it.lines, keyIndent) };
  });
}

/** The top-level entries of a YAML document (a leading `---` is skipped). */
function topLevel(text: string): Entry[] {
  const lines = yamlLines(text);
  if (lines[0]?.indent === 0 && lines[0].text === "---") lines.shift();
  return mappingAt(
    lines.filter((l) => !(l.indent === 0 && (l.text === "---" || l.text === "..."))),
    0,
  );
}

function nameCheck(e: Entry, what: string): TemplateAnalysis {
  const name = scalar(e);
  if (!name) return { problems: [{ line: e.line, kind: "empty-value", message: `\`name\` is empty, so GitHub does not list this ${what}` }] };
  if ([...name].length <= 3) {
    return {
      name,
      nameLine: e.line,
      problems: [
        {
          line: e.line,
          kind: "short-name",
          message: `\`name\` "${name}" is 3 characters or fewer; GitHub only lists templates whose name is longer than 3 characters`,
        },
      ],
    };
  }
  return { name, nameLine: e.line, problems: [] };
}

/** Check an issue form (`.github/ISSUE_TEMPLATE/*.yml`) the way GitHub validates it. */
export function analyzeIssueForm(text: string): TemplateAnalysis {
  const entries = topLevel(text);
  const problems: TemplateProblem[] = [];
  const get = (k: string) => entries.find((e) => e.key === k);
  let name: string | undefined;
  let nameLine: number | undefined;

  for (const e of entries) {
    if (!FORM_KEYS.includes(e.key)) {
      problems.push({
        line: e.line,
        kind: "unknown-key",
        message: `top-level key \`${e.key}\` is not one issue forms allow (${FORM_KEYS.map((k) => "`" + k + "`").join(", ")}), so GitHub rejects the form`,
      });
    }
  }

  for (const key of ["name", "description", "body"]) {
    if (!get(key)) {
      problems.push({
        kind: "missing-key",
        message: `has no top-level \`${key}\`; GitHub requires \`name\`, \`description\` and \`body\` and does not list the form without it`,
      });
    }
  }

  const n = get("name");
  if (n) {
    const r = nameCheck(n, "form");
    problems.push(...r.problems);
    name = r.name;
    nameLine = r.nameLine;
  }
  const d = get("description");
  if (d && !scalar(d)) {
    problems.push({ line: d.line, kind: "empty-value", message: "`description` is empty, so GitHub does not list this form" });
  }

  const body = get("body");
  if (body) problems.push(...analyzeFormBody(body));
  return { ...(name !== undefined ? { name, nameLine } : {}), problems };
}

function analyzeFormBody(body: Entry): TemplateProblem[] {
  const problems: TemplateProblem[] = [];
  const v = body.value;
  if (/^\[\s*\]$/.test(v) || /^(?:~|null)$/i.test(v) || (v === "" && !body.children.length)) {
    return [{ line: body.line, kind: "empty-body", message: "`body` has no fields; GitHub needs at least one input field" }];
  }
  if (v !== "") return []; // a flow sequence or other inline value: not parsed
  const items = sequenceItems(body.children);
  if (!items.length) {
    return [{ line: body.line, kind: "empty-body", message: "`body` is not a list of fields; GitHub needs at least one input field" }];
  }
  const ids = new Map<string, number>();
  let inputs = 0;
  let typed = 0;
  for (const it of items) {
    const at = `body[${it.index}]`;
    const typeEntry = it.entries.find((e) => e.key === "type");
    const type = typeEntry ? scalar(typeEntry) : "";
    if (!typeEntry || !type) {
      problems.push({ line: it.line, kind: "missing-type", message: `${at} has no \`type\`, so GitHub rejects the form` });
    } else if (!FORM_FIELD_TYPES.includes(type)) {
      problems.push({
        line: typeEntry.line,
        kind: "invalid-type",
        message: `${at} type \`${type}\` is not one GitHub supports (${FORM_FIELD_TYPES.join(", ")}), so GitHub rejects the form`,
      });
    } else {
      typed++;
      if (type !== "markdown") inputs++;
      const attrs = it.entries.find((e) => e.key === "attributes");
      const needed = type === "markdown" ? "value" : "label";
      if (!attrs) {
        problems.push({
          line: it.line,
          kind: "missing-attribute",
          message: `${at} (${type}) has no \`attributes\` with a \`${needed}\`, so GitHub rejects the form`,
        });
      } else if (attrs.value === "" && attrs.children.length) {
        const a = mappingAt(attrs.children, attrs.children[0]?.indent ?? 0).find((e) => e.key === needed);
        if (!a || !scalar(a)) {
          problems.push({
            line: a?.line ?? attrs.line,
            kind: "missing-attribute",
            message: `${at} (${type}) has no \`attributes.${needed}\`, so GitHub rejects the form`,
          });
        }
      }
    }
    const idEntry = it.entries.find((e) => e.key === "id");
    if (idEntry) {
      const id = scalar(idEntry);
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        problems.push({
          line: idEntry.line,
          kind: "invalid-id",
          message: `${at} id \`${id}\` may only use letters, numbers, \`-\` and \`_\`, so GitHub rejects the form`,
        });
      } else if (ids.has(id)) {
        problems.push({
          line: idEntry.line,
          kind: "duplicate-id",
          message: `${at} id \`${id}\` is already used on line ${ids.get(id)}; GitHub needs unique ids and rejects the form`,
        });
      } else {
        ids.set(id, idEntry.line);
      }
    }
  }
  if (typed > 0 && inputs === 0 && typed === items.length) {
    problems.push({
      line: body.line,
      kind: "markdown-only-body",
      message: "`body` has only `markdown` fields; GitHub needs at least one input field (input, textarea, dropdown, checkboxes or upload)",
    });
  }
  return problems;
}

/** Check a Markdown issue template (`.github/ISSUE_TEMPLATE/*.md`): front matter with `name` and `about`. */
export function analyzeMarkdownTemplate(text: string): TemplateAnalysis {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return {
      problems: [
        {
          line: 1,
          kind: "no-front-matter",
          message: "has no YAML front matter (a `---` block with `name` and `about` on the first line), so GitHub does not list it in the template chooser",
        },
      ],
    };
  }
  const end = lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l));
  if (end < 0) {
    return {
      problems: [
        { line: 1, kind: "unclosed-front-matter", message: "front matter is never closed with `---`, so GitHub does not list it in the template chooser" },
      ],
    };
  }
  const front = lines.slice(1, end).join("\n");
  const entries = topLevel(front).map((e) => ({ ...e, line: e.line + 1 }));
  const problems: TemplateProblem[] = [];
  let name: string | undefined;
  let nameLine: number | undefined;
  for (const key of ["name", "about"]) {
    const e = entries.find((x) => x.key === key);
    if (!e) {
      problems.push({
        line: 1,
        kind: "missing-key",
        message: `front matter has no \`${key}\`; GitHub needs \`name\` and \`about\` to list the template in the chooser`,
      });
    } else if (key === "name") {
      const r = nameCheck(e, "template");
      problems.push(...r.problems);
      name = r.name;
      nameLine = r.nameLine;
    } else if (!scalar(e)) {
      problems.push({ line: e.line, kind: "empty-value", message: "`about` is empty, so GitHub does not list this template" });
    }
  }
  return { ...(name !== undefined ? { name, nameLine } : {}), problems };
}

/** Check the template chooser config (`.github/ISSUE_TEMPLATE/config.yml`). */
export function analyzeIssueConfig(text: string): TemplateProblem[] {
  const entries = topLevel(text);
  const problems: TemplateProblem[] = [];
  const blank = entries.find((e) => e.key === "blank_issues_enabled");
  if (blank && !(blank.children.length === 0 && YAML_BOOLEANS.test(blank.value))) {
    problems.push({
      line: blank.line,
      kind: "invalid-blank-issues",
      message: `\`blank_issues_enabled\` is ${blank.value ? "`" + blank.value + "`" : "empty"}, not \`true\` or \`false\`, so GitHub cannot use the config`,
    });
  }
  const links = entries.find((e) => e.key === "contact_links");
  if (links && links.value === "" && links.children.length) {
    for (const it of sequenceItems(links.children)) {
      const at = `contact_links[${it.index}]`;
      for (const key of ["name", "url", "about"]) {
        const e = it.entries.find((x) => x.key === key);
        if (!e || !scalar(e)) {
          problems.push({
            line: e?.line ?? it.line,
            kind: "invalid-contact-link",
            message: `${at} has no \`${key}\`; GitHub needs \`name\`, \`url\` and \`about\` on each contact link and cannot use the config without it`,
          });
        } else if (key === "url" && !/^https?:\/\/[^\s/]+\S*$/i.test(scalar(e))) {
          problems.push({
            line: e.line,
            kind: "invalid-contact-url",
            message: `${at} url \`${scalar(e)}\` is not an http(s) URL, so GitHub cannot use the config`,
          });
        }
      }
    }
  }
  return problems;
}

/** A problem for terminal and Markdown output, led by its file and line. */
export function formatIssueTemplateProblem(p: IssueTemplateProblem): string {
  return `${p.file}${p.line !== undefined ? ` line ${p.line}` : ""}: ${p.message}`;
}

async function listFileNames(dir: string): Promise<string[] | undefined> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return undefined;
  }
}

/**
 * Read every issue form, Markdown template and the chooser config directly in
 * `.github/ISSUE_TEMPLATE/` and check that GitHub can show them. A `README.md`
 * in the folder is not a template and is not read.
 */
export async function checkIssueTemplateRules(root: string): Promise<IssueTemplateRulesStatus> {
  const dir = ISSUE_TEMPLATE_DIR;
  const names = await listFileNames(join(root, dir));
  if (!names) return { status: "skipped", reason: `no ${dir} folder` };
  const isConfig = (f: string) => /^config\.ya?ml$/i.test(f);
  const forms = names.filter((f) => /\.ya?ml$/i.test(f) && !isConfig(f)).sort();
  const markdown = names.filter((f) => /\.md$/i.test(f) && !/^readme\.md$/i.test(f)).sort();
  const config = names.filter(isConfig).sort()[0];
  if (!forms.length && !markdown.length && !config) {
    return { status: "skipped", reason: `no templates or config.yml in ${dir}` };
  }
  const problems: IssueTemplateProblem[] = [];
  const templates: string[] = [];
  const seenNames = new Map<string, string>();
  for (const [file, analyze] of [
    ...forms.map((f) => [f, analyzeIssueForm] as const),
    ...markdown.map((f) => [f, analyzeMarkdownTemplate] as const),
  ]) {
    const path = `${dir}/${file}`;
    let text: string;
    try {
      text = await readFile(join(root, dir, file), "utf8");
    } catch {
      continue;
    }
    templates.push(path);
    const r = analyze(text);
    problems.push(...r.problems.map((p) => ({ file: path, ...p })));
    if (r.name !== undefined) {
      const other = seenNames.get(r.name);
      if (other) {
        problems.push({
          file: path,
          ...(r.nameLine !== undefined ? { line: r.nameLine } : {}),
          kind: "duplicate-name",
          message: `\`name\` "${r.name}" is also used by ${other}; GitHub needs a unique name for each template`,
        });
      } else {
        seenNames.set(r.name, path);
      }
    }
  }
  let configPath: string | undefined;
  if (config) {
    const path = `${dir}/${config}`;
    try {
      const text = await readFile(join(root, dir, config), "utf8");
      configPath = path;
      problems.push(...analyzeIssueConfig(text).map((p) => ({ file: path, ...p })));
    } catch {
      // unreadable config: nothing to check
    }
  }
  return { status: "checked", dir, templates, ...(configPath ? { config: configPath } : {}), problems };
}
