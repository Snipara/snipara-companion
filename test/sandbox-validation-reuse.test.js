const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { isolatedEnv } = require("./helpers/isolated-env.cjs");
const { loadRuntimeSource: loadSource } = require("./helpers/runtime-source.cjs");
const { invokeSandboxValidation } = loadSource(
  path.resolve(__dirname, "../src/runtime/sandbox-validation.ts")
);
const { expectedSandboxScope } = loadSource(
  path.resolve(__dirname, "../src/runtime/sandbox-identity.ts")
);

function fixture(t, { help = "Options: --scope --no-reuse", run, overrides } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "companion reuse quotes' $-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const request = path.join(folder, 'request "quoted".json');
  const store = path.join(folder, "evidence $literal");
  const sandboxCommand = path.join(folder, 'sandbox "quoted"');
  const callsFile = path.join(folder, "calls.jsonl");
  const executionsFile = path.join(folder, "executions.jsonl");
  const savedFile = path.join(folder, "saved.json");
  const verifyFile = path.join(folder, "verify.json");
  fs.writeFileSync(
    request,
    JSON.stringify({ workspace: folder, image: "sha256:" + "a".repeat(64), argv: ["true"] })
  );
  const receipt = {
    schema_version: "snipara.sandbox.validation.v1",
    run_id: "a".repeat(32),
    status: "passed",
    cleanup_complete: true,
    exit_code: 0,
    backend: "docker",
    request_sha256: "b".repeat(64),
    ...overrides,
  };
  // Stand-in for Sandbox 3.2+: it coordinates a scoped run itself and reuses a saved receipt.
  const defaultRun = `
const savedFile=${JSON.stringify(savedFile)};
fs.mkdirSync(${JSON.stringify(path.join(store, receipt.run_id))},{recursive:true,mode:0o700});
const key="c".repeat(64);
const tail={output_tail:"tests passed",output_tail_truncated:false};
if(fs.existsSync(savedFile)&&!args.includes('--no-reuse')) {
  console.log(JSON.stringify({...JSON.parse(fs.readFileSync(savedFile,'utf8')),...tail,work_reuse:{state:'reused',key}}));
} else {
  fs.appendFileSync(${JSON.stringify(executionsFile)},'run\\n');
  fs.writeFileSync(savedFile,JSON.stringify(receipt));
  console.log(JSON.stringify({...receipt,...tail,work_reuse:{state:'executed',key}}));
}`;
  fs.writeFileSync(
    sandboxCommand,
    `#!${process.execPath}
const fs=require('node:fs');const args=process.argv.slice(2);
const receipt=${JSON.stringify(receipt)};
fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({args,env:Object.keys(process.env)})+'\\n');
if(args.includes('--help')) {console.log(${JSON.stringify(help)});process.exit(0);}
if(args[1]==='verify'&&!args.includes('--scope')) {console.log(fs.readFileSync(${JSON.stringify(verifyFile)},'utf8'));process.exit(0);}
if(!args.includes('--scope')) {fs.appendFileSync(${JSON.stringify(executionsFile)},'run\\n');console.log(JSON.stringify(receipt));process.exit(0);}
${run ?? defaultRun}
`,
    { mode: 0o755 }
  );
  const readLines = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
  return {
    request,
    store,
    sandboxCommand,
    receipt,
    verifyFile,
    options: { request, store, sandboxCommand, scope: 'lot "quoted" $literal' },
    calls: () => readLines(callsFile).map((line) => JSON.parse(line)),
    executions: () => readLines(executionsFile).length,
  };
}

// Return the failed command's own output, independent of the successful reuse fixture.
const failedRun = 'console.log(JSON.stringify({...receipt, work_reuse:{state:"executed"}}));';

