const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const cliPath = path.join(__dirname, "..", "dist", "index.js");
const cliVersion = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")
).version;

function runCli(args, options = {}) {
  // Legacy envelope assertions opt in to full detail; default receipts have separate regressions.
  if (
    args[0] === "workflow" &&
    ["start", "phase-start", "phase-commit"].includes(args[1]) &&
    args.includes("--json") &&
    !args.includes("--detail")
  )
    args = [...args, "--detail"];
  // FULL phase commits require actual authoritative usage records, even in isolated fixtures.
  if (args[0] === "workflow" && args[1] === "phase-commit" && options.usage !== false) {
    const home = options.env?.HOME ?? fs.mkdtempSync(path.join(os.tmpdir(), "snipara-usage-home-"));
    const sessions = path.join(home, ".codex", "sessions");
    fs.mkdirSync(sessions, { recursive: true });
    const thread = "companion-fixture";
    const timestamp = new Date().toISOString();
    fs.writeFileSync(
      path.join(sessions, "fixture.jsonl"),
      [
        { type: "session_meta", payload: { id: thread, timestamp, source: "cli" } },
        { type: "response_item", timestamp, payload: { role: "user" } },
        {
          type: "token_usage_record",
          payload: {
            thread_id: thread,
            response_id: "fixture-response",
            usage: {
              input_tokens: 10,
              cached_input_tokens: 5,
              output_tokens: 1,
              reasoning_output_tokens: 0,
              total_tokens: 11,
            },
          },
        },
      ]
        .map(JSON.stringify)
        .join("\n") + "\n"
    );
    options = { ...options, env: { ...options.env, HOME: home, CODEX_THREAD_ID: thread } };
  }
  const env = {
    ...process.env,
    SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1",
    ...(options.env ?? {}),
  };
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "OPENAI_API_KEY")) {
    delete env.OPENAI_API_KEY;
  }
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "ANTHROPIC_API_KEY")) {
    delete env.ANTHROPIC_API_KEY;
  }
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "SNIPARA_API_KEY")) {
    delete env.SNIPARA_API_KEY;
  }
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "SNIPARA_PROJECT_ID")) {
    delete env.SNIPARA_PROJECT_ID;
  }
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "SNIPARA_API_URL")) {
    delete env.SNIPARA_API_URL;
  }
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "SNIPARA_SESSION_ID")) {
    delete env.SNIPARA_SESSION_ID;
  }
  if (!options.env || !Object.prototype.hasOwnProperty.call(options.env, "CODEX_SESSION_ID")) {
    delete env.CODEX_SESSION_ID;
  }
  if (
    !options.env ||
    !Object.prototype.hasOwnProperty.call(options.env, "SNIPARA_AUTOMATION_CLIENT")
  ) {
    delete env.SNIPARA_AUTOMATION_CLIENT;
  }

  return spawnSync(process.execPath, [...(options.nodeArgs ?? []), cliPath, ...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env,
  });
}

