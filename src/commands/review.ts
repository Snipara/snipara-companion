/**
 * Separate review of a candidate, and the verdict of a commit.
 *
 * `review` runs a reviewer in a fresh, read-only session (another coding client, or any command) on the diff of
 * the current commit, and keeps a receipt bound to that commit's tree and per-file diff. `verdict` reads the receipts and
 * says what was checked: verified, partial or not verified. It qualifies, it does not block: the Sandbox and a second
 * model are optional, so the answer states what is missing instead of refusing.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  withoutLocalStateStatusLines,
  LOCAL_STATE_STATUS_PATHSPEC,
} from "../runtime/local-state-path";

export const REVIEW_RECEIPT_SCHEMA = "snipara.review-receipt.v1";
export const CHECK_RECEIPT_SCHEMA = "snipara.check-receipt.v1";
const RECEIPTS = path.join(".snipara", "receipts");
const MAX_DIFF_CHARS = 60_000;
const MAX_FINDINGS = 50;
const SEVERITIES = ["blocker", "major", "minor"] as const;

export type ReviewFinding = {
  severity: (typeof SEVERITIES)[number];
  file?: string;
  line?: number;
  summary: string;
};
export type ReviewReceipt = {
  schema: typeof REVIEW_RECEIPT_SCHEMA;
  commit: string;
  tree: string;
  dirty: boolean;
  base: string;
  baseRef?: string;
  coveredFiles?: string[];
  fileDiffHashes?: Record<string, string>;
  receipt?: string;
  truncated?: boolean;
  unreviewedFiles?: string[];
  advice?: string;
  reviewer: string;
  /** False for a custom reviewer command: Companion cannot keep it from writing. */
  readOnlyEnforced: boolean;
  briefSha256: string;
  /** Characters of the diff, and how many of them the reviewer was given. */
  diffChars: number;
  reviewedChars: number;
  verdict: "pass" | "blockers" | "unreadable";
  findings: ReviewFinding[];
  createdAt: string;
};
export type CheckReceipt = {
  schema: typeof CHECK_RECEIPT_SCHEMA;
  name: string;
  commit?: string;
  ok: boolean;
  tree: string;
  dirty: boolean;
  at: string;
  detail?: string;
};
export type CommitVerdict = {
  state: "verified" | "partial" | "not_verified";
  tree: string;
  has: string[];
  missing: string[];
  base?: string;
  baseRef?: string;
  coveredFiles: string[];
  unreviewedFiles: string[];
  majorFindings: ReviewFinding[];
  findings: ReviewFinding[];
  coverage: Array<{
    file: string;
    status: "current" | "carried" | "uncovered";
    receipts: Array<{ receipt?: string; commit: string; createdAt: string }>;
  }>;
};

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

/**
 * The commit and tree a receipt is bound to. A working tree with uncommitted changes is not the tree of HEAD.
 * A check runs on the files on disk, so for a check an untracked file counts as a difference too.
 */
export function gitState(
  cwd: string,
  options: { untracked?: boolean } = {}
): { commit: string; tree: string; dirty: boolean } {
  return {
    commit: git(cwd, ["rev-parse", "HEAD"]),
    tree: git(cwd, ["rev-parse", "HEAD^{tree}"]),
    // Companion's own state directory is not part of the candidate.
    dirty:
      withoutLocalStateStatusLines(
        git(cwd, [
          "status",
          "--porcelain",
          ...(options.untracked ? [] : ["--untracked-files=no"]),
          ...LOCAL_STATE_STATUS_PATHSPEC,
        ])
          .split("\n")
          .filter(Boolean)
      ).length > 0,
  };
}