test("the first failure survives later collection and cleanup errors", async (t) => {
  for (const [overrides, primary, secondary] of [
    [{ status: "failed", exit_code: 1 }, "command_failed", []],
    [{ status: "failed", exit_code: 137, log_error: "log", artifact_error: "missing",
       cleanup_complete: false, stage: "cleanup" }, "command_failed",
     ["output_collection_failed", "artifact_collection_failed", "cleanup_failed"]],
    [{ status: "artifact_error", artifact_error: "missing" }, "artifact_collection_failed", []],
    [{ status: "collection_error", log_error: "log" }, "output_collection_failed", []],
    [{ status: "timeout", exit_code: null, stage: "command_execution" }, "execution_timeout", []],
    [{ status: "timeout", exit_code: 3 }, "command_failed", ["execution_timeout"]],
    [{ status: "cancelled", exit_code: null }, "execution_cancelled", []],
    [{ status: "failed", exit_code: null, signal: "SIGTERM" }, "command_failed", []],
    [{ status: "cleanup_failed", cleanup_complete: false }, "cleanup_failed", []],
  ]) {
    const f = fixture(t, { run: failedRun, overrides: { stage: "result_collection", ...overrides } });
    const { exitCode, result } = await invokeSandboxValidation("run", f.options);
    assert.equal(exitCode, 2);
    assert.deepEqual(result, { ...f.receipt, work_reuse: { state: "executed" },
      failure: { primary, secondary } });
  }
});

test("historical failures keep their original receipt and verifier reasons", async (t) => {
  const f = fixture(t, { overrides: { status: "failed", exit_code: 1 } });
  const reply = { schema_version: f.receipt.schema_version, run_id: f.receipt.run_id,
    valid: false, reasons: ["run_not_accepted"], receipt: f.receipt };
  fs.writeFileSync(f.sandboxCommand, '#!' + process.execPath + '\nconsole.log(JSON.stringify(' + JSON.stringify(reply) + '));');
  const { result, exitCode } = await invokeSandboxValidation("verify", { ...f.options, runId: reply.run_id });
  assert.equal(exitCode, 2);
  assert.deepEqual(result, { ...reply, failure: { primary: "command_failed", secondary: [] } });
});

test("disk hints cite explicit paths without copying logs or overriding the exit status", async (t) => {
  const f = fixture(t, { run: failedRun, overrides: { status: "failed", exit_code: 1,
    output_tail: "No space left on device: '/tmp/private-cache'\n/work/unrelated" } });
  const { result } = await invokeSandboxValidation("run", f.options);
  assert.deepEqual(result.failure, { primary: "command_failed", secondary: [],
    storage_hint: { code: "ENOSPC", mount: "/tmp" } });
});

test("a rejected request identifies the oversized argument without echoing it", async (t) => {
  const f = fixture(t, { run: 'console.error("Invalid validation request request.json: argv: Value error, argv contains an empty, oversized or NUL argument"); process.exit(2);' });
  fs.writeFileSync(f.request, JSON.stringify({ argv: ["node", "-e", "🧪".repeat(4107)] }));
  const { result, exitCode } = await invokeSandboxValidation("gate", f.options);
  assert.equal(exitCode, 2);
  assert.match(result.reason, /argv\[2\].*4107 Unicode code points.*4096.*reviewed script/);
  assert.doesNotMatch(JSON.stringify(result), /🧪/);
});

test("a scoped rejection adds a reason without changing the reuse decision", async (t) => {
  const blocked = { status: "validation_reuse_needs_review", reason_code: "request_invalid",
    work_reuse: { state: "needs_review", reason: "Invalid validation request file: argv: invalid" } };
  const f = fixture(t, { run: "console.log(JSON.stringify(" + JSON.stringify(blocked) + "));" });
  fs.writeFileSync(f.request, JSON.stringify({ argv: ["node", "x".repeat(9408)] }));
  const { result, exitCode } = await invokeSandboxValidation("run", f.options);
  assert.equal(exitCode, 2);
  assert.match(result.reason, /argv\[1\].*9408 Unicode code points.*4096/);
  assert.deepEqual(result.work_reuse, blocked.work_reuse);
});