function writeProjectListPreload(dir, projects) {
  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      `const projects = ${JSON.stringify(projects)};`,
      "globalThis.fetch = async (url) => {",
      "  if (String(url).includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({ success: true, data: projects }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({",
      "      jsonrpc: '2.0',",
      "      id: 1,",
      "      result: { content: [{ type: 'text', text: '{}' }] },",
      "    }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

function writeIntelligencePreload(dir) {
  const preloadPath = path.join(dir, "intelligence-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (_url, init = {}) => {",
      "  const body = JSON.parse(init.body || '{}');",
      "  const toolName = body.params?.name;",
      "  const args = body.params?.arguments || {};",
      "  let result;",
      "  if (toolName === 'snipara_resume_context') {",
      "    result = {",
      "      project: { slug: 'snipara' },",
      "      resumeContext: {",
      "        scope: { branch: args.branch },",
      "        focus: { summary: 'Resume intelligence surface', activeDecisionCount: 2, overlapCount: 0 },",
      "        decisions: [{ id: 'mem-auth-review', type: 'decision', status: 'active', reviewStatus: 'approved', confidence: 0.95, content: 'Auth policy: `src/auth.ts` requires review before merge.' }],",
      "        recommendedActions: ['Run verification plan'],",
      "        caveats: []",
      "      },",
      "      received: args",
      "    };",
      "  } else if (toolName === 'snipara_memory_health') {",
      "    result = { health_score: 0.92, metrics: { stale_memories: 1, conflicting_memories: 0, verified_memories: 12 } };",
      "  } else if (toolName === 'snipara_code_impact') {",
      "    result = {",
      "      risk: { level: 'medium', score: 42 },",
      "      evidence_summary: { matched_target_count: 3 },",
      "      recommended_actions: [{ action: 'run_tests', priority: 'high', reason: 'Changed auth surface' }],",
      "      coverage_gaps: []",
      "    };",
      "  } else {",
      "    result = {};",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

const DEFAULT_ADVISOR_RECOMMENDATIONS = [
  {
    id: "advisor:historical_impact:package-surface-risk",
    source: "historical_impact",
    severity: "risk",
    title: "Historical Impact suggests risk",
    rationale: "Package releases need smoke proof.",
    reasonCodes: ["package_surface"],
    historicalImpactSummary: "1 helpful / 3 unhelpful.",
    reasonCodeReliability: 0.84,
    recommendedVerification: ["Run pack smoke before publish."],
    expectedBehaviorChange: "Add pack smoke before publishing.",
  },
];

function writeAdvisorReceiptPreload(
  dir,
  advisorRecommendations = DEFAULT_ADVISOR_RECOMMENDATIONS,
  servedJudgmentId
) {
  const preloadPath = path.join(dir, "advisor-receipt-preload.js");
  const callsPath = path.join(dir, "advisor-receipt-calls.jsonl");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      `const callsPath = ${JSON.stringify(callsPath)};`,
      "globalThis.fetch = async (url, init = {}) => {",
      "  const body = JSON.parse(init.body || '{}');",
      "  if (String(url).includes('/project-intelligence/advisor-influence')) {",
      "    fs.appendFileSync(callsPath, JSON.stringify({ url: String(url), body }) + '\\n');",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: {",
      "          project: { id: 'project_1', name: 'Snipara', slug: 'snipara' },",
      "          receipt: { id: 'advisor-receipt:served-123:advisor-risk', advisorRecommendationId: body.recommendation.id, outcomeLinkStatus: 'pending' },",
      "          advisorInfluence: { version: 'advisor-influence-outcome-loop-v0', receiptCount: 1 }",
      "        }",
      "      })",
      "    };",
      "  }",
      "  if (String(url).includes('/project-intelligence/brief')) {",
      "    if (process.env.SNIPARA_TEST_HOSTED_BRIEF_FAILURE === '1') {",
      "      return { ok: false, status: 503, statusText: 'Service Unavailable' };",
      "    }",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: {",
      "          project: { id: 'project_1', name: 'Snipara', slug: 'snipara' },",
      `          servedJudgmentId: ${JSON.stringify(servedJudgmentId ?? null)},`,
      `          judgmentSnapshotId: ${JSON.stringify(
        servedJudgmentId ? "judgment-snapshot:test" : null
      )},`,
      `          judgmentExposureId: ${JSON.stringify(
        servedJudgmentId ? "judgment-exposure:test" : null
      )},`,
      "          persistedShadowSignalCount: 0,",
      `          brief: { version: 'project-intelligence-brief-v2', judgment: { advisorRecommendations: ${JSON.stringify(advisorRecommendations)} } }`,
      "        }",
      "      })",
      "    };",
      "  }",
      "  const toolName = body.params?.name;",
      "  const args = body.params?.arguments || {};",
      "  let result;",
      "  if (toolName === 'snipara_resume_context') {",
      "    result = {",
      "      project: { slug: 'snipara' },",
      "      projectIntelligence: {",
      ...(servedJudgmentId
        ? [`        servedJudgmentId: ${JSON.stringify(servedJudgmentId)},`]
        : []),
      "        judgment: {",
      `          advisorRecommendations: ${JSON.stringify(advisorRecommendations)}`,
      "        }",
      "      },",
      "      resumeContext: {",
      "        scope: { branch: args.branch },",
      "        focus: { summary: 'Resume intelligence surface', activeDecisionCount: 2, overlapCount: 0 },",
      "        recommendedActions: ['Run verification plan'],",
      "        caveats: []",
      "      },",
      "      received: args",
      "    };",
      "  } else if (toolName === 'snipara_memory_health') {",
      "    result = { health_score: 0.92, metrics: { stale_memories: 1, conflicting_memories: 0, verified_memories: 12 } };",
      "  } else if (toolName === 'snipara_code_impact') {",
      "    result = {",
      "      risk: { level: 'medium', score: 42 },",
      "      evidence_summary: { matched_target_count: 3 },",
      "      recommended_actions: [{ action: 'run_tests', priority: 'high', reason: 'Changed CLI receipt surface' }],",
      "      coverage_gaps: []",
      "    };",
      "  } else {",
      "    result = {};",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return { preloadPath, callsPath };
}

function writeMemoryPreload(dir) {
  const preloadPath = path.join(dir, "memory-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (_url, init = {}) => {",
      "  const body = JSON.parse(init.body || '{}');",
      "  const toolName = body.params?.name;",
      "  const args = body.params?.arguments || {};",
      "  let result;",
      "  if (toolName === 'snipara_memories') {",
      "    result = { memories: [{ memory_id: 'mem_' + args.offset, content: 'x'.repeat(1000), type: 'decision', scope: args.scope, category: args.category, status: 'active' }], total_count: 41, has_more: args.offset + args.limit < 41 };",
      "  } else if (toolName === 'snipara_memory_health') {",
      "    result = { total_scanned: 12, scope: args.scope, counts: { by_status: { active: 11 }, top_categories: [] }, auto_compact: { threshold: 10, would_trigger_by_count: true }, received: args };",
      "  } else if (toolName === 'snipara_memory_review_queue') {",
      "    result = { items: [{ memory_id: 'mem_candidate', content: 'Candidate memory needs promotion review', type: 'decision', scope: 'project', category: 'workflow-phase', status: 'pending', review_status: 'pending', needs_review_reason: 'candidate_memory', confidence: 0.73, created_at: '2026-07-02T17:00:00.000Z', evidence: [{ external_ref: 'workflow:phase-commit', weight: 1 }] }], total_count: 1, received: args, mutated: false };",
      "  } else if (toolName === 'snipara_memory_restore') {",
      "    result = { memory_id: args.memory_id, restored: true, previous_status: 'invalidated', message: 'restored', received: args };",
      "  } else if (toolName === 'snipara_memory_outcome') {",
      "    result = { recorded: args.memory_ids.length, outcome: args.outcome, memories: args.memory_ids.map((id) => ({ memory_id: id, confirmed: 0, refuted: 3, posterior: 0.2, retirement_candidate: true })), received: args };",
      "  } else if (toolName === 'snipara_memory_compact') {",
      "    result = { dry_run: args.dry_run, mutated: false, planned_actions: 3, received: args };",
      "  } else if (toolName === 'snipara_memory_invalidate') {",
      "    result = { memory_id: args.memory_id, invalidated: true, invalidated_at: args.invalidated_at || '2026-06-14T21:00:00.000Z', reason: args.reason, message: 'invalidated', received: args };",
      "  } else if (toolName === 'snipara_memory_supersede') {",
      "    result = { old_memory_id: args.old_memory_id, new_memory_id: args.new_memory_id, superseded: true, superseded_at: '2026-06-14T21:00:00.000Z', reason: args.reason, message: 'superseded', received: args };",
      "  } else {",
      "    result = {};",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

function writeMemoryGuardPreload(dir) {
  const preloadPath = path.join(dir, "memory-guard-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (_url, init = {}) => {",
      "  const body = JSON.parse(init.body || '{}');",
      "  const toolName = body.params?.name;",
      "  let result;",
      "  if (toolName === 'snipara_recall') {",
      "    result = {",
      "      memories: [{",
      "        memory_id: 'mem_no_publish',",
      "        content: 'Do not publish npm packages before hosted API is deployed and verified.',",
      "        type: 'decision',",
      "        scope: 'project',",
      "        category: 'release',",
      "        status: 'ACTIVE',",
      "        relevance: 0.96,",
      "        confidence: 1,",
      "        created_at: '2026-06-05T00:00:00.000Z',",
      "        access_count: 0",
      "      }],",
      "      warnings: [],",
      "      total_searched: 1,",
      "      query: body.params?.arguments?.query || '',",
      "      timing_ms: 1",
      "    };",
      "  } else if (toolName === 'snipara_context_query') {",
      "    result = { sections: [], total_tokens: 0, query: body.params?.arguments?.query || '' };",
      "  } else {",
      "    result = {};",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

test("root help exposes workflow, intelligence, and code commands", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: snipara-companion/);
  assert.match(result.stdout, /\bworkflow\b/);
  assert.match(result.stdout, /\bintelligence\b/);
  assert.match(result.stdout, /\bstatus\b/);
  assert.match(result.stdout, /\bbrief\b/);
  assert.match(result.stdout, /reality-check/);
  assert.match(result.stdout, /\brun\b/);
  assert.match(result.stdout, /\btimeline\b/);
  assert.match(result.stdout, /\bhandoff\b/);
  assert.match(result.stdout, /\bverify\b/);
  assert.match(result.stdout, /team-sync/);
  assert.match(result.stdout, /collaboration/);
  assert.match(result.stdout, /\beval\b/);
  assert.match(result.stdout, /\bcode\b/);
  assert.match(result.stdout, /sync-documents/);
  assert.match(result.stdout, /onboard-folder/);
  assert.match(result.stdout, /\bdocs\b/);
  assert.match(result.stdout, /business-health/);
  assert.match(result.stdout, /business-collections/);
  assert.match(result.stdout, /client-projects/);
  assert.match(result.stdout, /\breindex\b/);
  assert.match(result.stdout, /shared-context/);
  assert.match(result.stdout, /agent-context/);
  assert.match(result.stdout, /stuck-guard/);
  assert.match(result.stdout, /memory-guard/);
  assert.match(result.stdout, /\bmemory\b/);
  assert.match(result.stdout, /\bdoctor\b/);
  assert.match(result.stdout, /\bautomations\b/);
});

test("memory help exposes audit, dry-run, and lifecycle commands", () => {
  const result = runCli(["memory", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\baudit\b/);
  assert.match(result.stdout, /\bhealth\b/);
  assert.doesNotMatch(result.stdout, /clean-candidates/);
  assert.match(result.stdout, /\bcompact\b/);
  assert.match(result.stdout, /\binvalidate\b/);
  assert.match(result.stdout, /\bsupersede\b/);
  assert.match(result.stdout, /\brestore\b/);
  assert.match(result.stdout, /\boutcome\b/);
});

test("intelligence help exposes the brief command", () => {
  const result = runCli(["intelligence", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\bbrief\b/);
  assert.match(result.stdout, /reality-check/);
  assert.match(result.stdout, /ledger-export/);
});

test("reality-check help exposes local and enforcement options", () => {
  const result = runCli(["reality-check", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Project Reality Check/);
  assert.match(result.stdout, /--changed-files/);
  assert.match(result.stdout, /--decision/);
  assert.match(result.stdout, /--no-auto-context/);
  assert.match(result.stdout, /--auto-context-timeout-ms/);
  assert.match(result.stdout, /--no-include-dirty/);
  assert.match(result.stdout, /--enforce/);
});

test("top-level brief help exposes Project Intelligence options", () => {
  const result = runCli(["brief", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Project Intelligence continuity brief/);
  assert.match(result.stdout, /--changed-files/);
  assert.match(result.stdout, /--skip-memory-health/);
});

test("top-level handoff help exposes artifact options", () => {
  const result = runCli(["handoff", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /agent-ready handoff artifact/);
  assert.match(result.stdout, /--summary/);
  assert.match(result.stdout, /--output/);
});

test("top-level verify help exposes verification plan options", () => {
  const result = runCli(["verify", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /transparent verification plan/);
  assert.match(result.stdout, /--changed-files/);
  assert.match(result.stdout, /--skip-impact/);
});

test("top-level run help exposes production judgment options", () => {
  const result = runCli(["run", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /production Project Intelligence judgment flow/);
  assert.match(result.stdout, /--release/);
  assert.match(result.stdout, /--skip-guard/);
  assert.match(result.stdout, /--skip-package-review/);
  assert.match(result.stdout, /--served-judgment-id/);
  assert.match(result.stdout, /--skip-advisor-receipts/);
  assert.match(result.stdout, /--advisor-recommendation-id/);
});

test("intelligence brief combines resume context, memory health, and code impact", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-intelligence-"));
  assert.equal(spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" }).status, 0);
  assert.equal(
    spawnSync("git", ["config", "user.email", "agent@example.com"], {
      cwd: dir,
      encoding: "utf8",
    }).status,
    0
  );
  assert.equal(
    spawnSync("git", ["config", "user.name", "Agent"], { cwd: dir, encoding: "utf8" }).status,
    0
  );
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "auth.ts"), "export const auth = true;\n", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "activity"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "activity", "timeline.jsonl"),
    `${JSON.stringify({
      schemaVersion: "snipara.activity_timeline.v0",
      eventId: "act_test_brief",
      timestamp: "2026-07-02T21:00:00.000Z",
      source: "workflow",
      kind: "phase-commit",
      title: "Implement brief local snapshot",
      files: ["src/auth.ts"],
      refs: [],
      metadata: { action: "write" },
    })}\n`,
    "utf8"
  );
  const preloadPath = writeIntelligencePreload(dir);
  assert.equal(spawnSync("git", ["add", "."], { cwd: dir, encoding: "utf8" }).status, 0);
  assert.equal(
    spawnSync("git", ["commit", "-m", "init"], { cwd: dir, encoding: "utf8" }).status,
    0
  );

  const result = runCli(
    [
      "intelligence",
      "brief",
      "--task",
      "ship project intelligence",
      "--branch",
      "dev",
      "--changed-files",
      "src/auth.ts",
      "--diff-summary",
      "auth change",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "project-intelligence-brief-v1");
  assert.equal(payload.branch, "dev");
  assert.deepEqual(payload.changedFiles, ["src/auth.ts"]);
  assert.equal(payload.resumeContext.resumeContext.focus.summary, "Resume intelligence surface");
  assert.equal(payload.memoryHealth.health_score, 0.92);
  assert.equal(payload.projectPolicyDecision.version, "snipara.project_policy.decision.v0");
  assert.equal(payload.projectPolicyDecision.verdict, "require_review");
  assert.equal(payload.projectPolicyDecision.receipt.overrideRequiresReason, true);
  assert.equal(payload.codeImpactSourceSelection.selected, "hosted_graph");
  assert.equal(payload.codeImpactSourceSelection.reason, "auto_hosted_clean_checkout");
  assert.equal(payload.codeImpact.risk.level, "medium");
  assert.equal(payload.localSessionSnapshot.schemaVersion, "snipara.session_snapshot.v0");
  assert.equal(
    payload.localSessionSnapshot.summary.latestActivityTitle,
    "Implement brief local snapshot"
  );
  assert.deepEqual(payload.localSessionSnapshot.summary.touchedFiles, ["src/auth.ts"]);
  assert.equal(payload.localSessionSnapshot.intentDetection.intent, "implementing_feature");
  assert.equal(payload.localSessionSnapshot.intentDetection.hardRoutingAllowed, false);
  assert.equal(
    payload.localSessionSnapshot.intentDetection.advisoryRouting.suggestedWorkflowMode,
    "lite"
  );
  assert.equal(payload.judgmentCard.version, "project-intelligence.judgment-card.v1");
  assert.ok(
    payload.suggestedCommands.some((command) =>
      command.includes("snipara-companion code impact --changed-files src/auth.ts")
    )
  );
});

test("run command composes production judgment JSON", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-run-"));
  const preloadPath = writeIntelligencePreload(dir);

  const result = runCli(
    [
      "run",
      "--task",
      "ship project intelligence",
      "--branch",
      "dev",
      "--changed-files",
      "packages/cli/src/commands/run.ts",
      "--diff-summary",
      "companion run change",
      "--release",
      "--skip-guard",
      "--skip-package-review",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "project-intelligence.production-run.v1");
  assert.equal(payload.release, true);
  assert.equal(payload.brief.version, "project-intelligence-brief-v1");
  assert.equal(payload.packageReview.status, "skipped");
  assert.equal(payload.guard, undefined);
  assert.equal(payload.policyGates.version, "project-intelligence.policy-gates.v1");
  assert.equal(payload.policyGates.summary.strongestSeverity, "required_action");
  assert.ok(
    payload.policyGates.gates.some(
      (gate) => gate.surface === "package_surface" && gate.severity === "required_action"
    )
  );
  assert.equal(payload.judgmentCard.version, "project-intelligence.judgment-card.v1");
  assert.equal(
    payload.judgmentCard.requiredActions.some((action) => action.type === "package_review"),
    false
  );
  assert.ok(
    payload.judgmentCard.advisories.some(
      (action) => action.type === "package_review" && action.title === "Package review skipped"
    )
  );
  assert.equal(
    payload.suggestedCommands.includes("npm view snipara-companion version bin dist-tags --json"),
    true
  );
  assert.equal(
    payload.suggestedCommands.includes("pnpm --filter snipara-companion pack:smoke"),
    true
  );
});

test("run command emits agent-first Project Policy decision requests", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-run-policy-decisions-"));
  assert.equal(spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" }).status, 0);
  assert.equal(
    spawnSync("git", ["config", "user.email", "agent@example.com"], {
      cwd: dir,
      encoding: "utf8",
    }).status,
    0
  );
  assert.equal(
    spawnSync("git", ["config", "user.name", "Agent"], { cwd: dir, encoding: "utf8" }).status,
    0
  );
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "auth.ts"), "export const auth = true;\n", "utf8");
  const preloadPath = writeIntelligencePreload(dir);
  assert.equal(spawnSync("git", ["add", "."], { cwd: dir, encoding: "utf8" }).status, 0);
  assert.equal(
    spawnSync("git", ["commit", "-m", "init"], { cwd: dir, encoding: "utf8" }).status,
    0
  );

  const result = runCli(
    [
      "run",
      "--task",
      "change auth policy",
      "--branch",
      "dev",
      "--changed-files",
      "src/auth.ts",
      "--diff-summary",
      "auth change",
      "--skip-guard",
      "--skip-package-review",
      "--emit-policy-decisions",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.policyGates.projectPolicyDecision.verdict, "require_review");
  assert.equal(
    payload.policyDecisionRequests.version,
    "project-intelligence.policy-decision-requests.v1"
  );
  assert.equal(payload.policyDecisionRequests.requestCount, 1);
  assert.equal(payload.policyDecisionRequests.writes[0].status, "written");
  assert.equal(payload.policyDecisionRequests.requests[0].producer.kind, "project_policy_review");
  assert.equal(payload.policyDecisionRequests.requests[0].blocking, true);
  assert.deepEqual(payload.policyDecisionRequests.requests[0].evidence.files, ["src/auth.ts"]);

  const decisionsResult = runCli(["workflow", "decisions", "--json"], { cwd: dir });
  assert.equal(decisionsResult.status, 0, decisionsResult.stderr || decisionsResult.stdout);
  const decisions = JSON.parse(decisionsResult.stdout);
  assert.equal(decisions.pendingCount, 1);
  assert.equal(decisions.requests[0].producer.kind, "project_policy_review");
  assert.equal(decisions.requests[0].options.includes("approve_once"), true);
});

test("run command acknowledges expected behavior without claiming plan adaptation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-receipt-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(dir);

  const result = runCli(
    [
      "run",
      "--task",
      "publish package surface",
      "--branch",
      "dev",
      "--changed-files",
      "packages/cli/src/commands/run.ts",
      "--diff-summary",
      "companion run change",
      "--served-judgment-id",
      "served_123",
      "--skip-package-review",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.deepEqual(payload.runEnvelope, {
    version: "project-intelligence.judgment-run-envelope.v1",
    runId: payload.runEnvelope.runId,
    identitySource: "generated",
    startedAt: payload.generatedAt,
  });
  assert.match(payload.runEnvelope.runId, /^judgment-run:[0-9a-f-]{36}$/);
  assert.equal(payload.advisorReceiptCapture.status, "recorded");
  assert.equal(payload.advisorReceiptCapture.servedJudgmentId, "served_123");
  assert.equal(payload.advisorReceiptCapture.totalRecommendationCount, 1);
  assert.equal(payload.advisorReceiptCapture.eligibleCount, 1);
  assert.equal(payload.advisorReceiptCapture.attemptedCount, 1);
  assert.equal(payload.advisorReceiptCapture.recordedCount, 1);
  assert.equal(payload.advisorReceiptCapture.skippedCount, 0);
  assert.deepEqual(payload.advisorReceiptCapture.measurement, {
    version: "project-intelligence.advisor-measurement-coverage.v1",
    identityStatus: "linked",
    recommendationCount: 1,
    recordedCount: 1,
    targetedCount: 1,
    unscopedCount: 0,
    acknowledgedCount: 1,
    appliedCount: 0,
    verifiedCount: 0,
    blockedCount: 0,
    unmeasuredCount: 0,
    receiptCoverage: 1,
  });
  assert.equal(payload.judgmentCard.advisorRecommendations[0].source, "historical_impact");

  const calls = fs.readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/projects\/snipara\/project-intelligence\/advisor-influence$/);
  assert.equal(calls[0].body.servedJudgmentId, "served_123");
  assert.equal(calls[0].body.agentDecision, "accepted");
  assert.deepEqual(calls[0].body.verificationExecuted, []);
  assert.equal(calls[0].body.outcomeLinkStatus, "pending");
  assert.equal(calls[0].body.metadata.source, "snipara-companion:run");
  assert.equal(calls[0].body.metadata.firstParty, true);
  assert.equal(calls[0].body.metadata.runId, payload.runEnvelope.runId);
  assert.deepEqual(calls[0].body.metadata.runEnvelope, payload.runEnvelope);
  assert.equal(calls[0].body.metadata.planBefore, null);
  assert.equal(calls[0].body.metadata.planAfter, null);
  assert.equal(calls[0].body.metadata.changedBecauseOfRecommendation, false);
  assert.equal(calls[0].body.metadata.advisorInfluenceLifecycle.state, "acknowledged");
  assert.equal(calls[0].body.metadata.advisorInfluenceLifecycle.planChange.changed, false);
  assert.deepEqual(
    calls[0].body.metadata.advisorInfluenceLifecycle.transitions.map((item) => item.state),
    ["proposed", "acknowledged"]
  );
  assert.deepEqual(
    calls[0].body.metadata.verificationEvidence.map((item) => [item.source, item.status]),
    [
      ["package_review", "skipped"],
      ["policy_gates", "warning"],
    ]
  );
  assert.equal(
    calls[0].body.metadata.verificationBackfill.version,
    "advisor-receipt-verification-backfill-v1"
  );
  assert.equal(calls[0].body.metadata.verificationBackfill.executedCount, 1);
  assert.equal(calls[0].body.metadata.verificationBackfill.skippedCount, 1);
  assert.equal(
    calls[0].body.metadata.receiptAutomation.version,
    "first-party-advisor-receipt-automation-v2"
  );
  assert.equal(calls[0].body.metadata.receiptAutomation.selectedRecommendationRank, 1);
  assert.equal(calls[0].body.metadata.receiptAutomation.totalRecommendations, 1);
  assert.equal(calls[0].body.metadata.receiptAutomation.skipReason, null);
  assert.equal(payload.advisorReceiptCapture.writes[0].agentDecision, "accepted");
  assert.equal(payload.advisorReceiptCapture.writes[0].changedBecauseOfRecommendation, false);
  assert.equal(payload.advisorReceiptCapture.writes[0].lifecycleState, "acknowledged");
  assert.equal(payload.advisorReceiptCapture.writes[0].measurementState, "acknowledged");
  assert.equal(payload.advisorReceiptCapture.writes[0].targeted, true);
  assert.equal(calls[0].body.recommendation.source, "historical_impact");
  assert.deepEqual(calls[0].body.recommendation.caveats, [
    "Expected behavior is a proposal only; lifecycle evidence separately records acknowledgement, application, and verification.",
  ]);
});

test("run command keeps hash-identical explicit plan snapshots acknowledged", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-unchanged-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(dir);

  const result = runCli(
    [
      "run",
      "--task",
      "publish package surface",
      "--branch",
      "dev",
      "--served-judgment-id",
      "served_123",
      "--advisor-plan-before",
      "Build\nVerify",
      "--advisor-plan-after",
      "Build  \r\nVerify\n",
      "--skip-package-review",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const calls = fs.readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);
  const lifecycle = calls[0].body.metadata.advisorInfluenceLifecycle;
  assert.equal(calls[0].body.agentDecision, "accepted");
  assert.equal(calls[0].body.metadata.changedBecauseOfRecommendation, false);
  assert.equal(lifecycle.state, "acknowledged");
  assert.equal(lifecycle.planChange.changed, false);
  assert.equal(lifecycle.planChange.beforeHash, lifecycle.planChange.afterHash);
  assert.deepEqual(calls[0].body.verificationExecuted, []);
  assert.equal(payload.advisorReceiptCapture.writes[0].lifecycleState, "acknowledged");
});

test("run command records a real bounded plan diff as applied", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-applied-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(dir);

  const result = runCli(
    [
      "run",
      "--task",
      "publish package surface",
      "--branch",
      "dev",
      "--served-judgment-id",
      "served_123",
      "--advisor-plan-before",
      "Build\nDeploy",
      "--advisor-plan-after",
      "Build\nRun pack smoke\nDeploy",
      "--skip-package-review",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const calls = fs.readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);
  const lifecycle = calls[0].body.metadata.advisorInfluenceLifecycle;
  assert.equal(calls[0].body.agentDecision, "modified");
  assert.equal(calls[0].body.metadata.changedBecauseOfRecommendation, true);
  assert.equal(lifecycle.state, "applied");
  assert.equal(lifecycle.planChange.changed, true);
  assert.notEqual(lifecycle.planChange.beforeHash, lifecycle.planChange.afterHash);
  assert.equal(calls[0].body.metadata.advisorPlanScope.mode, "automatic_single_recommendation");
  assert.deepEqual(calls[0].body.verificationExecuted, []);
  assert.equal(calls[0].body.outcomeLinkStatus, "pending");
  assert.equal(payload.advisorReceiptCapture.writes[0].lifecycleState, "applied");
});

test("run command scopes a shared plan pair to one explicit recommendation", () => {
  const targetRecommendationId = "advisor:verification:release-check";
  const recommendations = [
    ...DEFAULT_ADVISOR_RECOMMENDATIONS,
    {
      id: targetRecommendationId,
      source: "verification",
      severity: "watch",
      title: "Verify the release candidate",
      rationale: "The release candidate needs a focused smoke test.",
      reasonCodes: ["release_verification"],
      historicalImpactSummary: null,
      reasonCodeReliability: 0.78,
      recommendedVerification: ["Run the release candidate smoke test."],
      expectedBehaviorChange: "Add a release candidate smoke test.",
    },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-scoped-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(dir, recommendations);
  const runOptions = {
    cwd: dir,
    env: {
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "snipara",
      SNIPARA_API_URL: "https://api.snipara.com",
    },
    nodeArgs: ["--require", preloadPath],
  };
  const baseArgs = [
    "run",
    "--task",
    "publish package surface",
    "--branch",
    "dev",
    "--served-judgment-id",
    "served_123",
    "--advisor-plan-before",
    "Build\nDeploy",
    "--advisor-plan-after",
    "Build\nRun release smoke\nDeploy",
    "--skip-package-review",
  ];
  const runScenario = (recommendationId) =>
    runCli(
      [
        ...baseArgs,
        ...(recommendationId ? ["--advisor-recommendation-id", recommendationId] : []),
        "--json",
      ],
      runOptions
    );
  const readCalls = () => fs.readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);

  const unscopedResult = runScenario();
  assert.equal(unscopedResult.status, 0, unscopedResult.stderr);
  const unscopedPayload = JSON.parse(unscopedResult.stdout);
  assert.equal(unscopedPayload.advisorReceiptCapture.measurement.unscopedCount, 2);
  assert.equal(unscopedPayload.advisorReceiptCapture.measurement.targetedCount, 0);
  const unscopedCalls = readCalls();
  assert.equal(unscopedCalls.length, 2);
  for (const call of unscopedCalls) {
    assert.equal(call.body.metadata.advisorInfluenceLifecycle.state, "acknowledged");
    assert.equal(call.body.metadata.changedBecauseOfRecommendation, false);
    assert.equal(
      call.body.metadata.advisorPlanScope.mode,
      "multiple_recommendations_require_selector"
    );
  }

  const scopedResult = runScenario(targetRecommendationId);
  assert.equal(scopedResult.status, 0, scopedResult.stderr);
  const scopedCalls = new Map(
    readCalls()
      .slice(2)
      .map((call) => [call.body.recommendation.id, call.body])
  );
  assert.equal(scopedCalls.size, 2);
  assert.equal(
    scopedCalls.get(targetRecommendationId).metadata.advisorInfluenceLifecycle.state,
    "applied"
  );
  assert.equal(
    scopedCalls.get(targetRecommendationId).metadata.advisorPlanScope.mode,
    "explicit_match"
  );
  assert.equal(
    scopedCalls.get(DEFAULT_ADVISOR_RECOMMENDATIONS[0].id).metadata.advisorInfluenceLifecycle.state,
    "acknowledged"
  );
  assert.equal(
    scopedCalls.get(DEFAULT_ADVISOR_RECOMMENDATIONS[0].id).metadata.advisorPlanScope.mode,
    "explicit_non_match"
  );

  const unmatchedResult = runScenario("advisor:missing");
  assert.equal(unmatchedResult.status, 0, unmatchedResult.stderr);
  const unmatchedCalls = readCalls().slice(4);
  assert.equal(unmatchedCalls.length, 2);
  for (const call of unmatchedCalls) {
    assert.equal(call.body.metadata.advisorInfluenceLifecycle.state, "acknowledged");
    assert.equal(call.body.metadata.changedBecauseOfRecommendation, false);
    assert.equal(call.body.metadata.advisorPlanScope.mode, "explicit_non_match");
  }
});

test("run command verifies an applied diff with recommendation-scoped outcome evidence", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-verified-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(dir);
  const outcomePath = path.join(dir, "outcome.json");
  fs.writeFileSync(
    outcomePath,
    JSON.stringify({
      version: "snipara.outcome_intelligence.receipt.v0",
      receiptId: "outcome-release-123",
      generatedAt: "2026-07-12T10:00:00.000Z",
      sourceRef: "commit:abc123",
      taskProfile: {
        kind: "release",
        risk: "high",
        surfaces: ["package"],
        changedFiles: ["packages/cli/src/commands/run.ts"],
      },
      decision: {
        summary: "Run pack smoke before publish.",
        reasonCodes: ["package_surface"],
        advisorRecommendationIds: ["advisor:historical_impact:package-surface-risk"],
      },
      verification: {
        evidence: [
          {
            source: "test",
            label: "Pack smoke",
            status: "passed",
            command: "pnpm --filter snipara-companion pack:smoke",
          },
        ],
        passedCount: 1,
        failedCount: 0,
        warningCount: 0,
        skippedCount: 0,
      },
      outcome: { status: "success", summary: "Package smoke and release succeeded." },
      caveats: [],
    }),
    "utf8"
  );

  const result = runCli(
    [
      "run",
      "--task",
      "publish package surface",
      "--branch",
      "dev",
      "--served-judgment-id",
      "served_123",
      "--advisor-plan-before",
      "Build\nDeploy",
      "--advisor-plan-after",
      "Build\nRun pack smoke\nDeploy",
      "--outcome-receipts",
      outcomePath,
      "--skip-package-review",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const calls = fs.readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);
  const lifecycle = calls[0].body.metadata.advisorInfluenceLifecycle;
  assert.equal(lifecycle.state, "verified");
  assert.equal(lifecycle.planChange.changed, true);
  assert.deepEqual(
    lifecycle.evidence.map((item) => [item.kind, item.ref, item.status]),
    [
      ["execution", "outcome-release-123#verification-1", "passed"],
      ["outcome", "outcome-release-123", "passed"],
    ]
  );
  assert.equal(calls[0].body.verificationExecuted.length, 2);
  assert.equal(calls[0].body.outcomeLinkStatus, "pending");
  assert.equal(payload.advisorReceiptCapture.writes[0].lifecycleState, "verified");
});

test("run command skips advisor receipts with stable reason when served judgment is missing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-receipt-skip-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(dir);

  const result = runCli(
    [
      "run",
      "--task",
      "publish package surface",
      "--branch",
      "dev",
      "--changed-files",
      "packages/cli/src/commands/run.ts",
      "--diff-summary",
      "companion run change",
      "--skip-package-review",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.advisorReceiptCapture.status, "skipped");
  assert.equal(payload.advisorReceiptCapture.reason, "missing_served_judgment_id");
  assert.equal(payload.advisorReceiptCapture.totalRecommendationCount, 1);
  assert.equal(payload.advisorReceiptCapture.eligibleCount, 0);
  assert.equal(payload.advisorReceiptCapture.attemptedCount, 0);
  assert.equal(payload.advisorReceiptCapture.recordedCount, 0);
  assert.equal(payload.advisorReceiptCapture.skippedCount, 1);
  assert.equal(payload.advisorReceiptCapture.writes[0].status, "skipped");
  assert.equal(payload.advisorReceiptCapture.writes[0].reason, "missing_served_judgment_id");
  assert.equal(payload.advisorReceiptCapture.measurement.identityStatus, "missing");
  assert.equal(payload.advisorReceiptCapture.measurement.unmeasuredCount, 1);
  assert.deepEqual(payload.hostedJudgment, {
    version: "project-intelligence.hosted-judgment-link.v1",
    status: "unlinked",
    timeoutMs: 8000,
  });
  assert.equal(fs.existsSync(callsPath), false);
});

test("run command reports a best-effort hosted judgment failure without blocking local output", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-hosted-judgment-failure-"));
  const { preloadPath } = writeAdvisorReceiptPreload(dir);

  const result = runCli(["run", "--task", "keep local judgment available"], {
    cwd: dir,
    env: {
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "snipara",
      SNIPARA_API_URL: "https://api.snipara.com",
      SNIPARA_TEST_HOSTED_BRIEF_FAILURE: "1",
    },
    nodeArgs: ["--require", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Hosted judgment: unavailable \(HTTP 503: Service Unavailable\)/);
  assert.match(result.stdout, /Project Judgment/);
});

test("run command promotes hosted served judgment identity into the first-class brief", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-advisor-identity-"));
  const { preloadPath, callsPath } = writeAdvisorReceiptPreload(
    dir,
    DEFAULT_ADVISOR_RECOMMENDATIONS,
    "served_from_resume"
  );

  const result = runCli(
    ["run", "--task", "measure judgment identity", "--branch", "dev", "--json"],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.brief.servedJudgmentId, "served_from_resume");
  assert.deepEqual(payload.hostedJudgment, {
    version: "project-intelligence.hosted-judgment-link.v1",
    status: "linked",
    timeoutMs: 8000,
    servedJudgmentId: "served_from_resume",
    judgmentSnapshotId: "judgment-snapshot:test",
    judgmentExposureId: "judgment-exposure:test",
  });
  assert.equal(payload.advisorReceiptCapture.servedJudgmentId, "served_from_resume");
  assert.equal(payload.advisorReceiptCapture.measurement.identityStatus, "linked");
  const calls = fs.readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls[0].body.servedJudgmentId, "served_from_resume");
  assert.equal(calls[0].body.judgmentSnapshotId, "judgment-snapshot:test");
  assert.equal(calls[0].body.judgmentExposureId, "judgment-exposure:test");
  assert.equal(calls[0].body.runId, payload.runEnvelope.runId);
});

test("memory audit combines health and the compact dry-run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-"));
  const preloadPath = writeMemoryPreload(dir);

  const result = runCli(["memory", "audit", "--scope", "project", "--include-inactive", "--json"], {
    cwd: dir,
    env: {
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "snipara",
      SNIPARA_API_URL: "https://api.snipara.com",
    },
    nodeArgs: ["--require", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "snipara.memory_audit.v1");
  assert.equal(payload.scope, "project");
  assert.equal(payload.health.total_scanned, 12);
  assert.equal(payload.summary.totalScanned, 12);
  assert.equal(payload.summary.activeCount, 11);
  assert.equal(payload.summary.autoCompactThreshold, 10);
  assert.equal(payload.summary.autoCompactWouldTrigger, true);
  assert.ok(
    payload.summary.recommendedActions.includes("snipara-companion memory compact --scope project")
  );
  assert.equal(payload.cleanCandidates, undefined);
  assert.equal(payload.compactDryRun.dry_run, true);
  assert.equal(payload.compactDryRun.mutated, false);
  assert.equal(payload.compactDryRun.received.dry_run, true);
  assert.deepEqual(payload.errors, []);
});

test("memory lifecycle commands call hosted invalidate and supersede tools", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-lifecycle-"));
  const preloadPath = writeMemoryPreload(dir);

  const invalidate = runCli(
    [
      "memory",
      "invalidate",
      "mem_old",
      "--reason",
      "superseded by corrected decision",
      "--invalidated-at",
      "2026-06-14T21:00:00.000Z",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(invalidate.status, 0, invalidate.stderr);
  const invalidatePayload = JSON.parse(invalidate.stdout);
  assert.equal(invalidatePayload.memory_id, "mem_old");
  assert.equal(invalidatePayload.received.memory_id, "mem_old");
  assert.equal(invalidatePayload.received.reason, "superseded by corrected decision");
  assert.equal(invalidatePayload.received.invalidated_at, "2026-06-14T21:00:00.000Z");

  const supersede = runCli(
    [
      "memory",
      "supersede",
      "mem_old",
      "mem_new",
      "--reason",
      "corrected source-selection rule",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(supersede.status, 0, supersede.stderr);
  const supersedePayload = JSON.parse(supersede.stdout);
  assert.equal(supersedePayload.old_memory_id, "mem_old");
  assert.equal(supersedePayload.new_memory_id, "mem_new");
  assert.equal(supersedePayload.received.old_memory_id, "mem_old");
  assert.equal(supersedePayload.received.new_memory_id, "mem_new");
  assert.equal(supersedePayload.received.reason, "corrected source-selection rule");
  assert.equal(supersedePayload.received.text, undefined);

  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "snipara",
    SNIPARA_API_URL: "https://api.snipara.com",
  };
  const restore = runCli(
    ["memory", "restore", "mem_old", "--reason", "still true", "--undo-supersede", "--json"],
    { cwd: dir, env, nodeArgs: ["--require", preloadPath] }
  );
  assert.equal(restore.status, 0, restore.stderr);
  const restorePayload = JSON.parse(restore.stdout);
  assert.equal(restorePayload.restored, true);
  assert.equal(restorePayload.received.memory_id, "mem_old");
  assert.equal(restorePayload.received.reason, "still true");
  assert.equal(restorePayload.received.undo_supersede, true);

  const outcome = runCli(
    ["memory", "outcome", "refuted", "mem_a", "mem_b", "--count", "3", "--json"],
    {
      cwd: dir,
      env,
      nodeArgs: ["--require", preloadPath],
    }
  );
  assert.equal(outcome.status, 0, outcome.stderr);
  const outcomePayload = JSON.parse(outcome.stdout);
  assert.deepEqual(outcomePayload.received, {
    memory_ids: ["mem_a", "mem_b"],
    outcome: "refuted",
    count: 3,
  });
  assert.equal(outcomePayload.memories[0].retirement_candidate, true);
});

test("memory reviews summarizes hosted review surfaces and emits decision requests", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-reviews-"));
  const preloadPath = writeMemoryPreload(dir);

  const result = runCli(
    ["memory", "reviews", "--scope", "project", "--limit", "3", "--emit-decisions", "--json"],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "snipara.memory_review_connector.v0");
  assert.equal(payload.scope, "project");
  assert.equal(payload.surfaces.review_queue.count, 1);
  assert.equal(payload.surfaces.clean_candidates, undefined);
  assert.equal(payload.surfaces.duplicate_candidates, undefined);
  assert.equal(payload.items.length, 1);
  assert.equal(payload.requests.length, 1);
  assert.equal(payload.writes.length, 1);
  assert.equal(payload.emittedCount, 1);
  assert.deepEqual(
    payload.emittedRequestIds,
    payload.writes.map((write) => write.requestId)
  );
  assert.deepEqual(payload.emitted, {
    enabled: true,
    count: 1,
    requestIds: payload.emittedRequestIds,
  });
  assert.equal(payload.requests[0].schemaVersion, "snipara.decision_request.v0");
  assert.equal(payload.requests[0].evidence.items[0].ref, "memory:mem_candidate");
  assert.match(payload.requests[0].evidence.items[0].summary, /Candidate memory/);
  assert.ok(fs.existsSync(path.join(dir, ".snipara", "decisions", "pending")));
});

test("workflow decide renders human choice in manual apply hints", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-choice-apply-"));
  const preloadPath = writeMemoryPreload(dir);

  const reviews = runCli(
    ["memory", "reviews", "--scope", "project", "--limit", "3", "--emit-decisions", "--json"],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(reviews.status, 0, reviews.stderr);
  const reviewsPayload = JSON.parse(reviews.stdout);
  const request = reviewsPayload.requests.find((candidate) =>
    candidate.evidence.applyCommand?.includes('memory_id: "mem_candidate"')
  );
  assert.ok(request);
  assert.match(request.evidence.applyCommand, /<human-choice>/);

  const decide = runCli(
    [
      "workflow",
      "decide",
      request.requestId,
      "--choose",
      "keep_pending",
      "--reviewer",
      "alice",
      "--json",
    ],
    { cwd: dir }
  );

  assert.equal(decide.status, 0, decide.stderr || decide.stdout);
  const resolved = JSON.parse(decide.stdout);
  assert.deepEqual(resolved.response.appliedActions, [
    'manual_apply_required: snipara_memory_resolve_queue_item({ memory_id: "mem_candidate", action: "keep_pending" })',
  ]);
});

test("workflow memory decision producer uses the selected action for apply hints", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-decision-"));
  const preloadPath = writeMemoryPreload(dir);

  const inherited = runCli(
    [
      "workflow",
      "decision-producer",
      "memory",
      "mem_candidate",
      "--action",
      "invalidate",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(inherited.status, 0, inherited.stderr);
  const inheritedPayload = JSON.parse(inherited.stdout);
  assert.equal(inheritedPayload.inheritedFrom, "memory reviews");
  assert.equal(inheritedPayload.request.evidence.applyPath, "snipara_memory_invalidate");
  assert.match(
    inheritedPayload.request.evidence.applyCommand,
    /snipara_memory_invalidate\(\{ memory_id: "mem_candidate" \}\)/
  );

  const fallback = runCli(
    ["workflow", "decision-producer", "memory", "mem_direct", "--action", "invalidate", "--json"],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(fallback.status, 0, fallback.stderr);
  const fallbackPayload = JSON.parse(fallback.stdout);
  assert.equal(fallbackPayload.request.evidence.applyPath, "snipara_memory_invalidate");
  assert.match(
    fallbackPayload.request.evidence.applyCommand,
    /snipara_memory_invalidate\(\{ memory_id: "mem_direct" \}\)/
  );
});

test("top-level brief is an alias for intelligence brief", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-brief-alias-"));
  const preloadPath = writeIntelligencePreload(dir);

  const result = runCli(
    [
      "brief",
      "--task",
      "ship project intelligence",
      "--branch",
      "dev",
      "--changed-files",
      "src/auth.ts",
      "--diff-summary",
      "auth change",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "project-intelligence-brief-v1");
  assert.equal(payload.branch, "dev");
  assert.deepEqual(payload.changedFiles, ["src/auth.ts"]);
  assert.equal(payload.resumeContext.resumeContext.focus.summary, "Resume intelligence surface");
});

test("query help exposes follow recommendation flag", () => {
  const result = runCli(["query", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /follow-recommendation/);
  assert.match(result.stdout, /--search-mode/);
  assert.match(result.stdout, /--timeout-ms/);
  assert.match(result.stdout, /--answer-pack/);
  assert.doesNotMatch(result.stdout, /--no-answer-pack/); // hidden compatibility flag
});

test("recall help exposes the timeout option with a 30 second default", () => {
  const result = runCli(["recall", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--timeout-ms <number>/);
  assert.match(result.stdout, /default:\s+"30000"/);
});

test("query still accepts the former --no-answer-pack flag", () => {
  const result = runCli(["query", "--no-answer-pack", "--help"]);
  assert.equal(result.status, 0);
});

test("init help lists extended client presets", () => {
  const result = runCli(["init", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--project <project>/);
  assert.match(result.stdout, /--project-id <id>/);
  assert.match(
    result.stdout,
    /claude-code\|cursor\|kimi\|codex\|gemini\|mistral\|chatgpt\|vscode\|continue\|custom/
  );
});

test("CLI startup wires a cached update warning before command execution", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "index.ts"), "utf8");

  assert.match(source, /warnIfCompanionUpdateAvailable/);
  assert.match(source, /program\.hook\("preAction"/);
});

test("CLI warns when the installed companion is behind the cached registry version", () => {
  if (process.platform === "win32") {
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-version-warning-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-version-home-"));
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-version-bin-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.writeFileSync(path.join(binDir, "npm"), "#!/bin/sh\necho 99.0.0\n", "utf8");
  fs.chmodSync(path.join(binDir, "npm"), 0o755);

  try {
    const result = runCli(["status"], {
      cwd: dir,
      env: {
        CI: "",
        HOME: home,
        PATH: `${binDir}:${process.env.PATH}`,
        SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "",
        // The stub answers at once, but under a full parallel suite starting it can exceed the default 1.8 s cap.
        SNIPARA_COMPANION_NPM_TIMEOUT_MS: "20000",
      },
    });

    assert.equal(result.status, 0);
    assert.match(
      result.stderr,
      new RegExp(`snipara-companion ${cliVersion.replaceAll(".", "\\.")} is outdated`)
    );
    assert.match(result.stderr, /99\.0\.0 is available/);
    const cachePath = path.join(home, ".snipara", "companion", "version-check.json");
    assert.equal(JSON.parse(fs.readFileSync(cachePath, "utf8")).latestVersion, "99.0.0");
    assert.equal(fs.statSync(path.dirname(cachePath)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(cachePath).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("init starts browser project authorization instead of dashboard key copy-paste when no key is provided", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "commands", "init.ts"), "utf8");
  const indexSource = fs.readFileSync(path.join(__dirname, "..", "src", "index.ts"), "utf8");

  assert.match(source, /Starting browser project authorization/);
  assert.match(source, /runProjectDeviceAuthorization/);
  assert.match(source, /Select the project\/repo this workspace should use/);
  assert.match(source, /writeProjectBinding\(projectDir, selectedProject\.slug\)/);
  assert.doesNotMatch(source, /await loginCommand/);
  assert.doesNotMatch(source, /Get your API key from: https:\/\/snipara\.com\/dashboard/);
  assert.doesNotMatch(indexSource, /projectId: options\.project(?:[\s,}]|$)/);
});

test("init --force refreshes an existing workspace through browser project authorization", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-force-browser-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-force-home-"));
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-browser-bin-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "companion"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "companion", "config.json"),
    JSON.stringify(
      {
        apiKey: "snp-old-key",
        apiUrl: "https://api.snipara.com",
        projectId: "proj_old_001",
        client: "claude-code",
        sessionId: "sess_old",
      },
      null,
      2
    ),
    "utf8"
  );

  for (const command of ["open", "xdg-open", "cmd"]) {
    const commandPath = path.join(binDir, command);
    fs.writeFileSync(commandPath, "#!/usr/bin/env sh\nexit 0\n", "utf8");
    fs.chmodSync(commandPath, 0o755);
  }

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (url) => {",
      "  const value = String(url);",
      "  if (value.includes('/api/oauth/device/code')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      json: async () => ({",
      "        device_code: 'device-test',",
      "        user_code: 'TEST-CODE',",
      "        verification_uri_complete: 'https://www.snipara.com/device?code=TEST-CODE',",
      "        expires_in: 600,",
      "        interval: 0,",
      "      }),",
      "    };",
      "  }",
      "  if (value.includes('/api/oauth/device/token')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      json: async () => ({",
      "        api_key: 'snp-fresh-key',",
      "        project_id: 'proj_fresh_001',",
      "        project_slug: 'fresh-project',",
      "        project_name: 'Fresh Project',",
      "        server_url: 'https://api.snipara.com',",
      "      }),",
      "    };",
      "  }",
      "  if (value.includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: [{ id: 'proj_fresh_001', slug: 'fresh-project', name: 'Fresh Project', githubRepo: null, ownerType: 'user' }],",
      "      }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{}' }] } }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["init", "--force", "--client", "claude-code"], {
    cwd: dir,
    env: { HOME: home, PATH: `${binDir}${path.delimiter}${process.env.PATH}` },
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Starting browser project authorization/);
  assert.match(result.stdout, /Select the project\/repo this workspace should use/);
  assert.match(result.stdout, /Authorized project: Fresh Project/);
  assert.match(result.stdout, /Selected browser-authorized project: Fresh Project/);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.equal(workspaceConfig.apiKey, "snp-fresh-key");
  assert.equal(workspaceConfig.projectId, "proj_fresh_001");
  assert.equal(workspaceConfig.client, "claude-code");
  assert.equal(fs.readFileSync(path.join(dir, ".snipara", "project"), "utf8"), "fresh-project\n");
});

test("init writes workspace project binding and one companion config for codex", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-init-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-init-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (url) => {",
      "  if (String(url).includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: [{ id: 'proj_snipara_001', slug: 'snipara', name: 'Snipara', githubRepo: 'alopez3006/snipara-webapp', ownerType: 'user' }],",
      "      }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({",
      "      jsonrpc: '2.0',",
      "      id: 1,",
      "      result: { content: [{ type: 'text', text: '{}' }] },",
      "    }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(
    ["init", "--api-key", "snp-test-key", "--project", "snipara", "--client", "codex", "--force"],
    { cwd: dir, env: { HOME: home }, nodeArgs: ["-r", preloadPath] }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.deepEqual(Object.keys(workspaceConfig).sort(), [
    "apiKey",
    "apiUrl",
    "client",
    "projectId",
    "sessionId",
  ]);
  assert.equal(workspaceConfig.apiKey, "snp-test-key");
  assert.equal(workspaceConfig.apiUrl, "https://api.snipara.com");
  assert.equal(workspaceConfig.projectId, "proj_snipara_001");
  assert.equal(workspaceConfig.client, "codex");
  assert.match(workspaceConfig.sessionId, /^sess_/);
  if (process.platform !== "win32") {
    const configPath = path.join(dir, ".snipara", "companion", "config.json");
    assert.equal(fs.statSync(path.dirname(configPath)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
  }
  assert.match(
    fs.readFileSync(path.join(dir, ".gitignore"), "utf8"),
    /^\/\.snipara\/companion\/$/m
  );
  assert.match(result.stdout, /sync-documents/);
  assert.match(
    result.stdout,
    /env_http_headers = \{ "X-Snipara-Session-Id" = "SNIPARA_SESSION_ID" \}/
  );

  assert.equal(fs.readFileSync(path.join(dir, ".snipara", "project"), "utf8"), "snipara\n");
  assert.match(result.stdout, /Selected project: Snipara/);
});

test("init prefers local create-snipara project binding before project list defaults", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-local-project-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-local-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".snipara", "project"), "inmosuiza\n", "utf8");
  fs.writeFileSync(
    path.join(dir, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        inmosuiza: {
          type: "http",
          url: "https://api.snipara.com/mcp/inmosuiza",
          headers: { "X-API-Key": "${SNIPARA_API_KEY}" },
        },
      },
    }),
    "utf8"
  );

  const preloadPath = writeProjectListPreload(dir, [
    {
      id: "proj_default_001",
      slug: "default-project",
      name: "Default Project",
      githubRepo: null,
      ownerType: "user",
    },
    {
      id: "proj_inmosuiza_001",
      slug: "inmosuiza",
      name: "InmoSuiza",
      githubRepo: null,
      ownerType: "user",
      automationClient: "claude-code",
    },
  ]);

  const result = runCli(
    ["init", "--api-key", "snp-test-key", "--client", "claude-code", "--force"],
    { cwd: dir, env: { HOME: home }, nodeArgs: ["-r", preloadPath] }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.equal(workspaceConfig.projectId, "proj_inmosuiza_001");
  assert.equal(workspaceConfig.client, "claude-code");
  assert.equal(fs.readFileSync(path.join(dir, ".snipara", "project"), "utf8"), "inmosuiza\n");
  assert.match(result.stdout, /Matched local \.snipara\/project \(inmosuiza\)/);
});

test("init without api key uses browser auth with project selection", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-project-auth-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-project-auth-home-"));
  const callsPath = path.join(dir, "calls.jsonl");
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".snipara", "project"), "inmosuiza\n", "utf8");

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      "const childProcess = require('node:child_process');",
      `const callsPath = ${JSON.stringify(callsPath)};`,
      "const originalExecFileSync = childProcess.execFileSync;",
      "childProcess.execFileSync = (command, args, options) => {",
      "  if (command === 'open' || command === 'xdg-open' || command === 'cmd') {",
      "    fs.appendFileSync(callsPath, JSON.stringify({ kind: 'open', command, args }) + '\\n');",
      "    return Buffer.from('');",
      "  }",
      "  return originalExecFileSync(command, args, options);",
      "};",
      "globalThis.fetch = async (url, init = {}) => {",
      "  const body = init.body ? JSON.parse(init.body) : null;",
      "  fs.appendFileSync(callsPath, JSON.stringify({ kind: 'fetch', url: String(url), body }) + '\\n');",
      "  if (String(url).includes('/api/oauth/device/code')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        device_code: 'device-code-12345678901234567890123456789012',",
      "        user_code: 'TEST-CODE',",
      "        verification_uri_complete: 'https://www.snipara.com/device?code=TEST-CODE',",
      "        expires_in: 1800,",
      "        interval: 1,",
      "      }),",
      "    };",
      "  }",
      "  if (String(url).includes('/api/oauth/device/token')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        api_key: 'snp-project-key',",
      "        project_id: 'proj_inmosuiza_001',",
      "        project_slug: 'inmosuiza',",
      "        project_name: 'InmoSuiza',",
      "      }),",
      "    };",
      "  }",
      "  if (String(url).includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: [{ id: 'proj_inmosuiza_001', slug: 'inmosuiza', name: 'InmoSuiza', githubRepo: 'sarucca1977/inmosuiza', ownerType: 'user', automationClient: 'claude-code' }],",
      "      }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({",
      "      jsonrpc: '2.0',",
      "      id: 1,",
      "      result: { content: [{ type: 'text', text: '{}' }] },",
      "    }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["init", "--client", "claude-code", "--force"], {
    cwd: dir,
    env: { HOME: home },
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Select the project\/repo this workspace should use/);
  assert.match(result.stdout, /project_hint=inmosuiza/);
  assert.match(result.stdout, /Authorized project: InmoSuiza/);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.equal(workspaceConfig.apiKey, "snp-project-key");
  assert.equal(workspaceConfig.projectId, "proj_inmosuiza_001");
  assert.equal(workspaceConfig.client, "claude-code");
  const tokens = JSON.parse(fs.readFileSync(path.join(home, ".snipara", "tokens.json"), "utf8"));
  assert.equal(tokens.proj_inmosuiza_001.api_key, "snp-project-key");
  assert.equal(tokens.proj_inmosuiza_001.project_slug, "inmosuiza");

  const calls = fs
    .readFileSync(callsPath, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const codeRequest = calls.find((call) => call.url?.includes("/api/oauth/device/code"));
  const tokenRequest = calls.find((call) => call.url?.includes("/api/oauth/device/token"));
  assert.equal(codeRequest.body.client_id, "claude-code");
  assert.equal(codeRequest.body.auto_provision, true);
  assert.equal(tokenRequest.body.client_id, "claude-code");
});

test("login uses browser project authorization by default", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-login-project-auth-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-login-home-"));
  const callsPath = path.join(dir, "calls.jsonl");
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      "const childProcess = require('node:child_process');",
      `const callsPath = ${JSON.stringify(callsPath)};`,
      "const originalExecFileSync = childProcess.execFileSync;",
      "childProcess.execFileSync = (command, args, options) => {",
      "  if (command === 'open' || command === 'xdg-open' || command === 'cmd') {",
      "    fs.appendFileSync(callsPath, JSON.stringify({ kind: 'open', command, args }) + '\\n');",
      "    return Buffer.from('');",
      "  }",
      "  return originalExecFileSync(command, args, options);",
      "};",
      "globalThis.fetch = async (url, init = {}) => {",
      "  const body = init.body ? JSON.parse(init.body) : null;",
      "  fs.appendFileSync(callsPath, JSON.stringify({ kind: 'fetch', url: String(url), body }) + '\\n');",
      "  if (String(url).includes('/api/oauth/device/code')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        device_code: 'device-code-login-123456789012345678901234',",
      "        user_code: 'LOGIN-CODE',",
      "        verification_uri_complete: 'https://www.snipara.com/device?code=LOGIN-CODE',",
      "        expires_in: 1800,",
      "        interval: 1,",
      "      }),",
      "    };",
      "  }",
      "  if (String(url).includes('/api/oauth/device/token')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        api_key: 'snp-project-key',",
      "        project_id: 'proj_inmosuiza_001',",
      "        project_slug: 'inmosuiza',",
      "        project_name: 'InmoSuiza',",
      "        server_url: 'https://api.snipara.com',",
      "      }),",
      "    };",
      "  }",
      "  throw new Error('unexpected fetch ' + url);",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["login", "--client", "claude-code", "--project", "inmosuiza"], {
    cwd: dir,
    env: { HOME: home },
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Snipara project login/);
  assert.match(result.stdout, /Select the project\/repo this workspace should use/);
  assert.match(result.stdout, /project_hint=inmosuiza/);
  assert.match(result.stdout, /Authorized project: InmoSuiza/);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.equal(workspaceConfig.apiKey, "snp-project-key");
  assert.equal(workspaceConfig.projectId, "proj_inmosuiza_001");
  assert.equal(workspaceConfig.client, "claude-code");
  assert.equal(fs.readFileSync(path.join(dir, ".snipara", "project"), "utf8"), "inmosuiza\n");
  const tokens = JSON.parse(fs.readFileSync(path.join(home, ".snipara", "tokens.json"), "utf8"));
  assert.equal(tokens.proj_inmosuiza_001.api_key, "snp-project-key");
  assert.equal(tokens.proj_inmosuiza_001.project_slug, "inmosuiza");

  const calls = fs
    .readFileSync(callsPath, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const codeRequest = calls.find((call) => call.url?.includes("/api/oauth/device/code"));
  const tokenRequest = calls.find((call) => call.url?.includes("/api/oauth/device/token"));
  assert.equal(codeRequest.body.client_id, "claude-code");
  assert.equal(tokenRequest.body.client_id, "claude-code");
});

for (const scenario of [
  { name: "without --api-url", args: [] },
  { name: "with the web origin as --api-url", args: ["--api-url", "https://www.snipara.com"] },
]) {
  test(`login ${scenario.name} uses the web device flow and saves the public MCP URL`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-login-public-url-"));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-login-public-home-"));
    const callsPath = path.join(dir, "calls.jsonl");
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    const preloadPath = path.join(dir, "preload.js");
    fs.writeFileSync(
      preloadPath,
      [
        "const fs = require('node:fs');",
        "const childProcess = require('node:child_process');",
        "const originalExecFileSync = childProcess.execFileSync;",
        "childProcess.execFileSync = (command, args, options) =>",
        "  ['open', 'xdg-open', 'cmd'].includes(command) ? Buffer.from('') : originalExecFileSync(command, args, options);",
        "globalThis.fetch = async (url) => {",
        `  fs.appendFileSync(${JSON.stringify(callsPath)}, String(url) + '\\n');`,
        "  const ok = (data) => ({ ok: true, status: 200, statusText: 'OK', json: async () => data });",
        "  if (String(url) === 'https://www.snipara.com/api/oauth/device/code') {",
        "    return ok({ device_code: 'device-code-public-url-1234567890123456789', user_code: 'PUBLIC-URL',",
        "      verification_uri_complete: 'https://www.snipara.com/device?code=PUBLIC-URL', expires_in: 1800, interval: 1 });",
        "  }",
        "  if (String(url) === 'https://www.snipara.com/api/oauth/device/token') {",
        "    // Production answered with its private Docker address.",
        "    return ok({ api_key: 'snp-weekly-key', project_id: 'proj_weekly', project_slug: 'weekly-meeting',",
        "      project_name: 'Weekly Meeting', server_url: 'http://snipara-mcp:8000' });",
        "  }",
        "  return { ok: false, status: 404, statusText: 'Not Found', text: async () => 'not found', json: async () => ({}) };",
        "};",
        "",
      ].join("\n"),
      "utf8"
    );

    const result = runCli(
      ["login", "--client", "claude-code", "-p", "weekly-meeting", ...scenario.args],
      {
        cwd: dir,
        env: { HOME: home },
        nodeArgs: ["-r", preloadPath],
      }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const urls = fs.readFileSync(callsPath, "utf8").trim().split(/\r?\n/);
    assert.equal(urls[0], "https://www.snipara.com/api/oauth/device/code");
    assert.ok(
      urls.slice(1).every((url) => url === "https://www.snipara.com/api/oauth/device/token")
    );
    const config = JSON.parse(
      fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
    );
    assert.equal(config.apiUrl ?? "https://api.snipara.com", "https://api.snipara.com");
    assert.doesNotMatch(JSON.stringify(config), /snipara-mcp:8000/);
  });
}

test("init uses git remote repo slug when the project has no GitHub repo attached yet", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-git-project-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-git-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  assert.equal(spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" }).status, 0);
  assert.equal(
    spawnSync("git", ["remote", "add", "origin", "git@github.com:sarucca1977/inmosuiza.git"], {
      cwd: dir,
      encoding: "utf8",
    }).status,
    0
  );

  const preloadPath = writeProjectListPreload(dir, [
    {
      id: "proj_default_001",
      slug: "default-project",
      name: "Default Project",
      githubRepo: null,
      ownerType: "user",
    },
    {
      id: "proj_inmosuiza_001",
      slug: "inmosuiza",
      name: "InmoSuiza",
      githubRepo: null,
      ownerType: "user",
    },
  ]);

  const result = runCli(
    ["init", "--api-key", "snp-test-key", "--client", "claude-code", "--force"],
    { cwd: dir, env: { HOME: home }, nodeArgs: ["-r", preloadPath] }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.equal(workspaceConfig.projectId, "proj_inmosuiza_001");
  assert.equal(fs.readFileSync(path.join(dir, ".snipara", "project"), "utf8"), "inmosuiza\n");
  assert.match(result.stdout, /Matched local git remote repo slug \(inmosuiza\)/);
});

test("init lists explicit project choices instead of silently rebinding a mismatched local repo", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-project-mismatch-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-mismatch-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".snipara", "project"), "inmosuiza\n", "utf8");

  const preloadPath = writeProjectListPreload(dir, [
    {
      id: "proj_default_001",
      slug: "default-project",
      name: "Default Project",
      githubRepo: null,
      ownerType: "user",
    },
    {
      id: "proj_other_001",
      slug: "other-repo",
      name: "Other Repo",
      githubRepo: "acme/other-repo",
      ownerType: "user",
    },
  ]);

  const result = runCli(["init", "--api-key", "snp-test-key", "--client", "claude-code"], {
    cwd: dir,
    env: { HOME: home },
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 1);
  assert.match(result.stdout, /Local workspace points at \.snipara\/project: inmosuiza/);
  assert.match(result.stdout, /1\. Default Project \(default-project\)/);
  assert.match(result.stdout, /2\. Other Repo \(other-repo .* acme\/other-repo\)/);
  assert.match(result.stdout, /npx -y snipara-companion@latest init --project default-project/);
  assert.match(result.stdout, /npx -y snipara-companion@latest init --project other-repo/);
  assert.match(result.stderr, /Project selection requires an interactive terminal/);
});

test("init --client cursor shows hook reference and writes only instruction files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-cursor-init-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-cursor-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (url) => {",
      "  if (String(url).includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: [{ id: 'proj_snipara_001', slug: 'snipara', name: 'Snipara', githubRepo: 'alopez3006/snipara-webapp', ownerType: 'user' }],",
      "      }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({",
      "      jsonrpc: '2.0',",
      "      id: 1,",
      "      result: { content: [{ type: 'text', text: '{}' }] },",
      "    }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(
    ["init", "--api-key", "snp-test-key", "--project", "snipara", "--client", "cursor", "--force"],
    { cwd: dir, env: { HOME: home }, nodeArgs: ["-r", preloadPath] }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Cursor Hook Configuration/);
  assert.match(result.stdout, /\.cursor\/hooks\.json/);
  assert.doesNotMatch(result.stdout, /hook files stay disabled/);
  assert.equal(fs.existsSync(path.join(dir, "AGENTS.md")), true);
  assert.equal(fs.existsSync(path.join(dir, ".cursor", "rules", "snipara.mdc")), true);
  assert.equal(fs.existsSync(path.join(dir, ".cursor", "hooks.json")), false);
  assert.equal(fs.existsSync(path.join(dir, ".cursor", "hooks")), false);
});

test("init uses project automation client when --client is omitted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-init-project-client-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-project-client-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (url) => {",
      "  if (String(url).includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: [{ id: 'proj_snipara_001', slug: 'snipara', name: 'Snipara', githubRepo: 'alopez3006/snipara-webapp', automationClient: 'codex' }],",
      "      }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({",
      "      jsonrpc: '2.0',",
      "      id: 1,",
      "      result: { content: [{ type: 'text', text: '{}' }] },",
      "    }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["init", "--api-key", "snp-test-key", "--project", "snipara", "--force"], {
    cwd: dir,
    env: { HOME: home },
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.equal(workspaceConfig.client, "codex");
  assert.match(result.stdout, /Selected client:\s+OpenAI Codex/);
});

test("init writes one workspace companion config when reconfiguring codex", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-init-legacy-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-init-legacy-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".snipara", "companion"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "companion", "config.json"),
    JSON.stringify(
      {
        apiKey: "legacy-local-key",
        apiUrl: "https://api.snipara.com",
        projectId: "legacy-project",
        sessionId: "sess_existing",
      },
      null,
      2
    ),
    "utf8"
  );

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (url) => {",
      "  if (String(url).includes('/api/cli/projects')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({",
      "        success: true,",
      "        data: [{ id: 'proj_snipara_001', slug: 'snipara', name: 'Snipara', githubRepo: 'alopez3006/snipara-webapp', ownerType: 'user' }],",
      "      }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({",
      "      jsonrpc: '2.0',",
      "      id: 1,",
      "      result: { content: [{ type: 'text', text: '{}' }] },",
      "    }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(
    [
      "init",
      "--api-key",
      "snp-test-key",
      "--project-id",
      "snipara",
      "--client",
      "codex",
      "--force",
    ],
    { cwd: dir, env: { HOME: home }, nodeArgs: ["-r", preloadPath] }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const workspaceConfig = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "companion", "config.json"), "utf8")
  );
  assert.deepEqual(Object.keys(workspaceConfig).sort(), [
    "apiKey",
    "apiUrl",
    "client",
    "projectId",
    "sessionId",
  ]);
  assert.equal(workspaceConfig.apiKey, "snp-test-key");
  assert.equal(workspaceConfig.apiUrl, "https://api.snipara.com");
  assert.equal(workspaceConfig.projectId, "proj_snipara_001");
  assert.equal(workspaceConfig.client, "codex");
  assert.match(workspaceConfig.sessionId, /^sess_/);
});

