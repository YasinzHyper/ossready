import { lstat, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDirectoryEmpty, pathExists } from "./fs.js";

type EntryKind = "missing" | "directory" | "other" | "dangling" | "loop";

/** Inspect a path without following it into an error: dangling links and loops are reported. */
async function inspect(path: string): Promise<EntryKind> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    throw error;
  }
  if (info.isSymbolicLink()) {
    try {
      info = await stat(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return "dangling";
      if (code === "ELOOP") return "loop";
      throw error;
    }
  }
  return info.isDirectory() ? "directory" : "other";
}

function describeBlocker(kind: EntryKind): string {
  if (kind === "dangling") return "is a broken symbolic link";
  if (kind === "loop") return "is a symbolic link loop";
  return "is not a directory";
}

/** Check the target of `init` for both real and dry runs. Read-only. */
export async function checkInitDirectory(
  target: string,
  force: boolean,
): Promise<void> {
  const entry = await inspect(target);
  if (entry === "directory") {
    const empty = await isDirectoryEmpty(target);
    if (!empty && !force) {
      throw new Error(
        `Directory "${target}" is not empty. Use --force to overwrite existing files, or choose an empty directory.`,
      );
    }
    return;
  }
  if (entry !== "missing") {
    throw new Error(
      `Cannot scaffold into "${target}": it ${describeBlocker(entry)}.`,
    );
  }

  let current = dirname(target);
  for (;;) {
    const parent = await inspect(current);
    if (parent === "directory") return;
    if (parent !== "missing") {
      throw new Error(
        `Cannot scaffold into "${target}": "${current}" ${describeBlocker(parent)}.`,
      );
    }
    const next = dirname(current);
    if (next === current) return;
    current = next;
  }
}

/**
 * Check every scaffold path before writing anything, so a conflicting directory
 * or file does not leave a half-written project. Returns the files that exist
 * and would be overwritten by `--force`.
 */
export async function checkInitFiles(
  root: string,
  files: readonly { path: string }[],
): Promise<Set<string>> {
  const cache = new Map<string, EntryKind>();
  const conflicts = new Map<string, string>();
  const existing = new Set<string>();

  for (const file of files) {
    const parts = file.path.split("/");
    let current = root;
    let blocked = false;
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]!);
      let kind = cache.get(current);
      if (kind === undefined) {
        kind = await inspect(current);
        cache.set(current, kind);
      }
      if (kind === "missing") break;
      const relative = parts.slice(0, i + 1).join("/");
      if (i < parts.length - 1) {
        if (kind !== "directory") {
          conflicts.set(
            relative,
            `${relative} ${describeBlocker(kind)}; a directory is needed here`,
          );
          blocked = true;
          break;
        }
      } else if (kind === "directory" || kind === "loop") {
        const reason =
          kind === "directory"
            ? "is a directory; a file is needed here"
            : describeBlocker(kind);
        conflicts.set(relative, `${relative} ${reason}`);
        blocked = true;
      }
      // A dangling symlink where a file goes keeps working as before:
      // writing the file creates the link's target.
    }
    if (!blocked && (await pathExists(join(root, ...parts)))) {
      existing.add(file.path);
    }
  }

  if (conflicts.size > 0) {
    const details = [...conflicts.values()]
      .map((line) => `  - ${line}`)
      .join("\n");
    throw new Error(
      `Cannot scaffold into "${root}":\n${details}\nMove or remove the conflicting paths and try again. No files were written.`,
    );
  }
  return existing;
}
