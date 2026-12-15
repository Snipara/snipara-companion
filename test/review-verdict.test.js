const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  buildReviewBrief,
  parseReviewerOutput,
  computeVerdict,
  reviewCommand,
  recordCheckCommand,
  verdictCommand,
  readReviewReceipt,
  readCheckReceipts,
  gitState,
} = require("../dist/index.js");

const check = (over = {}) => ({
  schema: "snipara.check-receipt.v1",
  name: "sandbox:unit",
  ok: true,
  tree: "T1",
  dirty: false,
  at: "2026-11-13T00:00:00Z",
  ...over,
});
const review = (over = {}) => ({
  schema: "snipara.review-receipt.v1",
  commit: "C1",
  tree: "T1",
  dirty: false,
  base: "B",
  reviewer: "codex",
  readOnlyEnforced: true,
  briefSha256: "x",
  diffChars: 10,
  reviewedChars: 10,
  verdict: "pass",
  findings: [],
  createdAt: "2026-11-13T00:00:00Z",
  ...over,
});

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-review-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  git("add", ".");
  git("commit", "-q", "-m", "add the second line");
  return { dir, git };
}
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

test("brief carries the task, the checks and a bounded diff, and asks for findings only", () => {
  const brief = buildReviewBrief({
    task: "Add the second line",
    base: "aaaaaaaaaaaaaaaa",
    commit: "bbbbbbbbbbbbbbbb",
    stat: " a.txt | 1 +",
    diff: "x".repeat(70000),
    checks: [check(), check({ name: "lint", ok: false, detail: "3 findings" })],
    memories: ["Loopback only by address."],
  });
  assert.match(brief, /You did not write it/);
  assert.match(brief, /Start from the diff\. .* do not survey the repository/);
  assert.match(brief, /"findings"/);
  assert.match(brief, /## Task\nAdd the second line/);
  assert.match(brief, /- sandbox:unit: passed/);
  assert.match(brief, /- lint: FAILED \(3 findings\)/);
  assert.match(brief, /Loopback only by address/);
  assert.match(brief, /diff cut at 60000 characters of 70000/);
  assert.ok(brief.length < 62000);
  assert.match(
    buildReviewBrief({ task: "t", base: "a", commit: "b", stat: "", diff: "d" }),
    /None recorded\./
  );
});

test("reviewer output: findings are kept only when well formed; a blocker decides the verdict", () => {
  const ok = parseReviewerOutput(
    'Here you go:\n{"findings":[{"severity":"major","file":"a.ts","line":12,"summary":"misses  the empty case"}]}'
  );
  assert.deepEqual(ok, {
    verdict: "pass",
    findings: [{ severity: "major", summary: "misses the empty case", file: "a.ts", line: 12 }],
  });
  // A finding that is not well formed is never dropped: it could be the objection.
  assert.equal(
    parseReviewerOutput(
      '{"findings":[{"severity":"major","summary":"x"},{"severity":"praise","summary":"nice"}]}'
    ),
    null
  );
  assert.equal(parseReviewerOutput('{"findings":[{"severity":"blocker","summary":""}]}'), null);
  // Too many findings to keep: unreadable, never a silent cut.
  assert.equal(
    parseReviewerOutput(
      JSON.stringify({
        findings: Array.from({ length: 51 }, () => ({ severity: "minor", summary: "x" })),
      })
    ),
    null
  );
  assert.equal(
    parseReviewerOutput('{"findings":[{"severity":"blocker","summary":"drops rows"}]}').verdict,
    "blockers"
  );
  assert.deepEqual(parseReviewerOutput('{"findings":[]}'), { verdict: "pass", findings: [] });
  for (const bad of ["no json here", "{not json}", '{"verdict":"pass"}'])
    assert.equal(parseReviewerOutput(bad), null);
});

test("verdict: verified needs passed checks and a passing review on the same clean tree", () => {
  assert.equal(
    computeVerdict({ tree: "T1", dirty: false, checks: [check()], review: review() }).state,
    "verified"
  );
  const none = computeVerdict({ tree: "T1", dirty: false, checks: [], review: null });
  assert.equal(none.state, "not_verified");
  assert.equal(none.missing.length, 2);
  // Receipts of another tree, or taken with uncommitted changes, do not count.
  assert.equal(
    computeVerdict({
      tree: "T1",
      dirty: false,
      checks: [check({ tree: "T0" }), check({ dirty: true })],
      review: review({ tree: "T0" }),
    }).state,
    "not_verified"
  );
  const noSandbox = computeVerdict({ tree: "T1", dirty: false, checks: [], review: review() });
  assert.equal(noSandbox.state, "partial");
  assert.match(noSandbox.missing[0], /no check receipt/);
  assert.match(noSandbox.has[0], /separate review passed/);
  const failed = computeVerdict({
    tree: "T1",
    dirty: false,
    checks: [check(), check({ name: "lint", ok: false })],
    review: review(),
  });
  assert.equal(failed.state, "partial");
  assert.match(failed.missing[0], /failed checks: lint/);
  const blocked = computeVerdict({
    tree: "T1",
    dirty: false,
    checks: [check()],
    review: review({ verdict: "blockers", findings: [{ severity: "blocker", summary: "x" }] }),
  });
  assert.equal(blocked.state, "partial");
  assert.match(blocked.missing[0], /1 blocker/);
  assert.equal(
    computeVerdict({
      tree: "T1",
      dirty: false,
      checks: [check()],
      review: review({ verdict: "unreadable" }),
    }).state,
    "partial"
  );
  const cut = computeVerdict({
    tree: "T1",
    dirty: false,
    checks: [check()],
    review: review({ diffChars: 90000, reviewedChars: 60000 }),
  });
  assert.equal(cut.state, "partial");
  assert.match(cut.missing[0], /only the first 60000 of 90000 characters/);
  assert.match(
    computeVerdict({
      tree: "T1",
      dirty: false,
      checks: [check()],
      review: review({ readOnlyEnforced: false }),
    }).has[1],
    /read-only access not enforced/
  );
  const dirty = computeVerdict({ tree: "T1", dirty: true, checks: [check()], review: review() });
  assert.equal(dirty.state, "partial");
  assert.match(dirty.missing[0], /uncommitted changes/);
});

test("review runs the given reviewer on the commit's diff and binds the receipt to its tree", async (t) => {
  const { dir } = repo(t);
  const state = gitState(dir);
  const seen = path.join(dir, "..", `brief-${path.basename(dir)}.txt`);
  t.after(() => fs.rmSync(seen, { force: true }));
  const reviewer = `cat > '${seen}'; printf '%s' '{"findings":[{"severity":"minor","file":"a.txt","line":2,"summary":"second line has no test"}]}'`;
  const [code, out] = await quiet(() =>
    reviewCommand({ cwd: dir, task: "Add the second line", reviewer })
  );
  assert.equal(code, 0);
  assert.match(out, /review: pass with findings \(1 minor\); reviewer cat/);
  assert.match(out, /minor: a\.txt:2 — second line has no test/);
  const brief = fs.readFileSync(seen, "utf8");
  assert.match(brief, /\+two/);
  assert.match(brief, /## Task\nAdd the second line/);
  const receipt = readReviewReceipt(dir, state.tree);
  assert.equal(receipt.tree, state.tree);
  assert.equal(receipt.commit, state.commit);
  assert.equal(receipt.dirty, false);
  assert.equal(receipt.findings.length, 1);
  assert.equal(receipt.readOnlyEnforced, false);
  assert.equal(receipt.reviewedChars, receipt.diffChars);

  const [blocked] = await quiet(() =>
    reviewCommand({
      cwd: dir,
      reviewer: `cat >/dev/null; echo '{"findings":[{"severity":"blocker","summary":"breaks a"}]}'`,
    })
  );
  assert.equal(blocked, 2);
  const [unreadable, text] = await quiet(() =>
    reviewCommand({ cwd: dir, reviewer: "cat >/dev/null; echo sorry" })
  );
  assert.equal(unreadable, 3);
  assert.match(text, /held no usable findings object/);
  const [crashed, why] = await quiet(() =>
    reviewCommand({ cwd: dir, reviewer: "cat >/dev/null; exit 7" })
  );
  assert.equal(crashed, 3);
  assert.match(why, /could not be run/);
  assert.equal(readReviewReceipt(dir, state.tree).verdict, "unreadable");
});

test("verdict command: partial without the Sandbox, verified with a check receipt, never blocks unless asked", async (t) => {
  const { dir } = repo(t);
  let [code, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.equal(code, 0);
  assert.match(out, /verdict: not verified/);
  await quiet(() =>
    reviewCommand({ cwd: dir, reviewer: `cat >/dev/null; echo '{"findings":[]}'` })
  );
  [code, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.equal(code, 0);
  assert.match(out, /verdict: partial/);
  assert.match(out, /- no check receipt for this tree/);
  [code] = await quiet(() => verdictCommand({ cwd: dir, require: "verified" }));
  assert.equal(code, 2);
  // A check run while an untracked file sits in the tree does not vouch for the commit.
  fs.writeFileSync(path.join(dir, "stray.txt"), "x");
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  assert.equal(readCheckReceipts(dir)[0].dirty, true);
  [, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.match(out, /receipts for commit .* do not count/);
  assert.match(out, /stray.txt/);
  fs.rmSync(path.join(dir, "stray.txt"));
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  assert.equal(readCheckReceipts(dir).length, 1);
  [code, out] = await quiet(() => verdictCommand({ cwd: dir, require: "verified", json: true }));
  assert.equal(code, 0);
  assert.equal(JSON.parse(out).state, "verified");
  // A new commit has its own tree: the receipts of the previous one no longer vouch for it.
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
  [code, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.match(out, /uncommitted changes/);
  execFileSync("git", ["commit", "-qam", "third"], { cwd: dir });
  [code, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.match(out, /verdict: not verified/);
});

const passingReviewer = `cat >/dev/null; echo '{"findings":[]}'`;
const runReview = async (dir, options = {}) => {
  const [code, out] = await quiet(() =>
    reviewCommand({ cwd: dir, reviewer: passingReviewer, json: true, ...options })
  );
  return { code, receipt: JSON.parse(out) };
};
const verdictJson = async (dir) =>
  JSON.parse((await quiet(() => verdictCommand({ cwd: dir, json: true })))[1]);

test("default base uses first parent when merged, takes the first candidate on a tie, never stale local main", async (t) => {
  const { dir, git } = repo(t);
  git("checkout", "-qb", "feature");
  fs.appendFileSync(path.join(dir, "a.txt"), "three\n");
  git("commit", "-qam", "third");
  git("branch", "-f", "main", "HEAD~2");
  const head = git("rev-parse", "HEAD").trim();
  const parent = git("rev-parse", "HEAD^1").trim();
  git("update-ref", "refs/remotes/origin/dev", head);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/dev");
  git("update-ref", "refs/remotes/origin/main", parent);
  const { receipt } = await runReview(dir);
  assert.equal(receipt.base, parent);
  assert.match(receipt.baseRef, /origin\/dev.*HEAD already contained.*HEAD\^1/);
  const [, out] = await quiet(() => reviewCommand({ cwd: dir, reviewer: passingReviewer }));
  assert.match(out.split("\n")[0], new RegExp(`^base: ${parent.slice(0, 12)} .*origin/dev`));
  git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  git("update-ref", "refs/remotes/origin/main", head);
  assert.match((await runReview(dir)).receipt.baseRef, /origin\/main.*HEAD already contained/);
  git("update-ref", "-d", "refs/remotes/origin/main");
  assert.match((await runReview(dir)).receipt.baseRef, /origin\/dev/);
});

test("default base is the nearest integration branch, not a default branch that lags behind it", async (t) => {
  const { dir, git } = repo(t);
  // main stays on the first commit; dev already holds the second one, merged by someone else.
  git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD^1").trim());
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const dev = git("rev-parse", "HEAD").trim();
  git("update-ref", "refs/remotes/origin/dev", dev);
  git("checkout", "-qb", "feature");
  fs.writeFileSync(path.join(dir, "b.txt"), "mine\n");
  git("add", ".");
  git("commit", "-qm", "my change");
  const { receipt } = await runReview(dir);
  assert.equal(receipt.base, dev);
  assert.equal(receipt.baseRef, "origin/dev");
  assert.deepEqual(receipt.coveredFiles, ["b.txt"]);
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  assert.equal((await verdictJson(dir)).state, "verified");
  // A dev that is behind main is not nearer: main stays the base.
  git("update-ref", "refs/remotes/origin/dev", git("rev-parse", "HEAD~2").trim());
  git("update-ref", "refs/remotes/origin/main", dev);
  assert.equal((await runReview(dir)).receipt.baseRef, "origin/main");
});

test("no reviewer is run on a tree whose check failed, nor on an empty diff", async (t) => {
  const { dir, git } = repo(t);
  git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD^1").trim());
  const state = gitState(dir);
  const ran = path.join(dir, "..", `ran-${path.basename(dir)}.txt`);
  t.after(() => fs.rmSync(ran, { force: true }));
  const reviewer = `cat >/dev/null; echo x >> '${ran}'; echo '{"findings":[]}'`;
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: false }));
  const [refused, why] = await quiet(() => reviewCommand({ cwd: dir, reviewer }));
  assert.equal(refused, 3);
  assert.match(why, /Not reviewed: unit failed on this tree/);
  assert.equal(fs.existsSync(ran), false);
  assert.equal(readReviewReceipt(dir, state.tree), null);

  const [empty, out] = await quiet(() =>
    reviewCommand({ cwd: dir, reviewer, force: true, base: "HEAD" })
  );
  assert.equal(empty, 0);
  assert.match(out, /reviewer none \(empty diff\)/);
  assert.equal(fs.existsSync(ran), false);

  const [forced] = await quiet(() => reviewCommand({ cwd: dir, reviewer, force: true }));
  assert.equal(forced, 0);
  assert.equal(fs.readFileSync(ran, "utf8"), "x\n");
});

test("cut diffs report partial, bound the limit, and cover only complete file sections", async (t) => {
  const { dir, git } = repo(t);
  fs.writeFileSync(path.join(dir, "b.txt"), "b".repeat(2000));
  git("add", ".");
  git("commit", "-qm", "large second file");
  const base = git("rev-parse", "HEAD~2").trim();
  const { receipt } = await runReview(dir, { base, maxDiffChars: 200 });
  assert.equal(receipt.truncated, true);
  assert.deepEqual(receipt.coveredFiles, ["a.txt"]);
  assert.deepEqual(receipt.unreviewedFiles, ["b.txt"]);
  assert.match(receipt.advice, /--files/);
  const [, out] = await quiet(() =>
    reviewCommand({ cwd: dir, base, maxDiffChars: 200, reviewer: passingReviewer })
  );
  assert.match(out, /review: partial \(diff cut/);
  assert.doesNotMatch(out, /review: pass/);
  assert.match(out, /b.txt.*--files/);
  git("update-ref", "refs/remotes/origin/main", base);
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  assert.deepEqual((await verdictJson(dir)).unreviewedFiles, ["b.txt"]);
  await runReview(dir, { files: ["b.txt"] });
  assert.equal((await verdictJson(dir)).state, "verified");
  assert.equal((await runReview(dir, { base, maxDiffChars: 4000 })).receipt.truncated, false);
  for (const limit of [0, -1, 400001, NaN, 1.5])
    await assert.rejects(() => runReview(dir, { maxDiffChars: limit }), /Invalid --max-diff-chars/);
});

test("irreversible deletes do not spend the diff budget on deleted content", async (t) => {
  const { dir, git } = repo(t);
  fs.writeFileSync(path.join(dir, "deleted.txt"), "deleted page\n".repeat(8000));
  git("add", ".");
  git("commit", "-qm", "page");
  fs.rmSync(path.join(dir, "deleted.txt"));
  git("add", "-u");
  git("commit", "-qm", "delete page");
  const { receipt } = await runReview(dir, { maxDiffChars: 1000 });
  assert.equal(receipt.truncated, false);
  assert.ok(receipt.diffChars < 1000);
  assert.deepEqual(receipt.coveredFiles, ["deleted.txt"]);
});

test("filtered reviews accumulate by range; legacy single-tree receipts still count", async (t) => {
  const { dir, git } = repo(t);
  const base = git("rev-parse", "HEAD").trim();
  git("update-ref", "refs/remotes/origin/main", base);
  fs.appendFileSync(path.join(dir, "a.txt"), "three\n");
  fs.writeFileSync(path.join(dir, "b.txt"), "new\n");
  git("add", ".");
  git("commit", "-qm", "two files");
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  const first = (await runReview(dir, { files: ["a.txt"] })).receipt;
  assert.deepEqual(first.coveredFiles, ["a.txt"]);
  let verdict = await verdictJson(dir);
  assert.equal(verdict.state, "partial");
  assert.deepEqual(verdict.unreviewedFiles, ["b.txt"]);
  assert.equal(verdict.base, base);
  const second = (await runReview(dir, { exclude: ["a.txt"] })).receipt;
  assert.deepEqual(second.coveredFiles, ["b.txt"]);
  assert.notEqual(first.receipt, second.receipt);
  assert.equal(fs.readdirSync(path.join(dir, ".snipara/receipts/review")).length, 2);
  verdict = await verdictJson(dir);
  assert.equal(verdict.state, "verified");
  assert.deepEqual(verdict.coveredFiles, ["a.txt", "b.txt"]);
  // Preserve the findings from a different range.
  const major = (
    await runReview(dir, {
      files: ["a.txt"],
      reviewer: `cat >/dev/null; echo '{"findings":[{"severity":"major","summary":"still open"}]}'`,
    })
  ).receipt;
  await runReview(dir, { files: ["b.txt"] });
  assert.ok((await verdictJson(dir)).majorFindings.some((f) => f.summary === "still open"));
  const directory = path.join(dir, ".snipara/receipts/review");
  fs.rmSync(directory, { recursive: true });
  fs.mkdirSync(directory);
  const legacy = { ...major, diffChars: 10, reviewedChars: 10 };
  delete legacy.coveredFiles;
  delete legacy.truncated;
  delete legacy.unreviewedFiles;
  fs.writeFileSync(path.join(directory, `${major.tree}.json`), JSON.stringify(legacy));
  assert.equal((await verdictJson(dir)).state, "verified");
  fs.writeFileSync(path.join(directory, `${major.tree}.json`), "broken json");
  assert.notEqual((await verdictJson(dir)).state, "verified");
});

test("narrow explicit bases, including HEAD's empty diff, cannot verify the branch", async (t) => {
  const { dir, git } = repo(t);
  git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD^1").trim());
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  await runReview(dir, { base: "HEAD" });
  let verdict = await verdictJson(dir);
  assert.equal(verdict.state, "partial");
  assert.deepEqual(verdict.unreviewedFiles, ["a.txt"]);
  await runReview(dir);
  assert.equal((await verdictJson(dir)).state, "verified");
  // Even a passing cut receipt does not cover its incomplete file.
  await runReview(dir, { maxDiffChars: 10 });
  assert.equal((await verdictJson(dir)).state, "partial");
});

test("major findings remain visible and only blockers block verified", async (t) => {
  const { dir } = repo(t);
  const reviewer = `cat >/dev/null; echo '{"findings":[{"severity":"major","file":"a.txt","summary":"first concern"},{"severity":"major","summary":"second concern"}]}'`;
  const [, out] = await quiet(() => reviewCommand({ cwd: dir, reviewer }));
  assert.match(out, /review: pass with findings \(2 major\)/);
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  const [, text] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.match(text, /verdict: verified/);
  assert.match(text, /Only blocker findings block verified/);
  assert.match(text, /major: a.txt — first concern/);
  assert.match(text, /major: second concern/);
  assert.match(text, /coverage: 1\/1 files/);
});

test("long check names use short collision-resistant filenames and keep the full name", async (t) => {
  const { dir } = repo(t);
  const name = "unit checks ".repeat(100);
  await quiet(() => recordCheckCommand({ cwd: dir, name, ok: true }));
  await quiet(() => recordCheckCommand({ cwd: dir, name: `${name}other`, ok: true }));
  const files = fs.readdirSync(path.join(dir, ".snipara/receipts/checks"));
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => f.length < 100));
  assert.ok(readCheckReceipts(dir).some((r) => r.name === name));
});

test("dirty verdict explains commit receipt invalidation and lists at most ten modified files", async (t) => {
  const { dir, git } = repo(t);
  await runReview(dir);
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  for (let i = 0; i < 12; i++)
    fs.writeFileSync(path.join(dir, `dirty-${String(i).padStart(2, "0")}.txt`), "x");
  const [, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.match(
    out,
    new RegExp(`receipts for commit ${git("rev-parse", "--short=12", "HEAD").trim()} do not count`)
  );
  assert.match(out, /dirty-00.txt/);
  assert.match(out, /dirty-09.txt/);
  assert.doesNotMatch(out, /dirty-10.txt|dirty-11.txt|no check receipt|no review receipt/);
  assert.equal((await verdictJson(dir)).state, "partial");
});

test("validation run records a Git-bound profile check; dirty and historical unbound runs do not count", async (t) => {
  const { dir, git } = repo(t);
  await runReview(dir);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "validation-check-fixture-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const request = path.join(fixture, "request.json");
  fs.writeFileSync(request, JSON.stringify({ workspace: dir, profile: "node" }));
  const fake = path.join(fixture, "sandbox");
  const payload = {
    schema_version: "snipara.sandbox.validation.v1",
    run_id: "a".repeat(32),
    status: "passed",
    cleanup_complete: true,
    exit_code: 0,
    backend: "docker",
  };
  fs.writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(payload)}'\n`, {
    mode: 0o755,
  });
  const cli = path.resolve(__dirname, "../dist/index.js");
  const run = () =>
    execFileSync(
      process.execPath,
      [cli, "validation", "run", "--request", request, "--sandbox-command", fake],
      {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1" },
      }
    );
  // Dirty source must not acquire a binding.
  fs.appendFileSync(path.join(dir, "a.txt"), "dirty\n");
  run();
  assert.equal(readCheckReceipts(dir).length, 0);
  git("checkout", "--", "a.txt");
  const result = JSON.parse(run());
  assert.equal(result.git_tree, gitState(dir).tree);
  assert.equal(result.git_commit, gitState(dir).commit);
  assert.equal((await verdictJson(dir)).state, "verified");
  assert.equal(readCheckReceipts(dir)[0].name, "node");
  const bindingDir = path.join(dir, ".snipara/validation/companion-checks");
  fs.rmSync(bindingDir, { recursive: true });
  // Original Sandbox results without a binding cannot qualify a commit.
  fs.writeFileSync(path.join(dir, ".snipara/validation/legacy.json"), JSON.stringify(payload));
  assert.equal((await verdictJson(dir)).state, "partial");
  assert.equal(readCheckReceipts(dir).length, 0);
});

test("review CLI exposes bounded limits and file filters; verdict help explains blocking severity", async (t) => {
  const { dir } = repo(t);
  const cli = path.resolve(__dirname, "../dist/index.js");
  const invoke = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1" },
    });
  const receipt = JSON.parse(
    invoke(
      "review",
      "--no-memory",
      "--reviewer",
      passingReviewer,
      "--max-diff-chars",
      "1",
      "--files",
      "a.txt",
      "--exclude",
      "unrelated.txt",
      "--json"
    )
  );
  assert.equal(receipt.truncated, true);
  assert.equal(receipt.reviewedChars, 1);
  assert.deepEqual(receipt.unreviewedFiles, ["a.txt"]);
  assert.match(
    invoke("verdict", "--help").replace(/\s+/g, " "),
    /only blocker findings block verified/
  );
});

