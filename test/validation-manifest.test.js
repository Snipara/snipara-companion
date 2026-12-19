const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { isolatedEnv } = require("./helpers/isolated-env.cjs");
const hash = (data) => createHash("sha256").update(data).digest("hex");

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "manifest-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, value) =>
    fs.writeFileSync(path.join(cwd, file), typeof value === "string" ? value : JSON.stringify(value));
  const current = {
    requestSha256: hash("request"),
    snapshotSha256: hash("snapshot"),
    commandSha256: hash("command"),
    imageId: "sha256:" + hash("image"),
    workKey: hash("lot"),
  };
  const receipt = {
    schema_version: "snipara.sandbox.validation.v1", run_id: "a".repeat(32),
    status: "passed", cleanup_complete: true, exit_code: 0, backend: "docker",
    request_sha256: current.requestSha256, snapshot: { sha256: current.snapshotSha256 },
    image_id: current.imageId, command_sha256: current.commandSha256,
    log_sha256: hash("private output"),
    artifacts: [{ name: "artifact-0-0", sha256: hash("report"), size: 6 }],
  };
  const dir = "store/" + receipt.run_id;
  fs.mkdirSync(path.join(cwd, dir), { recursive: true });
  write(dir + "/receipt.json", receipt);
  write(dir + "/output.log", "private output");
  write(dir + "/artifact-0-0", "report");
  const run = { ...receipt, work_reuse: { state: "executed", key: current.workKey }, output_tail: "private output".repeat(500) };
  const verification = { schema_version: receipt.schema_version, run_id: receipt.run_id, valid: true, reasons: [], receipt };
  write("run.json", run);
  write("verify.json", verification);
  const entry = { run: "run.json", verify: "verify.json", store: "store", current };
  function manifest(runs = [entry], cases, code = 0) {
    write("batch.json", { runs, cases });
    const result = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/index.js"),
      "validation", "manifest", "--batch", "batch.json"], { cwd, env: isolatedEnv(), encoding: "utf8" });
    assert.equal(result.status, code, result.stderr + result.stdout.slice(0, 256));
    assert.doesNotMatch(result.stdout + result.stderr, /private output|private case/);
    return JSON.parse(result.stdout);
  }
  return { cwd, dir, write, run, verification, current, entry, manifest };
}

test("compact batch pins evidence and keeps exact matches separate from authority and cases", (t) => {
  const f = fixture(t);
  f.write("cases.json", { status: "incomplete", expected: 4, passed: 2, missing: [{ fullName: "private case" }],
    duplicates: [{}], waivers: [{ applied: true }, { applied: false }] });
  const batch = f.manifest([f.entry], "cases.json");
  assert.equal(batch.executionAuthorized, false);
  assert.equal(batch.verificationFresh, false);
  assert.deepEqual(batch.cases.delta, { expected: 4, passed: 2, missing: 1, duplicates: 1, waived: 1 });
  assert.equal(batch.runs[0].runId, f.run.run_id);
  assert.deepEqual(batch.runs[0].identity, f.current);
  assert.deepEqual(batch.runs[0].preview, { exactMatch: true, eligible: false, reasons: [] });
  assert.equal(batch.runs[0].evidence.length, 5);
  for (const ref of [...batch.runs[0].evidence, batch.cases.evidence]) {
    assert.equal(ref.sha256, hash(fs.readFileSync(path.join(f.cwd, ref.path))));
  }
  assert.ok(JSON.stringify(batch).length < JSON.stringify(f.run).length);
});

test("a missing or different input, key, or changed artifact cannot be an exact match", (t) => {
  const f = fixture(t);
  const check = (reason) => {
    const { preview } = f.manifest().runs[0];
    assert.equal(preview.exactMatch, false);
    assert.ok(preview.reasons.includes(reason), JSON.stringify(preview));
  };
  for (const [field, reason] of Object.entries({ workKey: "work_key_changed", commandSha256: "command_changed",
    snapshotSha256: "snapshot_changed", requestSha256: "request_changed", imageId: "image_changed" })) {
    f.entry.current = { ...f.current, [field]: (field === "imageId" ? "sha256:" : "") + hash("changed") };
    check(reason);
  }
  delete f.entry.current;
  check("current_snapshot_not_observed");
  f.entry.current = f.current;
  f.write("run.json", { ...f.run, scope_sha256: hash("lot-a") });
  f.write("verify.json", { ...f.verification, scope_sha256: hash("lot-b") });
  check("scope_mismatch");
  f.write("run.json", f.run);
  f.write("verify.json", f.verification);
  f.write(f.dir + "/artifact-0-0", "edited");
  check("artifact_changed");
  f.write("verify.json", { ...f.verification, valid: false, reasons: ["snapshot_changed"] });
  check("saved_verification_rejected");
});

test("unpaired or mismatched evidence stays visible and unsafe or duplicate inputs fail closed", (t) => {
  const f = fixture(t);
  const second = { ...f.verification.receipt, run_id: "b".repeat(32) };
  fs.cpSync(path.join(f.cwd, f.dir), path.join(f.cwd, "store", second.run_id), { recursive: true });
  f.write("second.json", { ...second, work_reuse: f.run.work_reuse });
  f.write("store/" + second.run_id + "/receipt.json", second);
  const batch = f.manifest([f.entry, { ...f.entry, run: "second.json", verify: undefined }]);
  assert.equal(batch.runs[0].preview.exactMatch, true);
  assert.equal(batch.runs[1].preview.exactMatch, false);
  assert.deepEqual(batch.runs[1].identity, f.current);
  f.write("verify.json", { ...f.verification, receipt: { ...f.verification.receipt, exit_code: 1 } });
  assert.ok(f.manifest().runs[0].preview.reasons.includes("receipt_mismatch"));
  f.write("verify.json", { ...f.verification, run_id: "b".repeat(32) });
  assert.equal(f.manifest().runs[0].preview.exactMatch, false);
  f.manifest([f.entry, f.entry], undefined, 2);
  fs.symlinkSync("run.json", path.join(f.cwd, "link"));
  for (const run of ["../run.json", "link", "/etc/passwd"]) f.manifest([{ ...f.entry, run }], undefined, 2);
});