test("code help frames symbol-card and impact as agent-ready gates", () => {
  const result = runCli(["code", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /agent-ready symbol card/);
  assert.match(result.stdout, /agent-ready code impact gate/);
  assert.match(result.stdout, /automatic source selection/);
});

test("shared-context help exposes category filter", () => {
  const result = runCli(["shared-context", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /BEST_PRACTICES/);
  assert.match(result.stdout, /--no-content/);
});

test("agent-context help exposes validation, role resolution, and AC-1 evidence", () => {
  const result = runCli(["agent-context", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\bvalidate\b/);
  assert.match(result.stdout, /\bresolve\b/);
  assert.match(result.stdout, /\bevidence\b/);

  const resolve = runCli(["agent-context", "resolve", "--help"]);
  assert.equal(resolve.status, 0);
  assert.match(resolve.stdout, /--agent/);
  assert.match(resolve.stdout, /--task/);
  assert.match(resolve.stdout, /--manifest/);

  const evidence = runCli(["agent-context", "evidence", "--help"]);
  assert.equal(evidence.status, 0);
  assert.match(evidence.stdout, /\btemplate\b/);
  assert.match(evidence.stdout, /\brecord\b/);
  assert.match(evidence.stdout, /\bstatus\b/);

  const status = runCli(["agent-context", "evidence", "status", "--help"]);
  assert.equal(status.status, 0);
  assert.match(status.stdout, /--enforce/);
});

test("workflow help exposes Agent Context dogfooding controls", () => {
  const start = runCli(["workflow", "start", "--help"]);
  assert.equal(start.status, 0, start.stderr || start.stdout);
  assert.match(start.stdout, /--agent-context-manifest/);
  assert.match(start.stdout, /--skip-agent-context/);

  const taskStart = runCli(["workflow", "task-start", "--help"]);
  assert.equal(taskStart.status, 0, taskStart.stderr || taskStart.stdout);
  assert.match(taskStart.stdout, /--agent/);
  assert.match(taskStart.stdout, /--skip-agent-context/);
});

test("upload help exposes reindex flag", () => {
  const result = runCli(["upload", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--reindex/);
  assert.match(result.stdout, /--metadata/);
  assert.match(result.stdout, /--asset-class/);
});

test("references help exposes scan and ingest", () => {
  const result = runCli(["references", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\bscan\b/);
  assert.match(result.stdout, /\bingest\b/);
});

test("business collection help exposes preset commands", () => {
  const result = runCli(["business-collections", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\blist\b/);
  assert.match(result.stdout, /\bensure\b/);
  assert.match(result.stdout, /\bupload\b/);
});

test("client projects help exposes create command", () => {
  const result = runCli(["client-projects", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\blist\b/);
  assert.match(result.stdout, /\bcreate\b/);
});

test("sync-documents help exposes bulk sync options", () => {
  const result = runCli(["sync-documents", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--delete-missing/);
  assert.match(result.stdout, /--dry-run/);
  assert.match(result.stdout, /--reindex/);
});

test("onboard-folder help exposes preview and provenance options", () => {
  const result = runCli(["onboard-folder", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--apply/);
  assert.match(result.stdout, /--write-manifest/);
  assert.match(result.stdout, /--source-provider/);
  assert.match(result.stdout, /business_context/);
});

test("docs bootstrap help exposes preview, apply, and overwrite controls", () => {
  const result = runCli(["docs", "bootstrap", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--preview/);
  assert.match(result.stdout, /--apply/);
  assert.match(result.stdout, /--force/);
  assert.match(result.stdout, /--output/);
});

test("business-health help exposes stale threshold", () => {
  const result = runCli(["business-health", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /stale-threshold-days/);
});

test("workflow run help exposes runtime hint toggle", () => {
  const result = runCli(["workflow", "run", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /runtime-hint/);
  assert.match(result.stdout, /write-plan-file/);
  assert.match(result.stdout, /start-workflow-from-plan/);
  assert.match(result.stdout, /adaptive-routing-dry-run/);
  assert.match(result.stdout, /route-local-workers/);
  assert.match(result.stdout, /routing-preferred-endpoint/);
  assert.match(result.stdout, /lite\|standard\|auto\|full\|orchestrate/);
});

test("plan help exposes managed workflow bridge options", () => {
  const result = runCli(["plan", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /write-plan-file/);
  assert.match(result.stdout, /start-workflow/);
  assert.match(result.stdout, /workflow-id/);
});

test("team-sync help exposes continuity commands and hosted context wording", () => {
  const result = runCli(["team-sync", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /hosted Team Sync continuity context/);
  assert.match(result.stdout, /start-work/);
  assert.match(result.stdout, /complete-work/);
  assert.match(result.stdout, /handoff/);
  assert.match(result.stdout, /what-changed/);
  assert.match(result.stdout, /resume/);
});

test("team-sync handoff help exposes evidence-first attention wording", () => {
  const result = runCli(["team-sync", "handoff", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /attention/);
  assert.match(result.stdout, /note\|watch\|review\|proof/);
});

test("collaboration help exposes safe parallel coding commands", () => {
  const result = runCli(["collaboration", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /presence, claims, locks, and guard checks/);
  assert.match(result.stdout, /\bstart\b/);
  assert.match(result.stdout, /\bwatch\b/);
  assert.match(result.stdout, /\bclaim\b/);
  assert.match(result.stdout, /\bguard\b/);
  assert.match(result.stdout, /\bhooks\b/);
  assert.match(result.stdout, /\brelease\b/);
  assert.match(result.stdout, /\bstatus\b/);
  assert.match(result.stdout, /ide-status/);
});

test("local Mini Snipara bridge help exposes memory local and eval commands", () => {
  const memory = runCli(["memory", "--help"]);
  assert.equal(memory.status, 0);
  assert.match(memory.stdout, /\blocal\b/);
  assert.match(memory.stdout, /snipara-memory/);

  const evalHelp = runCli(["eval", "--help"]);
  assert.equal(evalHelp.status, 0);
  assert.match(evalHelp.stdout, /\bexport\b/);
  assert.match(evalHelp.stdout, /\brun\b/);
  assert.match(evalHelp.stdout, /snipara-evals/);
});

test("stuck-guard help exposes status, check, and simulate commands", () => {
  const result = runCli(["stuck-guard", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\bstatus\b/);
  assert.match(result.stdout, /\bcheck\b/);
  assert.match(result.stdout, /\bsimulate\b/);
});

test("memory-guard help exposes check and remember commands", () => {
  const result = runCli(["memory-guard", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\bcheck\b/);
  assert.match(result.stdout, /\bremember\b/);
  const checkResult = runCli(["memory-guard", "check", "--help"]);
  assert.equal(checkResult.status, 0);
  assert.match(checkResult.stdout, /--intent/);
  assert.match(checkResult.stdout, /--destructive/);
  assert.match(checkResult.stdout, /--confirmed-by-user/);
});

test("memory-guard detects contradictory memory before destructive intent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-guard-"));
  const preloadPath = writeMemoryGuardPreload(dir);

  const result = runCli(
    [
      "memory-guard",
      "check",
      "--intent",
      "npm publish snipara-companion",
      "--destructive",
      "--strict",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 20, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.destructive, true);
  assert.equal(payload.requiresConfirmation, true);
  assert.equal(payload.confirmation.required, true);
  assert.equal(payload.confirmation.confirmed, false);
  assert.equal(payload.shouldBlock, true);
  assert.equal(payload.blockReason, "confirmation_required");
  assert.equal(payload.exitCode, 20);
  assert.equal(payload.contradictions.length, 1);
  assert.equal(payload.contradictions[0].memoryId, "mem_no_publish");
  assert.match(payload.confirmationPrompt, /explicitly confirm/);
});

test("memory-guard non-blocking success is one line unless verbose", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-guard-"));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "snipara-companion-test", version: "1.0.0" }),
    "utf8"
  );
  const preloadPath = writeMemoryGuardPreload(dir);

  const result = runCli(
    [
      "memory-guard",
      "check",
      "--trigger",
      "pre-commit",
      "--file",
      "package.json",
      "--no-recent-failures",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout.trim(), "Snipara Memory Guard: checked (pre-commit)");

  const verbose = runCli(
    [
      "memory-guard",
      "check",
      "--trigger",
      "pre-commit",
      "--file",
      "package.json",
      "--no-recent-failures",
      "--verbose",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(verbose.status, 0, verbose.stderr || verbose.stdout);
  assert.match(verbose.stdout, /Snipara Memory Guard/);
  assert.match(verbose.stdout, /Release Surfaces/);
  assert.match(verbose.stdout, /Memory Says/);
});

test("memory-guard explicit user confirmation overrides strict destructive contradiction", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-guard-"));
  const preloadPath = writeMemoryGuardPreload(dir);

  const result = runCli(
    [
      "memory-guard",
      "check",
      "--intent",
      "npm publish snipara-companion",
      "--destructive",
      "--strict",
      "--confirmed-by-user",
      "User confirmed override after reviewing contradiction mem_no_publish.",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "snipara",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["--require", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.destructive, true);
  assert.equal(payload.requiresConfirmation, true);
  assert.equal(payload.confirmation.required, true);
  assert.equal(payload.confirmation.confirmed, true);
  assert.equal(payload.confirmation.overridesDestructive, true);
  assert.equal(payload.confirmation.overridesContradictions, true);
  assert.match(payload.confirmation.note, /User confirmed override/);
  assert.equal(payload.shouldBlock, false);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.contradictions.length, 1);
});

test("memory-guard validation rejects destructive checks without auditable intent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-guard-"));

  const result = runCli(["memory-guard", "check", "--destructive", "--strict", "--json"], {
    cwd: dir,
    env: {
      HOME: fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-home-")),
    },
  });

  assert.equal(result.status, 22, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "snipara.memory_guard_validation.v1");
  assert.equal(payload.valid, false);
  assert.equal(payload.exitCode, 22);
  assert.equal(payload.errors[0].field, "destructive");
});

test("memory-guard strict mode passes when guidance is unavailable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-memory-guard-"));

  const result = runCli(
    [
      "memory-guard",
      "check",
      "--intent",
      "finalize release notes",
      "--strict",
      "--no-context",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        HOME: fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-home-")),
      },
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.shouldBlock, false);
  assert.equal(payload.blockReason, undefined);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.requiresConfirmation, false);
});

test("automations help exposes install, update, diff, and status commands", () => {
  const result = runCli(["automations", "--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\binstall\b/);
  assert.match(result.stdout, /\bupdate\b/);
  assert.match(result.stdout, /\bdiff\b/);
  assert.match(result.stdout, /\bstatus\b/);
});

test("workflow start saves runtime-marked phases and prints a short receipt", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-workflow-runtime-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-home-"));
  const planPath = path.join(dir, "plan.json");
  fs.writeFileSync(
    planPath,
    JSON.stringify({
      steps: [
        {
          id: "verify",
          title: "Verify generated artifacts",
          query: "Run sandboxed validation",
          needs_runtime: true,
        },
      ],
    }),
    "utf8"
  );

  const result = runCli(
    ["workflow", "start", "--goal", "Validate artifacts", "--plan-file", planPath, "--force"],
    {
      cwd: dir,
      env: {
        HOME: home,
        PATH: path.dirname(process.execPath),
      },
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Details: \.snipara\/workflow\/detail-start\.json/);
  assert.ok(Buffer.byteLength(result.stdout) < 2000);
  const state = JSON.parse(fs.readFileSync(path.join(dir, ".snipara/workflow/current.json")));
  assert.equal(state.phases[0].needsRuntime, true);
});

test("workflow phase-start saves context rather than echoing accumulated gates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-workflow-code-gate-"));
  fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "workflow", "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v1",
        workflowId: "auth-hardening",
        goal: "Harden auth",
        status: "active",
        currentPhaseId: "implement-auth",
        planSource: "inline",
        createdAt: "2026-05-13T00:00:00.000Z",
        updatedAt: "2026-05-13T00:00:00.000Z",
        phases: [
          {
            id: "implement-auth",
            title: "Implement auth",
            query: "Implement auth hardening",
            status: "pending",
            files: ["src/auth.ts", "tests/auth.test.ts"],
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );

  const result = runCli(["workflow", "phase-start", "implement-auth"], { cwd: dir });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(Buffer.byteLength(result.stdout) < 2000);
  const detailPath = result.stdout.match(/Details: (.+)/)[1].trim();
  const detail = JSON.parse(fs.readFileSync(path.join(dir, detailPath)));
  assert.deepEqual(detail.current_phase.files, ["src/auth.ts", "tests/auth.test.ts"]);
  assert.equal(detail.current_phase.query, "Implement auth hardening");
});

test("deep doctor json reports runtime readiness", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-doctor-ok-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "companion"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "companion", "config.json"),
    JSON.stringify(
      {
        apiKey: "test-api-key",
        projectId: "test-project",
      },
      null,
      2
    ),
    "utf8"
  );

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (_url, init) => {",
      "  const payload = init && init.body ? JSON.parse(init.body) : null;",
      "  const toolName = payload && payload.params ? payload.params.name : null;",
      "  const text =",
      "    toolName === 'snipara_help'",
      "      ? JSON.stringify({ tools: [], count: 0, mode: 'catalog' })",
      "      : '{}';",
      "  return ({",
      "  ok: true,",
      "  status: 200,",
      "  statusText: 'OK',",
      "  json: async () => ({",
      "    jsonrpc: '2.0',",
      "    id: 1,",
      "    result: { content: [{ type: 'text', text }] },",
      "  }),",
      "});",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["doctor", "--deep", "--json"], {
    cwd: dir,
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(typeof report.companion.configured, "boolean");
  assert.equal(typeof report.runtime.cliAvailable, "boolean");
  assert.equal(typeof report.runtime.mcpConfigured, "boolean");
  assert.equal(typeof report.orchestrator.cliAvailable, "boolean");
  assert.equal(typeof report.providerKeys.any, "boolean");
  assert.equal(typeof report.providerKeys.sources, "object");
  assert.ok(Array.isArray(report.providerKeys.envFilesLoaded));
  assert.equal(typeof report.docker.available, "boolean");
  assert.equal(report.companionVersion.checked, true);
  assert.equal(typeof report.companionVersion.currentVersion, "string");
  assert.equal(report.companionVersion.npmLatestChecked, false);
  assert.equal(report.auth.checked, true);
  assert.equal(report.auth.valid, true);
  assert.equal(report.auth.detail, "project access confirmed via snipara_settings");
  assert.equal(report.auth.tool, "snipara_settings");
  assert.equal(report.toolCatalog.checked, true);
  assert.equal(report.toolCatalog.available, true);
  assert.equal(report.toolCatalog.toolCount, 0);
  assert.match(report.toolCatalog.detail, /snipara_help\(list_all=true\) returned 0 tools/);
});

test("deep doctor json detects venv-installed orchestrator", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-doctor-venv-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const binDir = path.join(dir, "packages", "agentic-orchestrator", ".venv", "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const orchestratorPath = path.join(binDir, "snipara-orchestrator");
  fs.writeFileSync(
    orchestratorPath,
    ["#!/bin/sh", "echo 'snipara-orchestrator 1.2.3'", ""].join("\n"),
    "utf8"
  );
  fs.chmodSync(orchestratorPath, 0o755);

  const result = runCli(["doctor", "--deep", "--json"], {
    cwd: dir,
    env: {
      PATH: path.dirname(process.execPath),
    },
  });

  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.orchestrator.cliAvailable, true);
  assert.equal(fs.realpathSync(report.orchestrator.command), fs.realpathSync(orchestratorPath));
  assert.equal(report.orchestrator.version, "snipara-orchestrator 1.2.3");
});

test("deep doctor json detects workspace companion version newer than running CLI", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-doctor-version-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, "packages", "cli"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "packages", "cli", "package.json"),
    JSON.stringify({ name: "snipara-companion", version: "99.0.0" }, null, 2),
    "utf8"
  );

  const result = runCli(["doctor", "--deep", "--json"], { cwd: dir });
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.companionVersion.workspacePackageVersion, "99.0.0");
  assert.equal(report.companionVersion.workspaceMismatch, true);
  assert.ok(
    report.companionVersion.warnings.some((warning) =>
      warning.includes("workspace packages/cli is 99.0.0")
    )
  );
});

test("deep doctor json detects provider keys from workspace dotenv files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-doctor-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, ".env"), "OPENAI_API_KEY=sk-test-dotenv\n", "utf8");

  const result = runCli(["doctor", "--deep", "--json"], { cwd: dir });
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.providerKeys.openai, true);
  assert.equal(report.providerKeys.any, true);
  assert.equal(report.providerKeys.sources.openai, "env-file");
  assert.ok(report.providerKeys.envFilesLoaded.some((file) => file.endsWith(".env")));
  assert.doesNotMatch(result.stdout, /sk-test-dotenv/);
});

test("deep doctor json detects Snipara Sandbox MCP in Codex TOML config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-codex-runtime-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".codex", "config.toml"),
    [
      '[mcp_servers."snipara-sandbox"]',
      'command = "snipara-sandbox"',
      'args = ["mcp-serve"]',
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["doctor", "--deep", "--json"], {
    cwd: dir,
    env: {
      HOME: home,
    },
  });
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.runtime.mcpConfigured, true);
  assert.ok(
    report.runtime.mcpConfigPaths.some((configPath) =>
      configPath.endsWith(path.join(".codex", "config.toml"))
    )
  );
});

