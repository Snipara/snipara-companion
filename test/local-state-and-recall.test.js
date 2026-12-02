const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");

const {
  COMPANION_STATE_GITIGNORE_ENTRIES,
  ensureCompanionStateIsGitIgnored,
  isLocalStatePath,
  isLocalStateStatusLine,
  withoutLocalStateStatusLines,
  readLocalGitState,
  normalizeRecallResult,
  buildVerificationPlan,
} = require("../dist/index.js");

test("local state helper matches a .snipara segment at any depth", () => {
  assert.equal(isLocalStatePath(".snipara/code-impact/latest.json"), true);
  assert.equal(isLocalStatePath("packages/cli/.snipara/collaboration/"), true);
  assert.equal(isLocalStatePath("a\\.snipara\\b"), true);
  assert.equal(isLocalStatePath("src/.sniparaignore"), false);
  assert.equal(isLocalStatePath("src/snipara/x.ts"), false);
  assert.equal(isLocalStateStatusLine("?? packages/cli/.snipara/collaboration/"), true);
  assert.equal(isLocalStateStatusLine("R  a.ts -> pkg/.snipara/a.ts"), true);
  assert.equal(isLocalStateStatusLine(" M src/index.ts"), false);
  assert.equal(isLocalStateStatusLine("M src/index.ts"), false);
  assert.deepEqual(
    withoutLocalStateStatusLines(["?? .snipara/x/", "?? pkg/.snipara/y/", " M src/a.ts"]),
    [" M src/a.ts"]
  );
});

test("status git state ignores an untracked nested .snipara directory", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-dirty-"));
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  fs.mkdirSync(path.join(repo, "packages", "cli", ".snipara", "collaboration"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(repo, "packages", "cli", ".snipara", "collaboration", "s.json"), "{}");
  assert.deepEqual(readLocalGitState(repo).statusLines, []);
  fs.writeFileSync(path.join(repo, "real.txt"), "x");
  assert.deepEqual(readLocalGitState(repo).statusLines, ["?? real.txt"]);
});

test("recall result keeps the requested query when the server omits it", () => {
  assert.equal(normalizeRecallResult({ memories: [] }, "some text").query, "some text");
  assert.equal(
    normalizeRecallResult({ memories: [], query: "from server" }, "some text").query,
    "from server"
  );
});

test("a skipped impact is reported as skipped, not unavailable", () => {
  const plan = buildVerificationPlan({ changedFiles: [], skipImpact: true });
  const codes = plan.missingChecks.map((gap) => gap.code);
  assert.ok(codes.includes("impact_skipped"));
  assert.ok(!codes.includes("impact_unavailable"));
});

test("init's .gitignore entries keep Companion state out of git add . at any depth", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "companion-ignore-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n/.snipara/companion/");

  const added = ensureCompanionStateIsGitIgnored(dir);
  assert.deepEqual(
    added,
    COMPANION_STATE_GITIGNORE_ENTRIES.filter((e) => e !== "/.snipara/companion/")
  );
  assert.ok(COMPANION_STATE_GITIGNORE_ENTRIES.includes("**/.snipara/receipts/"));
  const written = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  assert.ok(
    written.startsWith("node_modules/\n/.snipara/companion/\n# Snipara Companion local state\n"),
    written
  );
  assert.deepEqual(ensureCompanionStateIsGitIgnored(dir), []);
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), written);

  for (const file of [
    ".snipara/companion/config.json",
    ".snipara/workflow/state.json",
    ".snipara/collaboration/session.json",
    ".snipara/context-pack/latest.json",
    ".snipara/team-sync/session.json",
    "packages/app/.snipara/activity/session.json",
    "packages/app/.snipara/stuck-guard/a.json",
    ".snipara/validation/run/receipt.json",
    ".snipara/receipts/review/review.json",
    "packages/app/.snipara/receipts/checks/check.json",
    ".snipara/producer-loop/a.json",
    ".snipara/code-overlay/latest.json",
    "packages/app/.snipara/code-impact/latest.json",
    ".snipara/plans/kept.md",
    "src/index.ts",
  ]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "{}\n");
  }
  git("add", ".");
  assert.deepEqual(git("diff", "--cached", "--name-only").trim().split("\n").sort(), [
    ".gitignore",
    ".snipara/plans/kept.md",
    "src/index.ts",
  ]);
});

test("init adds nothing when .gitignore already ignores every .snipara folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "companion-ignore-all-"));
  fs.writeFileSync(path.join(dir, ".gitignore"), ".snipara/\n");
  assert.deepEqual(ensureCompanionStateIsGitIgnored(dir), []);
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), ".snipara/\n");

  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "companion-ignore-new-"));
  assert.equal(
    ensureCompanionStateIsGitIgnored(fresh).length,
    COMPANION_STATE_GITIGNORE_ENTRIES.length
  );
  assert.equal(
    fs.readFileSync(path.join(fresh, ".gitignore"), "utf8"),
    ["# Snipara Companion local state", ...COMPANION_STATE_GITIGNORE_ENTRIES, ""].join("\n")
  );
});
