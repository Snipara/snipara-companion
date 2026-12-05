import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Preserve hook index selection when pnpm changes cwd to packages/cli. */
export function hookGitEnvironment(
  cwd: string,
  source = process.env
): Record<string, string | undefined> {
  const env = { ...source };
  const origin = source.SNIPARA_WORKSPACE_DIR || source.INIT_CWD || source.PWD || cwd;
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) {
    if (env[key]) env[key] = path.resolve(origin, env[key]!);
  }
  return env;
}

/**
 * Git gives a hook in a linked worktree GIT_DIR without GIT_WORK_TREE, so Git run from a
 * subdirectory (the hook's `pnpm --filter … exec` runs in packages/cli) takes that
 * subdirectory for the work tree: every tracked file reads as deleted and the checkout root,
 * hence the per-worktree actor id, is wrong. Find the checkout from `cwd` instead, and keep
 * it only when it is the repository GIT_DIR names.
 */
export function hookWorkTreeRoot(cwd: string, source = process.env): string | undefined {
  const env = hookGitEnvironment(cwd, source);
  const gitDir = env.GIT_DIR;
  if (!gitDir || env.GIT_WORK_TREE) return undefined;
  delete env.GIT_DIR;
  delete env.GIT_COMMON_DIR;
  try {
    const [discoveredGitDir, root] = execFileSync(
      "git",
      ["rev-parse", "--absolute-git-dir", "--show-toplevel"],
      {
        cwd,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1000,
      }
    ).split(/\r?\n/);
    if (!discoveredGitDir || !root) return undefined;
    return fs.realpathSync(discoveredGitDir) === fs.realpathSync(gitDir) ? root : undefined;
  } catch {
    return undefined;
  }
}

export function readStagedPaths(cwd: string, source = process.env): string[] {
  try {
    return execFileSync(
      "git",
      ["diff", "--cached", "--name-only", "--no-relative", "-z", "--diff-filter=ACDMRTUXB"],
      {
        cwd,
        env: hookGitEnvironment(cwd, source),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    )
      .split("\0")
      .filter(Boolean);
  } catch {
    throw new Error(
      "Cannot read staged files from the hook index; check GIT_DIR and GIT_INDEX_FILE."
    );
  }
}
