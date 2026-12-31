import { spawn } from "node:child_process";

/**
 * Files in the git index that usually should not be published. .gitignore only
 * applies to untracked files: a file added before the ignore rule, or with
 * `git add -f`, stays tracked. Reads file names only, never file contents.
 */

export type TrackedFileProblem =
  | { kind: "env"; path: string }
  | { kind: "node_modules"; path: string; files: number };

export type TrackedFilesStatus =
  | {
      status: "checked";
      /** Number of paths in the git index under the audited directory */
      files: number;
      /** Tracked env files and node_modules directories (these fail the check) */
      problems: TrackedFileProblem[];
    }
  | { status: "skipped"; reason: string };

/** Suffix parts that mark a committed template, e.g. `.env.example` or `.env.production.sample`. */
const TEMPLATE_PARTS = new Set([
  "example",
  "examples",
  "sample",
  "template",
  "dist",
  "default",
  "defaults",
  "tpl",
  "schema",
]);

/** Classify one git path. node_modules takes precedence over files inside it. */
export function classifyTrackedFile(
  path: string,
): { kind: "env" | "node_modules"; path: string } | undefined {
  const parts = path.split("/");
  const nm = parts.indexOf("node_modules");
  if (nm !== -1) {
    return {
      kind: "node_modules",
      path:
        parts.slice(0, nm + 1).join("/") + (nm < parts.length - 1 ? "/" : ""),
    };
  }
  const name = parts[parts.length - 1]!.toLowerCase();
  if (name === ".env") return { kind: "env", path };
  if (name.startsWith(".env.") && name.length > ".env.".length) {
    const suffixes = name.slice(".env.".length).split(".");
    if (suffixes.some((p) => TEMPLATE_PARTS.has(p))) return undefined;
    return { kind: "env", path };
  }
  return undefined;
}

/** Collect tracked env files and group every file under the same node_modules directory. */
export class TrackedFilesCollector {
  private found = new Map<string, TrackedFileProblem>();
  private previousPath: string | undefined;
  private count = 0;

  add(path: string): void {
    // Merge conflicts list the same path once per stage, consecutively in the index.
    if (!path || path === this.previousPath) return;
    this.previousPath = path;
    this.count++;
    const c = classifyTrackedFile(path);
    if (!c) return;
    const previous = this.found.get(c.path);
    if (c.kind === "node_modules") {
      if (previous?.kind === "node_modules") previous.files++;
      else
        this.found.set(c.path, {
          kind: "node_modules",
          path: c.path,
          files: 1,
        });
    } else {
      this.found.set(c.path, { kind: "env", path: c.path });
    }
  }

  result(): Extract<TrackedFilesStatus, { status: "checked" }> {
    return {
      status: "checked",
      files: this.count,
      problems: [...this.found.values()],
    };
  }
}

/** A path for terminal and Markdown output: control characters escaped. */
function displayPath(path: string): string {
  return path.replace(
    /[\u0000-\u001f\u007f]/g,
    (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

export function formatTrackedFileProblem(p: TrackedFileProblem): string {
  if (p.kind === "env")
    return `${displayPath(p.path)} is tracked by git and may contain local secrets`;
  return `${displayPath(p.path)} is tracked by git (${p.files} installed dependency file${p.files === 1 ? "" : "s"})`;
}

/** Read the git index of the work tree containing `root`, limited to `root` and below. */
export function checkTrackedFiles(root: string): Promise<TrackedFilesStatus> {
  return new Promise((resolvePromise) => {
    const collector = new TrackedFilesCollector();
    let pending: Buffer[] = [];
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (status: TrackedFilesStatus) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolvePromise(status);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        "git",
        ["--no-optional-locks", "ls-files", "--cached", "-z", "--", "."],
        {
          cwd: root,
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        },
      );
    } catch {
      finish({ status: "skipped", reason: "git could not list tracked files" });
      return;
    }
    timer = setTimeout(() => {
      child.kill();
      finish({
        status: "skipped",
        reason: "git timed out while listing tracked files",
      });
    }, 10_000);
    child.stdout!.on("data", (chunk: Buffer) => {
      let start = 0;
      let end: number;
      while ((end = chunk.indexOf(0, start)) !== -1) {
        const part = chunk.subarray(start, end);
        const data = pending.length ? Buffer.concat([...pending, part]) : part;
        pending = [];
        collector.add(data.toString("utf8"));
        start = end + 1;
      }
      if (start < chunk.length) pending.push(chunk.subarray(start));
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      finish({
        status: "skipped",
        reason:
          err.code === "ENOENT"
            ? "git is not installed or not on PATH"
            : "git could not list tracked files",
      });
    });
    child.on("close", (code) => {
      if (code !== 0) {
        finish({
          status: "skipped",
          reason:
            "not inside a git work tree, or git could not list tracked files",
        });
        return;
      }
      if (pending.length)
        collector.add(Buffer.concat(pending).toString("utf8"));
      finish(collector.result());
    });
  });
}