test("review coverage survives a main merge only for identical complete file diffs; checks stay tree-bound", async (t) => {
  const { dir, git } = repo(t);
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-qb", "feature");
  fs.appendFileSync(path.join(dir, "a.txt"), "feature\n");
  fs.writeFileSync(path.join(dir, "b.txt"), "feature b\n");
  git("add", ".");
  git("commit", "-qm", "feature");
  git("update-ref", "refs/remotes/origin/main", base);
  const first = (
    await runReview(dir, {
      reviewer: `cat >/dev/null; echo '{"findings":[{"severity":"minor","file":"a.txt","summary":"keep visible"}]}'`,
    })
  ).receipt;
  assert.deepEqual(Object.keys(first.fileDiffHashes), ["a.txt", "b.txt"]);
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  git("checkout", "main");
  fs.writeFileSync(path.join(dir, "from-main.txt"), "main only\n");
  git("add", "from-main.txt");
  git("commit", "-qm", "main moved");
  git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
  git("checkout", "feature");
  git("merge", "--no-edit", "main");
  let verdict = await verdictJson(dir);
  assert.equal(verdict.state, "partial");
  assert.deepEqual(verdict.coveredFiles, ["a.txt", "b.txt"]);
  assert.ok(
    verdict.coverage.every(
      (c) =>
        c.status === "carried" &&
        c.receipts[0].commit === first.commit &&
        c.receipts[0].createdAt === first.createdAt
    )
  );
  assert.ok(verdict.findings.some((f) => f.summary === "keep visible"));
  const [, out] = await quiet(() => verdictCommand({ cwd: dir }));
  assert.match(out, /carried over.*commit/);
  assert.match(out, /minor: a.txt — keep visible/);
  assert.match(out, /no check receipt for this tree/);
  await quiet(() => recordCheckCommand({ cwd: dir, name: "unit", ok: true }));
  assert.equal((await verdictJson(dir)).state, "verified");
  fs.appendFileSync(path.join(dir, "b.txt"), "changed\n");
  git("commit", "-qam", "change b");
  verdict = await verdictJson(dir);
  assert.deepEqual(verdict.coveredFiles, ["a.txt"]);
  assert.deepEqual(verdict.unreviewedFiles, ["b.txt"]);
  assert.equal(verdict.coverage.find((c) => c.file === "b.txt").status, "uncovered");
  // Old receipts without hashes must not acquire cross-tree coverage.
  const receiptPath = path.join(dir, first.receipt);
  const legacy = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  delete legacy.fileDiffHashes;
  fs.writeFileSync(receiptPath, JSON.stringify(legacy));
  assert.deepEqual((await verdictJson(dir)).coveredFiles, []);
});