test("scoped runs go to Sandbox directly and preserve shared reuse receipts with a clean environment", async (t) => {
  const f = fixture(t);
  const previous = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    RLM_API_KEY: process.env.RLM_API_KEY,
    SNIPARA_API_KEY: process.env.SNIPARA_API_KEY,
  };
  Object.assign(process.env, {
    OPENAI_API_KEY: "synthetic-provider",
    RLM_API_KEY: "synthetic-memory",
    SNIPARA_API_KEY: "synthetic-project",
  });
  try {
    const first = await invokeSandboxValidation("run", f.options);
    const second = await invokeSandboxValidation("run", f.options);
    assert.equal(first.exitCode, 0);
    assert.equal(second.exitCode, 0);
    const bound = {
      ...f.receipt,
      output_tail: "tests passed",
      output_tail_truncated: false,
      scope_sha256: expectedSandboxScope(f.request, f.options.scope),
    };
    const key = "c".repeat(64);
    assert.deepEqual(first.result, { ...bound, work_reuse: { state: "executed", key } });
    assert.deepEqual(second.result, { ...bound, work_reuse: { state: "reused", key } });
    const calls = f.calls();
    assert.equal(calls.filter((call) => call.args.includes("--help")).length, 2);
    const runs = calls.filter((call) => !call.args.includes("--help"));
    assert.equal(runs.length, 2);
    assert.deepEqual(runs[0].args, [
      "validation",
      "run",
      "--request",
      f.request,
      "--scope",
      f.options.scope,
      "--store",
      f.store,
    ]);
    assert.equal(f.executions(), 1);
    for (const call of calls) {
      for (const name of Object.keys(previous)) assert.equal(call.env.includes(name), false);
    }
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("no-reuse asks the same coordinator for a fresh run", async (t) => {
  const f = fixture(t);
  await invokeSandboxValidation("run", f.options);
  const outcome = await invokeSandboxValidation("run", { ...f.options, noReuse: true });
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.result.work_reuse.state, "executed");
  assert.equal(f.executions(), 2);
  assert.equal(f.calls().filter((call) => call.args.includes("--no-reuse")).length, 1);
  const cli = path.resolve(__dirname, "../dist/index.js");
  const cliRun = spawnSync(
    process.execPath,
    [
      cli,
      "validation",
      "run",
      "--request",
      f.request,
      "--scope",
      f.options.scope,
      "--store",
      f.store,
      "--sandbox-command",
      f.sandboxCommand,
      "--no-reuse",
    ],
    { encoding: "utf8", env: { ...process.env, SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1" } }
  );
  assert.equal(cliRun.status, 0, cliRun.stderr);
  assert.equal(JSON.parse(cliRun.stdout).work_reuse.state, "executed");
  assert.equal(f.executions(), 3);
  assert.equal(f.calls().filter((call) => call.args.includes("--no-reuse")).length, 2);
});

test("forced fresh rejects a reused response without launching twice", async (t) => {
  const f = fixture(t, {
    run: 'console.log(JSON.stringify({...receipt, work_reuse:{state:"reused"}}));',
  });
  const { exitCode, result } = await invokeSandboxValidation("run", { ...f.options, noReuse: true });
  assert.equal(exitCode, 2);
  assert.equal(result.reason_code, "fresh_execution_required");
  assert.equal(result.work_reuse.state, "reused");
  assert.equal(f.calls().filter((call) => call.args.includes("--no-reuse")).length, 1);
});

test("busy and interrupted coordination remain nonpassing without a fabricated run identity", async (t) => {
  for (const [status, state] of [
    ["validation_in_progress", "in_progress"],
    ["validation_reuse_needs_review", "needs_review"],
  ]) {
    const response = { status, work_reuse: { state, key: "b".repeat(64) } };
    const f = fixture(t, {
      run: `console.log(${JSON.stringify(JSON.stringify(response))});process.exitCode=2;`,
    });
    const outcome = await invokeSandboxValidation("run", f.options);
    assert.equal(outcome.exitCode, 2);
    assert.deepEqual(outcome.result, response);
    assert.equal(outcome.result.run_id, undefined);
    assert.equal(f.executions(), 0);
  }
});

test("unavailable gates preserve a safe choice prompt while saved choices require exact scope binding", async (t) => {
  const vector = require("./fixtures/sandbox-scope-v2.json").cases[0];
  const unavailable = {
    status: "needs_user_choice",
    prompt: "Choose an environment token=synthetic-secret",
    choices: ["alternative", "install", "continue_without_sandbox"],
    execution_authorized_by_gate: false,
    reason: "Docker unavailable token=synthetic-secret",
    work_reuse: { state: "needs_review", key: null },
  };
  const choice = {
    schema_version: "snipara.validation.choice.v1",
    scope_sha256: vector.sha256,
    authority: "operator_asserted",
    choice: "alternative",
    environment: "reviewed environment",
    created_at: Date.now() / 1000,
    expires_at: Date.now() / 1000 + 600,
  };
  const recorded = {
    status: "user_choice_recorded",
    scope_sha256: vector.sha256,
    sandbox_used: false,
    execution_authorized_by_gate: false,
    proof_requirement_waived: false,
    choice,
    work_reuse: { state: "needs_review", key: null },
  };
  for (const [response, preserved] of [
    [unavailable, true],
    [{ ...unavailable, scope_sha256: vector.sha256, sandbox_used: false }, true],
    [recorded, true],
    [{ ...unavailable, choices: ["run_on_host"] }, false],
    [{ ...unavailable, scope_sha256: "b".repeat(64) }, false],
    [{ ...recorded, scope_sha256: undefined }, false],
    [{ ...recorded, choice: { ...choice, scope_sha256: "b".repeat(64) } }, false],
    [{ ...recorded, proof_requirement_waived: true }, false],
  ]) {
    const f = fixture(t, {
      run: `console.log(${JSON.stringify(JSON.stringify(response))});process.exitCode=2;`,
    });
    fs.writeFileSync(f.request, JSON.stringify(vector.request));
    const outcome = await invokeSandboxValidation("run", { ...f.options, scope: vector.scope });
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.result.work_reuse.state, "needs_review");
    assert.equal(outcome.result.run_id, undefined);
    if (preserved) {
      assert.equal(outcome.result.status, response.status);
      assert.equal(outcome.result.execution_authorized_by_gate, false);
      if (response.status === "needs_user_choice") {
        assert.deepEqual(outcome.result.choices, unavailable.choices);
        assert.equal(outcome.result.prompt, "Choose an environment token=[REDACTED]");
        assert.equal(outcome.result.reason, "Docker unavailable token=[REDACTED]");
      } else assert.deepEqual(outcome.result.choice, choice);
    } else assert.equal(outcome.result.reason_code, "sandbox_response_invalid");
    assert.equal(f.executions(), 0);
    assert.equal(f.calls().length, 2);
  }
});

test("a missing Sandbox or one older than 3.2 fails before execution, without an unscoped fallback", async (t) => {
  const f = fixture(t, { help: "Options: --request --store" });
  for (const sandboxCommand of [f.sandboxCommand, path.join(path.dirname(f.request), "missing")]) {
    const outcome = await invokeSandboxValidation("run", { ...f.options, sandboxCommand });
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.result.status, "sandbox_update_required");
    assert.equal(outcome.result.execution_authorized_by_gate, false);
  }
  assert.equal(f.calls().length, 1);
  assert.equal(f.calls()[0].args.includes("--help"), true);
  assert.equal(f.executions(), 0);
});

test("malformed scoped responses never retry or fall back to an unscoped run", async (t) => {
  for (const response of [
    "not-json",
    JSON.stringify({ status: "passed", work_reuse: { state: "reused" } }),
  ]) {
    const f = fixture(t, { run: `console.log(${JSON.stringify(response)});` });
    const outcome = await invokeSandboxValidation("run", f.options);
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.result.reason_code, "sandbox_response_invalid");
    assert.equal(outcome.result.work_reuse.state, "needs_review");
    assert.equal(f.calls().length, 2);
    assert.equal(f.executions(), 0);
  }
});

