import * as fs from "fs";
import * as path from "path";

/**
 * Companion's own local state (`.snipara/` folders) is not part of the work being changed.
 * One helper so every dirty-file count agrees: a `.snipara` segment at any depth
 * (top level or nested, e.g. `packages/cli/.snipara/collaboration/`) is ignored.
 */
export function isLocalStatePath(filePath: string): boolean {
  return filePath.replace(/\\/g, "/").replace(/^"|"$/g, "").split("/").includes(".snipara");
}

/** True when a `git status --short|--porcelain` line (`XY path` or `XY from -> to`) only concerns local state. */
export function isLocalStateStatusLine(line: string): boolean {
  const body = line.replace(/^[ MADRCTU?!]{1,2}\s+/, "");
  const target = body.includes(" -> ") ? body.slice(body.lastIndexOf(" -> ") + 4) : body;
  return isLocalStatePath(target.trim());
}

/** Drop status lines that only concern `.snipara` local state, at any depth. */
export function withoutLocalStateStatusLines(lines: string[]): string[] {
  return lines.filter((line) => !isLocalStateStatusLine(line));
}

/** Drop paths that have a `.snipara` segment at any depth. */
export function withoutLocalStatePaths(paths: string[]): string[] {
  return paths.filter((file) => !isLocalStatePath(file));
}

/**
 * Pathspec tail for `git status`: keeps `.snipara` local state out at any depth, and, unlike a
 * line filter alone, stops git from collapsing an untracked parent folder into one dirty entry.
 */
export const LOCAL_STATE_STATUS_PATHSPEC = ["--", ":(top)", ":(top,exclude,glob)**/.snipara/**"];

/**
 * `.gitignore` lines for the folders where Companion keeps machine-local state, so a `git add .`
 * cannot put them in a commit. `**` also covers the `.snipara/` folders that hooks create in a
 * subfolder when an agent runs from there.
 */
export const COMPANION_STATE_GITIGNORE_ENTRIES: readonly string[] = [
  "/.snipara/companion/",
  "**/.snipara/workflow/",
  "**/.snipara/collaboration/",
  "**/.snipara/context-pack/",
  "**/.snipara/team-sync/",
  "**/.snipara/activity/",
  "**/.snipara/stuck-guard/",
  "**/.snipara/validation/",
  "**/.snipara/receipts/",
  "**/.snipara/producer-loop/",
  "**/.snipara/code-overlay/",
  "**/.snipara/code-impact/",
];

const COMPANION_STATE_GITIGNORE_COMMENT = "# Snipara Companion local state";
/** Lines that already ignore every `.snipara/` folder, at any depth. */
const WHOLE_SNIPARA_FOLDER_ENTRIES = new Set([
  ".snipara/",
  ".snipara",
  "**/.snipara/",
  "**/.snipara",
]);

/** Adds the missing state entries to `<projectDir>/.gitignore` and returns the ones it added. */
export function ensureCompanionStateIsGitIgnored(projectDir: string): string[] {
  const gitignorePath = path.join(projectDir, ".gitignore");
  const current = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : "";
  const present = new Set(current.split(/\r?\n/).map((line) => line.trim()));
  if ([...WHOLE_SNIPARA_FOLDER_ENTRIES].some((entry) => present.has(entry))) {
    return [];
  }
  const missing = COMPANION_STATE_GITIGNORE_ENTRIES.filter((entry) => !present.has(entry));
  if (missing.length === 0) {
    return [];
  }
  const lines = present.has(COMPANION_STATE_GITIGNORE_COMMENT)
    ? missing
    : [COMPANION_STATE_GITIGNORE_COMMENT, ...missing];
  const separator = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  fs.writeFileSync(gitignorePath, `${current}${separator}${lines.join("\n")}\n`, "utf8");
  return missing;
}
