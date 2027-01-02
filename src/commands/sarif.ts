import { createHash } from "node:crypto";
import { CHECK_CATALOG, plainText, type DoctorLevel } from "../checks.js";
import type { DoctorReport, DoctorResult } from "./doctor.js";
import { formatCodeownersProblem } from "../utils/codeowners.js";
import { formatContactProblem } from "../utils/contacts.js";
import { formatFundingProblem } from "../utils/funding.js";
import { formatIssueTemplateProblem } from "../utils/issueTemplates.js";
import { formatDependabotProblem } from "../utils/dependabot.js";
import { formatLinkProblem } from "../utils/markdownLinks.js";
import { formatTrackedFileProblem } from "../utils/trackedFiles.js";

/**
 * SARIF 2.1.0 output for `ossready doctor --sarif`, so missing OSS-readiness
 * files show up as GitHub code scanning alerts (upload with
 * `github/codeql-action/upload-sarif`). Only the subset of SARIF that code
 * scanning reads is produced. Pure: no I/O.
 */

export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
export const SARIF_VERSION = "2.1.0";
export const OSSREADY_INFORMATION_URI = "https://github.com/YasinzHyper/ossready";
export const CHECKS_DOC_URI = `${OSSREADY_INFORMATION_URI}/blob/main/docs/checks.md`;
/** Key in `partialFingerprints`, versioned so the scheme can change without colliding. */
export const SARIF_FINGERPRINT_KEY = "ossreadyFindingHash/v1";

export type SarifLevel = "error" | "warning";

export interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  fullDescription: { text: string };
  help: { text: string; markdown: string };
  helpUri: string;
  defaultConfiguration: { level: SarifLevel };
  properties: { tags: string[]; level: DoctorLevel; fixable: string };
}

export interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: SarifLevel;
  message: { text: string };
  locations: {
    physicalLocation: {
      artifactLocation: { uri: string; uriBaseId: "%SRCROOT%" };
      region?: { startLine: number };
    };
  }[];
  partialFingerprints: Record<string, string>;
}

export interface SarifLog {
  $schema: string;
  version: typeof SARIF_VERSION;
  runs: {
    tool: {
      driver: {
        name: "ossready";
        version: string;
        semanticVersion: string;
        informationUri: string;
        rules: SarifRule[];
      };
    };
    results: SarifResult[];
  }[];
}

/** Required checks are errors, recommended checks warnings (strict mode only changes the exit code). */
export function sarifLevel(level: DoctorLevel): SarifLevel {
  return level === "required" ? "error" : "warning";
}