test("scoped failed receipts retain Sandbox evidence and cannot pass", async (t) => {
  const receipt = {
    schema_version: "snipara.sandbox.validation.v1",
    run_id: "a".repeat(32),
    status: "failed",
    cleanup_complete: true,
    exit_code: 1,
    reason: "assertion failed",
    work_reuse: { state: "executed" },
  };
  for (const response of [
    receipt,
    { ...receipt, status: "passed", exit_code: 0, work_reuse: { state: "needs_review" } },
  ]) {
    const f = fixture(t, { run: `console.log(${JSON.stringify(JSON.stringify(response))});` });
    const outcome = await invokeSandboxValidation("run", f.options);
    assert.equal(outcome.exitCode, 2);
    assert.deepEqual(outcome.result, response.status === "failed"
      ? { ...response, failure: { primary: "command_failed", secondary: [] } }
      : response);
  }
});

test("passed status cannot override command failure or a foreign backend", async (t) => {
  for (const overrides of [{ exit_code: 1 }, { backend: "local" }]) {
    const f = fixture(t, { overrides });
    for (const scope of [undefined, "lot"]) {
      const outcome = await invokeSandboxValidation("run", { ...f.options, scope });
      assert.equal(outcome.exitCode, 2);
      assert.equal(outcome.result.run_id, f.receipt.run_id);
      assert.equal(outcome.result.exit_code, f.receipt.exit_code);
    }
  }
});