test("deep doctor json keeps legacy rlm-runtime MCP detection", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-legacy-runtime-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-home-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".codex", "config.toml"),
    ['[mcp_servers."rlm-runtime"]', 'command = "rlm"', 'args = ["mcp-serve"]', ""].join("\n"),
    "utf8"
  );

  const result = runCli(["doctor", "--deep", "--json"], {
    cwd: dir,
    env: {
      HOME: home,
    },
  });
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.runtime.mcpConfigured, true);
});

test("deep doctor json flags unauthorized snipara auth explicitly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-doctor-401-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "companion"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "companion", "config.json"),
    JSON.stringify(
      {
        apiKey: "stale-api-key",
        projectId: "test-project",
      },
      null,
      2
    ),
    "utf8"
  );

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async () => ({",
      "  ok: false,",
      "  status: 401,",
      "  statusText: 'Unauthorized',",
      "  json: async () => ({})",
      "});",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = runCli(["doctor", "--deep", "--json"], {
    cwd: dir,
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.auth.checked, true);
  assert.equal(report.auth.valid, false);
  assert.equal(report.auth.statusCode, 401);
  assert.match(report.auth.detail, /invalid credentials or stale project mapping/);
});

test("query surfaces a friendly timeout when fetch aborts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-abort-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async () => {",
      "  const error = new Error('This operation was aborted');",
      "  error.name = 'AbortError';",
      "  throw error;",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = spawnSync(
    process.execPath,
    ["-r", preloadPath, cliPath, "query", "--query", "timeout"],
    {
      encoding: "utf8",
      cwd: dir,
      env: {
        ...process.env,
        SNIPARA_API_KEY: "test-api-key",
        SNIPARA_PROJECT_ID: "test-project",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
    }
  );

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Request timed out while contacting Snipara/);
  assert.doesNotMatch(result.stderr, /triggerUncaughtException/);
  assert.doesNotMatch(result.stderr, /AbortError/);
});

