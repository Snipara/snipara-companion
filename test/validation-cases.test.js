const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { isolatedEnv } = require("./helpers/isolated-env.cjs");

function check(t, inventory, reports, exit) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "validation-cases-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, value) => {
    fs.writeFileSync(path.join(cwd, file), JSON.stringify(value));
    return file;
  };
  const result = spawnSync(
    process.execPath,
    [
      path.resolve(__dirname, "../dist/index.js"),
      "validation",
      "cases",
      "--inventory",
      write("inventory.json", inventory),
      "--reports",
      ...reports.map((report, i) => write(`profile-${i}.json`, report)),
    ],
    { cwd, env: isolatedEnv(), encoding: "utf8" }
  );
  assert.equal(result.status, exit, result.stderr || result.stdout.slice(0, 500));
  assert.ok(result.stdout, result.stderr);
  assert.equal(fs.existsSync(path.join(cwd, ".snipara/workflow/validation-receipts.json")), false);
  return JSON.parse(result.stdout);
}

function profile(passed, pending = []) {
  const suites = new Map();
  function add({ file, fullName }, status) {
    if (!suites.has(file)) suites.set(file, { name: file, assertionResults: [] });
    suites.get(file).assertionResults.push({ fullName, status });
  }
  passed.forEach((item) => add(item, "passed"));
  pending.forEach((item) => add(item, "pending"));
  return { success: true, testResults: [...suites.values()] };
}

test("overlapping profiles close 214 pending cases only when each identity passes", (t) => {
  const inventory = Array.from({ length: 16486 }, (_, i) => ({
    file: `suite-${i % 933}.test.js`,
    fullName: `group test ${Math.floor(i / 933)}`,
  }));
  const base = inventory.slice(0, 16272);
  const gap = inventory.slice(base.length);
  const main = profile(base, gap);
  const sql = profile([...gap.slice(0, 172), base[0]]);
  const browser = profile([...gap.slice(172, 187), ...base.slice(1, 90)]);
  const jobs = gap.slice(187);
  assert.deepEqual(check(t, inventory, [main], 1).missing, gap);
  const complete = check(t, inventory, [main, sql, browser, profile(jobs)], 0);
  assert.equal(complete.status, "complete");
  assert.equal(complete.passed, inventory.length);
  assert.equal(complete.duplicates.length, 90);
  const short = profile([...jobs.slice(1), jobs[1]]);
  const result = check(t, inventory, [main, sql, browser, short], 1);
  assert.equal(result.status, "incomplete");
  assert.equal(result.passed, inventory.length - 1);
  assert.deepEqual(result.missing, [jobs[0]]);
  assert.deepEqual(result.duplicates.at(-1), { ...jobs[1], passes: 2 });
});

const first = { file: "a.test.js", fullName: "suite same name" };
const second = { ...first, file: "b.test.js" };

test("only the reviewed inventory can waive a case and the reason stays visible", (t) => {
  const inventory = [first, { ...second, waiver: "Tracked in QA-42" }];
  const result = check(t, inventory, [profile([first], [second])], 0);
  assert.equal(result.status, "complete_with_waivers");
  assert.equal(result.passed, 1);
  assert.deepEqual(result.waivers, [{ ...second, reason: "Tracked in QA-42", applied: true }]);
  const resolved = check(t, inventory, [profile([first, second])], 0);
  assert.equal(resolved.status, "complete");
  assert.equal(resolved.waivers[0].applied, false);
  const report = profile([first], [second]);
  report.testResults[1].assertionResults[0].waiver = "untrusted";
  assert.deepEqual(check(t, [second], [report], 1).missing, [second]);
});

test("ambiguous inventories and unsuccessful or malformed reports cannot pass", (t) => {
  const good = profile([first]);
  assert.deepEqual(check(t, [first, first], [good], 2).duplicate, first);
  for (const inventory of [[], [{ ...first, waiver: " " }]]) {
    assert.equal(check(t, inventory, [good], 2).status, "invalid_input");
  }
  const failed = profile([first]);
  failed.testResults[0].assertionResults[0].status = "failed";
  for (const bad of [failed, { ...good, success: false }, { success: true, testResults: [{}] }]) {
    assert.equal(check(t, [first], [good, bad], 2).status, "invalid_input");
  }
});