/** `kebab-case` check id → `PascalCase` rule name (SARIF `rule.name`). */
function ruleName(id: string): string {
  return id
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** A SARIF URI for a repo-relative path: forward slashes, no leading `./` or `/`, segments percent-encoded. */
export function sarifUri(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "").replace(/\/+$/, "");
  return (clean || ".")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function fingerprint(ruleId: string, uri: string, extra = ""): string {
  return createHash("sha256").update(`${ruleId}\0${uri}\0${extra}`).digest("hex").slice(0, 32);
}

/** One SARIF rule per catalogued check, in catalogue order (so `ruleIndex` is stable across runs). */
export function sarifRules(): SarifRule[] {
  return CHECK_CATALOG.map((c) => {
    const description = plainText(c.description);
    const fix = plainText(c.fix);
    const looksAt = plainText(c.looksAt);
    return {
      id: c.id,
      name: ruleName(c.id),
      shortDescription: { text: c.title },
      fullDescription: { text: description },
      help: {
        text: `${description}\n\nLooks at: ${looksAt}\n\nFix: ${fix}`,
        markdown: `${c.description}\n\n**Looks at:** ${c.looksAt}\n\n**Fix:** ${c.fix}${
          c.fixable === "no" ? "" : "\n\nRun `ossready doctor --fix` (add `--dry-run` to preview)."
        }`,
      },
      helpUri: `${CHECKS_DOC_URI}#${c.id}`,
      defaultConfiguration: { level: sarifLevel(c.level) },
      properties: { tags: ["ossready", "oss-readiness", c.level], level: c.level, fixable: c.fixable },
    };
  });
}

export interface Finding {
  message: string;
  path: string;
  line?: number;
  /** Disambiguates several findings of one rule in one file (e.g. two outdated actions) */
  key?: string;
}

/** Where a failing check points: the file it wants, or the exact files and lines at fault. */
export function findingsFor(result: DoctorResult, report: DoctorReport): Finding[] {
  const message = plainText(result.detail ?? `Missing ${result.scaffoldPath}. ${result.hint}`);
  if (result.id === "workflow-permissions" && report.workflowActions.status === "checked") {
    const missing = report.workflowActions.missingPermissions;
    if (missing.length) {
      return missing.flatMap((f) =>
        f.jobs.map((j) => ({
          message: `Job ${j.name} has no permissions block and the workflow sets no top-level permissions, so its GITHUB_TOKEN gets the repository default. ${plainText(result.hint)}`,
          path: f.file,
          line: j.line,
          key: `${j.name}:${j.line}`,
        })),
      );
    }
  }
  if (result.id === "workflow-injection" && report.workflowActions.status === "checked") {
    const injections = report.workflowActions.injections;
    if (injections.length) {
      return injections.map((f) => ({
        message: `${f.expression} interpolates ${f.context} into a ${f.key}: script, so text an outside contributor controls runs as code. ${plainText(result.hint)}`,
        path: f.file,
        line: f.line,
        key: `${f.context}:${f.line}`,
      }));
    }
  }
  if (result.id === "workflow-untrusted-checkout" && report.workflowActions.status === "checked") {
    const checkouts = report.workflowActions.untrustedCheckouts;
    if (checkouts.length) {
      return checkouts.map((f) => ({
        message: `actions/checkout ${f.input}: ${f.value} checks out pull request code in a workflow triggered by ${f.triggers.join(" / ")}, which runs with secrets and a write-capable token even for forks. ${plainText(result.hint)}`,
        path: f.file,
        line: f.line,
        key: `${f.input}:${f.line}`,
      }));
    }
  }
  if (result.id === "dependabot-actions" && report.workflowActions.status === "checked") {
    const dependabot = report.workflowActions.dependabot;
    if (dependabot && !dependabot.coversActions) {
      return [
        {
          message: `${dependabot.file} has no github-actions entry (${dependabot.ecosystems.length ? `ecosystems: ${dependabot.ecosystems.join(", ")}` : "no package-ecosystem entries"}), so action pins in .github/workflows never get update pull requests. ${plainText(result.hint)}`,
          path: dependabot.file,
          ...(dependabot.line !== undefined ? { line: dependabot.line } : {}),
        },
      ];
    }
  }
  if (result.id === "workflow-actions" && report.workflowActions.status === "checked") {
    const outdated = report.workflowActions.outdated;
    if (outdated.length) {
      return outdated.map((f) => ({
        message: `${f.action}@${f.ref} is older than the recommended ${f.recommended}. ${plainText(result.hint)}`,
        path: f.file,
        line: f.line,
        key: `${f.action}@${f.ref}:${f.line}`,
      }));
    }
  }
  if (result.id === "codeowners-rules" && report.codeownersRules?.status === "checked") {
    const co = report.codeownersRules;
    const out: Finding[] = co.problems.map((p) => ({
      message: `${plainText(formatCodeownersProblem(p))}. ${plainText(result.hint)}`,
      path: co.file,
      line: p.line,
      key: `${p.kind}:${p.line}:${p.value}`,
    }));
    if (co.ownedRules === 0) {
      out.push({
        message: `${co.file} has no rule with a valid owner, so GitHub requests no reviews. ${plainText(result.hint)}`,
        path: co.file,
        key: "no-owners",
      });
    }
    for (const other of co.shadowed) {
      out.push({
        message: `${other} is ignored because GitHub uses ${co.file} first; merge its rules and delete it.`,
        path: other,
        key: `shadowed:${other}`,
      });
    }
    if (out.length) return out;
  }
  if (result.id === "funding-links" && report.fundingLinks?.status === "checked") {
    const fl = report.fundingLinks;
    const out: Finding[] = fl.problems.map((p) => ({
      message: `${plainText(formatFundingProblem(p))}. ${plainText(result.hint)}`,
      path: fl.file,
      line: p.line,
      key: `${p.kind}:${p.line}:${p.value}`,
    }));
    if (!fl.platforms.length) {
      out.push({
        message: `${fl.file} lists no funding platform with a value, so GitHub shows no Sponsor button. ${plainText(result.hint)}`,
        path: fl.file,
        key: "no-platforms",
      });
    }
    if (out.length) return out;
  }
  if (result.id === "issue-template-rules" && report.issueTemplateRules?.status === "checked") {
    const out: Finding[] = report.issueTemplateRules.problems.map((p) => ({
      message: `${plainText(formatIssueTemplateProblem(p))}. ${plainText(result.hint)}`,
      path: p.file,
      ...(p.line !== undefined ? { line: p.line } : {}),
      key: `${p.kind}:${p.file}:${p.line ?? 0}:${p.message}`,
    }));
    if (out.length) return out;
  }
  if (result.id === "dependabot-rules" && report.dependabotRules?.status === "checked") {
    const out: Finding[] = report.dependabotRules.problems.map((p) => ({
      message: `${plainText(formatDependabotProblem(p))}. ${plainText(result.hint)}`,
      path: p.file,
      ...(p.line !== undefined ? { line: p.line } : {}),
      key: `${p.kind}:${p.file}:${p.line ?? 0}:${p.message}`,
    }));
    if (out.length) return out;
  }
  if (result.id === "report-contacts" && report.reportContacts?.status === "checked") {
    const out: Finding[] = report.reportContacts.problems.flatMap((f) =>
      f.problems.map((p) => ({
        message: `${plainText(formatContactProblem(p))}. ${plainText(result.hint)}`,
        path: f.file,
        line: p.line,
        key: `${p.kind}:${p.line}:${p.value}`,
      })),
    );
    if (out.length) return out;
  }
  if (result.id === "readme-links" && report.readmeLinks?.status === "checked") {
    const rl = report.readmeLinks;
    const out: Finding[] = rl.problems.map((p) => ({
      message: `${plainText(formatLinkProblem(p))}. ${plainText(result.hint)}`,
      path: rl.file,
      line: p.line,
      key: `${p.kind}:${p.line}:${p.target}`,
    }));
    if (out.length) return out;
  }
  if (result.id === "gitignore-rules" && report.gitignoreRules?.status === "checked") {
    const gi = report.gitignoreRules;
    if (gi.gaps.length) {
      return gi.gaps.map((g) => ({
        message: `${gi.file} does not ignore ${g.label}, so ${g.why}. ${plainText(result.hint)}`,
        path: gi.file,
        key: `gitignore:${g.label}`,
      }));
    }
  }
  if (result.id === "tracked-files" && report.trackedFiles?.status === "checked") {
    const tf = report.trackedFiles;
    if (tf.problems.length) {
      return tf.problems.map((p) => ({
        message: formatTrackedFileProblem(p) + ". " + plainText(result.hint),
        path: p.path,
        key: "tracked-files:" + p.path,
      }));
    }
  }
  if (result.group === "managed-files" && report.managedFiles.status === "checked") {
    const stale = report.managedFiles.files.filter((f) => f.status === "outdated");
    if (stale.length) {
      return stale.map((f) => {
        const counts = f.added !== undefined || f.removed !== undefined ? ` (+${f.added ?? 0} -${f.removed ?? 0})` : "";
        return {
          message: `${f.path} differs from the current ossready template${counts}. ${plainText(result.hint)}`,
          path: f.path,
        };
      });
    }
  }
  if (result.group === "readme-badges" && report.readmeBadges?.status === "checked") {
    return [{ message, path: report.readmeBadges.file }];
  }
  return [{ message, path: result.scaffoldPath }];
}

/**
 * Render a doctor report as a SARIF 2.1.0 log: every catalogued check becomes
 * a rule (title, description, what it looks at, how `--fix` helps, link to
 * docs/checks.md), and every failing check becomes a result pointing at the
 * file it wants. Outdated workflow actions point at their `uses:` line, and
 * stale managed files point at each file. Passing checks produce no result,
 * so a fully ready repo uploads an empty `results` array and code scanning
 * closes earlier alerts. Fingerprints depend only on the rule and location,
 * so re-runs update alerts instead of duplicating them.
 */
export function formatDoctorSarif(
  report: DoctorReport,
  options: { version: string },
): SarifLog {
  const rules = sarifRules();
  const index = new Map(rules.map((r, i) => [r.id, i]));
  const results: SarifResult[] = [];
  for (const r of report.results) {
    if (r.ok) continue;
    const ruleIndex = index.get(r.id);
    if (ruleIndex === undefined) continue; // every doctor check is catalogued; guard anyway
    for (const f of findingsFor(r, report)) {
      const uri = sarifUri(f.path);
      results.push({
        ruleId: r.id,
        ruleIndex,
        level: sarifLevel(r.level),
        message: { text: f.message },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri, uriBaseId: "%SRCROOT%" },
              ...(f.line ? { region: { startLine: f.line } } : {}),
            },
          },
        ],
        partialFingerprints: { [SARIF_FINGERPRINT_KEY]: fingerprint(r.id, uri, f.key) },
      });
    }
  }
  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: "ossready",
            version: options.version,
            semanticVersion: options.version,
            informationUri: OSSREADY_INFORMATION_URI,
            rules,
          },
        },
        results,
      },
    ],
  };
}