function defaultBase(cwd: string): { base: string; baseRef: string } {
  const head = git(cwd, ["rev-parse", "HEAD"]);
  let remoteHead = "origin/HEAD";
  try {
    remoteHead = git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  } catch {
    /* unset */
  }
  const remotes = [...new Set([remoteHead, "origin/main", "origin/master", "origin/dev"])];
  // The branch the work was cut from is the one HEAD is fewest commits ahead of. Against a default
  // branch that lags behind the integration branch, the diff would hold everything merged there
  // since: other people's changes, read and paid for as if they were this one. The first wins a tie.
  let nearest: { ref: string; base: string; ahead: number } | undefined;
  for (const ref of [...remotes, "main", "master"]) {
    // Once a remote default exists, never substitute a stale local branch.
    if (nearest && !remotes.includes(ref)) break;
    try {
      git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
      const base = git(cwd, ["merge-base", "HEAD", ref]);
      const ahead = Number(git(cwd, ["rev-list", "--count", `${base}..HEAD`]));
      if (!nearest || ahead < nearest.ahead) nearest = { ref, base, ahead };
    } catch {
      continue; // no such ref, or no history in common
    }
  }
  if (!nearest) return { base: git(cwd, ["rev-parse", "HEAD^1"]), baseRef: "HEAD^1" };
  return nearest.base === head
    ? {
        base: git(cwd, ["rev-parse", "HEAD^1"]),
        baseRef: `${nearest.ref} (HEAD already contained; using HEAD^1)`,
      }
    : { base: nearest.base, baseRef: nearest.ref };
}

function changedFiles(cwd: string, base: string, filters: string[] = []): string[] {
  return git(cwd, ["diff", "--no-renames", "--name-only", "-z", `${base}..HEAD`, "--", ...filters])
    .split("\0")
    .filter(Boolean);
}

const DIFF_ARGS = [
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
  "--full-index",
  "-D",
];

function fileDiffHashes(cwd: string, base: string, files: string[]): Record<string, string> {
  return Object.fromEntries(
    files.map((file) => [
      file,
      createHash("sha256")
        .update(git(cwd, ["--literal-pathspecs", ...DIFF_ARGS, `${base}..HEAD`, "--", file]))
        .digest("hex"),
    ])
  );
}

export function buildReviewBrief(input: {
  task: string;
  base: string;
  commit: string;
  stat: string;
  diff: string;
  checks?: CheckReceipt[];
  memories?: string[];
  maxDiffChars?: number;
}): string {
  const limit = input.maxDiffChars ?? MAX_DIFF_CHARS;
  const diff =
    input.diff.length > limit
      ? `${input.diff.slice(0, limit)}\n[diff cut at ${limit} characters of ${input.diff.length}; say so if what you need is beyond it]`
      : input.diff;
  const checks = (input.checks ?? []).map(
    (check) =>
      `- ${check.name}: ${check.ok ? "passed" : "FAILED"}${check.detail ? ` (${check.detail})` : ""}`
  );
  return [
    "You are the separate reviewer of a code change. You did not write it. You have read-only access: do not edit, run or install anything.",
    "Look for what would be wrong after this change is integrated: broken behaviour, a case the change misses, a test that no longer proves what it claims, a security or data problem, a contradiction with the task, and additions the task did not need.",
    "Do not praise and do not restate the diff. Report only findings you can point to in the diff. If you find nothing, return an empty list.",
    "Start from the diff. Open another file only to confirm or rule out a suspicion the diff raises, and do not survey the repository. The checks listed below ran on this exact tree: do not redo what they cover.",
    'Answer with one JSON object and nothing else: {"findings": [{"severity": "blocker" | "major" | "minor", "file": "path", "line": 0, "summary": "one sentence"}]}',
    "blocker = must be fixed before integration; major = should be fixed; minor = worth a note.",
    "",
    `## Task\n${input.task}`,
    `## Change\nbase ${input.base.slice(0, 12)}, candidate ${input.commit.slice(0, 12)}\n${input.stat}`,
    ...(checks.length
      ? [`## Checks already run on this tree\n${checks.join("\n")}`]
      : ["## Checks already run on this tree\nNone recorded."]),
    ...(input.memories?.length
      ? [
          `## What the project already recorded about this\n${input.memories.map((memory) => `- ${memory}`).join("\n")}`,
        ]
      : []),
    `## Diff\n${diff}`,
  ].join("\n");
}