test("carryover rejects incomplete, dirty and changed diffs and retains blocking findings", () => {
  const candidate = {
    tree: "T2",
    dirty: false,
    base: "B2",
    changedFiles: ["a", "b"],
    fileDiffHashes: { a: "same", b: "changed" },
    checks: [check({ tree: "T2" })],
  };
  const previous = review({ coveredFiles: ["a", "b"], fileDiffHashes: { a: "same", b: "old" } });
  assert.deepEqual(computeVerdict({ ...candidate, review: previous }).coveredFiles, ["a"]);
  assert.deepEqual(
    computeVerdict({ ...candidate, review: { ...previous, coveredFiles: [] } }).coveredFiles,
    []
  );
  assert.deepEqual(
    computeVerdict({ ...candidate, review: { ...previous, dirty: true } }).coveredFiles,
    []
  );
  const blocked = computeVerdict({
    ...candidate,
    review: {
      ...previous,
      verdict: "blockers",
      findings: [{ severity: "blocker", file: "a", summary: "still broken" }],
    },
  });
  assert.equal(blocked.state, "partial");
  assert.ok(blocked.findings.some((f) => f.summary === "still broken"));
  assert.ok(blocked.missing.some((m) => /blocker/.test(m)));
});

test("a fixed file stops carrying the old blocker once a newer review covers it", () => {
  const candidate = {
    tree: "T2",
    dirty: false,
    base: "B2",
    changedFiles: ["a", "b"],
    fileDiffHashes: { a: "fixed", b: "same" },
    checks: [check({ tree: "T2" })],
  };
  const old = review({
    tree: "T1",
    commit: "c1",
    createdAt: "2026-12-02T10:00:00.000Z",
    verdict: "blockers",
    coveredFiles: ["a", "b"],
    fileDiffHashes: { a: "broken", b: "same" },
    findings: [{ severity: "blocker", file: "a", summary: "race in a" }],
  });
  // The fix changed a: the old blocker no longer decides it, and a is not covered until reviewed again.
  const afterFix = computeVerdict({ ...candidate, reviews: [old] });
  assert.equal(afterFix.state, "partial");
  assert.ok(!afterFix.findings.some((f) => f.summary === "race in a"));
  assert.deepEqual(afterFix.unreviewedFiles, ["a"]);
  // A narrow review of a on the new tree closes the range: b stays carried from the old review.
  const narrow = review({
    tree: "T2",
    base: "B2",
    commit: "c2",
    createdAt: "2026-12-02T11:00:00.000Z",
    coveredFiles: ["a"],
    fileDiffHashes: { a: "fixed" },
    findings: [],
  });
  const verified = computeVerdict({ ...candidate, reviews: [old, narrow] });
  assert.equal(verified.state, "verified", verified.missing.join("; "));
  assert.deepEqual(
    verified.coverage.map((c) => c.status),
    ["current", "carried"]
  );
  // On the same tree, a newer narrow review never clears a blocker: nothing changed.
  const sameTree = computeVerdict({
    ...candidate,
    fileDiffHashes: { a: "broken", b: "same" },
    tree: "T1",
    base: "B2",
    checks: [check({ tree: "T1" })],
    reviews: [
      { ...old, base: "B2" },
      { ...narrow, tree: "T1" },
    ],
  });
  assert.equal(sameTree.state, "partial");
  assert.ok(sameTree.missing.some((m) => /blocker/.test(m)));
});