test("scoped timeout leaves review evidence and never starts a replacement execution", async (t) => {
  const f = fixture(t, { run: "setInterval(()=>{},1000);" });
  const original = global.setTimeout;
  global.setTimeout = (callback, delay, ...args) =>
    original(callback, delay > 30_000 ? 500 : delay, ...args);
  let outcome;
  try {
    outcome = await invokeSandboxValidation("run", f.options);
  } finally {
    global.setTimeout = original;
  }
  assert.equal(outcome.exitCode, 2);
  assert.equal(outcome.result.reason_code, "sandbox_process_timeout");
  assert.equal(outcome.result.work_reuse.state, "needs_review");
  assert.equal(f.calls().length, 2);
  assert.equal(f.executions(), 0);
});

test("legacy unscoped runs invoke standalone Sandbox without coordinator or scope flags", async (t) => {
  const f = fixture(t);
  const outcome = await invokeSandboxValidation("run", {
    request: f.request,
    store: f.store,
    sandboxCommand: f.sandboxCommand,
  });
  assert.equal(outcome.exitCode, 0);
  assert.deepEqual(outcome.result, f.receipt);
  assert.equal(f.calls().length, 1);
  assert.deepEqual(f.calls()[0].args, [
    "validation",
    "run",
    "--request",
    f.request,
    "--store",
    f.store,
  ]);
});

test("verify requires the lot observed at run time, including on explicit reuse", (t) => {
  const f = fixture(t);
  const cwd = path.dirname(f.request);
  const runId = f.receipt.run_id;
  const journal = path.join(cwd, ".snipara/workflow/validation-receipts.json");
  const verify = {
    schema_version: f.receipt.schema_version,
    valid: true,
    reasons: [],
    run_id: runId,
    continuity: "historical_proof_only",
    receipt: f.receipt,
  };
  const respond = (changes = {}) =>
    fs.writeFileSync(f.verifyFile, JSON.stringify({ ...verify, ...changes }));
  function invoke(action, scope, status) {
    const child = spawnSync(process.execPath, [
      path.resolve(__dirname, "../dist/index.js"), "validation", action,
      "--request", f.request, "--store", f.store, "--sandbox-command", f.sandboxCommand,
      ...(action === "verify" ? ["--run-id", runId] : []),
      ...(scope === undefined ? [] : ["--scope", scope]),
    ], { cwd, encoding: "utf8", env: isolatedEnv() });
    assert.equal(child.status, status, child.stderr || child.stdout);
    return JSON.parse(child.stdout);
  }
  const lot = f.options.scope;
  respond();
  assert.deepEqual(invoke("verify", undefined, 0), verify);
  const historical = fs.readFileSync(journal, "utf8");
  assert.deepEqual(invoke("verify", lot, 2).reasons, ["scope_unbound"]);
  assert.equal(fs.readFileSync(journal, "utf8"), historical);
  invoke("run", lot, 0);
  const wrong = invoke("verify", "other-lot", 2);
  assert.equal(wrong.valid, false);
  assert.deepEqual(wrong.reasons, ["scope_mismatch"]);
  assert.equal(fs.readFileSync(journal, "utf8"), historical);
  assert.equal(invoke("verify", lot, 0).scope_sha256, expectedSandboxScope(f.request, lot));
  assert.equal(JSON.parse(fs.readFileSync(journal)).receipts[0].scope, lot);
  assert.equal(invoke("run", lot, 0).work_reuse.state, "reused");
  assert.equal(invoke("run", "other-lot", 2).reason_code, "scope_mismatch");
  assert.deepEqual(invoke("verify", "other-lot", 2).reasons, ["scope_mismatch"]);
  assert.deepEqual(invoke("verify", lot, 0).receipt, f.receipt);
  respond({ receipt: { ...f.receipt, request_sha256: "d".repeat(64) } });
  assert.equal(invoke("verify", lot, 2).valid, false);
  respond({ valid: false, reasons: ["snapshot_changed"] });
  assert.deepEqual(invoke("verify", lot, 2).reasons, ["snapshot_changed"]);
  respond();
  const binding = path.join(f.store, runId, "companion-scope.sha256");
  fs.renameSync(binding, binding + ".old");
  assert.deepEqual(invoke("verify", lot, 2).reasons, ["scope_unbound"]);
  fs.symlinkSync(binding + ".old", binding);
  assert.deepEqual(invoke("verify", lot, 2).reasons, ["scope_unbound"]);
  assert.deepEqual(invoke("verify", undefined, 0), verify);
});