/**
 * The reviewer's findings, or null when its answer cannot be trusted as a review: no JSON object, no findings list,
 * or a finding that is not well formed (dropping it could turn an objection into a pass).
 */
export function parseReviewerOutput(
  text: string
): { verdict: "pass" | "blockers"; findings: ReviewFinding[] } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const raw = (parsed as { findings?: unknown }).findings;
  if (!Array.isArray(raw)) return null;
  const findings: ReviewFinding[] = [];
  if (raw.length > MAX_FINDINGS) return null; // never cut the list: the blocker could be past the cut
  for (const item of raw) {
    const value = item as Record<string, unknown>;
    const severity = SEVERITIES.find((name) => name === value?.severity);
    const summary =
      typeof value?.summary === "string"
        ? value.summary.replace(/\s+/g, " ").trim().slice(0, 400)
        : "";
    if (!severity || !summary) return null;
    findings.push({
      severity,
      summary,
      ...(typeof value.file === "string" && value.file ? { file: value.file.slice(0, 300) } : {}),
      ...(Number.isInteger(value.line) && (value.line as number) > 0
        ? { line: value.line as number }
        : {}),
    });
  }
  return {
    verdict: findings.some((finding) => finding.severity === "blocker") ? "blockers" : "pass",
    findings,
  };
}

function readJsonFiles<T>(directory: string, withPath = false): T[] {
  if (!fs.existsSync(directory)) return [];
  const out: T[] = [];
  for (const name of fs
    .readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .sort()) {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
      out.push(
        (withPath ? { ...value, receipt: path.join(RECEIPTS, "review", name) } : value) as T
      );
    } catch {
      /* an unreadable receipt proves nothing: skip it */
    }
  }
  return out;
}

export function readCheckReceipts(cwd: string): CheckReceipt[] {
  let root = cwd;
  try {
    root = git(cwd, ["rev-parse", "--show-toplevel"]);
  } catch {
    /* non-Git directory */
  }
  return [
    ...readJsonFiles<CheckReceipt>(path.join(cwd, RECEIPTS, "checks")),
    ...readJsonFiles<CheckReceipt>(path.join(root, ".snipara", "validation", "companion-checks")),
  ].filter(
    (receipt) =>
      receipt?.schema === CHECK_RECEIPT_SCHEMA &&
      typeof receipt.tree === "string" &&
      typeof receipt.name === "string" &&
      typeof receipt.ok === "boolean" &&
      (receipt.commit === undefined || typeof receipt.commit === "string")
  );
}

export function readReviewReceipt(cwd: string, tree: string): ReviewReceipt | null {
  return (
    readReviewReceipts(cwd, tree).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  );
}

function readReviewReceipts(cwd: string, tree?: string): ReviewReceipt[] {
  return readJsonFiles<ReviewReceipt>(path.join(cwd, RECEIPTS, "review"), true).filter(
    (r) =>
      r?.schema === REVIEW_RECEIPT_SCHEMA &&
      typeof r.commit === "string" &&
      typeof r.tree === "string" &&
      (tree === undefined || r.tree === tree) &&
      typeof r.base === "string" &&
      typeof r.createdAt === "string" &&
      typeof r.reviewer === "string" &&
      typeof r.dirty === "boolean" &&
      Number.isFinite(r.diffChars) &&
      Number.isFinite(r.reviewedChars) &&
      (r.coveredFiles === undefined ||
        (Array.isArray(r.coveredFiles) && r.coveredFiles.every((f) => typeof f === "string"))) &&
      Array.isArray(r.findings) &&
      r.findings.every(
        (f) => f && SEVERITIES.includes(f.severity) && typeof f.summary === "string"
      ) &&
      ["pass", "blockers", "unreadable"].includes(r.verdict)
  );
}