test("a carried receipt keeps blockers it cannot locate until a newer review covers its files (Codex P1 on #171)", () => {
  // Merging an unrelated default-branch change gives a new tree; a and b keep the same diff.
  const candidate = {
    tree: "T2",
    dirty: false,
    base: "B2",
    changedFiles: ["a", "b"],
    fileDiffHashes: { a: "same-a", b: "same-b" },
    checks: [check({ tree: "T2" })],
  };
  const old = review({
    tree: "T1",
    commit: "c1",
    createdAt: "2026-12-02T10:00:00.000Z",
    coveredFiles: ["a", "b"],
    fileDiffHashes: { a: "same-a", b: "same-b" },
  });
  const unlocated = computeVerdict({
    ...candidate,
    reviews: [
      {
        ...old,
        verdict: "blockers",
        findings: [{ severity: "blocker", summary: "migration drops a column" }],
      },
    ],
  });
  assert.equal(unlocated.state, "partial");
  assert.ok(unlocated.missing.some((m) => /1 blocker/.test(m)));
  assert.ok(unlocated.findings.some((f) => f.summary === "migration drops a column"));
  const outside = computeVerdict({
    ...candidate,
    reviews: [
      {
        ...old,
        verdict: "blockers",
        findings: [
          { severity: "blocker", file: "caller.ts", summary: "caller still uses the old shape" },
        ],
      },
    ],
  });
  assert.equal(outside.state, "partial");
  const verdictOnly = computeVerdict({
    ...candidate,
    reviews: [{ ...old, verdict: "blockers", findings: [] }],
  });
  assert.equal(verdictOnly.state, "partial");
  // A newer review on the new tree that covers every file supersedes the old receipt.
  const fresh = review({
    tree: "T2",
    base: "B2",
    commit: "c2",
    createdAt: "2026-12-02T11:00:00.000Z",
    coveredFiles: ["a", "b"],
    fileDiffHashes: { a: "same-a", b: "same-b" },
  });
  const resolved = computeVerdict({
    ...candidate,
    reviews: [
      {
        ...old,
        verdict: "blockers",
        findings: [{ severity: "blocker", summary: "migration drops a column" }],
      },
      fresh,
    ],
  });
  assert.equal(resolved.state, "verified", resolved.missing.join("; "));
});
