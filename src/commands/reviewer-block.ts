/**
 * The reviewer block: what a person or another agent should know before reading a pull request, taken from what
 * the repository already holds (the verdict's receipts, the last collaboration guard, the local code graph).
 *
 * It prints Markdown and publishes nothing: posting it is one `gh pr comment --body-file -` away. No model is
 * called, so the block costs a few seconds of local work.
 */
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import {
  buildLocalCodeOverlay,
  type LocalCodeOverlayManifest,
  type LocalCodeOverlaySymbol,
} from "./code";
import { loadCollaborationState, type CollaborationLocalState } from "./collaboration";
import {
  gitState,
  readCheckReceipts,
  repositoryVerdict,
  type CheckReceipt,
  type CommitVerdict,
} from "./review";

/** First line of the block: lets `gh pr comment --edit-last` and readers recognise it. */
export const REVIEWER_BLOCK_MARKER = "<!-- snipara-reviewer-block -->";
const MAX_SYMBOLS = 10;
const MAX_CALLERS = 5;
const MAX_LIST = 10;
const SEVERITY_ORDER = ["blocker", "major", "minor"];

export type OutsideCallers = {
  symbol: string;
  filePath: string;
  line: number;
  callers: Array<{ filePath: string; line: number; from?: string }>;
};

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Lines of the candidate each file's hunks touch; a hunk that only deletes counts as the line it was cut from. */
export function changedLinesByFile(diff: string): Map<string, number[]> {
  const lines = new Map<string, number[]>();
  let file: string | undefined;
  // A file header only between `diff --git` and the first hunk: an added line `++ x` also reads `+++ x`.
  let header = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) {
      header = true;
      file = undefined;
      continue;
    }
    if (header && text.startsWith("+++ ")) {
      file = text.startsWith("+++ b/") ? text.slice(6) : undefined; // `+++ /dev/null`: deleted
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) header = false;
    if (!file || !hunk) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    const touched = lines.get(file) ?? [];
    for (let line = Math.max(start, 1); line < Math.max(start, 1) + Math.max(count, 1); line += 1)
      touched.push(line);
    lines.set(file, touched);
  }
  return lines;
}

/**
 * The changed symbols that code outside the diff calls. A symbol is changed when a touched line falls in it: the
 * innermost symbol that starts at or before the line (and ends at or after it, when the graph knows its end).
 */
export function outsideCallersOfChangedSymbols(
  manifest: Pick<LocalCodeOverlayManifest, "symbols" | "edges">,
  changed: Map<string, number[]>
): OutsideCallers[] {
  const byKey = new Map(manifest.symbols.map((symbol) => [symbol.localKey, symbol]));
  const touched = new Map<string, LocalCodeOverlaySymbol>();
  for (const [file, lines] of changed) {
    const symbols = manifest.symbols.filter((symbol) => symbol.filePath === file);
    for (const line of lines) {
      const owner = symbols
        .filter((s) => s.line <= line && (s.endLine === undefined || s.endLine >= line))
        .sort((a, b) => b.line - a.line)[0];
      if (owner) touched.set(owner.localKey, owner);
    }
  }
  const result: OutsideCallers[] = [];
  for (const symbol of touched.values()) {
    const callers = manifest.edges
      .filter((e) => e.kind === "CALLS" && e.to === symbol.localKey && !changed.has(e.filePath))
      .map((e) => ({ filePath: e.filePath, line: e.line, from: byKey.get(e.from)?.qualifiedName }))
      .sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line);
    if (callers.length)
      result.push({
        symbol: symbol.qualifiedName,
        filePath: symbol.filePath,
        line: symbol.line,
        callers,
      });
  }
  return result.sort(
    (a, b) => b.callers.length - a.callers.length || a.symbol.localeCompare(b.symbol)
  );
}

/** One line, and no backtick that could close the code span it is put in. */
const plain = (text: string): string => text.replace(/\s+/g, " ").trim();
const code = (text: string): string => `\`${plain(text).replace(/`/g, "'")}\``;
const more = (total: number, shown: number): string[] =>
  total > shown ? [`- and ${total - shown} more`] : [];