test("direct SDK evidence stores are forwarded only to commands supporting --store", async (t) => {
  const f = fixture(t);
  const vector = require("./fixtures/sandbox-scope-v2.json").cases[0];
  fs.writeFileSync(f.request, JSON.stringify({ ...vector.request, workspace: path.dirname(f.request) }));
  const scopeHash = expectedSandboxScope(f.request, vector.scope);
  const argvFile = path.join(path.dirname(f.request), "direct-sdk-argv.json");
  const choice = {
    schema_version: "snipara.validation.choice.v1",
    scope_sha256: scopeHash,
    authority: "operator_asserted",
    choice: "alternative",
    environment: "reviewed environment",
    created_at: Date.now() / 1000,
    expires_at: Date.now() / 1000 + 600,
  };
  const responses = {
    gate: {
      status: "sandbox_ready",
      scope_sha256: scopeHash,
      sandbox_used: false,
      execution_authorized_by_gate: false,
      readiness: {
        schema_version: "snipara.sandbox.validation.v1",
        ready: true,
        backend: "docker",
        image_id: "sha256:synthetic",
      },
    },
    choose: choice,
    diagnose: { schema_version: "snipara.sandbox.validation.v1", ready: true, backend: "docker" },
    run: f.receipt,
    verify: {
      schema_version: "snipara.sandbox.validation.v1",
      valid: true,
      run_id: f.receipt.run_id,
      reasons: [],
      receipt: f.receipt,
    },
    status: f.receipt,
    cancel: { cancel_requested: true, run_id: f.receipt.run_id },
  };
  fs.writeFileSync(
    f.sandboxCommand,
    `#!${process.execPath}
const args=process.argv.slice(2);require('node:fs').writeFileSync(${JSON.stringify(argvFile)},JSON.stringify(args));
const allowed={gate:['request','scope'],choose:['request','scope','choice','environment','acknowledge-user-choice'],diagnose:['request'],run:['request','store'],verify:['request','run-id','store'],status:['run-id','store'],cancel:['run-id','store']};
for(const arg of args.slice(2).filter(x=>x.startsWith('--'))) if(!allowed[args[1]].includes(arg.slice(2))) {console.error('Unsupported option '+arg);process.exit(2);}
console.log(JSON.stringify(${JSON.stringify(responses)}[args[1]]));
`,
    { mode: 0o755 }
  );
  for (const action of Object.keys(responses)) {
    const options = { request: f.request, store: f.store, sandboxCommand: f.sandboxCommand };
    if (["status", "cancel"].includes(action)) delete options.request;
    if (!["run", "verify"].includes(action)) options.scope = vector.scope;
    if (["verify", "status", "cancel"].includes(action)) options.runId = f.receipt.run_id;
    if (action === "choose")
      Object.assign(options, {
        choice: "alternative",
        environment: choice.environment,
        acknowledgeUserChoice: true,
      });
    const outcome = await invokeSandboxValidation(action, options);
    assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
    const args = JSON.parse(fs.readFileSync(argvFile, "utf8"));
    assert.equal(
      args.includes("--store"),
      ["run", "verify", "status", "cancel"].includes(action),
      action
    );
    assert.equal(args.includes("--scope"), ["gate", "choose"].includes(action), action);
    assert.equal(args.includes("--request"), !["status", "cancel"].includes(action), action);
    if (args.includes("--store")) assert.equal(args[args.indexOf("--store") + 1], f.store);
  }
});

