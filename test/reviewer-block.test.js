const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  buildReviewerBlock,
  changedLinesByFile,
  outsideCallersOfChangedSymbols,
  recordCheckCommand,
  reviewCommand,
  verdictCommand,
  getCollaborationStatePath,
  createEmptyCollaborationState,
} = require("../dist/index.js");

const quiet = async (fn) => {
  const log = console.log,
    err = console.error;
  const lines = [];
  console.log = (v) => lines.push(String(v));
  console.error = (v) => lines.push(String(v));
  try {
    return [await fn(), lines.join("\n")];
  } finally {
    console.log = log;
    console.error = err;
  }
};

const verdict = (over = {}) => ({
  state: "partial",
  tree: "T1",
  has: [],
  missing: ["files not covered: b.py; use review --files"],
  base: "b".repeat(40),
  baseRef: "origin/dev",
  coveredFiles: ["a.py"],
  unreviewedFiles: ["b.py"],
  majorFindings: [],
  findings: [{ severity: "major", file: "a.py", line: 3, summary: "the `empty`\ncase is missed" }],
  coverage: [],
  ...over,
});

test("changed lines come from the candidate side of each hunk; a deleted file has none", () => {
  const diff = [
    "diff --git a/a.py b/a.py",
    "--- a/a.py",
    "+++ b/a.py",
    "@@ -4,0 +5,2 @@ def charge():",
    "+x",
    "+y",
    "@@ -20,3 +22,0 @@",
    "-gone",
    "@@ -30 +29 @@",
    "-old",
    "+new",
    "+++ b/not-a-header.py", // an added line that reads `++ b/not-a-header.py`
    "@@ -40 +39 @@",
    "diff --git a/gone.py b/gone.py",
    "--- a/gone.py",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    "-a",
  ].join("\n");
  assert.deepEqual([...changedLinesByFile(diff)], [["a.py", [5, 6, 22, 29, 39]]]);
});

test("outside callers: the innermost changed symbol, and only calls from files the diff leaves alone", () => {
  const symbol = (qualifiedName, filePath, line, endLine) => ({
    name: qualifiedName.split(".").pop(),
    kind: "function",
    filePath,
    line,
    endLine,
    qualifiedName,
    localKey: `${filePath}#${qualifiedName}`,
  });
  const call = (from, to, filePath, line) => ({ from, to, kind: "CALLS", filePath, line });
  const manifest = {
    symbols: [
      symbol("Ledger", "a.py", 1),
      symbol("Ledger.post", "a.py", 2),
      symbol("Ledger.total", "a.py", 10),
      symbol("closed", "a.ts", 1, 3),
      symbol("run", "b.py", 1),
      symbol("job", "c.py", 1),
    ],
    edges: [
      call("c.py#job", "a.py#Ledger.post", "c.py", 4),
      call("b.py#run", "a.py#Ledger.post", "b.py", 2), // b.py is in the diff: its author saw it
      call("c.py#job", "a.py#Ledger.total", "c.py", 5), // not changed
      call("c.py#job", "a.ts#closed", "c.py", 6), // line 9 of a.ts is past the end of `closed`
      { ...call("c.py#job", "a.py#Ledger.post", "c.py", 7), kind: "REFERENCES" },
    ],
  };
  const changed = new Map([
    ["a.py", [5]],
    ["a.ts", [9]],
    ["b.py", [1]],
  ]);
  assert.deepEqual(outsideCallersOfChangedSymbols(manifest, changed), [
    {
      symbol: "Ledger.post",
      filePath: "a.py",
      line: 2,
      callers: [{ filePath: "c.py", line: 4, from: "job" }],
    },
  ]);
});

