import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isCiWorkflow, pushRunsOnlyOnTags, runDoctor } from "../src/commands/doctor.js";
import { ciWorkflowText, publishWorkflowText, releaseWorkflowText } from "../src/templates/ci.js";
import {
  codeqlWorkflowText,
  dependencyReviewWorkflowText,
  scorecardWorkflowText,
  staleWorkflowText,
} from "../src/templates/github.js";
import { lockWorkflowText } from "../src/templates/lock.js";
import type { ScaffoldOptions } from "../src/templates/types.js";

const OPTS: ScaffoldOptions = {
  name: "demo",
  description: "Demo",
  license: "mit",
  packageManager: "npm",
  year: 2026,
  copyrightHolder: "Demo",
  cocEmail: "conduct@demo.dev",
};

async function repoWith(workflows: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ossready-ci-"));
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  for (const [name, text] of Object.entries(workflows)) {
    await writeFile(join(root, ".github/workflows", name), text, "utf8");
  }
  return root;
}

async function ciCheck(root: string) {
  const report = await runDoctor(root);
  return report.results.find((c) => c.id === "ci")!;
}

const TEST_JOB = `jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: npm test
`;

describe("isCiWorkflow", () => {
  it("accepts push and pull_request triggers in every on: form", () => {
    for (const on of [
      "on: push",
      "on: [push, pull_request]",
      'on: ["pull_request"]',
      "on: { pull_request: {} }",
      "on:\n  push:\n    branches: [main]",
      "on:\n  - pull_request",
      '"on":\n  pull_request:',
      "true:\n  push:",
    ]) {
      expect(isCiWorkflow(`${on}\n${TEST_JOB}`), on).toBe(true);
    }
  });

  it("accepts workflows that run project code", () => {
    expect(isCiWorkflow(ciWorkflowText(OPTS))).toBe(true);
    // A reusable workflow call or a local action is real work, not a scan.
    expect(isCiWorkflow("on: pull_request\njobs:\n  ci:\n    uses: octo/ci/.github/workflows/node.yml@v1\n")).toBe(true);
    expect(
      isCiWorkflow("on: push\njobs:\n  ci:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v7\n      - uses: ./\n"),
    ).toBe(true);
    // A minimal workflow with no steps keeps passing, as before.
    expect(isCiWorkflow("on:\n  push:\n")).toBe(true);
  });

  it("rejects a push: key that is not a trigger (docker/build-push-action input)", () => {
    const release = `on:
  release:
    types: [published]
jobs:
  image:
    runs-on: ubuntu-latest
    steps:
      - run: echo build
      - uses: docker/build-push-action@v6
        with:
          push: true
`;
    expect(isCiWorkflow(release)).toBe(false);
  });

  it("rejects workflows that only scan or tidy the repo", () => {
    expect(isCiWorkflow(codeqlWorkflowText())).toBe(false);
    expect(isCiWorkflow(scorecardWorkflowText())).toBe(false);
    expect(isCiWorkflow(dependencyReviewWorkflowText())).toBe(false);
    expect(isCiWorkflow(staleWorkflowText())).toBe(false);
    expect(isCiWorkflow(lockWorkflowText())).toBe(false);
  });

  it("rejects tag-only push workflows such as the scaffolded release.yml", () => {
    expect(isCiWorkflow(releaseWorkflowText())).toBe(false);
    expect(isCiWorkflow(publishWorkflowText())).toBe(false);
    expect(isCiWorkflow(`on:\n  push:\n    tags: ["v*"]\n${TEST_JOB}`)).toBe(false);
  });

  it("accepts a push with both branch and tag filters", () => {
    expect(isCiWorkflow(`on:\n  push:\n    branches: [main]\n    tags: ["v*"]\n${TEST_JOB}`)).toBe(true);
    expect(isCiWorkflow(`on:\n  push:\n    tags: ["v*"]\n  pull_request:\n${TEST_JOB}`)).toBe(true);
  });
});

describe("pushRunsOnlyOnTags", () => {
  it("reads block and flow-map push filters", () => {
    expect(pushRunsOnlyOnTags("on:\n  push:\n    tags:\n      - v*\n")).toBe(true);
    expect(pushRunsOnlyOnTags("on:\n  push:\n    tags-ignore: [nightly]\n    paths: [src/**]\n")).toBe(true);
    expect(pushRunsOnlyOnTags("on:\n  push: { tags: [v*] }\n")).toBe(true);
    expect(pushRunsOnlyOnTags("on:\n  push: { branches: [main], tags: [v*] }\n")).toBe(false);
    expect(pushRunsOnlyOnTags("on:\n  push:\n    branches-ignore: [gh-pages]\n    tags: [v*]\n")).toBe(false);
    expect(pushRunsOnlyOnTags("on:\n  push:\n  pull_request:\n")).toBe(false);
    expect(pushRunsOnlyOnTags("on: push\n")).toBe(false);
  });
});

describe("doctor ci check", () => {
  it("fails when the only push / pull_request workflows are CodeQL, Scorecard and release", async () => {
    const root = await repoWith({
      "codeql.yml": codeqlWorkflowText(),
      "scorecard.yml": scorecardWorkflowText(),
      "release.yml": releaseWorkflowText(),
    });
    const check = await ciCheck(root);
    expect(check.ok).toBe(false);
  });

  it("finds the real CI workflow next to scanner workflows", async () => {
    const root = await repoWith({
      "codeql.yml": codeqlWorkflowText(),
      "test.yaml": `on: [push, pull_request]\n${TEST_JOB}`,
    });
    const check = await ciCheck(root);
    expect(check.ok).toBe(true);
    expect(check.foundAt).toBe(".github/workflows/test.yaml");
  });
});