function writeReceipt(
  cwd: string,
  kind: "review" | "checks",
  name: string,
  receipt: unknown
): string {
  const directory = path.join(cwd, RECEIPTS, kind);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${name.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  fs.writeFileSync(file, `${JSON.stringify(receipt, null, 2)}\n`);
  return path.relative(cwd, file);
}

/** Tree-bound checks and unchanged per-file review coverage. Dirty receipts do not count. */
export function computeVerdict(input: {
  tree: string;
  dirty: boolean;
  checks: CheckReceipt[];
  review?: ReviewReceipt | null;
  reviews?: ReviewReceipt[];
  base?: string;
  baseRef?: string;
  changedFiles?: string[];
  dirtyFiles?: string[];
  fileDiffHashes?: Record<string, string>;
  commit?: string;
}): CommitVerdict {
  const has: string[] = [];
  const missing: string[] = [];
  const checks = input.checks.filter((c) => c.tree === input.tree && c.dirty === false);
  const isCurrent = (r: ReviewReceipt): boolean =>
    r.tree === input.tree && (input.base === undefined || r.base === input.base);
  const matchingFiles = (r: ReviewReceipt): string[] => {
    const files =
      r.coveredFiles ?? (r.reviewedChars >= r.diffChars ? (input.changedFiles ?? []) : []);
    if (isCurrent(r)) return files;
    return files.filter(
      (file) =>
        typeof r.fileDiffHashes?.[file] === "string" &&
        r.fileDiffHashes[file] === input.fileDiffHashes?.[file]
    );
  };
  const reviews = (input.reviews ?? (input.review ? [input.review] : [])).filter(
    (r) => !r.dirty && (isCurrent(r) || matchingFiles(r).length > 0)
  );
  const failed = checks.filter((c) => !c.ok);
  if (!checks.length)
    missing.push("no check receipt for this tree (run the checks in the Sandbox, or record one)");
  else if (failed.length) missing.push(`failed checks: ${failed.map((c) => c.name).join(", ")}`);
  else has.push(`checks passed: ${checks.map((c) => c.name).join(", ")}`);
  // The newest readable review that still covers a file decides that file. On the current tree every
  // finding counts. A receipt carried from an older tree drops a finding on a changed file it no longer
  // decides (the file changed or a newer review covers it); a finding with no file, or on a file outside
  // the diff, stays while the receipt still decides any file, since nothing shows it was resolved.
  const readable = reviews
    .filter((r) => r.verdict !== "unreadable")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const decidedBy = new Map<string, ReviewReceipt>();
  for (const r of readable)
    for (const file of matchingFiles(r)) if (!decidedBy.has(file)) decidedBy.set(file, r);
  const owners = new Set(decidedBy.values());
  const changed = new Set(input.changedFiles ?? []);
  const counted = (r: ReviewReceipt): ReviewFinding[] =>
    r.findings.filter(
      (f) =>
        isCurrent(r) ||
        (f.file !== undefined && changed.has(f.file) ? decidedBy.get(f.file) === r : owners.has(r))
    );
  const findings = readable.flatMap(counted);
  const majorFindings = findings.filter((f) => f.severity === "major");
  if (!reviews.length)
    missing.push("no review receipt for this tree and base (snipara-companion review)");
  const newestCurrentReadable = readable.find(isCurrent);
  for (const r of reviews.filter((r) => r.verdict === "unreadable" && isCurrent(r)))
    if (!newestCurrentReadable || newestCurrentReadable.createdAt < r.createdAt)
      missing.push("the reviewer's answer could not be read");
  for (const r of readable) {
    if (!isCurrent(r) && !owners.has(r)) continue;
    const kept = counted(r);
    const blockers = kept.filter((f) => f.severity === "blocker").length;
    // A "blockers" verdict with no blocker finding to locate stays until a newer review supersedes it.
    const unlocated = r.verdict === "blockers" && !r.findings.some((f) => f.severity === "blocker");
    if (blockers || unlocated)
      missing.push(`the review found ${blockers || 1} blocker${blockers > 1 ? "s" : ""}`);
    // Old receipts prove the whole range only when the diff was not cut.
    else if (input.changedFiles === undefined && r.reviewedChars < r.diffChars)
      missing.push(
        `the review saw only the first ${r.reviewedChars} of ${r.diffChars} characters of the diff`
      );
    else
      has.push(
        `separate review passed (${r.reviewer}${r.readOnlyEnforced ? "" : ", read-only access not enforced"}; ${kept.length} finding${kept.length === 1 ? "" : "s"}, none blocking${isCurrent(r) ? "" : `, carried from commit ${r.commit.slice(0, 12)}`})`
      );
  }
  const covered = new Set(decidedBy.keys());
  const coveredFiles = (input.changedFiles ?? [...covered]).filter((f) => covered.has(f));
  const unreviewedFiles = (input.changedFiles ?? []).filter((f) => !covered.has(f));
  if (unreviewedFiles.length)
    missing.push(`files not covered: ${unreviewedFiles.join(", ")}; use review --files`);
  const coverage = (input.changedFiles ?? [...covered]).map((file) => {
    const sources = readable.filter((r) => matchingFiles(r).includes(file));
    return {
      file,
      status: (sources.some(isCurrent) ? "current" : sources.length ? "carried" : "uncovered") as
        | "current"
        | "carried"
        | "uncovered",
      receipts: sources.map((r) => ({
        receipt: r.receipt,
        commit: r.commit,
        createdAt: r.createdAt,
      })),
    };
  });
  if (input.dirty) {
    missing.splice(
      0,
      missing.length,
      `the working tree has uncommitted changes: receipts for commit ${input.commit?.slice(0, 12) ?? "HEAD"} do not count because these files are modified: ${(input.dirtyFiles ?? []).slice(0, 10).join(", ")}`
    );
  }
  const state = !missing.length
    ? "verified"
    : !checks.length && !reviews.length && !input.dirty
      ? "not_verified"
      : "partial";
  return {
    state,
    tree: input.tree,
    base: input.base,
    baseRef: input.baseRef,
    coveredFiles,
    unreviewedFiles,
    majorFindings,
    findings,
    coverage,
    has,
    missing,
  };
}

function findExecutable(name: string): string | null {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(directory, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** The reviewer to run: an explicit command, else another coding client found on this machine. */
export function resolveReviewer(
  explicit?: string,
  env = process.env
): {
  label: string;
  readOnly: boolean;
  run: (brief: string, cwd: string, timeoutMs: number) => string;
} | null {
  const command = explicit ?? env.SNIPARA_REVIEW_COMMAND;
  const shell = (line: string) => (brief: string, cwd: string, timeoutMs: number) => {
    const result = spawnSync("sh", ["-c", line], {
      cwd,
      input: brief,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(`reviewer exited ${result.status}: ${(result.stderr ?? "").slice(-300)}`);
    return result.stdout ?? "";
  };
  // A custom command runs in the host shell: Companion asks it to be read-only and cannot enforce it.
  if (command)
    return { label: command.split(/\s+/)[0] ?? "custom", readOnly: false, run: shell(command) };
  const codex =
    findExecutable("codex") ??
    (fs.existsSync("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex")
      ? "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
      : null);
  if (codex) {
    return {
      label: "codex",
      readOnly: true,
      run: (brief, cwd, timeoutMs) => {
        const out = path.join(
          fs.mkdtempSync(path.join(os.tmpdir(), "snipara-review-")),
          "answer.txt"
        );
        const result = spawnSync(
          codex,
          [
            "exec",
            "-s",
            "read-only",
            "-C",
            cwd,
            "--skip-git-repo-check",
            "--ephemeral",
            "-o",
            out,
            "-",
          ],
          { cwd, input: brief, encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }
        );
        if (result.error) throw result.error;
        const answer = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
        fs.rmSync(path.dirname(out), { recursive: true, force: true });
        if (!answer && result.status !== 0)
          throw new Error(`codex exited ${result.status}: ${(result.stderr ?? "").slice(-300)}`);
        return answer || result.stdout || "";
      },
    };
  }
  const claude = findExecutable("claude");
  if (claude)
    return { label: "claude", readOnly: true, run: shell(`'${claude}' -p --permission-mode plan`) };
  return null;
}

export async function reviewCommand(options: {
  task?: string;
  base?: string;
  maxDiffChars?: number;
  files?: string[];
  exclude?: string[];
  reviewer?: string;
  timeoutSeconds?: number;
  memories?: string[];
  force?: boolean;
  json?: boolean;
  cwd?: string;
}): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const state = gitState(cwd);
  const { base, baseRef } = options.base
    ? {
        base: git(cwd, ["rev-parse", "--verify", `${options.base}^{commit}`]),
        baseRef: options.base,
      }
    : defaultBase(cwd);
  const maxDiffChars = options.maxDiffChars ?? MAX_DIFF_CHARS;
  if (!Number.isInteger(maxDiffChars) || maxDiffChars < 1 || maxDiffChars > 400_000)
    throw new Error("Invalid --max-diff-chars: expected an integer from 1 to 400000");
  const filters = [
    ...(options.files ?? []),
    ...(options.exclude ?? []).map((f) => `:(exclude)${f}`),
  ];
  const files = changedFiles(cwd, base, filters);
  const task = options.task?.trim() || git(cwd, ["log", "-1", "--format=%s%n%n%b"]);
  const checks = readCheckReceipts(cwd).filter(
    (check) => check.tree === state.tree && !check.dirty
  );
  // Cheap first: a check costs no model. The fix will change the tree, and the files it touches
  // would have to be reviewed again.
  const failed = checks.filter((check) => !check.ok).map((check) => check.name);
  if (failed.length && !options.force) {
    console.error(
      `Not reviewed: ${failed.join(", ")} failed on this tree. Fix that first, then review the commit that passes; --force reviews it as it is.`
    );
    return 3;
  }
  // Nothing changed against the base: there is nothing to pay a reviewer for.
  const reviewer = files.length
    ? resolveReviewer(options.reviewer)
    : { label: "none (empty diff)", readOnly: true, run: () => '{"findings":[]}' };
  if (!reviewer) {
    console.error(
      "No reviewer available: install another coding client (codex or claude), or set SNIPARA_REVIEW_COMMAND to a command that reads the brief on stdin and prints its findings as JSON."
    );
    return 3;
  }
  const diff = git(cwd, [...DIFF_ARGS, `${base}..HEAD`, "--", ...filters]);
  // Match section positions to the same ordered --name-only list; do not parse quoted paths.
  const starts = [...diff.matchAll(/^diff --git /gm)].map((m) => m.index!);
  const coveredFiles = files.filter(
    (_, i) => starts.length === files.length && (starts[i + 1] ?? diff.length) <= maxDiffChars
  );
  const unreviewedFiles = files.filter((f) => !coveredFiles.includes(f));
  const hashes = fileDiffHashes(cwd, base, coveredFiles);
  const brief = buildReviewBrief({
    task,
    base,
    commit: state.commit,
    stat: git(cwd, ["diff", "--stat", `${base}..HEAD`, "--", ...filters]),
    maxDiffChars,
    diff,
    checks,
    memories: options.memories,
  });
  let answer = "";
  let failure = "";
  try {
    answer = reviewer.run(brief, cwd, (options.timeoutSeconds ?? 600) * 1000);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const parsed = failure ? null : parseReviewerOutput(answer);
  const receipt: ReviewReceipt = {
    schema: REVIEW_RECEIPT_SCHEMA,
    commit: state.commit,
    tree: state.tree,
    dirty: state.dirty,
    base,
    baseRef,
    coveredFiles,
    fileDiffHashes: hashes,
    truncated: diff.length > maxDiffChars,
    unreviewedFiles,
    ...(diff.length > maxDiffChars
      ? { advice: "Use --files to review the remaining files in full." }
      : {}),
    reviewer: reviewer.label,
    readOnlyEnforced: reviewer.readOnly,
    briefSha256: createHash("sha256").update(brief).digest("hex"),
    diffChars: diff.length,
    reviewedChars: Math.min(diff.length, maxDiffChars),
    verdict: parsed?.verdict ?? "unreadable",
    findings: parsed?.findings ?? [],
    createdAt: new Date().toISOString(),
  };
  const range = createHash("sha256")
    .update(
      JSON.stringify([base, [...(options.files ?? [])].sort(), [...(options.exclude ?? [])].sort()])
    )
    .digest("hex")
    .slice(0, 16);
  const file = writeReceipt(cwd, "review", `${state.tree}-${range}`, receipt);
  if (options.json) {
    console.log(
      JSON.stringify({ ...receipt, receipt: file, ...(failure ? { error: failure } : {}) }, null, 2)
    );
  } else {
    console.log(`base: ${base.slice(0, 12)} (${baseRef})`);
    const counts = SEVERITIES.map((severity) => {
      const count = receipt.findings.filter((f) => f.severity === severity).length;
      return count ? `${count} ${severity}` : "";
    })
      .filter(Boolean)
      .join(", ");
    const label = receipt.truncated
      ? `partial (diff cut at ${maxDiffChars} of ${diff.length} characters)`
      : receipt.verdict === "pass" && counts
        ? `pass with findings (${counts})`
        : receipt.verdict;
    console.log(
      `review: ${label}; reviewer ${reviewer.label}; commit ${state.commit.slice(0, 12)}${state.dirty ? " (uncommitted changes not reviewed)" : ""}`
    );
    for (const finding of receipt.findings)
      console.log(
        `${finding.severity}: ${finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""} — ` : ""}${finding.summary}`
      );
    if (failure) console.log(`The reviewer could not be run: ${failure}`);
    else if (!parsed) console.log("The reviewer's answer held no usable findings object.");
    if (receipt.reviewedChars < receipt.diffChars)
      console.log(
        `Only the first ${receipt.reviewedChars} of ${receipt.diffChars} characters of the diff were reviewed; files not seen in full: ${unreviewedFiles.join(", ")}. Use --files to review them in full.`
      );
    console.log(`Receipt: ${file}`);
  }
  return receipt.verdict === "pass" ? 0 : receipt.verdict === "blockers" ? 2 : 3;
}

export function recordCheckCommand(options: {
  name: string;
  ok: boolean;
  detail?: string;
  cwd?: string;
  json?: boolean;
}): number {
  const cwd = options.cwd ?? process.cwd();
  const state = gitState(cwd, { untracked: true });
  const receipt: CheckReceipt = {
    schema: CHECK_RECEIPT_SCHEMA,
    name: options.name,
    commit: state.commit,
    ok: options.ok,
    tree: state.tree,
    dirty: state.dirty,
    at: new Date().toISOString(),
    ...(options.detail ? { detail: options.detail.slice(0, 300) } : {}),
  };
  const file = writeReceipt(
    cwd,
    "checks",
    `${options.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40)}-${createHash("sha256").update(options.name).digest("hex").slice(0, 16)}-${state.tree.slice(0, 12)}`,
    receipt
  );
  console.log(
    options.json
      ? JSON.stringify({ ...receipt, receipt: file }, null, 2)
      : `check ${options.name}: ${options.ok ? "passed" : "failed"} on tree ${state.tree.slice(0, 12)}${state.dirty ? " (uncommitted changes: will not count)" : ""}; ${file}`
  );
  return 0;
}

export function repositoryVerdict(cwd: string): CommitVerdict {
  const state = gitState(cwd, { untracked: true });
  const selectedBase = defaultBase(cwd);
  const files = changedFiles(cwd, selectedBase.base);
  return computeVerdict({
    ...selectedBase,
    commit: state.commit,
    changedFiles: files,
    fileDiffHashes: fileDiffHashes(cwd, selectedBase.base, files),
    dirtyFiles: withoutLocalStateStatusLines(
      git(cwd, ["status", "--porcelain", ...LOCAL_STATE_STATUS_PATHSPEC])
        .split("\n")
        .filter(Boolean)
    ),
    tree: state.tree,
    dirty: state.dirty,
    checks: readCheckReceipts(cwd),
    reviews: readReviewReceipts(cwd),
  });
}

/** Local advisory only; no reviewer or check is run. */
export function staleReceiptStatus(
  cwd: string = process.cwd()
): { message: string; tree: string; carriedFiles: number; totalFiles: number } | undefined {
  const reviews = readReviewReceipts(cwd),
    checks = readCheckReceipts(cwd);
  if (!reviews.length && !checks.length) return undefined;
  const verdict = repositoryVerdict(cwd);
  const dirty = gitState(cwd, { untracked: true }).dirty;
  const staleReviews = reviews.filter(
    (r) => r.tree !== verdict.tree || r.dirty || r.base !== verdict.base
  );
  const staleChecks = checks.filter((c) => c.tree !== verdict.tree || c.dirty);
  if (!staleReviews.length && !staleChecks.length && !verdict.unreviewedFiles.length && !dirty)
    return undefined;
  const old = [...staleReviews, ...staleChecks];
  const identities = [
    ...new Set(
      old.map(
        (r) => `tree ${r.tree.slice(0, 8)}${r.commit ? ` (commit ${r.commit.slice(0, 8)})` : ""}`
      )
    ),
  ];
  const origins =
    identities.slice(0, 3).join(", ") +
    (identities.length > 3 ? ` and ${identities.length - 3} other identities` : "");
  const carried = verdict.coverage.filter((c) => c.status === "carried").length;
  return {
    tree: verdict.tree,
    carriedFiles: carried,
    totalFiles: verdict.coverage.length,
    message: `Receipts: ${staleReviews.length} review(s) and ${staleChecks.length} check(s) stale${identities.length ? ` for ${origins}` : " or incomplete"}; current tree ${verdict.tree.slice(0, 8)}.${dirty ? " Uncommitted changes: commit receipts do not cover the working files." : ""} ${staleChecks.length ? "Run the checks again; " : ""}review coverage carried over for ${carried} of ${verdict.coverage.length} files.${verdict.unreviewedFiles.length ? " Run snipara-companion review --files for uncovered files." : ""}`,
  };
}

export function verdictCommand(options: {
  require?: string;
  json?: boolean;
  /** Prints the verdict in another form (the reviewer block); passed in, so this module does not load the code graph. */
  format?: (verdict: CommitVerdict, cwd: string) => string;
  cwd?: string;
}): number {
  const cwd = options.cwd ?? process.cwd();
  const state = gitState(cwd, { untracked: true });
  const verdict = repositoryVerdict(cwd);
  if (options.format) console.log(options.format(verdict, cwd));
  else if (options.json) console.log(JSON.stringify({ commit: state.commit, ...verdict }, null, 2));
  else {
    console.log(`verdict: ${verdict.state.replace("_", " ")}; commit ${state.commit.slice(0, 12)}`);
    console.log(
      `base: ${verdict.base?.slice(0, 12)} (${verdict.baseRef}); coverage: ${verdict.coveredFiles.length}/${verdict.coveredFiles.length + verdict.unreviewedFiles.length} files`
    );
    console.log("Only blocker findings block verified; major and minor findings do not.");
    for (const item of verdict.coverage)
      console.log(
        `${item.file}: ${item.status === "current" ? "covered on this tree" : item.status === "uncovered" ? "not covered" : `carried over because the file change is unchanged; ${item.receipts.map((r) => `${r.receipt ?? "receipt"} (commit ${r.commit}, ${r.createdAt})`).join(", ")}`}`
      );
    for (const finding of verdict.findings)
      console.log(
        `${finding.severity}: ${finding.file ? `${finding.file} — ` : ""}${finding.summary}`
      );
    for (const line of verdict.has) console.log(`+ ${line}`);
    for (const line of verdict.missing) console.log(`- ${line}`);
  }
  return options.require === "verified" && verdict.state !== "verified" ? 2 : 0;
}