test("gate checks the selected coordination directory without writing to the archive", async (t) => {
  const f = fixture(t);
  const root = path.dirname(f.request);
  const workspace = path.join(root, "archive");
  fs.mkdirSync(workspace, { mode: 0o555 });
  fs.writeFileSync(f.request, JSON.stringify({ workspace, image: "sha256:" + "a".repeat(64), argv: ["true"] }));
  const gate = {
    status: "sandbox_ready",
    scope_sha256: expectedSandboxScope(f.request, f.options.scope),
    sandbox_used: false,
    execution_authorized_by_gate: false,
    readiness: { schema_version: f.receipt.schema_version, ready: true, backend: "docker", image_id: "sha256:synthetic" },
  };
  fs.writeFileSync(f.sandboxCommand, "#!" + process.execPath + "\n" +
    "if(process.argv.includes('--coordination-root')) process.exit(1);\n" +
    "console.log(" + JSON.stringify(JSON.stringify(gate)) + ");");
  const options = { ...f.options, coordinationRoot: root };
  const ready = await invokeSandboxValidation("gate", options);
  assert.equal(ready.exitCode, 0);
  assert.deepEqual(ready.result.coordination_preflight, {
    ready: true,
    request: fs.realpathSync(f.request),
    workspace: fs.realpathSync(workspace),
    coordination_root: fs.realpathSync(root),
    store: path.join(fs.realpathSync(root), path.basename(f.store)),
  });
  const sharedRoot = await invokeSandboxValidation("gate", { ...options, store: root });
  assert.equal(sharedRoot.exitCode, 0);
  assert.equal(sharedRoot.result.coordination_preflight.store, fs.realpathSync(root));
  if (process.getuid() !== 0) {
    const blocked = await invokeSandboxValidation("gate", f.options);
    assert.equal(blocked.exitCode, 2);
    assert.deepEqual(blocked.result.readiness, gate.readiness);
    assert.equal(blocked.result.coordination_preflight.ready, false);
    assert.equal(blocked.result.coordination_preflight.coordination_root, fs.realpathSync(workspace));
    assert.equal(blocked.result.coordination_preflight.failed_check, "coordination_root");
  }
  assert.equal(fs.existsSync(f.store), false);
  fs.symlinkSync(workspace, f.store);
  for (const store of [f.store, path.join(f.store, "nested")]) {
    const linked = await invokeSandboxValidation("gate", { ...options, store });
    assert.equal(linked.result.reason_code, "coordination_unavailable");
    assert.equal(linked.result.coordination_preflight.failed_check, "store");
  }
  fs.unlinkSync(f.store);
  assert.equal(fs.existsSync(path.join(root, ".snipara")), false);
  const outside = { ...options, store: path.join(path.dirname(root), "other-store") };
  assert.equal((await invokeSandboxValidation("gate", outside)).result.reason_code, "coordination_unavailable");
  fs.symlinkSync(workspace, path.join(root, ".snipara"));
  for (const input of [f.options, options, { ...options, coordinationRoot: workspace }]) {
    const blocked = await invokeSandboxValidation("gate", input);
    assert.equal(blocked.exitCode, 2);
    assert.equal(blocked.result.reason_code, "coordination_unavailable");
    assert.equal(blocked.result.execution_authorized_by_gate, false);
  }
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test("a scoped run checks the same paths before launch and leaves read-only input alone", async (t) => {
  const f = fixture(t);
  const root = path.dirname(f.request);
  const workspace = path.join(root, "archive");
  fs.mkdirSync(workspace, { mode: 0o555 });
  fs.writeFileSync(f.request, JSON.stringify({ workspace, image: "sha256:" + "a".repeat(64), argv: ["true"] }));
  const options = { ...f.options, coordinationRoot: root, noReuse: true };
  const outside = path.join(path.dirname(root), "other-store");
  for (const [input, failed] of [
    ...(process.getuid() === 0 ? [] : [[{ ...f.options, noReuse: true }, "coordination_root"]]),
    [{ ...options, store: outside }, "store"],
    [{ ...options, store: workspace }, "store"],
    [{ ...options, coordinationRoot: workspace }, "request"],
  ]) {
    const { exitCode, result } = await invokeSandboxValidation("run", input);
    assert.equal(exitCode, 2);
    assert.equal(result.reason_code, "coordination_unavailable");
    assert.equal(result.coordination_preflight.failed_check, failed);
    assert.equal(result.execution_authorized_by_gate, false);
    assert.equal(result.work_reuse.state, "needs_review");
    assert.equal(result.run_id, undefined);
    assert.match(result.reason, /--coordination-root/);
    assert.match(result.reason, /--store/);
  }
  assert.ok(f.calls().every(({ args }) => args.includes("--help")));
  assert.equal(fs.existsSync(f.store), false);
  assert.equal((await invokeSandboxValidation("run", options)).exitCode, 0);
  assert.equal(f.executions(), 1);
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test("coordinated controls need explicit scope and appear on the appropriate commands", async (t) => {
  const f = fixture(t);
  for (const [action, options] of [
    ["run", { noReuse: true }],
    ["run", { coordinationRoot: path.dirname(f.request) }],
    ["gate", { scope: "lot", noReuse: true }],
    ["verify", { scope: "   ", runId: f.receipt.run_id }],
    ["verify", { scope: "a".repeat(257), runId: f.receipt.run_id }],
  ]) {
    const outcome = await invokeSandboxValidation(action, {
      request: f.request,
      sandboxCommand: f.sandboxCommand,
      ...options,
    });
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.result.reason_code, "explicit_scope_required");
  }
  assert.equal(f.calls().length, 0);
  const cli = path.resolve(__dirname, "../dist/index.js");
  for (const action of ["run", "gate", "choose", "diagnose", "verify", "status", "cancel"]) {
    const help = spawnSync(process.execPath, [cli, "validation", action, "--help"], {
      encoding: "utf8",
      env: { ...process.env, SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1" },
    });
    assert.equal(help.status, 0, help.stderr);
    assert.equal(help.stdout.includes("--no-reuse"), action === "run");
    assert.equal(help.stdout.includes("--coordination-root"), ["run", "gate"].includes(action));
    assert.equal(help.stdout.includes("--orchestrator-command"), false);
  }
});

test("requirements scope matches published SDK 2.4.1 golden identity and preserves empty v2 identities", (t) => {
  const f = fixture(t);
  // Captured from the published SDK gate; the referenced workspace need not exist here.
  const reference = {
    workspace: "/private/tmp/snipara-scope-v3-reference-20261109",
    image: "sha256:18310de555d39353086ba48b7e12186ab899d0eb513b1c78d4fd19f42ef65721",
    profile: "mixed",
    argv: ["node", "input.js"],
    requirements: {
      python_modules: ["json", "json"],
      node_modules: [],
      commands: ["node", "git", "node"],
    },
  };
  fs.writeFileSync(f.request, JSON.stringify(reference));
  assert.equal(
    expectedSandboxScope(f.request, "work-reuse-reference"),
    "288fb7764372205a11212d2357057c49d70d448fbb22d872a9f090039fe508cb"
  );
  fs.writeFileSync(
    f.request,
    JSON.stringify({
      ...reference,
      requirements: { python_modules: ["json"], commands: ["node", "git"] },
    })
  );
  assert.equal(
    expectedSandboxScope(f.request, "work-reuse-reference"),
    "288fb7764372205a11212d2357057c49d70d448fbb22d872a9f090039fe508cb"
  );
  const vector = require("./fixtures/sandbox-scope-v2.json").cases[0];
  for (const requirements of [
    undefined,
    {},
    { python_modules: [], node_modules: [], commands: [] },
  ]) {
    fs.writeFileSync(f.request, JSON.stringify({ ...vector.request, requirements }));
    assert.equal(expectedSandboxScope(f.request, vector.scope), vector.sha256);
  }
});

test("requirements identity rejects invalid types, names, unknown fields and oversized raw lists", (t) => {
  const f = fixture(t);
  const request = require("./fixtures/sandbox-scope-v2.json").cases[0].request;
  const invalid = [
    null,
    false,
    [],
    "json",
    { extra: [] },
    { python_modules: "json" },
    { node_modules: {} },
    { commands: [1] },
    { python_modules: ["json\n"] },
    { python_modules: ["json/path"] },
    { python_modules: ["a".repeat(129)] },
    { node_modules: ["@scope/name/path"] },
    { node_modules: ["Uppercase"] },
    { commands: ["node --version"] },
    { commands: ["/bin/node"] },
    { commands: ["git\n"] },
    { python_modules: Array(33).fill("json") },
  ];
  for (const requirements of invalid) {
    fs.writeFileSync(f.request, JSON.stringify({ ...request, requirements }));
    assert.throws(() => expectedSandboxScope(f.request, "lot"));
  }
  fs.writeFileSync(
    f.request,
    JSON.stringify({
      ...request,
      requirements: {
        python_modules: ["pkg.sub_module"],
        node_modules: ["@scope/module-name"],
        commands: ["c++", "python3.12"],
      },
    })
  );
  assert.match(expectedSandboxScope(f.request, "lot"), /^[a-f0-9]{64}$/);
  // Snapshot exclusions are accepted and leave the scope identity alone.
  fs.writeFileSync(f.request, JSON.stringify(request));
  const plain = expectedSandboxScope(f.request, "lot");
  fs.writeFileSync(f.request, JSON.stringify({ ...request, exclude: ["assets/big", "setup.exe"] }));
  assert.equal(expectedSandboxScope(f.request, "lot"), plain);
  for (const exclude of [["../x"], ["/abs"], ["."], [""], [1], "assets", Array(65).fill("a")]) {
    fs.writeFileSync(f.request, JSON.stringify({ ...request, exclude }));
    assert.throws(() => expectedSandboxScope(f.request, "lot"), /Invalid exclude list/);
  }
});