export function buildReviewerBlock(input: {
  commit: string;
  verdict: CommitVerdict;
  checks: CheckReceipt[];
  lastGuard?: CollaborationLocalState["lastGuard"];
  /** Absolute paths not to publish: the repository root is written `.`, the home directory `~`. */
  root?: string;
  home?: string;
  /** Undefined when the local code graph could not be read; `callersNote` then says why. */
  callers?: OutsideCallers[];
  callersNote?: string;
}): string {
  // Whole paths only: `/work/repo` is not rewritten inside `/work/repo-2`, and `/` is no prefix to hide.
  const scrub = (text: string): string =>
    [
      [input.root, "."],
      [input.home, "~"],
    ].reduce(
      (value, [from, to]) =>
        from && from.length > 1
          ? value.replace(
              new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g"),
              to as string
            )
          : value,
      text
    );
  const { verdict } = input;
  const files = verdict.coveredFiles.length + verdict.unreviewedFiles.length;
  const out = [
    REVIEWER_BLOCK_MARKER,
    `### Reviewer block for ${code(input.commit.slice(0, 12))}`,
    "",
    `**Verdict: ${verdict.state.replace("_", " ")}** against ${code(verdict.baseRef ?? "?")} (${code((verdict.base ?? "").slice(0, 12))}); ${verdict.coveredFiles.length} of ${files} changed files covered by a separate review.`,
    ...verdict.missing.map((line) => `- Missing: ${plain(line)}`),
    "",
    "**Checks run on this tree**",
    ...(input.checks.length
      ? input.checks.map(
          (check) =>
            `- ${code(check.name)}: ${check.ok ? "passed" : "FAILED"}${check.detail ? ` (${plain(check.detail)})` : ""}`
        )
      : ["- None recorded."]),
    "",
    "**Findings of the separate review**",
    ...(verdict.findings.length
      ? [
          // Most severe first: the cut never hides a blocker behind a minor finding.
          ...[...verdict.findings]
            .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))
            .slice(0, MAX_LIST)
            .map(
              (finding) =>
                `- ${finding.severity}${finding.file ? ` ${code(`${finding.file}${finding.line ? `:${finding.line}` : ""}`)}` : ""}: ${plain(finding.summary)}`
            ),
          ...more(verdict.findings.length, MAX_LIST),
        ]
      : [
          !verdict.coveredFiles.length && files
            ? "- No review covers this tree."
            : verdict.unreviewedFiles.length
              ? "- None on the files a review covers."
              : "- None.",
        ]),
  ];
  const guard = input.lastGuard;
  if (guard && (guard.conflictCount > 0 || guard.decision !== "CLEAR")) {
    out.push(
      "",
      `**Last collaboration guard** (${plain(guard.action)}, ${plain(guard.checkedAt)}): ${plain(guard.decision)}, ${guard.conflictCount} conflict${guard.conflictCount === 1 ? "" : "s"}`,
      ...guard.conflicts.slice(0, MAX_LIST).map((conflict) => `- ${plain(conflict.reason)}`),
      ...more(
        Math.max(guard.conflictCount, guard.conflicts.length),
        Math.min(guard.conflicts.length, MAX_LIST)
      )
    );
  }
  out.push("", "**Changed code that is called from outside this diff**");
  if (!input.callers)
    out.push(`- Not computed: ${plain(input.callersNote ?? "no local code graph")}.`);
  else if (!input.callers.length) out.push("- None found in the local code graph.");
  else {
    for (const item of input.callers.slice(0, MAX_SYMBOLS)) {
      const shown = item.callers
        .slice(0, MAX_CALLERS)
        .map(
          (caller) =>
            `${code(`${caller.filePath}:${caller.line}`)}${caller.from ? ` (${code(caller.from)})` : ""}`
        );
      const rest = item.callers.length - shown.length;
      out.push(
        `- ${code(item.symbol)} (${code(`${item.filePath}:${item.line}`)}) is called from ${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`
      );
    }
    out.push(...more(input.callers.length, MAX_SYMBOLS));
  }
  out.push(
    "",
    "<sub>Built by `snipara-companion verdict --markdown` from local receipts and the local code graph; no model was called. The call list is a reading aid: Python is read with regular expressions, and a call the graph cannot resolve is not listed.</sub>"
  );
  return scrub(out.join("\n"));
}

/** The block for `HEAD` of this repository. */
export function reviewerBlock(
  cwd: string,
  verdict: CommitVerdict = repositoryVerdict(cwd)
): string {
  const state = gitState(cwd, { untracked: true });
  const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  let callers: OutsideCallers[] | undefined;
  let callersNote: string | undefined;
  try {
    // The hunks are HEAD's and the graph reads the files on disk: with uncommitted edits the lines differ.
    if (state.dirty) throw new Error("the working tree has uncommitted changes");
    const changed = changedLinesByFile(
      git(root, [
        "diff",
        "--no-ext-diff",
        "--no-color",
        "--no-renames",
        "-U0",
        `${verdict.base}..HEAD`,
      ])
    );
    const manifest = buildLocalCodeOverlay({
      cwd: root,
      mode: "working_tree",
      maxFiles: 5000,
      priorityFiles: [...changed.keys()],
    });
    callers = outsideCallersOfChangedSymbols(manifest, changed);
  } catch (error) {
    callersNote = error instanceof Error ? error.message : String(error);
  }
  return buildReviewerBlock({
    commit: state.commit,
    verdict,
    checks: readCheckReceipts(cwd).filter((check) => check.tree === state.tree && !check.dirty),
    lastGuard: loadCollaborationState(root).lastGuard,
    root,
    home: os.homedir(),
    callers,
    callersNote,
  });
}