test("query surfaces a friendly auth hint on HTTP 401", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-companion-401-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");

  const preloadPath = path.join(dir, "preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async () => ({",
      "  ok: false,",
      "  status: 401,",
      "  statusText: 'Unauthorized',",
      "  json: async () => ({})",
      "});",
      "",
    ].join("\n"),
    "utf8"
  );

  const result = spawnSync(
    process.execPath,
    ["-r", preloadPath, cliPath, "query", "--query", "ping"],
    {
      encoding: "utf8",
      cwd: dir,
      env: {
        ...process.env,
        SNIPARA_API_KEY: "test-api-key",
        SNIPARA_PROJECT_ID: "test-project",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
    }
  );

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Snipara rejected the API key/);
  assert.match(result.stderr, /npx -y snipara-companion@latest init --force/);
});

test("memory list emits bounded previews and navigable filtered inventory pages", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-memory-list-"));
  const preload = writeMemoryPreload(dir);
  const options = {
    cwd: dir,
    nodeArgs: ["-r", preload],
    env: {
      HOME: dir,
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "project_1",
      SNIPARA_API_URL: "https://api.example.test",
    },
  };
  try {
    const first = runCli(
      ["memory", "list", "--scope", "project", "--category", "decisions", "--json"],
      options
    );
    assert.equal(first.status, 0, first.stderr || first.stdout);
    const page = JSON.parse(first.stdout);
    assert.equal(page.memories[0].preview.length, 240);
    assert.equal(page.memories[0].scope, "project");
    assert.equal(page.memories[0].category, "decisions");
    assert.equal(page.next_offset, 20);
    const last = runCli(["memory", "list", "--offset", "40", "--json"], options);
    assert.equal(last.status, 0, last.stderr || last.stdout);
    assert.equal(JSON.parse(last.stdout).memories[0].memory_id, "mem_40");
    assert.equal(JSON.parse(last.stdout).next_offset, null);
    const invalid = runCli(["memory", "list", "--limit", "51", "--json"], options);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /limit 1..50/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the Controller integrations left Companion with the frozen Orchestrator", () => {
  // Phase 3 of docs/planning/orchestrator-fold-20261115/PLAN.md.
  const help = runCli(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.doesNotMatch(help.stdout, /controller-cockpit/);
  for (const args of [
    ["controller-cockpit", "--dir", ".", "--controller-id", "c1"],
    ["workflow", "run", "--mode", "lite", "--query", "x", "--emit-orchestrator-handoff"],
    ["workflow", "run", "--mode", "lite", "--query", "x", "--auto-route-orchestrator"],
    ["team-sync", "start-work", "--summary", "x", "--emit-orchestrator-handoff"],
    ["task", "decide", "--refresh-dossier"],
    ["task", "decide", "--orchestrator-bin", "/bin/true"],
  ]) {
    const result = runCli(args);
    assert.notEqual(result.status, 0, args.join(" "));
    assert.match(result.stderr, /unknown (command|option)/, args.join(" "));
  }
});