test("the block states the verdict, what is missing, checks, findings, the guard and the callers", () => {
  const block = buildReviewerBlock({
    commit: "c".repeat(40),
    verdict: verdict(),
    checks: [
      { name: "sandbox:companion", ok: true, detail: "1120 tests" },
      { name: "lint", ok: false },
    ],
    lastGuard: {
      decision: "REVIEW_REQUIRED",
      severity: "WARNING",
      checkedAt: "2026-12-15T10:42:01.627Z",
      action: "pre-push",
      resources: [],
      conflictCount: 12,
      conflicts: Array.from({ length: 12 }, (_, i) => ({
        reason: `/home/dev/work/repo/a.py overlaps worktree /home/dev/work/.worktrees/w${i}`,
      })),
    },
    root: "/home/dev/work/repo",
    home: "/home/dev",
    callers: [
      {
        symbol: "Ledger.post",
        filePath: "a.py",
        line: 2,
        callers: Array.from({ length: 7 }, (_, i) => ({
          filePath: "c.py",
          line: i + 1,
          from: "job",
        })),
      },
    ],
  });
  assert.equal(block.split("\n")[0], "<!-- snipara-reviewer-block -->");
  assert.match(block, /### Reviewer block for `cccccccccccc`/);
  assert.match(
    block,
    /\*\*Verdict: partial\*\* against `origin\/dev` \(`bbbbbbbbbbbb`\); 1 of 2 changed files covered/
  );
  assert.match(block, /- Missing: files not covered: b\.py/);
  assert.match(block, /- `sandbox:companion`: passed \(1120 tests\)\n- `lint`: FAILED/);
  // One line per finding, and its backticks cannot close a code span.
  assert.match(block, /- major `a\.py:3`: the `empty` case is missed/);
  assert.match(
    block,
    /\*\*Last collaboration guard\*\* \(pre-push, 2026-12-15T10:42:01\.627Z\): REVIEW_REQUIRED, 12 conflicts/
  );
  // No absolute path of the author's machine is published.
  assert.match(block, /- \.\/a\.py overlaps worktree ~\/work\/\.worktrees\/w9\n- and 2 more/);
  assert.doesNotMatch(block, /\/home\/dev/);
  assert.match(
    block,
    /- `Ledger\.post` \(`a\.py:2`\) is called from `c\.py:1` \(`job`\), .*`c\.py:5` \(`job`\) and 2 more/
  );
  assert.match(block, /no model was called/);

  const quietBlock = buildReviewerBlock({
    commit: "c".repeat(40),
    verdict: verdict({ state: "not_verified", coveredFiles: [], findings: [], missing: [] }),
    checks: [],
    lastGuard: { decision: "CLEAR", conflictCount: 0, conflicts: [] },
    callersNote: "no git here",
  });
  assert.match(quietBlock, /\*\*Verdict: not verified\*\*/);
  assert.match(quietBlock, /- None recorded\./);
  assert.match(quietBlock, /- No review covers this tree\./);
  assert.doesNotMatch(quietBlock, /collaboration guard/);
  assert.match(quietBlock, /- Not computed: no git here\./);
  assert.match(
    buildReviewerBlock({ commit: "c", verdict: verdict(), checks: [], callers: [] }),
    /- None found in the local code graph\./
  );
  // Part of the diff is not reviewed: "None." alone would read as a clean review of all of it.
  assert.match(
    buildReviewerBlock({
      commit: "c",
      verdict: verdict({ findings: [] }),
      checks: [],
      callers: [],
    }),
    /- None on the files a review covers\./
  );
});

test("the cuts keep what matters: blockers first, the true remainder, whole paths only", () => {
  const minor = (i) => ({ severity: "minor", file: "a.py", line: i, summary: `nit ${i}` });
  const block = buildReviewerBlock({
    commit: "c".repeat(40),
    verdict: verdict({
      findings: [
        ...Array.from({ length: 11 }, (_, i) => minor(i + 1)),
        { severity: "blocker", file: "a.py", line: 99, summary: "loses data" },
      ],
    }),
    checks: [],
    lastGuard: {
      decision: "BLOCKED",
      checkedAt: "2026-12-15T10:42:01.627Z",
      action: "pre-push",
      conflictCount: 12,
      // Fewer conflicts kept than counted: the remainder is what is not shown, 9.
      conflicts: [
        { reason: "/home/dev/work/repo/a.py is leased" },
        { reason: "see /home/dev/work/repo-2/a.py" },
        { reason: "and /home/dev/work/repo." },
      ],
    },
    root: "/home/dev/work/repo",
    home: "/home/dev",
    callers: [],
  });
  const findings = block.split("**Findings of the separate review**")[1].split("\n");
  assert.equal(findings[1], "- blocker `a.py:99`: loses data");
  assert.equal(findings[11], "- and 2 more");
  assert.match(
    block,
    /- \.\/a\.py is leased\n- see ~\/work\/repo-2\/a\.py\n- and ~\/work\/repo\.\n- and 9 more/
  );

  // A root of `/` hides nothing and must not eat every slash.
  assert.match(
    buildReviewerBlock({
      commit: "c",
      verdict: verdict(),
      checks: [],
      callers: [],
      root: "/",
      home: "/",
    }),
    /`origin\/dev`/
  );
  // An empty diff has nothing to find: that is not a missing review.
  assert.match(
    buildReviewerBlock({
      commit: "c",
      verdict: verdict({ state: "verified", coveredFiles: [], unreviewedFiles: [], findings: [] }),
      checks: [],
      callers: [],
    }),
    /\*\*Findings of the separate review\*\*\n- None\./
  );
});

test("verdict --markdown builds the block for a real commit from its receipts, guard and code graph", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-reviewer-block-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (file, lines) => fs.writeFileSync(path.join(dir, file), `${lines.join("\n")}\n`);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".snipara/\n");
  write("billing.py", [
    "def charge(amount):",
    "    return amount",
    "",
    "",
    "def refund(amount):",
    "    return -amount",
  ]);
  write("worker.py", [
    "from billing import charge, refund",
    "",
    "",
    "def run():",
    "    refund(1)",
    "    return charge(2)",
  ]);
  git("add", ".");
  git("commit", "-q", "-m", "first");
  git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
  write("billing.py", [
    "def charge(amount):",
    "    return round(amount)",
    "",
    "",
    "def refund(amount):",
    "    return -amount",
  ]);
  git("commit", "-qam", "round the charge");

  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  await quiet(() =>
    reviewCommand({
      cwd: dir,
      reviewer: `cat >/dev/null; echo '{"findings":[{"severity":"minor","file":"billing.py","line":2,"summary":"no test for a float"}]}'`,
    })
  );
  const statePath = getCollaborationStatePath(dir);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      ...createEmptyCollaborationState(),
      lastGuard: {
        decision: "REVIEW_REQUIRED",
        severity: "WARNING",
        checkedAt: "2026-12-15T10:42:01.627Z",
        action: "pre-push",
        resources: [],
        conflictCount: 1,
        conflicts: [
          {
            resource: { kind: "FILE", id: "billing.py" },
            reason: "billing.py overlaps another worktree",
          },
        ],
      },
    })
  );

  const { reviewerBlock } = require("../dist/index.js");
  const [code, block] = await quiet(() =>
    verdictCommand({ cwd: dir, require: "verified", format: (v, cwd) => reviewerBlock(cwd, v) })
  );
  assert.equal(code, 0);
  assert.match(block, /\*\*Verdict: verified\*\* against `origin\/main`.*1 of 1 changed files/);
  assert.match(block, /- `unit`: passed/);
  assert.match(block, /- minor `billing\.py:2`: no test for a float/);
  assert.match(block, /REVIEW_REQUIRED, 1 conflict\n- billing\.py overlaps another worktree/);
  // `charge` changed and worker.py, outside the diff, calls it; `refund` did not change.
  assert.match(block, /- `charge` \(`billing\.py:1`\) is called from `worker\.py:6` \(`run`\)/);
  assert.doesNotMatch(block, /`refund`/);
});
