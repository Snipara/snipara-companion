const assert = require("node:assert/strict");
const test = require("node:test");

const {
  applyManagedWorkflowPolicyAutoResponses,
  buildJournalCheckpointEntry,
  appendActivityEvent,
  buildAdaptiveWorkRoutingRecommendation,
  buildAgenticTimeline,
  buildAgenticWorkStatus,
  buildChangeBudget,
  buildSessionSnapshot,
  buildGeneratedWorkflowPlanDocument,
  buildFinalCommitReport,
  buildSessionBootstrapQuality,
  buildTeamSyncStartWorkRecord,
  buildWorkflowImpactGate,
  buildWorkflowPlanScaffold,
  buildWorkflowPhaseCommitSummary,
  buildSessionBootstrapBrief,
  createEmptyTeamSyncState,
  createClient,
  detectReleaseSurfacesFromFiles,
  deriveManagedWorkflowJudgmentResolution,
  formatFinalCommitReport,
  getPlanStepDisplayTitle,
  MEMORY_GUARD_CONTEXT_TIMEOUT_MS,
  MEMORY_GUARD_RECALL_TIMEOUT_MS,
  normalizeGuardTag,
  normalizeWorkflowPlanInput,
  packContext,
  phasePlanAdvice,
  PRODUCER_LOOP_ARTIFACT_VERSION,
  PRODUCER_LOOP_REPORT_VERSION,
  PRODUCER_LOOP_RELATIVE_DIR,
  parseGitNumstat,
  READABILITY_BUDGET,
  FINAL_COMMIT_REPORT_RELATIVE_PATH,
  FINAL_COMMIT_REPORT_VERSION,
  resolveAutoWorkflowMode,
  resolveAutomaticSetup,
  resolveFullWorkflowTokenBudget,
  validatePlanResult,
  runMemoryGuardCheck,
  readActivityTimeline,
  saveTeamSyncState,
  WORKFLOW_PLANS_RELATIVE_DIR,
  WORKFLOW_STATE_RELATIVE_PATH,
  writeSessionSnapshot,
} = require("../dist/index.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const cliPath = path.join(__dirname, "..", "dist", "index.js");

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
    ...(options.env ?? {}),
  };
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
  if (
    !options.env ||
    !Object.prototype.hasOwnProperty.call(options.env, "SNIPARA_AUTOMATION_CLIENT")
  ) {
    delete env.SNIPARA_AUTOMATION_CLIENT;
  }

  const isLocalWorkerCommand = args.includes("workers") && args.includes("local");
  if (isLocalWorkerCommand && !Object.prototype.hasOwnProperty.call(env, "SNIPARA_WORKSPACE_DIR")) {
    const workspaceDir = options.cwd
      ? path.resolve(options.cwd)
      : fs.mkdtempSync(path.join(os.tmpdir(), "snipara-cli-test-"));
    env.SNIPARA_WORKSPACE_DIR = workspaceDir;
  }

  return spawnSync(process.execPath, [...(options.nodeArgs ?? []), cliPath, ...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env,
  });
}

function runGit(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function stableTestJson(value) {
  if (Array.isArray(value)) {
    return value.map(stableTestJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stableTestJson(child)])
    );
  }
  return value;
}

function stableTestJsonStringify(value) {
  return JSON.stringify(stableTestJson(value), null, 2);
}

function writeWorkflowPreload(dir) {
  const preloadPath = path.join(dir, "workflow-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      "let endOfTaskCommitAttempts = 0;",
      "globalThis.fetch = async (url, init = {}) => {",
      "  const parsedUrl = new URL(String(url));",
      "  const pathname = parsedUrl.pathname;",
      "  if (process.env.SNIPARA_TEST_REQUEST_LOG) fs.appendFileSync(process.env.SNIPARA_TEST_REQUEST_LOG, `${pathname}\\n`, 'utf8');",
      "  if (pathname === '/v1/models' && process.env.SNIPARA_TEST_LOCAL_MODELS_RESPONSE) {",
      "    if (process.env.SNIPARA_TEST_LOCAL_MODELS_LOG) fs.appendFileSync(process.env.SNIPARA_TEST_LOCAL_MODELS_LOG, `${String(url)}\\n`, 'utf8');",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => JSON.parse(process.env.SNIPARA_TEST_LOCAL_MODELS_RESPONSE) };",
      "  }",
      "  if (pathname.includes('/mcp/')) {",
      "    const body = JSON.parse(init.body || '{}');",
      "    const toolName = body.params?.name;",
      "    const toolLogPath = process.env.SNIPARA_TEST_TOOL_LOG;",
      "    if (toolLogPath && toolName) {",
      "      fs.appendFileSync(toolLogPath, `${toolName}\\n`, 'utf8');",
      "    }",
      "    if (toolName === 'snipara_resume_context' && process.env.SNIPARA_TEST_WORKFLOW_JUDGMENT) {",
      "      const judgment = JSON.parse(process.env.SNIPARA_TEST_WORKFLOW_JUDGMENT);",
      "      const result = { projectIntelligence: { servedJudgmentId: judgment.servedJudgmentId, judgment: { advisorRecommendations: judgment.advisorRecommendations } }, resumeContext: { recommendedActions: ['Respond to Advisor recommendations explicitly'], caveats: [] } };",
      "      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } }) };",
      "    }",
      "    if (toolName === 'snipara_code_impact' && process.env.SNIPARA_TEST_COMPLETE_CODE_IMPACT === '1') {",
      "      const result = { risk: { level: 'low', score: 0, status: 'assessed' }, coverage: { status: 'complete' }, index_freshness: { commit_match: true } };",
      "      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } }) };",
      "    }",
      "    if (toolName === 'snipara_journal_append') {",
      "      const logPath = process.env.SNIPARA_TEST_JOURNAL_LOG;",
      "      if (logPath) {",
      "        fs.appendFileSync(logPath, `${JSON.stringify(body.params?.arguments || {})}\\n`, 'utf8');",
      "      }",
      "      return {",
      "        ok: true,",
      "        status: 200,",
      "        statusText: 'OK',",
      "        json: async () => ({",
      "          jsonrpc: '2.0',",
      "          id: 1,",
      "          result: { content: [{ type: 'text', text: JSON.stringify({ success: true, message: 'journal appended' }) }] },",
      "        }),",
      "      };",
      "    }",
      "    if (toolName === 'snipara_end_of_task_commit') {",
      "      const commitArgs = body.params?.arguments || {};",
      "      endOfTaskCommitAttempts += 1;",
      "      const commitLogPath = process.env.SNIPARA_TEST_COMMIT_LOG;",
      "      if (commitLogPath) {",
      "        fs.appendFileSync(commitLogPath, `${JSON.stringify(commitArgs)}\\n`, 'utf8');",
      "      }",
      "      const finalTimeoutMode = process.env.SNIPARA_TEST_FINAL_COMMIT_TIMEOUT;",
      "      const phaseTimeoutMode = process.env.SNIPARA_TEST_PHASE_COMMIT_TIMEOUT;",
      "      const shouldTimeout = (commitArgs.category === 'final-commit' && (finalTimeoutMode === 'always' || (finalTimeoutMode === 'first' && endOfTaskCommitAttempts === 1))) || (commitArgs.category === 'phase-commit' && phaseTimeoutMode === 'always');",
      "      if (shouldTimeout) {",
      "        const error = new Error('This operation was aborted');",
      "        error.name = 'AbortError';",
      "        throw error;",
      "      }",
      "      const commitResult = { success: true, stored: true, candidates: [], stored_candidates: [], skipped_candidates: [] };",
      "      if (commitArgs.why) {",
      "        const whyCandidate = { text: `Decision: ${commitArgs.why.decision}. Why: ${commitArgs.why.rationale}`, memory_type: 'decision', category: 'why-capture', stored: true, memory_id: 'mem_pending_why', reason: 'novel', source_kind: commitArgs.category === 'final-commit' ? 'final_commit' : 'phase_commit', confidence: 0.86, confidence_formula_version: 'why-capture-confidence-v1', why_fields: { decision: commitArgs.why.decision, rationale: commitArgs.why.rationale, alternatives: commitArgs.why.alternatives || [], constraints: commitArgs.why.constraints || [], observed_outcome: commitArgs.why.observed_outcome || null } };",
      "        commitResult.candidates = [whyCandidate];",
      "        commitResult.stored_candidates = [whyCandidate];",
      "        commitResult.stored_count = 1;",
      "        commitResult.decision_capture = { created_count: 1, duplicate_count: 0, failed_count: 0, created: [{ id: 'decision_pending_1', decision_id: 'DEC-TEST', status: 'DRAFT' }], duplicates: [], failed: [] };",
      "      }",
      "      if (commitArgs.category === 'final-commit') {",
      "        commitResult.team_sync_handoff = { status: 'created', memory_id: 'mem_handoff' };",
      "      } else if (!commitArgs.why) {",
      "        commitResult.stored_candidates = [{ text: 'Keep phase decisions attributable to their workflow receipts', memory_type: 'decision', category: commitArgs.category, stored: true, memory_id: 'mem_phase_decision', reason: 'stored' }];",
      "        commitResult.skipped_candidates = [{ text: 'Ran a transient local inspection', memory_type: 'context', reason: 'operational_receipt' }];",
      "      }",
      "      return {",
      "        ok: true,",
      "        status: 200,",
      "        statusText: 'OK',",
      "        json: async () => ({",
      "          jsonrpc: '2.0',",
      "          id: 1,",
      "          result: { content: [{ type: 'text', text: JSON.stringify(commitResult) }] },",
      "        }),",
      "      };",
      "    }",
      "    if (toolName === 'snipara_recall') {",
      "      const guardMemories = process.env.SNIPARA_TEST_WORKFLOW_JUDGMENT ? [{ id: 'memory-release-proof', content: 'Run focused tests and package smoke checks before publishing workflow changes.', type: 'LEARNING', category: 'release', relevance: 0.9 }] : [];",
      "      return {",
      "        ok: true,",
      "        status: 200,",
      "        statusText: 'OK',",
      "        json: async () => ({",
      "          jsonrpc: '2.0',",
      "          id: 1,",
      "          result: { content: [{ type: 'text', text: JSON.stringify({ memories: guardMemories, warnings: [], total_searched: guardMemories.length, query: '' }) }] },",
      "        }),",
      "      };",
      "    }",
      "    if (toolName === 'snipara_context_query') {",
      "      return {",
      "        ok: true,",
      "        status: 200,",
      "        statusText: 'OK',",
      "        json: async () => ({",
      "          jsonrpc: '2.0',",
      "          id: 1,",
      "          result: { content: [{ type: 'text', text: JSON.stringify({ sections: [], total_tokens: 0, max_tokens: 1600, query: '' }) }] },",
      "        }),",
      "      };",
      "    }",
      "    if (toolName === 'snipara_session_memories') {",
      "      const sessionMemories = process.env.SNIPARA_TEST_SESSION_MEMORIES ? JSON.parse(process.env.SNIPARA_TEST_SESSION_MEMORIES) : { critical: { memories: [], count: 0, tokens: 0 }, daily: { memories: [], count: 0, tokens: 0 }, total_tokens: 0 };",
      "      return {",
      "        ok: true,",
      "        status: 200,",
      "        statusText: 'OK',",
      "        json: async () => ({",
      "          jsonrpc: '2.0',",
      "          id: 1,",
      "          result: { content: [{ type: 'text', text: JSON.stringify(sessionMemories) }] },",
      "        }),",
      "      };",
      "    }",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{}' }] } }),",
      "    };",
      "  }",
      "  const body = init.body ? JSON.parse(init.body) : {};",
      "  const collaborationLogPath = process.env.SNIPARA_TEST_COLLAB_LOG;",
      "  if (collaborationLogPath && pathname.includes('/collaboration/')) {",
      "    fs.appendFileSync(collaborationLogPath, `${JSON.stringify({ pathname, method: init.method, body })}\\n`, 'utf8');",
      "  }",
      "  const teamSyncLogPath = process.env.SNIPARA_TEST_TEAM_SYNC_LOG;",
      "  if (teamSyncLogPath && pathname.includes('/team-sync/')) {",
      "    fs.appendFileSync(teamSyncLogPath, `${JSON.stringify({ pathname, method: init.method, body })}\\n`, 'utf8');",
      "  }",
      "  if (pathname.endsWith('/project-intelligence/brief') && init.method === 'POST' && process.env.SNIPARA_TEST_WORKFLOW_JUDGMENT) {",
      "    const judgment = JSON.parse(process.env.SNIPARA_TEST_WORKFLOW_JUDGMENT);",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, data: { project: { id: 'project_1', name: 'App', slug: 'app' }, servedJudgmentId: judgment.servedJudgmentId, persistedShadowSignalCount: 0, brief: { version: 'project-intelligence-brief-v2', task: body.task || null, judgment: { advisorRecommendations: judgment.advisorRecommendations } } } }) };",
      "  }",
      "  if (pathname.endsWith('/project-intelligence/advisor-influence') && init.method === 'POST') {",
      "    const receiptLogPath = process.env.SNIPARA_TEST_ADVISOR_RECEIPT_LOG;",
      "    if (receiptLogPath) {",
      "      fs.appendFileSync(receiptLogPath, `${JSON.stringify(body)}\\n`, 'utf8');",
      "    }",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, data: { project: { id: 'project_1', name: 'App', slug: 'app' }, receipt: { id: `receipt:${body.servedJudgmentId}:${body.recommendation.id}`, advisorRecommendationId: body.recommendation.id, agentDecision: body.agentDecision, outcomeLinkStatus: 'pending' }, advisorInfluence: { version: 'advisor-influence-outcome-loop-v0', receiptCount: 1 } } }) };",
      "  }",
      "  if (pathname.endsWith('/agents/memory/why-capture') && init.method === 'POST') {",
      "    const whyCaptureLogPath = process.env.SNIPARA_TEST_WHY_CAPTURE_LOG;",
      "    if (whyCaptureLogPath) {",
      "      fs.appendFileSync(whyCaptureLogPath, `${JSON.stringify(body)}\\n`, 'utf8');",
      "    }",
      "    const candidate = { content: 'Decision: Preserve review-first final commit reporting. Why: Pending rationale must never be shown as approved memory.', type: 'DECISION', category: 'why-capture', whyFields: { decision: 'Preserve review-first final commit reporting', why: 'Pending rationale must never be shown as approved memory' } };",
      "    const memory = { id: 'mem_pending_why', content: candidate.content, type: 'DECISION', category: 'why-capture', reviewStatus: 'PENDING' };",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, data: { previewOnly: body.previewOnly === true, confirmed: body.confirmed === true, candidateCount: 1, candidates: [candidate], ...(body.confirmed ? { capturedCount: 1, memories: [memory], decisionCapture: { createdCount: 1, duplicateCount: 0, failedCount: 0, created: [{ id: 'decision_pending_1' }], duplicates: [], failed: [] } } : {}) } }) };",
      "  }",
      "  const project = { id: 'project_1', name: 'App', slug: 'app' };",
      "  if (pathname.endsWith('/collaboration/sessions') && init.method === 'POST') {",
      "    if ((body.workSessionId?.startsWith('workflow:') || process.env.SNIPARA_TEST_SESSION_REFUSED)) return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({error: 'Unknown session'}) };",
      "    const resources = [...(body.resources || []), ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file }))];",
      "    return { ok: true, status: 201, statusText: 'Created', json: async () => ({ success: true, data: { project, session: { id: body.workSessionId || 'hosted_' + body.sessionId + '_' + body.actorId, actorId: body.actorId || 'agent_1', actorType: body.actorType || 'AGENT', actorLabel: body.actorLabel || 'Codex', sessionId: body.sessionId || 'session_1', client: body.client || 'snipara-companion', repository: body.repository || 'acme/app', branch: body.branch || 'dev', task: body.task || null, status: 'ACTIVE', dirtyFiles: body.files || [], startedAt: '2026-06-09T12:00:00.000Z', lastHeartbeatAt: '2026-06-09T12:00:00.000Z' }, resources } }) };",
      "  }",
      "  if (pathname.endsWith('/collaboration/leases') && init.method === 'POST') {",
      "    const resources = [...(body.resources || []), ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file }))];",
      "    return { ok: true, status: 201, statusText: 'Created', json: async () => ({ success: true, data: { project, resources, leases: resources.map((resource, index) => ({ id: `lease_${index + 1}`, workSessionId: body.workSessionId || 'workflow:test', resourceKind: resource.kind, resourceId: resource.id, resourceLabel: resource.label || null, mode: body.mode || 'ADVISORY', status: 'ACTIVE', claimedByActorId: body.actorId || 'agent_1', claimedByActorType: body.actorType || 'AGENT', claimedByLabel: body.actorLabel || 'Codex', reason: body.reason || null, claimedAt: '2026-06-09T12:01:00.000Z', heartbeatAt: '2026-06-09T12:01:00.000Z', expiresAt: body.ttlSeconds ? '2099-06-09T16:01:00.000Z' : null })) } }) };",
      "  }",
      "  if (pathname.includes('/collaboration/leases/') && init.method === 'PATCH') {",
      "    const leaseId = pathname.split('/').pop();",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, data: { project, lease: { id: leaseId, resourceKind: 'FILE', resourceId: 'packages/cli/src/index.ts', mode: 'ADVISORY', status: 'RELEASED', claimedByActorId: 'agent_1', claimedByActorType: 'AGENT' } } }) };",
      "  }",
      "  if (pathname.endsWith('/team-sync/changes') && process.env.SNIPARA_TEST_RESUME_ACTIONS) {",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, data: { project, whatChanged: { recommendedActions: JSON.parse(process.env.SNIPARA_TEST_RESUME_ACTIONS), nextActions: JSON.parse(process.env.SNIPARA_TEST_RESUME_ACTIONS).map(label => ({ label })), continuity: { nextActions: JSON.parse(process.env.SNIPARA_TEST_RESUME_ACTIONS).map(label => ({ label })) }, changes: [] } } }) };",
      "  }",
      "  if (pathname.endsWith('/team-sync/work-briefs') && init.method === 'POST') {",
      "    return { ok: true, status: 201, statusText: 'Created', json: async () => ({ success: true, data: { project, brief: { id: 'brief_1', task: body.task || 'workflow', generatedAt: '2026-06-09T12:00:00.000Z', evidenceLevel: 'hosted', activeCollisions: [], staleAssumptions: [], failedJobs: [], recommendedActions: ['Continue workflow'] }, whatChanged: { generatedAt: '2026-06-09T12:00:00.000Z', changes: [], decisions: [], nextActions: [], recommendedActions: ['Continue workflow'], summary: { changeCount: 0, decisionChanges: 0, staleAssumptions: 0, failedJobs: 0, overlapClusters: 0 } } } }) };",
      "  }",
      "  if (pathname.endsWith('/automation')) {",
      "    const settings = process.env.SNIPARA_TEST_AUTOMATION_SETTINGS ? JSON.parse(process.env.SNIPARA_TEST_AUTOMATION_SETTINGS) : {};",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({ success: true, data: { settings } }),",
      "    };",
      "  }",
      "  if (pathname.endsWith('/automation/events')) {",
      "    return {",
      "      ok: true,",
      "      status: 200,",
      "      statusText: 'OK',",
      "      json: async () => ({ success: true, data: { count: 0, events: [], sessionIds: [] } }),",
      "    };",
      "  }",
      "  return {",
      "    ok: true,",
      "    status: 200,",
      "    statusText: 'OK',",
      "    json: async () => ({ success: true, data: {} }),",
      "  };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

function writeAgentContextFixture(dir, agentId = "code") {
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  for (const [file, title] of [
    ["shared.md", "Shared"],
    ["code.md", "Code"],
    ["security.md", "Security"],
  ]) {
    fs.writeFileSync(path.join(dir, "docs", file), `# ${title}\n`, "utf8");
  }
  const agent = (id, role) => ({
    agentId: id,
    displayName: id,
    roles: [role],
    budget: {
      totalTokens: 5000,
      organizationTokens: 500,
      projectTokens: 1000,
      roleTokens: 2000,
      memoryTokens: 1000,
    },
    memory: {
      localCategory: `agent:${id}`,
      defaultWriteScope: "agent",
      promotionRequiresReview: true,
      promotionTargets: [{ scope: "project", category: `role:${role}` }],
    },
  });
  const manifest = {
    schemaVersion: "snipara.agent_context_manifest.v0",
    organization: {
      sourceIds: ["shared"],
      memory: [{ scope: "team", category: "organization:fixture" }],
    },
    project: {
      id: "fixture",
      sourceIds: [],
      memory: [{ scope: "project", category: "project:fixture" }],
    },
    sources: [
      { id: "shared", path: "docs/shared.md", authority: "canonical", tier: "HOT" },
      { id: "code", path: "docs/code.md", authority: "canonical", tier: "HOT" },
      { id: "security", path: "docs/security.md", authority: "canonical", tier: "HOT" },
    ],
    roles: {
      code: {
        description: "Implement.",
        capabilities: ["implementation"],
        boundaries: ["No deploy."],
        queryHints: ["code graph"],
        sourceIds: ["code"],
        memory: [{ scope: "project", category: "role:code" }],
      },
      security: {
        description: "Review security.",
        capabilities: ["security review"],
        boundaries: ["No secret output."],
        queryHints: ["threat model"],
        sourceIds: ["security"],
        memory: [{ scope: "project", category: "role:security" }],
      },
    },
    agents: {
      code: agent("code-agent", "code"),
      security: agent("security-agent", "security"),
    },
  };
  fs.writeFileSync(
    path.join(dir, "snipara.agent-context.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
}

function writeWorkflowState(dir, { completed = false } = {}) {
  const workflowDir = path.join(dir, ".snipara", "workflow");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.writeFileSync(
    path.join(workflowDir, "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v2",
        workflowId: "agentic-work",
        goal: "Ship companion continuity commands",
        status: completed ? "completed" : "active",
        currentPhaseId: completed ? undefined : "verify",
        planSource: "inline",
        createdAt: "2026-05-31T10:00:00.000Z",
        updatedAt: "2026-05-31T10:30:00.000Z",
        phases: [
          {
            id: "build",
            title: "Build commands",
            query: "Build commands",
            status: "completed",
            startedAt: "2026-05-31T10:05:00.000Z",
            completedAt: "2026-05-31T10:20:00.000Z",
            summary: "Top-level status and timeline commands added",
            outcome: "completed",
            files: ["packages/cli/src/index.ts"],
          },
          {
            id: "verify",
            title: "Verify commands",
            query: "Verify commands",
            status: completed ? "completed" : "in_progress",
            startedAt: "2026-05-31T10:25:00.000Z",
            files: ["packages/cli/test/workflows.test.js"],
          },
        ],
        phaseCommitReceipts: [
          {
            phaseId: "build",
            capturedAt: "2026-05-31T10:20:00.000Z",
            category: "workflow-phase",
            outcome: "completed",
            hostedStatus: "processed",
            stored: [
              {
                memoryId: "mem_kept_decision",
                text: "Keep final commit handoff-only",
                type: "decision",
                category: "workflow-phase",
                source: "phase_commit",
                phaseId: "build",
              },
            ],
            skipped: [
              {
                text: "Ran one transient command",
                type: "context",
                reason: "operational_receipt",
                source: "phase_commit",
                phaseId: "build",
              },
            ],
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
}

function writeTeamSyncState(dir) {
  const teamSyncDir = path.join(dir, ".snipara", "team-sync");
  fs.mkdirSync(teamSyncDir, { recursive: true });
  fs.writeFileSync(
    path.join(teamSyncDir, "session.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.team-sync.v1",
        updatedAt: "2026-05-31T10:35:00.000Z",
        work: [
          {
            id: "work_1",
            type: "work",
            summary: "Start CLI command work",
            files: ["packages/cli/src/index.ts"],
            status: "active",
            createdAt: "2026-05-31T09:55:00.000Z",
            updatedAt: "2026-05-31T09:55:00.000Z",
          },
        ],
        handoffs: [
          {
            id: "handoff_1",
            type: "handoff",
            summary: "Status command ready",
            files: ["packages/cli/src/commands/workflows.ts"],
            next: "Run package tests",
            attention: "proof",
            createdAt: "2026-05-31T10:40:00.000Z",
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
}

function writePendingDecisionRequest(dir, requestId = "decision-operational-loop") {
  const pendingDir = path.join(dir, ".snipara", "decisions", "pending");
  fs.mkdirSync(pendingDir, { recursive: true });
  const request = {
    schemaVersion: "snipara.decision_request.v0",
    requestId,
    fingerprint: `${requestId}-fingerprint`,
    createdAt: "2026-05-31T10:45:00.000Z",
    producer: {
      kind: "project_policy_review",
      command: "run --emit-policy-decisions",
      sourceRef: "policy:operational-loop",
    },
    decision: "review_policy_findings",
    question: "Review policy findings before closing the workflow phase?",
    blocking: false,
    expiresAt: null,
    evidence: {
      summary: "Policy review should be resolved before closure.",
      refs: ["policy:operational-loop"],
      items: [
        {
          ref: "policy:operational-loop",
          title: "Policy review",
          summary: "Review policy findings before phase closure.",
          kind: "project_policy_review",
        },
      ],
      reasonCodes: ["project_policy_review"],
      applyPath: "manual_project_policy_review",
      applyCommand: "Resolve with snipara-companion workflow decide.",
    },
    options: ["accept", "reject", "keep_pending"],
    recommendation: "keep_pending",
    rationale: "Policy administration stays review-only.",
  };
  fs.writeFileSync(
    path.join(pendingDir, `${request.requestId}.json`),
    `${stableTestJsonStringify(request)}\n`,
    "utf8"
  );
  return request;
}

test("client exposes generic workflow helpers", () => {
  const client = createClient();

  assert.equal(typeof client.callTool, "function");
  assert.equal(typeof client.sharedContext, "function");
  assert.equal(typeof client.codeCallers, "function");
  assert.equal(typeof client.codeImports, "function");
  assert.equal(typeof client.codeNeighbors, "function");
  assert.equal(typeof client.codeShortestPath, "function");
  assert.equal(typeof client.codeSymbolCard, "function");
  assert.equal(typeof client.codeImpact, "function");
  assert.equal(typeof client.plan, "function");
  assert.equal(typeof client.uploadDocument, "function");
  assert.equal(typeof client.listBusinessCollections, "function");
  assert.equal(typeof client.ensureBusinessCollection, "function");
  assert.equal(typeof client.uploadBusinessDocument, "function");
  assert.equal(typeof client.listClientProjects, "function");
  assert.equal(typeof client.createClientProject, "function");
  assert.equal(typeof client.syncDocuments, "function");
  assert.equal(typeof client.reindex, "function");
  assert.equal(typeof client.indexHealth, "function");
  assert.equal(typeof client.getChunk, "function");
  assert.equal(typeof client.multiQuery, "function");
  assert.equal(typeof client.orchestrate, "function");
  assert.equal(typeof client.loadDocument, "function");
  assert.equal(typeof client.getAutomationEvents, "function");
  assert.equal(typeof client.evaluateStuckGuard, "function");
  assert.equal(typeof client.getStuckGuardStatus, "function");
  assert.equal(typeof client.getSessionMemories, "function");
  assert.equal(typeof client.endOfTaskCommit, "function");
  assert.equal(typeof client.journalAppend, "function");
});

test("final-commit help exposes structured closeout inputs", () => {
  for (const args of [
    ["final-commit", "--help"],
    ["workflow", "final-commit", "--help"],
  ]) {
    const result = runCli(args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /--decision/);
    assert.match(result.stdout, /--why/);
    assert.match(result.stdout, /--alternative/);
    assert.match(result.stdout, /--constraint/);
    assert.match(result.stdout, /--observed-outcome/);
    assert.match(result.stdout, /--evidence/);
    assert.match(result.stdout, /--risk/);
    assert.match(result.stdout, /--next-step/);
  }
});

test("workflow phase-commit help exposes structured Why Capture inputs", () => {
  const result = runCli(["workflow", "phase-commit", "--help"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /--decision/);
  assert.match(result.stdout, /--why/);
  assert.match(result.stdout, /--alternative/);
  assert.match(result.stdout, /--constraint/);
  assert.match(result.stdout, /--observed-outcome/);
  assert.match(result.stdout, /--strict/);
});

test("workflow task commands expose bounded execution controls", () => {
  const taskStart = runCli(["workflow", "task-start", "--help"]);
  assert.equal(taskStart.status, 0, taskStart.stderr || taskStart.stdout);
  assert.match(taskStart.stdout, /fresh, bounded context envelope/);
  assert.match(taskStart.stdout, /--agent-context-manifest/);
  assert.match(taskStart.stdout, /--skip-agent-context/);

  const taskNext = runCli(["workflow", "task-next", "--help"]);
  assert.equal(taskNext.status, 0, taskNext.stderr || taskNext.stdout);
  assert.match(taskNext.stdout, /next eligible task/);
  assert.match(taskNext.stdout, /--agent/);

  const taskCommit = runCli(["workflow", "task-commit", "--help"]);
  assert.equal(taskCommit.status, 0, taskCommit.stderr || taskCommit.stdout);
  assert.match(taskCommit.stdout, /--evidence/);
  assert.match(taskCommit.stdout, /--strict/);
  assert.match(taskCommit.stdout, /partial\|blocked/);

  const taskRetry = runCli(["workflow", "task-retry", "--help"]);
  assert.equal(taskRetry.status, 0, taskRetry.stderr || taskRetry.stdout);
  assert.match(taskRetry.stdout, /--recovery-task/);
});

test("strict phase commit blocks incomplete tasks before any hosted write", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-strict-phase-"));
  writeWorkflowState(dir);
  const workflowPath = path.join(dir, ".snipara", "workflow", "current.json");
  const workflow = JSON.parse(fs.readFileSync(workflowPath, "utf8"));
  workflow.phases[1].tasks = [
    {
      id: "verify-task",
      title: "Verify commands",
      query: "Verify commands",
      status: "pending",
      attempt: 0,
      maxAttempts: 1,
    },
  ];
  fs.writeFileSync(workflowPath, `${JSON.stringify(workflow, null, 2)}\n`, "utf8");

  const result = runCli(
    [
      "workflow",
      "phase-commit",
      "verify",
      "--summary",
      "done",
      "--strict",
      "--evidence",
      "passed:node --test",
    ],
    { cwd: dir }
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /incomplete tasks in strict mode/);
});

test("agentic status summarizes workflow, git, and Team Sync state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-agentic-status-"));
  writeWorkflowState(dir);
  writeTeamSyncState(dir);
  writePendingDecisionRequest(dir);

  const status = buildAgenticWorkStatus(dir);

  assert.equal(status.version, "snipara.agentic_status.v1");
  assert.equal(status.workflow.id, "agentic-work");
  assert.equal(status.workflow.currentPhase.id, "verify");
  assert.equal(status.workflow.lastPhaseCommit.phaseId, "build");
  assert.equal(status.teamSync.handoffCount, 1);
  assert.equal(status.teamSync.latestHandoff.summary, "Status command ready");
  assert.ok(status.risks.some((risk) => risk.includes("proof")));
  assert.equal(status.openDecisions.count, 1);
  assert.equal(status.operationalLoop.status, "attention");
  assert.equal(status.operationalLoop.decisionRequestCount, 1);
  assert.ok(status.operationalLoop.receiptGapCount >= 1);
  assert.ok(
    status.operationalLoop.nextActions.some((action) => action.includes("Decision Request"))
  );
  assert.ok(
    status.operationalLoop.receiptActions.some((action) =>
      action.includes("outcome-capture preview --emit-outcome-receipt")
    )
  );
  assert.match(status.suggestedNextAction, /verify/);
});

test("agentic timeline combines workflow phase events and Team Sync handoffs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-agentic-timeline-"));
  writeWorkflowState(dir);
  writeTeamSyncState(dir);

  const timeline = buildAgenticTimeline({ cwd: dir, limit: 4 });

  assert.equal(timeline.version, "snipara.agentic_timeline.v1");
  assert.equal(timeline.events.length, 4);
  assert.equal(timeline.events[0].kind, "team-sync-handoff");
  assert.equal(timeline.events[0].title, "Status command ready");
  assert.ok(timeline.events.some((event) => event.kind === "phase-start"));
  assert.ok(timeline.events.some((event) => event.kind === "phase-commit"));
});

test("top-level status works without a managed workflow", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-status-empty-"));
  const result = runCli(["status", "--json"], { cwd: dir });

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "snipara.agentic_status.v1");
  assert.equal(payload.workflow, null);
  assert.ok(payload.risks.some((risk) => risk.includes("No active managed workflow")));
});

test("top-level timeline reads local workflow and Team Sync state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-timeline-cli-"));
  writeWorkflowState(dir);
  writeTeamSyncState(dir);

  const result = runCli(["timeline", "--limit", "3", "--json"], { cwd: dir });

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "snipara.agentic_timeline.v1");
  assert.equal(payload.events.length, 3);
  assert.equal(payload.events[0].kind, "team-sync-handoff");
});

test("workflow timeline exports redacted markdown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-timeline-md-"));
  writeWorkflowState(dir);
  appendActivityEvent({
    cwd: dir,
    source: "workflow",
    kind: "phase-commit",
    title: `Verified ${dir}/packages/cli/src/index.ts`,
    summary: "token=secret-value should be redacted",
    files: [path.join(dir, "packages/cli/src/index.ts"), ".snipara/activity/session.json"],
    timestamp: "2026-07-02T21:30:00.000Z",
  });

  const result = runCli(["workflow", "timeline", "--export", "md", "--limit", "3"], { cwd: dir });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^# Workflow Timeline/);
  assert.match(result.stdout, /\[workspace\]/);
  assert.match(result.stdout, /\[local-state\]/);
  assert.match(result.stdout, /token=\[redacted\]/);
  assert.doesNotMatch(result.stdout, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("workflow impact gate audits unpushed committed phases without dirty files", () => {
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-impact-remote-"));
  runGit(remote, ["init", "--bare"]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-impact-local-"));
  runGit(dir, ["init"]);
  runGit(dir, ["config", "user.email", "agent@example.com"]);
  runGit(dir, ["config", "user.name", "Agent"]);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".gitignore"), ".snipara/\n", "utf8");
  fs.writeFileSync(path.join(dir, "src", "base.ts"), "export const base = 1;\n", "utf8");
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", "initial"]);
  runGit(dir, ["branch", "-M", "dev"]);
  runGit(dir, ["remote", "add", "origin", remote]);
  runGit(dir, ["push", "-u", "origin", "dev"]);

  fs.writeFileSync(path.join(dir, "src", "base.ts"), "export const base = 2;\n", "utf8");
  fs.writeFileSync(
    path.join(dir, "src", "feature.ts"),
    "import { base } from './base';\nexport const feature = base;\n",
    "utf8"
  );
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", "note.md"), "# Note\n", "utf8");
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", "phase code"]);
  const workflowDir = path.join(dir, ".snipara", "workflow");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.writeFileSync(
    path.join(workflowDir, "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v2",
        workflowId: "unpushed-impact",
        goal: "Ship unpushed local impact gate",
        status: "active",
        currentPhaseId: "verify",
        planSource: "inline",
        createdAt: "2026-06-12T09:00:00.000Z",
        updatedAt: "2026-06-12T09:30:00.000Z",
        phases: [
          {
            id: "build",
            title: "Build gate",
            query: "Build gate",
            status: "completed",
            startedAt: "2026-06-12T09:05:00.000Z",
            completedAt: "2026-06-12T09:20:00.000Z",
            summary: "Implemented local impact gate",
            outcome: "completed",
            files: ["src/base.ts", "src/feature.ts"],
          },
          {
            id: "verify",
            title: "Verify gate",
            query: "Verify gate",
            status: "pending",
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
  fs.writeFileSync(path.join(dir, "scratch.tmp"), "dirty\n", "utf8");

  const result = buildWorkflowImpactGate({ cwd: dir });

  assert.equal(result.version, "snipara.workflow_impact_gate.v1");
  assert.equal(result.repo.upstream, "origin/dev");
  assert.equal(result.unpushed.commitCount, 1);
  assert.equal(result.readability.changedLines, 5);
  assert.equal(result.readability.status, "within_budget");
  assert.deepEqual(result.unpushed.codeChangedFiles.sort(), ["src/base.ts", "src/feature.ts"]);
  assert.deepEqual(result.unpushed.nonCodeChangedFiles, ["docs/note.md"]);
  assert.equal(result.dirtyWorkingTree.includedInLocalImpact, false);
  assert.deepEqual(result.dirtyWorkingTree.files, ["scratch.tmp"]);
  assert.ok(result.workflow.completedPhases.some((phase) => phase.id === "build"));
  assert.deepEqual(result.workflow.completedPhases[0].filesInUnpushedDiff.sort(), [
    "src/base.ts",
    "src/feature.ts",
  ]);
  assert.ok(result.workflow.changedFilesWithoutPhase.includes("docs/note.md"));
  assert.equal(result.gate.status, "attention");
  assert.ok(result.localImpact);

  const cli = runCli(["workflow", "impact-gate", "--json"], { cwd: dir });
  assert.equal(cli.status, 0, cli.stderr);
  const payload = JSON.parse(cli.stdout);
  assert.equal(payload.unpushed.commitCount, 1);
  assert.equal(payload.dirtyWorkingTree.includedInLocalImpact, false);
});

test("readability budget distinguishes review and split-sized changes", () => {
  assert.deepEqual(parseGitNumstat("120\t80\tsrc/large.ts\n-\t-\tassets/logo.png"), {
    fileCount: 2,
    addedLines: 120,
    deletedLines: 80,
  });
  assert.equal(
    buildChangeBudget({ fileCount: 1, addedLines: 120, deletedLines: 80 }).status,
    "review"
  );
  assert.equal(
    buildChangeBudget({
      fileCount: 1,
      addedLines: READABILITY_BUDGET.splitLines,
      deletedLines: 1,
    }).status,
    "split"
  );
  assert.equal(
    buildChangeBudget({ fileCount: 1, addedLines: 199, deletedLines: 0 }).status,
    "within_budget"
  );
});

test("journal checkpoint helper formats workflow context without durable-memory fields", () => {
  const entry = buildJournalCheckpointEntry({
    action: "workflow:phase-commit",
    summary: "Added journal writes to workflow checkpoints",
    outcome: "completed",
    workflowId: "companion-journal",
    phaseId: "companion-journal-checkpoints",
    phaseTitle: "Companion Journal Checkpoints",
    files: ["packages/cli/src/commands/workflows.ts"],
  });

  assert.match(entry.text, /Checkpoint: workflow:phase-commit/);
  assert.match(entry.text, /Workflow: companion-journal/);
  assert.match(
    entry.text,
    /Phase: companion-journal-checkpoints \(Companion Journal Checkpoints\)/
  );
  assert.match(entry.text, /Outcome: completed/);
  assert.deepEqual(entry.tags, [
    "companion",
    "checkpoint",
    "workflow:phase-commit",
    "workflow",
    "phase",
    "outcome:completed",
  ]);
});

test("plan step display prefers action over numeric step id", () => {
  assert.equal(
    getPlanStepDisplayTitle({ step: 1, action: "decompose", expected_output: "sub_queries" }, 0),
    "decompose"
  );
  assert.equal(
    getPlanStepDisplayTitle({ step: 2, title: "Inspect auth flow" }, 1),
    "Inspect auth flow"
  );
});

test("managed workflow plan normalization accepts hosted plan shapes", () => {
  const phases = normalizeWorkflowPlanInput(
    {
      steps: [
        {
          id: "context",
          action: "Load context",
          query: "Load auth context",
          expected_output: "Relevant auth notes",
          files: ["src/auth.ts"],
        },
        {
          action: "Implement and verify",
          needs_runtime: true,
        },
      ],
    },
    "Harden auth"
  );

  assert.equal(phases.length, 2);
  assert.equal(phases[0].id, "context");
  assert.equal(phases[0].title, "Load context");
  assert.equal(phases[0].acceptance, "Relevant auth notes");
  assert.deepEqual(phases[0].files, ["src/auth.ts"]);
  assert.equal(phases[1].needsRuntime, true);
});

test("managed workflow normalization creates bounded task contracts and preserves DAG metadata", () => {
  const phases = normalizeWorkflowPlanInput(
    {
      steps: [
        {
          id: "implementation",
          title: "Implementation",
          query: "Implement the change",
          tasks: [
            {
              id: "data-contract",
              title: "Data contract",
              query: "Define the data contract",
              max_attempts: 2,
              verify: ["pnpm test --filter data"],
              parallel_group: "contracts",
            },
            {
              id: "ui-slice",
              title: "UI slice",
              query: "Implement the UI slice",
              depends_on: ["data-contract"],
              parallel_group: "ui",
              recovery_task_id: "data-contract",
            },
          ],
        },
      ],
    },
    "Ship the change"
  );

  assert.equal(phases[0].tasks.length, 2);
  assert.equal(phases[0].tasks[0].maxAttempts, 2);
  assert.deepEqual(phases[0].tasks[0].verification, ["pnpm test --filter data"]);
  assert.equal(phases[0].tasks[0].parallelGroup, "contracts");
  assert.deepEqual(phases[0].tasks[1].dependsOn, ["data-contract"]);
  assert.equal(phases[0].tasks[1].recoveryTaskId, "data-contract");
  assert.equal(phases[0].tasks[1].attempt, 0);
});

test("untitled tasks take their title from their own query before the Task n default", () => {
  const long =
    "  Wire   the Holded\n connector into the built-in CRM and check that contacts, invoices and quotes sync both ways  ";
  const fromQuery =
    "Wire the Holded connector into the built-in CRM and check that contacts, invoice";
  assert.equal(fromQuery.length, 80);

  const document = buildGeneratedWorkflowPlanDocument(
    {
      steps: [
        {
          id: "crm",
          title: "CRM",
          tasks: [
            { query: long },
            { name: "Named task", query: "not the title" },
            { action: "Act on it", query: "not the title" },
            { description: "Described only" },
            { id: "bare" },
          ],
        },
      ],
    },
    "Ship the CRM"
  );
  assert.deepEqual(
    document.steps[0].tasks.map((task) => task.title),
    [fromQuery, "Named task", "Act on it", "Described only", "Task 5"]
  );

  const phases = normalizeWorkflowPlanInput(
    {
      steps: [
        {
          id: "crm",
          title: "CRM",
          query: "Phase query is never a task title",
          tasks: [
            { id: "a", query: long },
            { id: "b", title: "Titled", query: "not the title" },
            { id: "c", goal: "Short goal" },
            { id: "d" },
          ],
        },
      ],
    },
    "Ship the CRM"
  );
  assert.deepEqual(
    phases[0].tasks.map((task) => task.title),
    [fromQuery, "Titled", "Short goal", "Task 4"]
  );
  assert.equal(phases[0].tasks[0].query, long.trim());
});

test("plan validation rejects placeholder and empty hosted plans", () => {
  const empty = validatePlanResult({ plan_id: "plan_empty", steps: [] });
  assert.equal(empty.valid, false);
  assert.match(empty.issues.join("\n"), /no executable steps/);

  const placeholder = validatePlanResult({
    plan_id: "plan_placeholder",
    steps: [
      { step: 1 },
      {
        step: 2,
        action: "2",
        expected_output: "sections",
        params: { max_tokens: -334 },
      },
    ],
  });

  assert.equal(placeholder.valid, false);
  assert.match(placeholder.issues.join("\n"), /missing a useful title or action/);
  assert.match(placeholder.issues.join("\n"), /placeholder action/);
  assert.match(placeholder.issues.join("\n"), /invalid max_tokens budget/);
});

test("plan validation keeps structural validity while warning on weak file hints", () => {
  const quality = validatePlanResult(
    {
      plan_id: "plan_weak_files",
      query: "Harden companion workflow token budget",
      steps: [
        {
          action: "implementation_map",
          title: "Map workflow implementation",
          expected_output: "files",
          params: {
            likely_files: ["apps/mcp-server/src/engine/handlers/memory.py"],
            max_tokens: 500,
          },
        },
      ],
    },
    { query: "Harden companion workflow token budget" }
  );

  assert.equal(quality.valid, true);
  assert.match(quality.warnings.join("\n"), /no obvious lexical overlap|weakly related/);
});

test("full workflow token budget allocates compact FULL surfaces", () => {
  const budget = resolveFullWorkflowTokenBudget({
    maxTokens: 1200,
    includeSessionContext: false,
  });

  assert.equal(budget.requested_max_tokens, 1200);
  assert.equal(budget.allocations.session_context_tokens, 0);
  assert.ok(budget.allocations.critical_memory_tokens < 1200);
  assert.ok(budget.allocations.context_query_tokens < 1200);
  assert.ok(budget.allocations.plan_tokens < 1200);
  assert.equal(budget.estimated_max_tokens, 1200);
});

test("session bootstrap quality warns on stale low-confidence test memories", () => {
  const quality = buildSessionBootstrapQuality(
    {
      critical: {
        memories: [
          {
            id: "mem_test",
            content: "Test memory should not steer production work",
            confidence: 0.2,
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ],
        count: 1,
        tokens: 120,
      },
      daily: { memories: [], count: 0, tokens: 0 },
      total_tokens: 120,
    },
    { expectedMaxTokens: 80, now: new Date("2026-06-18T00:00:00.000Z") }
  );

  assert.equal(quality.counts.low_confidence_memories, 1);
  assert.equal(quality.counts.stale_memories, 1);
  assert.equal(quality.counts.test_memories, 1);
  assert.match(quality.warnings.join("\n"), /above requested bootstrap budget/);
  assert.match(quality.warnings.join("\n"), /confidence below 0\.5/);
  assert.match(quality.warnings.join("\n"), /older than 90 days/);
  assert.match(quality.warnings.join("\n"), /test fixtures/);
});

test("session bootstrap brief prioritizes recent high-signal carryover over stale critical trivia", () => {
  const brief = buildSessionBootstrapBrief(
    {
      critical: {
        memories: [
          {
            id: "old_env",
            type: "FACT",
            category: "configuration",
            content:
              "Symlinked .env files structure: /Users/alopez/Devs/Snipara/.env is the source of truth.",
            confidence: 0.23,
            created_at: "2026-02-06T11:55:45.516Z",
          },
          {
            id: "old_tooltip",
            type: "DECISION",
            category: "ui",
            content:
              "InfoTooltip component created at apps/web/src/components/ui/info-tooltip.tsx.",
            confidence: 0.2,
            created_at: "2026-01-26T08:49:04.656Z",
          },
        ],
        count: 2,
        tokens: 300,
      },
      daily: {
        memories: [
          {
            id: "today_final",
            type: "CONTEXT",
            category: "journal:2026-07-03",
            content:
              "Checkpoint: workflow:final-commit. Implemented and released true Control Plane Lite lifecycle. Companion now routes --mode auto by intent, LITE has zero mandatory Snipara calls, and snipara-companion@3.2.7 is published.",
            confidence: 1,
            created_at: "2026-07-03T20:11:10.540Z",
          },
        ],
        count: 1,
        tokens: 120,
      },
      total_tokens: 420,
    },
    {
      includeSessionContext: true,
      maxTokens: 120,
      now: new Date("2026-07-03T20:30:00.000Z"),
    }
  );

  assert.equal(brief.entries[0]?.id, "today_final");
  assert.notEqual(brief.entries[0]?.id, "old_env");
  assert.ok(brief.estimatedTokens <= brief.budgetTokens);
});

test("session bootstrap brief reserves old project and owner profiles and drops generic stale memory", () => {
  const projectProfile = {
    id: "project_profile",
    type: "FACT",
    category: "tenant_profile",
    content: "Project constitution: ship verified context optimization without owning inference.",
    confidence: 1,
    created_at: "2025-01-01T00:00:00.000Z",
  };
  const ownerProfile = {
    id: "owner_profile",
    type: "PREFERENCE",
    category: "owner_operating_profile",
    content:
      "Owner operating profile: prefers concise evidence-first updates and end-to-end release proof.",
    confidence: 1,
    created_at: "2025-01-01T00:00:00.000Z",
  };
  const additionalProjectProfile = {
    id: "additional_project_profile",
    type: "FACT",
    category: "tenant_profile",
    content: "Second client profile: preserve EU residency and accessibility constraints.",
    confidence: 1,
    created_at: "2025-01-02T00:00:00.000Z",
  };
  const brief = buildSessionBootstrapBrief(
    {
      critical: {
        memories: [
          projectProfile,
          ownerProfile,
          additionalProjectProfile,
          {
            id: "generic_stale_fact",
            type: "FACT",
            category: "configuration",
            content: "Generic configuration note from a long-finished migration.",
            confidence: 1,
            created_at: "2025-01-02T00:00:00.000Z",
          },
        ],
        count: 4,
        tokens: 100,
      },
      daily: { memories: [], count: 0, tokens: 0 },
      profiles: {
        owner_memory_id: "owner_profile",
        project_memory_id: "project_profile",
        tokens: 48,
        precedence: ["project", "owner"],
      },
      total_tokens: 100,
    },
    {
      includeSessionContext: false,
      maxEntries: 4,
      maxTokens: 160,
      now: new Date("2026-07-12T00:00:00.000Z"),
    }
  );

  assert.deepEqual(
    brief.entries.map((entry) => entry.id),
    ["project_profile", "owner_profile", "additional_project_profile"]
  );
  assert.equal(
    brief.entries.filter((entry) => entry.category === "owner_operating_profile").length,
    1
  );
  assert.equal(brief.entries.filter((entry) => entry.category === "tenant_profile").length, 2);
  assert.ok(brief.estimatedTokens <= brief.budgetTokens);
});

test("session bootstrap brief deduplicates carryover and reserves room for recent decisions", () => {
  const brief = buildSessionBootstrapBrief(
    {
      critical: {
        memories: [
          {
            id: "control_plane_decision",
            type: "DECISION",
            category: "roadmap",
            content:
              "Roadmap framing decision: Project Control Plane = architecture component of Project Intelligence, not the product and not a marketing slogan.",
            confidence: 1,
            created_at: "2026-07-03T15:16:43.491Z",
          },
          {
            id: "workflow_phase",
            type: "CONTEXT",
            category: "workflow-phase",
            content:
              "Workflow control-plane-lite-context-routing Final commit Implemented and released true Control Plane Lite lifecycle. Companion now routes --mode auto by intent, LITE has zero mandatory Snipara calls.",
            confidence: 1,
            created_at: "2026-07-03T20:10:00.000Z",
          },
        ],
        count: 2,
        tokens: 240,
      },
      daily: {
        memories: [
          {
            id: "checkpoint_final",
            type: "CONTEXT",
            category: "journal:2026-07-03",
            content:
              "Checkpoint: workflow:final-commit Summary: Implemented and released true Control Plane Lite lifecycle. Companion now routes --mode auto by intent, LITE has zero mandatory Snipara calls.",
            confidence: 1,
            created_at: "2026-07-03T20:11:10.540Z",
          },
          {
            id: "published_handoff",
            type: "CONTEXT",
            category: "team_sync_handoff",
            content:
              "Released snipara-companion 3.2.8 to make session-bootstrap text briefs tiny/high-signal: recent handoff/session carryover ranks ahead of stale durable memory.",
            confidence: 1,
            created_at: "2026-07-03T20:37:31.215Z",
          },
          {
            id: "phase_docs",
            type: "CONTEXT",
            category: "journal:2026-07-03",
            content:
              "Checkpoint: workflow:phase-commit Summary: Replaced mandatory recall/context startup rules with routed brief-first guidance and documented true lite mode.",
            confidence: 1,
            created_at: "2026-07-03T19:50:00.000Z",
          },
        ],
        count: 3,
        tokens: 360,
      },
      total_tokens: 600,
    },
    {
      includeSessionContext: true,
      maxTokens: 260,
      now: new Date("2026-07-03T20:45:00.000Z"),
    }
  );

  const ids = brief.entries.map((entry) => entry.id);
  assert.equal(ids.filter((id) => id === "workflow_phase" || id === "checkpoint_final").length, 1);
  assert.ok(ids.includes("control_plane_decision"));
  assert.ok(brief.entries.filter((entry) => entry.type === "CONTEXT").length <= 3);
  assert.ok(brief.estimatedTokens <= brief.budgetTokens);
});

test("generated workflow plan document converts hosted plan steps", () => {
  const document = buildGeneratedWorkflowPlanDocument(
    {
      plan_id: "plan_test",
      query: "Harden auth",
      steps: [
        {
          action: "context_query",
          params: { query: "auth middleware", max_tokens: 2000 },
          expected_output: "sections",
        },
        {
          action: "implementation_map",
          params: { likely_files: ["src/auth.ts"] },
          expected_output: "implementation_targets",
        },
      ],
    },
    "Fallback goal"
  );

  assert.equal(document.mode, "full");
  assert.equal(document.goal, "Harden auth");
  assert.equal(document.source, "snipara_plan");
  assert.equal(document.steps[0].title, "context_query");
  assert.equal(document.steps[0].query, "auth middleware");
  assert.equal(document.steps[0].acceptance, "sections");
  assert.deepEqual(document.steps[1].files, ["src/auth.ts"]);
});

test("managed workflow plan normalization keeps markdown sub-bullets inside their parent phase", () => {
  const phases = normalizeWorkflowPlanInput(
    `# Public Drift Cleanup

Goal: Align snipara.com homepage, public pricing, and public docs with the current persistent-workflows positioning and Context + Memory packaging.

Phases:

1. Homepage metadata and SEO
   - Align root and marketing metadata with the current homepage messaging.
   - Remove preview-only \`noindex\` behavior from the shipped homepage.
   - Update shared JSON-LD copy so structured data matches the live positioning.

2. Public pricing and packaging docs
   - Make the public docs stop advertising a separate \`$15/month\` Agents subscription.
   - Remove obsolete \`Starter\` plan tables from public Agent/Team Memory pages.
   - Align public MCP Tools and Agents docs with the current pricing page language.

3. Verification
   - Re-scan the affected source files for old pricing/plan strings.
   - Run targeted checks or build validation for the web app.
   - Re-check the key public pages and summarize any residual drift.
`,
    "Align public site and docs messaging with current homepage and pricing"
  );

  assert.equal(phases.length, 3);
  assert.deepEqual(
    phases.map((phase) => phase.id),
    ["homepage-metadata-and-seo", "public-pricing-and-packaging-docs", "verification"]
  );
  assert.ok(!phases.some((phase) => phase.title === "Phases:"));
  assert.match(
    phases[0].query,
    /Align root and marketing metadata with the current homepage messaging\./
  );
  assert.match(
    phases[1].acceptance,
    /Remove obsolete `Starter` plan tables from public Agent\/Team Memory pages\./
  );
});

test("workflow scaffold builds a four-phase memory backend unification plan", () => {
  const scaffold = buildWorkflowPlanScaffold("memory-backend-unification", {
    cwd: "/tmp/workspace",
  });

  assert.equal(scaffold.plan.mode, "full");
  assert.equal(scaffold.plan.steps.length, 4);
  assert.equal(
    scaffold.outputPath,
    path.join("/tmp/workspace", WORKFLOW_PLANS_RELATIVE_DIR, "memory-backend-unification-plan.json")
  );
  assert.deepEqual(
    scaffold.plan.steps.filter((step) => step.needs_runtime).map((step) => step.id),
    ["v2-limits-compaction-and-hygiene", "multi-scope-recall-and-proof-gated-validation"]
  );
  assert.match(scaffold.plan.steps[0].acceptance, /legacy memory surfaces are inventoried/i);
});

test("workflow start names both exits for an open workflow and keeps the state --force replaces", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-stale-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  const env = { SNIPARA_LOCAL_ONLY: "1", HOME: dir };
  const start = (goal, id, extra = []) =>
    runCli(["workflow", "start", "--goal", goal, "--id", id, "--skip-agent-context", ...extra], {
      cwd: dir,
      env,
    });

  const first = start("Old work", "old-work");
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const statePath = path.join(dir, ".snipara", "workflow", "current.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
  state.createdAt = threeDaysAgo;
  state.updatedAt = threeDaysAgo;
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  const before = fs.readFileSync(statePath);

  const refused = start("New work", "new-work");
  assert.notEqual(refused.status, 0);
  const message = `${refused.stderr}${refused.stdout}`;
  assert.match(
    message,
    /Workflow 'old-work' is still active \(started 3 days ago, last change 3 days ago; phase '[^']+' is \w+\)/
  );
  assert.match(message, /final-commit --outcome abandoned --summary/);
  assert.match(message, /--force; the old state is copied to \.snipara\/workflow\/archive\//);
  assert.deepEqual(
    fs.readFileSync(statePath),
    before,
    "a refused start leaves the open workflow untouched"
  );

  const replaced = start("New work", "new-work", ["--force"]);
  assert.equal(replaced.status, 0, replaced.stderr || replaced.stdout);
  assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).workflowId, "new-work");
  assert.match(
    replaced.stderr,
    /Replaced active workflow 'old-work'; its state is kept in \.snipara\/workflow\/archive\//
  );
  const archiveDir = path.join(dir, ".snipara", "workflow", "archive");
  const archived = fs.readdirSync(archiveDir);
  assert.equal(archived.length, 1);
  assert.match(archived[0], /^old-work-.+\.json$/);
  assert.deepEqual(fs.readFileSync(path.join(archiveDir, archived[0])), before);
});

test("workflow start auto-publishes standard collaboration presence without claims", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-standard-presence-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  const preloadPath = writeWorkflowPreload(dir);
  const collaborationLog = path.join(dir, "collaboration.log");

  const result = runCli(["workflow", "start", "--goal", "Fix copy", "--json"], {
    cwd: dir,
    nodeArgs: ["--require", preloadPath],
    env: {
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "project_1",
      SNIPARA_API_URL: "https://api.example.test",
      SNIPARA_TEST_COLLAB_LOG: collaborationLog,
    },
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.coordination.mode, "standard");
  assert.equal(payload.coordination.startReceipt.hostedSessionStatus, "ok");
  assert.equal(payload.coordination.startReceipt.hostedClaimStatus, "skipped");
  const calls = fs.readFileSync(collaborationLog, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.filter((call) => call.pathname.endsWith("/collaboration/sessions")).length, 1);
  assert.equal(calls.filter((call) => call.pathname.endsWith("/collaboration/leases")).length, 0);
});

test("workflow start auto-publishes full Team Sync and claims planned files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-full-claims-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  const planFile = path.join(dir, "workflow-plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "full",
      steps: [
        {
          id: "edit-cli",
          title: "Edit CLI",
          query: "Edit the CLI",
          files: ["packages/cli/src/index.ts"],
        },
      ],
    }),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const collaborationLog = path.join(dir, "collaboration.log");
  const teamSyncLog = path.join(dir, "team-sync.log");

  const result = runCli(
    [
      "workflow",
      "start",
      "--goal",
      "Ship workflow coordination",
      "--plan-file",
      planFile,
      "--json",
    ],
    {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.example.test",
        SNIPARA_TEST_COLLAB_LOG: collaborationLog,
        SNIPARA_TEST_TEAM_SYNC_LOG: teamSyncLog,
      },
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.coordination.mode, "full");
  assert.equal(payload.coordination.startReceipt.hostedSessionStatus, "ok");
  assert.equal(payload.coordination.startReceipt.hostedClaimStatus, "ok");
  assert.equal(payload.coordination.teamSyncReceipt.hostedStatus, "ok");
  const calls = fs.readFileSync(collaborationLog, "utf8").trim().split("\n").map(JSON.parse);
  const leaseCall = calls.find((call) => call.pathname.endsWith("/collaboration/leases"));
  assert.ok(leaseCall);
  assert.ok(
    leaseCall.body.resources.some((resource) => resource.id === "packages/cli/src/index.ts")
  );
  const teamSyncCalls = fs.readFileSync(teamSyncLog, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(teamSyncCalls.length, 1);
  assert.equal(teamSyncCalls[0].body.task, "Ship workflow coordination");
});

test("workflow task runner starts eligible tasks, preserves fresh context, and retries blocked work", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-task-runner-"));
  const planFile = path.join(dir, "workflow-plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "standard",
      steps: [
        {
          id: "implementation",
          title: "Implementation",
          query: "Implement the feature",
          tasks: [
            {
              id: "first-slice",
              title: "First slice",
              query: "Implement the first slice",
              files: ["src/first.ts"],
              verify: ["pnpm test --filter first"],
              max_attempts: 2,
            },
            {
              id: "second-slice",
              title: "Second slice",
              query: "Implement the second slice",
              depends_on: ["first-slice"],
              parallel_group: "feature-slices",
            },
          ],
        },
      ],
    }),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
  };
  const start = runCli(
    ["workflow", "start", "--goal", "Ship task runner", "--plan-file", planFile, "--json"],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(start.status, 0, start.stderr || start.stdout);

  const firstStart = runCli(["workflow", "task-start", "implementation", "first-slice", "--json"], {
    cwd: dir,
    nodeArgs: ["--require", preloadPath],
    env,
  });
  assert.equal(firstStart.status, 0, firstStart.stderr || firstStart.stdout);
  const firstPayload = JSON.parse(firstStart.stdout);
  assert.equal(firstPayload.current_task.attempt, 1);
  assert.equal(
    firstPayload.context_envelope.contextPolicy,
    "bounded-task-context-no-raw-transcript"
  );
  assert.match(firstPayload.context_envelope.commands.bootstrap, /session-bootstrap/);

  const blockedStart = runCli(
    ["workflow", "task-start", "implementation", "second-slice", "--json"],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.notEqual(blockedStart.status, 0);
  assert.match(`${blockedStart.stderr}${blockedStart.stdout}`, /waiting on dependencies/);

  const firstCommit = runCli(
    [
      "workflow",
      "task-commit",
      "implementation",
      "first-slice",
      "--summary",
      "First slice passed",
      "--outcome",
      "completed",
      "--evidence",
      "passed:pnpm test --filter first",
      "--json",
    ],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(firstCommit.status, 0, firstCommit.stderr || firstCommit.stdout);

  const secondStart = runCli(
    ["workflow", "task-start", "implementation", "second-slice", "--json"],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(secondStart.status, 0, secondStart.stderr || secondStart.stdout);
  const secondPayload = JSON.parse(secondStart.stdout);
  assert.equal(secondPayload.current_task.parallelGroup, "feature-slices");
  assert.equal(secondPayload.context_envelope.agentContext, undefined);

  const blockedCommit = runCli(
    [
      "workflow",
      "task-commit",
      "implementation",
      "second-slice",
      "--summary",
      "Second slice needs repair",
      "--outcome",
      "blocked",
      "--evidence",
      "failed:focused check",
      "--json",
    ],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(blockedCommit.status, 0, blockedCommit.stderr || blockedCommit.stdout);
  const blockedPayload = JSON.parse(blockedCommit.stdout);
  assert.equal(blockedPayload.task.status, "blocked");
  assert.equal(blockedPayload.retry_available, true);

  const retry = runCli(
    [
      "workflow",
      "task-retry",
      "implementation",
      "second-slice",
      "--reason",
      "Repair the failing focused check",
      "--json",
    ],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(retry.status, 0, retry.stderr || retry.stdout);
  const retryPayload = JSON.parse(retry.stdout);
  assert.equal(retryPayload.recovery_task.status, "pending");

  const taskStatus = runCli(["workflow", "task-status", "implementation", "--json"], {
    cwd: dir,
    nodeArgs: ["--require", preloadPath],
    env,
  });
  assert.equal(taskStatus.status, 0, taskStatus.stderr || taskStatus.stdout);
  const statusPayload = JSON.parse(taskStatus.stdout);
  assert.equal(statusPayload.tasks.length, 2);
  assert.equal(statusPayload.tasks[1].dependencies.ready, true);
});

test("workflow task envelopes dogfood the local Agent Context policy", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-agent-context-"));
  const planFile = path.join(dir, "workflow-plan.json");
  writeAgentContextFixture(dir);
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "standard",
      steps: [
        {
          id: "implementation",
          title: "Implementation",
          query: "Implement the dogfood slice",
          tasks: [
            {
              id: "first-slice",
              title: "First slice",
              query: "Wire Agent Context into the task envelope",
              files: ["src/first.ts"],
              verify: ["pnpm test --filter first"],
            },
            {
              id: "second-slice",
              title: "Second slice",
              query: "Document the task envelope",
              files: ["README.md"],
              depends_on: ["first-slice"],
            },
          ],
        },
      ],
    }),
    "utf8"
  );
  const env = { SNIPARA_AGENT_ID: "code" };
  try {
    const start = runCli(
      ["workflow", "start", "--goal", "Dogfood Agent Context", "--plan-file", planFile, "--json"],
      { cwd: dir, env }
    );
    assert.equal(start.status, 0, start.stderr || start.stdout);
    const startPayload = JSON.parse(start.stdout);
    assert.deepEqual(startPayload.agentContext, {
      agentId: "code",
      manifest: "snipara.agent-context.json",
    });

    const next = runCli(["workflow", "task-next", "implementation", "--json"], {
      cwd: dir,
      env,
    });
    assert.equal(next.status, 0, next.stderr || next.stdout);
    const nextPayload = JSON.parse(next.stdout);
    assert.equal(nextPayload.context_envelope.agentContext.agentId, "code-agent");
    assert.deepEqual(
      nextPayload.context_envelope.agentContext.sources.map((source) => source.id),
      ["shared", "code"]
    );
    assert.equal(
      nextPayload.context_envelope.agentContext.memory.recall.some(
        (request) => request.category === "role:security"
      ),
      false
    );
    assert.match(nextPayload.context_envelope.commands.agentContext, /agent-context resolve/);
    assert.match(nextPayload.context_envelope.commands.hostedRecall, /snipara_recall/);
    assert.match(nextPayload.context_envelope.commands.hostedContextQuery, /snipara_context_query/);

    const taskStart = runCli(
      ["workflow", "task-start", "implementation", "first-slice", "--json"],
      {
        cwd: dir,
        env,
      }
    );
    assert.equal(taskStart.status, 0, taskStart.stderr || taskStart.stdout);
    const taskPayload = JSON.parse(taskStart.stdout);
    assert.equal(
      taskPayload.current_task.contextEnvelope.agentContext.manifest,
      "snipara.agent-context.json"
    );
    assert.match(taskPayload.current_task.contextEnvelope.agentContext.manifestHash, /^sha256:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow phase-commit releases workflow coordination leases", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-release-"));
  const planFile = path.join(dir, "workflow-plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "full",
      steps: [
        {
          id: "edit-cli",
          title: "Edit CLI",
          query: "Edit the CLI",
          files: ["packages/cli/src/index.ts"],
        },
      ],
    }),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const collaborationLog = path.join(dir, "collaboration.log");
  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
    SNIPARA_TEST_COLLAB_LOG: collaborationLog,
  };

  const start = runCli(
    ["workflow", "start", "--goal", "Ship release hygiene", "--plan-file", planFile, "--json"],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(start.status, 0, start.stderr || start.stdout);

  const phaseCommit = runCli(
    [
      "workflow",
      "phase-commit",
      "edit-cli",
      "--summary",
      "Implemented edit",
      "--outcome",
      "completed",
      "--files",
      "packages/cli/src/index.ts",
      "--json",
    ],
    { cwd: dir, nodeArgs: ["--require", preloadPath], env }
  );
  assert.equal(phaseCommit.status, 0, phaseCommit.stderr || phaseCommit.stdout);
  const payload = JSON.parse(phaseCommit.stdout);
  assert.equal(payload.coordinationRelease.hostedReleaseStatus, "ok");
  assert.ok(payload.workflow.coordination.releaseReceipt);
  const calls = fs.readFileSync(collaborationLog, "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(
    calls.some(
      (call) => call.pathname.includes("/collaboration/leases/") && call.method === "PATCH"
    )
  );
});

test("workflow phase-commit releases leases after the session identity changed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-release-identity-"));
  const planFile = path.join(dir, "workflow-plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "full",
      steps: [
        {
          id: "edit-cli",
          title: "Edit CLI",
          query: "Edit the CLI",
          files: ["packages/cli/src/index.ts"],
        },
      ],
    }),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const collaborationLog = path.join(dir, "collaboration.log");
  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
    SNIPARA_TEST_COLLAB_LOG: collaborationLog,
  };

  const start = runCli(
    ["workflow", "start", "--goal", "Ship release hygiene", "--plan-file", planFile, "--json"],
    {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: { ...env, SNIPARA_SESSION_ID: "sess_at_start" },
    }
  );
  assert.equal(start.status, 0, start.stderr || start.stdout);

  const phaseCommit = runCli(
    [
      "workflow",
      "phase-commit",
      "edit-cli",
      "--summary",
      "Implemented edit",
      "--outcome",
      "completed",
      "--files",
      "packages/cli/src/index.ts",
      "--json",
    ],
    {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: { ...env, SNIPARA_SESSION_ID: "sess_at_commit" },
    }
  );
  assert.equal(phaseCommit.status, 0, phaseCommit.stderr || phaseCommit.stdout);
  const payload = JSON.parse(phaseCommit.stdout);
  assert.equal(payload.coordinationRelease.hostedReleaseStatus, "ok");
  assert.ok(payload.workflow.coordination.releaseReceipt);
  const calls = fs.readFileSync(collaborationLog, "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(
    calls.some(
      (call) => call.pathname.includes("/collaboration/leases/") && call.method === "PATCH"
    )
  );
});

test("workflow scaffold builds the Project Intelligence continuity layer plan", () => {
  const scaffold = buildWorkflowPlanScaffold("project-intelligence-continuity-layer", {
    cwd: "/tmp/workspace",
  });

  assert.equal(scaffold.plan.mode, "full");
  assert.equal(scaffold.plan.steps.length, 4);
  assert.match(scaffold.goal, /Project Intelligence and Continuity Layer/i);
  assert.equal(
    scaffold.outputPath,
    path.join(
      "/tmp/workspace",
      WORKFLOW_PLANS_RELATIVE_DIR,
      "project-intelligence-continuity-layer-plan.json"
    )
  );
  assert.deepEqual(
    scaffold.plan.steps.map((step) => step.id),
    [
      "memory-authority-and-health",
      "code-impact-and-verification",
      "continuity-brief-and-graph-summary",
      "release-docs-and-companion-surface",
    ]
  );
  assert.match(scaffold.plan.steps[1].query, /symbol cards, multi-hop impact graph/i);
  assert.ok(scaffold.plan.steps[3].gates.includes("release surface verification"));
});

test("managed workflow exposes compaction-safe commit summaries", () => {
  assert.equal(WORKFLOW_STATE_RELATIVE_PATH, ".snipara/workflow/current.json");
  assert.equal(
    buildWorkflowPhaseCommitSummary({
      workflowId: "auth-hardening",
      phase: { id: "context", title: "Load context" },
      summary: "Loaded Snipara context and verified impacted files.",
    }),
    [
      "Workflow auth-hardening",
      "Phase context: Load context",
      "Loaded Snipara context and verified impacted files.",
    ].join("\n")
  );
});

test("final report fails closed for legacy receipts and unverified evidence", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-final-report-builder-"));
  const report = buildFinalCommitReport({
    cwd: dir,
    summary: "Closed the workflow with api_key=secret-value",
    why: "Protect Bearer abcdefghijklmnopqrstuvwxyz from closeout output",
    outcome: "completed",
    evidence: ["Ran a command without a result receipt"],
    state: {
      workflowId: "legacy-workflow",
      goal: "Close legacy workflow",
      status: "completed",
      createdAt: "2026-05-01T08:00:00.000Z",
      phases: [
        {
          id: "legacy",
          title: "Legacy phase",
          status: "completed",
          summary: "Completed before phase receipts existed",
          files: ["src/legacy.ts"],
        },
      ],
    },
    whyCapture: {
      status: "skipped",
      sourceKind: "final_commit",
      previewCandidateCount: 0,
      capturedCount: 0,
      previewCandidates: [],
      pendingMemories: [],
      duplicates: [],
      failed: [],
    },
    finalCommitResult: {
      hosted_final_commit: { status: "error" },
    },
  });

  assert.equal(report.changed.summary, "Closed the workflow with api_key=<redacted>");
  assert.equal(report.rationale.text, "Protect Bearer <redacted> from closeout output");
  assert.equal(report.evidence.items[0].status, "unknown");
  assert.deepEqual(report.completionEvidence, {
    declaration: "completed",
    taskProofs: "not_checked",
    objectiveAcceptance: "not_checked",
    authority: "caller_declaration",
  });
  assert.match(formatFinalCommitReport(report), /caller-declared/);
  assert.equal(report.retainedDecisions.status, "unavailable");
  assert.equal(report.pendingDecisions.status, "unavailable");
  assert.ok(report.closeout.risks.some((risk) => /local fallback/i.test(risk)));
  assert.match(formatFinalCommitReport(report), /7\. Risks and next step/);
});

test("workflow phase-commit appends a journal checkpoint alongside durable memory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-phase-commit-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "workflow", "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v2",
        workflowId: "companion-journal",
        goal: "Write journal checkpoints",
        status: "active",
        currentPhaseId: "companion-journal-checkpoints",
        planSource: "inline",
        createdAt: "2026-05-29T08:00:00.000Z",
        updatedAt: "2026-05-29T08:00:00.000Z",
        phases: [
          {
            id: "companion-journal-checkpoints",
            title: "Companion Journal Checkpoints",
            query: "Add journal writes",
            status: "in_progress",
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const journalLog = path.join(dir, "workflow-journal.jsonl");
  const whyCaptureLog = path.join(dir, "workflow-why-capture.jsonl");
  const commitLog = path.join(dir, "workflow-commit.jsonl");

  const result = runCli(
    [
      "workflow",
      "phase-commit",
      "companion-journal-checkpoints",
      "--summary",
      "Added journal writes to workflow checkpoints",
      "--decision",
      "Store workflow checkpoints atomically",
      "--why",
      "One hosted write keeps the decision and rationale together",
      "--alternative",
      "Write a second Why Capture request",
      "--constraint",
      "Keep review status pending",
      "--observed-outcome",
      "The phase receipt references one pending memory",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
        SNIPARA_TEST_JOURNAL_LOG: journalLog,
        SNIPARA_TEST_WHY_CAPTURE_LOG: whyCaptureLog,
        SNIPARA_TEST_COMMIT_LOG: commitLog,
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.journal.status, "ok");
  assert.deepEqual(payload.whyCapture, {
    status: "captured",
    sourceKind: "phase_commit",
    previewCandidateCount: 1,
    capturedCount: 1,
    previewCandidates: [
      {
        text: "Decision: Store workflow checkpoints atomically. Why: One hosted write keeps the decision and rationale together",
        type: "decision",
        category: "why-capture",
        decision: "Store workflow checkpoints atomically",
        rationale: "One hosted write keeps the decision and rationale together",
      },
    ],
    pendingMemories: [
      {
        memoryId: "decision_pending_1",
        text: "Project decision DEC-TEST",
        type: "decision",
        category: "why-capture",
        reviewStatus: "PENDING",
      },
    ],
    duplicates: [],
    failed: [],
  });
  const phaseCommitCalls = fs
    .readFileSync(commitLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(phaseCommitCalls.length, 1);
  assert.equal(
    phaseCommitCalls[0].task,
    "Write journal checkpoints / Companion Journal Checkpoints"
  );
  assert.deepEqual(phaseCommitCalls[0].why, {
    decision: "Store workflow checkpoints atomically",
    rationale: "One hosted write keeps the decision and rationale together",
    alternatives: ["Write a second Why Capture request"],
    constraints: ["Keep review status pending"],
    observed_outcome: "The phase receipt references one pending memory",
  });
  assert.equal(fs.existsSync(whyCaptureLog), false);
  assert.equal(payload.producerLoopArtifact.status, "written");
  assert.equal(payload.producerLoopArtifact.schemaVersion, PRODUCER_LOOP_ARTIFACT_VERSION);
  assert.match(payload.producerLoopArtifact.relativePath, /^\.snipara\/producer-loop\//);
  assert.match(payload.producerLoopArtifact.ledgerHash, /^sha256:/);
  const phaseProducerArtifact = JSON.parse(
    fs.readFileSync(payload.producerLoopArtifact.path, "utf8")
  );
  assert.equal(phaseProducerArtifact.schemaVersion, PRODUCER_LOOP_ARTIFACT_VERSION);
  assert.equal(phaseProducerArtifact.producer.kind, "workflow_phase_commit");
  assert.equal(phaseProducerArtifact.producer.workflowId, "companion-journal");
  assert.equal(phaseProducerArtifact.producer.phaseId, "companion-journal-checkpoints");
  assert.equal(phaseProducerArtifact.ledger.version, "snipara.coding_intelligence_ledger.v0");
  assert.equal(phaseProducerArtifact.calibration.hardGateReady, false);
  assert.match(phaseProducerArtifact.caveats.join("\n"), /Local review evidence only/);
  assert.ok(
    fs.existsSync(path.join(dir, PRODUCER_LOOP_RELATIVE_DIR)),
    "producer loop artifact directory should exist"
  );
  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.phases[0].status, "completed");
  assert.equal(current.phaseCommitReceipts.length, 1);
  assert.equal(current.phaseCommitReceipts[0].stored.length, 0);
  assert.equal(current.phaseCommitReceipts[0].skipped.length, 0);
  assert.equal(
    current.phaseCommitReceipts[0].whyCapture.pendingMemories[0].reviewStatus,
    "PENDING"
  );
  const logged = fs
    .readFileSync(journalLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(logged.length, 1);
  assert.match(logged[0].text, /Checkpoint: workflow:phase-commit/);
  assert.match(logged[0].text, /Workflow: companion-journal/);
  assert.match(logged[0].text, /Outcome: completed/);
  assert.deepEqual(logged[0].tags, [
    "companion",
    "checkpoint",
    "workflow:phase-commit",
    "workflow",
    "phase",
    "outcome:completed",
  ]);
});

test("workflow producer-report summarizes local workflow producer artifacts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-producer-report-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "workflow", "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v2",
        workflowId: "producer-report-workflow",
        goal: "Report local producer samples",
        status: "active",
        currentPhaseId: "report",
        planSource: "inline",
        createdAt: "2026-05-29T08:00:00.000Z",
        updatedAt: "2026-05-29T08:00:00.000Z",
        phases: [
          {
            id: "report",
            title: "Report samples",
            query: "Create a local producer sample",
            status: "in_progress",
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);

  const commitResult = runCli(
    [
      "workflow",
      "phase-commit",
      "report",
      "--summary",
      "Created one producer sample for report coverage",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
      },
      nodeArgs: ["-r", preloadPath],
    }
  );
  assert.equal(commitResult.status, 0, commitResult.stderr || commitResult.stdout);
  const producerDir = path.join(dir, PRODUCER_LOOP_RELATIVE_DIR);
  fs.mkdirSync(producerDir, { recursive: true });
  fs.writeFileSync(
    path.join(producerDir, "2026-05-29T08-05-00-000Z-producer-pr-answer-pack.json"),
    JSON.stringify(
      {
        schemaVersion: PRODUCER_LOOP_ARTIFACT_VERSION,
        artifactId: "producer-pr-answer-pack",
        generatedAt: "2026-05-29T08:05:00.000Z",
        producer: {
          kind: "pr_answer_pack_decision_capture",
          command: "github-pr-answer-pack decision-capture",
          category: "github-pr-answer-pack",
          repository: "acme/app",
          pullNumber: 42,
          sourceRef: "github:acme/app#42:abc123",
          files: ["src/auth.ts"],
          candidateCount: 1,
          createdDecisionCount: 1,
          duplicateDecisionCount: 0,
          failedDecisionCount: 0,
        },
        source: {
          summary: "Captured PR decision candidates",
          sourceRef: "github:acme/app#42:abc123",
        },
        ledger: {
          version: "snipara.coding_intelligence_ledger.v0",
          reasonCodes: ["producer_loop_v0", "pr_answer_pack_decision_capture"],
        },
        ledgerHash: "sha256:pr-pack-ledger",
        localEvidence: {
          durableMemoryAttempted: true,
          decisionCaptureAttempted: true,
          serverSide: true,
        },
        calibration: {
          status: "sample_unreviewed",
          sampleSize: 1,
          hardGateReady: false,
          notes: ["PR Answer Pack sample is review-pending."],
        },
        caveats: ["PR Answer Pack producer evidence remains review-pending."],
      },
      null,
      2
    ),
    "utf8"
  );

  const result = runCli(["workflow", "producer-report", "--min-review-samples", "2", "--json"], {
    cwd: dir,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.version, PRODUCER_LOOP_REPORT_VERSION);
  assert.equal(report.source.directory, PRODUCER_LOOP_RELATIVE_DIR);
  assert.equal(report.source.localOnly, true);
  assert.equal(report.adoption.status, "active");
  assert.equal(report.adoption.artifactCount, 2);
  assert.deepEqual([...report.adoption.producerKinds].sort(), [
    "pr_answer_pack_decision_capture",
    "workflow_phase_commit",
  ]);
  assert.deepEqual(report.adoption.workflowIds, ["producer-report-workflow"]);
  assert.equal(report.calibration.status, "insufficient_samples");
  assert.equal(report.calibration.sampleSize, 2);
  assert.equal(report.calibration.reviewedSampleSize, 0);
  assert.equal(report.calibration.rejectedSampleSize, 0);
  assert.equal(report.calibration.unreviewedSampleSize, 2);
  assert.equal(report.calibration.minReviewSampleSize, 2);
  assert.equal(report.calibration.hardGateReady, false);
  assert.equal(report.reasonCodes.counts.producer_loop_v0, 2);
  assert.equal(report.reasonCodes.counts.pr_answer_pack_decision_capture, 1);
  assert.match(report.latestArtifact.relativePath, /^\.snipara\/producer-loop\//);
  assert.equal(report.invalidArtifacts.length, 0);

  const reviewResult = runCli(
    [
      "workflow",
      "producer-review",
      "--artifact",
      "producer-pr-answer-pack",
      "--outcome",
      "useful",
      "--reviewer",
      "alice",
      "--note",
      "Evidence matched the PR Answer Pack",
      "--json",
    ],
    {
      cwd: dir,
    }
  );

  assert.equal(reviewResult.status, 0, reviewResult.stderr || reviewResult.stdout);
  const review = JSON.parse(reviewResult.stdout);
  assert.equal(review.artifactId, "producer-pr-answer-pack");
  assert.equal(review.review.status, "sample_reviewed");
  assert.equal(review.review.outcome, "useful");
  assert.equal(review.review.reviewer, "alice");
  assert.equal(review.calibration.hardGateReady, false);

  const reviewedArtifact = JSON.parse(fs.readFileSync(review.path, "utf8"));
  assert.equal(reviewedArtifact.calibration.status, "sample_reviewed");
  assert.equal(reviewedArtifact.review.outcome, "useful");

  const reviewedReportResult = runCli(
    ["workflow", "producer-report", "--min-review-samples", "1", "--json"],
    {
      cwd: dir,
    }
  );

  assert.equal(
    reviewedReportResult.status,
    0,
    reviewedReportResult.stderr || reviewedReportResult.stdout
  );
  const reviewedReport = JSON.parse(reviewedReportResult.stdout);
  assert.equal(reviewedReport.calibration.status, "reviewable_sample_set");
  assert.equal(reviewedReport.calibration.sampleSize, 2);
  assert.equal(reviewedReport.calibration.reviewedSampleSize, 1);
  assert.equal(reviewedReport.calibration.rejectedSampleSize, 0);
  assert.equal(reviewedReport.calibration.unreviewedSampleSize, 1);
  assert.equal(reviewedReport.calibration.reviewOutcomes.useful, 1);
  assert.equal(reviewedReport.calibration.hardGateReady, false);
});

test("workflow producer-report groups attributed receipts by worker and category", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-worker-trust-report-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const executionDir = path.join(dir, ".snipara", "orchestrator", "executions");
  const reviewDir = path.join(dir, ".snipara", "orchestrator", "reviews");
  fs.mkdirSync(executionDir, { recursive: true });
  fs.mkdirSync(reviewDir, { recursive: true });
  const receiptRefs = {
    handoffReceiptId: "handoff-docs",
    claimId: "claim-docs",
    proofReceiptIds: ["proof-docs"],
    outcomeReceiptId: "outcome-docs",
    brainUpdateReceiptId: "brain-docs",
  };
  fs.writeFileSync(
    path.join(executionDir, "receipt-docs.json"),
    JSON.stringify({
      schemaVersion: "snipara.gated_worker_execution_receipt.v1",
      receiptId: "receipt-docs",
      recordedAt: "2026-07-13T10:00:00.000Z",
      status: "completed_review_pending",
      reviewStatus: "review_pending",
      workerId: "local-docs-v0",
      workCategory: "docs_low_risk",
      routingCardRef: "routing-card-sha256:docs",
      workflowFingerprint: "workflow-shape-sha256:docs",
      executionActor: "worker",
      workersSpawned: 1,
      receiptRefs,
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(executionDir, "receipt-code.json"),
    JSON.stringify({
      schemaVersion: "snipara.gated_worker_execution_receipt.v1",
      receiptId: "receipt-code",
      recordedAt: "2026-07-13T10:01:00.000Z",
      status: "completed_review_pending",
      reviewStatus: "review_pending",
      workerId: "local-docs-v0",
      workCategory: "code_shared",
      routingCardRef: "routing-card-sha256:code",
      workflowFingerprint: "workflow-shape-sha256:code",
      executionActor: "worker",
      workersSpawned: 1,
      receiptRefs: { proofReceiptIds: [] },
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(reviewDir, "review-docs.json"),
    JSON.stringify({
      schemaVersion: "snipara.gated_worker_execution_review.v0",
      receiptId: "receipt-docs",
      passed: true,
      reviewStatus: "accepted",
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(reviewDir, "review-code.json"),
    JSON.stringify({
      schemaVersion: "snipara.gated_worker_execution_review.v0",
      receiptId: "receipt-code",
      passed: false,
      reviewStatus: "blocked",
    }),
    "utf8"
  );

  const result = runCli(["workflow", "producer-report", "--min-review-samples", "2", "--json"], {
    cwd: dir,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.workerReceipts.sampleSize, 2);
  assert.equal(report.workerReceipts.invalidArtifacts.length, 0);
  assert.equal(report.workerTrust.length, 2);
  const docs = report.workerTrust.find((row) => row.workCategory === "docs_low_risk");
  const code = report.workerTrust.find((row) => row.workCategory === "code_shared");
  assert.equal(docs.workerId, "local-docs-v0");
  assert.equal(docs.state, "probation_supervised");
  assert.equal(docs.reviewedSampleSize, 1);
  assert.equal(docs.verifiedSampleSize, 1);
  assert.equal(docs.incompleteReceiptSampleSize, 0);
  assert.equal(docs.hardGateReady, false);
  assert.deepEqual(docs.workflowFingerprints, ["workflow-shape-sha256:docs"]);
  assert.equal(code.blockedSampleSize, 1);
  assert.equal(code.incompleteReceiptSampleSize, 1);
  assert.match(code.nextRequired.join(" "), /complete receipt families/);
  assert.equal(code.hardGateReady, false);
});

test("workflow producer-triage emits decision requests and decide applies producer review", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-decisions-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "workflow", "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v2",
        workflowId: "decision-request-workflow",
        goal: "Create decision request sample",
        status: "active",
        currentPhaseId: "request",
        planSource: "inline",
        createdAt: "2026-05-29T08:00:00.000Z",
        updatedAt: "2026-05-29T08:00:00.000Z",
        phases: [
          {
            id: "request",
            title: "Request review",
            query: "Create a local producer sample",
            status: "in_progress",
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const commitResult = runCli(
    [
      "workflow",
      "phase-commit",
      "request",
      "--summary",
      "Created one producer sample for decision triage",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
      },
      nodeArgs: ["-r", preloadPath],
    }
  );
  assert.equal(commitResult.status, 0, commitResult.stderr || commitResult.stdout);

  const triageResult = runCli(["workflow", "producer-triage", "--json"], { cwd: dir });
  assert.equal(triageResult.status, 0, triageResult.stderr || triageResult.stdout);
  const triage = JSON.parse(triageResult.stdout);
  assert.equal(triage.write.status, "written");
  assert.equal(triage.request.schemaVersion, "snipara.decision_request.v0");
  assert.equal(triage.request.decision, "accept_triage_batch");
  assert.equal(triage.request.evidence.applyPath, "workflow producer-review");
  assert.equal(triage.request.evidence.items.length, 1);
  assert.equal(triage.request.evidence.items[0].ref, triage.request.evidence.refs[0]);
  assert.match(triage.request.evidence.items[0].title, /decision-request-workflow/);
  assert.match(
    triage.request.evidence.items[0].summary,
    /Created one producer sample for decision triage/
  );

  const decisionsResult = runCli(["workflow", "decisions", "--json"], { cwd: dir });
  assert.equal(decisionsResult.status, 0, decisionsResult.stderr || decisionsResult.stdout);
  const decisions = JSON.parse(decisionsResult.stdout);
  assert.equal(decisions.pendingCount, 1);
  assert.equal(decisions.requests[0].requestId, triage.request.requestId);
  assert.equal(decisions.requests[0].evidence.items[0].ref, triage.request.evidence.refs[0]);

  const decideResult = runCli(
    [
      "workflow",
      "decide",
      triage.request.requestId,
      "--choose",
      "accept_all",
      "--reviewer",
      "alice",
      "--note",
      "spot checked",
      "--json",
    ],
    { cwd: dir }
  );
  assert.equal(decideResult.status, 0, decideResult.stderr || decideResult.stdout);
  const resolved = JSON.parse(decideResult.stdout);
  assert.equal(resolved.response.choice, "accept_all");
  assert.match(resolved.response.appliedActions[0], /workflow producer-review/);
  assert.equal(fs.readdirSync(path.join(dir, ".snipara", "decisions", "pending")).length, 0);
  assert.equal(fs.readdirSync(path.join(dir, ".snipara", "decisions", "resolved")).length, 1);

  const reportResult = runCli(["workflow", "producer-report", "--json"], { cwd: dir });
  assert.equal(reportResult.status, 0, reportResult.stderr || reportResult.stdout);
  const report = JSON.parse(reportResult.stdout);
  assert.equal(report.calibration.reviewedSampleSize, 1);
  assert.equal(report.artifacts[0].reviewer, "alice");
});

test("workflow phase-commit advances local state when hosted commit times out", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-phase-fallback-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".snipara", "workflow", "current.json"),
    JSON.stringify(
      {
        schemaVersion: "snipara.workflow.v2",
        workflowId: "companion-phase-fallback",
        goal: "Keep local workflow moving",
        status: "active",
        currentPhaseId: "verify",
        planSource: "inline",
        createdAt: "2026-05-29T08:00:00.000Z",
        updatedAt: "2026-05-29T08:00:00.000Z",
        phases: [
          {
            id: "verify",
            title: "Verify fallback",
            query: "Verify fallback",
            status: "in_progress",
          },
        ],
      },
      null,
      2
    ),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const journalLog = path.join(dir, "workflow-journal.jsonl");
  const teamSyncState = createEmptyTeamSyncState(new Date("2026-05-29T08:00:00.000Z"));
  teamSyncState.work.push(
    buildTeamSyncStartWorkRecord({
      summary: "Keep local workflow moving",
      files: ["packages/cli/src/commands/workflows.ts"],
      now: new Date("2026-05-29T08:05:00.000Z"),
    })
  );
  saveTeamSyncState(teamSyncState, dir);

  const result = runCli(
    [
      "workflow",
      "phase-commit",
      "verify",
      "--summary",
      "Verified local fallback after hosted timeout",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
        SNIPARA_TEST_JOURNAL_LOG: journalLog,
        SNIPARA_TEST_PHASE_COMMIT_TIMEOUT: "always",
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.commit.hosted_phase_commit.status, "error");
  assert.equal(payload.commit.local_phase_commit.status, "local_fallback");
  assert.equal(payload.teamSyncCompletedWork.length, 1);
  assert.equal(payload.teamSyncCompletedWork[0].summary, "Keep local workflow moving");

  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.status, "completed");
  assert.equal(current.phases[0].status, "completed");
  assert.equal(current.lastCommit.category, "phase-commit");
  const teamSyncStateAfter = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "team-sync", "session.json"), "utf8")
  );
  assert.equal(teamSyncStateAfter.work[0].status, "completed");
  assert.match(
    teamSyncStateAfter.work[0].completionReason,
    /Workflow companion-phase-fallback completed after phase verify phase-commit/
  );

  const logged = fs
    .readFileSync(journalLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(logged.length, 1);
  assert.match(logged[0].text, /Verified local fallback after hosted timeout/);
});

test("workflow runtime-checkpoint records local context pack receipts without hosted auth", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-context-pack-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir);
  const packed = packContext({
    cwd: dir,
    content: "runtime log output\nline 2\n",
    kind: "log",
    label: "runtime log",
    source: "sandbox validation",
    now: new Date("2026-06-19T08:45:00.000Z"),
  });

  const result = runCli(
    [
      "workflow",
      "runtime-checkpoint",
      "verify",
      "--summary",
      "Captured runtime log",
      "--context-pack",
      packed.record.id,
      "--json",
    ],
    { cwd: dir, env: { HOME: fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-home-")) } }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.runtime_checkpoint.contextPackReceipts.length, 1);
  assert.equal(payload.runtime_checkpoint.contextPackReceipts[0].pack_id, packed.record.id);
  assert.deepEqual(payload.runtime_checkpoint.artifacts, [`context-pack:${packed.record.id}`]);
  assert.equal(payload.hosted_event, null);

  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  const checkpoint = current.runtime.sandbox.bindings[0].lastCheckpoint;
  assert.equal(checkpoint.contextPackReceipts[0].content_uploaded, false);
  assert.equal(
    JSON.stringify(checkpoint.contextPackReceipts).includes("runtime log output"),
    false
  );
});

function managedJudgmentFixture(cardOverrides = {}) {
  const generatedAt = "2026-07-18T10:00:00.000Z";
  return {
    version: "snipara.workflow.judgment.v1",
    generatedAt,
    runEnvelope: {
      version: "project-intelligence.judgment-run-envelope.v1",
      runId: "judgment-run:test",
      identitySource: "generated",
      startedAt: generatedAt,
    },
    brief: {
      version: "project-intelligence-brief-v1",
      generatedAt,
      servedJudgmentId: "served_test",
      task: "Test judgment autonomy",
      changedFiles: ["src/app.ts"],
      recentFiles: [],
      errors: [],
      suggestedCommands: [],
    },
    card: {
      version: "project-intelligence.judgment-card.v1",
      generatedAt,
      target: { changedFiles: ["src/app.ts"] },
      score: 80,
      band: "high",
      state: "watch",
      canProceed: "yes",
      summary: "Proceed with watch",
      reasons: [],
      requiredActions: [],
      advisories: [],
      advisorRecommendations: [],
      evidence: [],
      caveats: [],
      ...cardOverrides,
    },
    responses: [],
  };
}

test("managed workflow policy auto-accepts only info and watch recommendations", () => {
  const judgment = managedJudgmentFixture({
    advisorRecommendations: ["info", "watch", "risk", "block"].map((severity) => ({
      id: `advisor:${severity}`,
      source: "test",
      severity,
      title: `${severity} recommendation`,
      reasonCodes: [`advisor_${severity}`],
      recommendedVerification: [],
    })),
  });

  const created = applyManagedWorkflowPolicyAutoResponses(judgment, judgment.generatedAt);

  assert.deepEqual(
    created.map((response) => [response.recommendationId, response.source, response.decision]),
    [
      ["advisor:info", "policy_auto", "accepted"],
      ["advisor:watch", "policy_auto", "accepted"],
    ]
  );
  assert.equal(judgment.responses.length, 2);
  const resolution = deriveManagedWorkflowJudgmentResolution(judgment);
  assert.equal(resolution.state, "blocked");
  assert.deepEqual(resolution.pendingExplicitRecommendationIds, ["advisor:risk", "advisor:block"]);
  assert.ok(resolution.hardBlockerCodes.includes("pending_block_recommendation"));
});

test("managed workflow evidence can resolve a verification-only blocked card without mutating it", () => {
  const judgment = managedJudgmentFixture({
    score: 40,
    band: "blocked",
    state: "blocked",
    canProceed: "block",
    reasons: [
      {
        code: "code_impact_high_risk",
        severity: "critical",
        message: "Code impact reports critical risk.",
        points: 35,
        source: "code_impact",
      },
    ],
    requiredActions: [
      {
        type: "inspect",
        title: "Inspect code impact blast radius",
        severity: "critical",
      },
    ],
  });

  const resolution = deriveManagedWorkflowJudgmentResolution(judgment, {
    outcome: "completed",
    evidence: [
      {
        source: "manual",
        label: "code impact inspected against the current diff",
        status: "passed",
      },
    ],
  });

  assert.equal(resolution.state, "ready");
  assert.equal(resolution.canProceed, "yes");
  assert.equal(resolution.originalCard.state, "blocked");
  assert.equal(judgment.card.state, "blocked");

  const unrelatedProof = deriveManagedWorkflowJudgmentResolution(judgment, {
    outcome: "completed",
    evidence: [{ source: "test", label: "unit tests", status: "passed" }],
  });
  assert.equal(unrelatedProof.state, "proof_required");
  assert.deepEqual(unrelatedProof.evidence.unsatisfiedRequiredActions, [
    "Inspect code impact blast radius",
  ]);
});

test("managed workflow hard blockers and failed evidence never auto-resolve", () => {
  const guardBlocked = managedJudgmentFixture({
    state: "blocked",
    canProceed: "block",
    reasons: [
      {
        code: "guard_blocked",
        severity: "critical",
        message: "Collaboration guard blocked.",
        points: 100,
        source: "collaboration_guard",
      },
    ],
    requiredActions: [
      {
        type: "resolve_blocker",
        title: "Resolve collaboration guard blocker",
        severity: "critical",
      },
    ],
  });
  const guardResolution = deriveManagedWorkflowJudgmentResolution(guardBlocked, {
    outcome: "completed",
    evidence: [{ source: "guard", label: "guard rerun", status: "passed" }],
  });
  assert.equal(guardResolution.state, "blocked");
  assert.ok(guardResolution.hardBlockerCodes.includes("guard_blocked"));
  assert.ok(guardResolution.hardBlockerCodes.includes("required_action_resolve_blocker"));

  const failedCheck = managedJudgmentFixture({
    state: "proof_required",
    canProceed: "review",
    requiredActions: [
      { type: "run_check", title: "Run workflow tests", command: "pnpm test", severity: "high" },
    ],
  });
  const failedResolution = deriveManagedWorkflowJudgmentResolution(failedCheck, {
    outcome: "completed",
    evidence: [{ source: "test", label: "pnpm test", status: "failed" }],
  });
  assert.equal(failedResolution.state, "blocked");
  assert.ok(failedResolution.hardBlockerCodes.includes("failed_verification_evidence"));
});

test("managed workflow serves a judgment, allows an explicit override, and enriches one receipt through closeout", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-judgment-loop-"));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const app = true;\n", "utf8");
  const planFile = path.join(dir, "workflow-plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "full",
      steps: [
        {
          id: "implement",
          title: "Implement judgment loop",
          query: "Implement judgment loop",
          files: ["src/app.ts"],
        },
      ],
    }),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const receiptLog = path.join(dir, "advisor-receipts.jsonl");
  const recommendationId = "advisor:verification:managed-workflow";
  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
    SNIPARA_TEST_ADVISOR_RECEIPT_LOG: receiptLog,
    SNIPARA_TEST_WORKFLOW_JUDGMENT: JSON.stringify({
      servedJudgmentId: "served_workflow_1",
      advisorRecommendations: [
        {
          id: recommendationId,
          source: "verification",
          severity: "watch",
          title: "Add managed workflow proof",
          rationale: "The workflow needs explicit verification evidence.",
          reasonCodes: ["managed_workflow_proof"],
          recommendedVerification: ["Run the workflow tests."],
          expectedBehaviorChange: "Add a test gate before closeout.",
        },
      ],
    }),
  };
  const run = (args) => runCli(args, { cwd: dir, env, nodeArgs: ["--require", preloadPath] });

  const started = run([
    "workflow",
    "start",
    "--goal",
    "Ship managed workflow judgment receipts",
    "--plan-file",
    planFile,
    "--json",
  ]);
  assert.equal(started.status, 0, started.stderr || started.stdout);

  const judged = run(["workflow", "judgment", "--json"]);
  assert.equal(judged.status, 0, judged.stderr || judged.stdout);
  const judgmentPayload = JSON.parse(judged.stdout);
  assert.equal(judgmentPayload.judgment.brief.servedJudgmentId, "served_workflow_1");
  assert.equal(judgmentPayload.judgment.card.advisorRecommendations.length, 1);
  assert.equal(judgmentPayload.judgment.responses.length, 1);
  assert.equal(judgmentPayload.judgment.responses[0].source, "policy_auto");

  const responded = run([
    "workflow",
    "judgment-respond",
    recommendationId,
    "--decision",
    "modified",
    "--plan-before",
    "Implement\nClose",
    "--plan-after",
    "Implement\nRun workflow tests\nClose",
    "--json",
  ]);
  assert.equal(responded.status, 0, responded.stderr || responded.stdout);
  assert.equal(JSON.parse(responded.stdout).response.initialReceipt.status, "recorded");

  const phaseCommitted = run([
    "workflow",
    "phase-commit",
    "implement",
    "--summary",
    "Implemented and tested the managed judgment loop",
    "--evidence",
    "passed:pnpm --filter snipara-companion test",
    "--files",
    "src/app.ts",
    "--json",
  ]);
  assert.equal(phaseCommitted.status, 0, phaseCommitted.stderr || phaseCommitted.stdout);
  assert.equal(
    JSON.parse(phaseCommitted.stdout.slice(phaseCommitted.stdout.indexOf("{"))).judgmentReceipts[0]
      .status,
    "recorded"
  );

  const finalArgs = [
    "workflow",
    "final-commit",
    "--summary",
    "Released the managed judgment loop",
    "--why",
    "Make advisor influence observable in normal managed work",
    "--evidence",
    "passed:production workflow smoke",
    "--files",
    "src/app.ts",
    "--json",
  ];
  const statePath = path.join(dir, ".snipara", "workflow", "current.json");
  const beforeFinal = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const refusedFinal = run(finalArgs);
  assert.notEqual(refusedFinal.status, 0);
  assert.match(refusedFinal.stderr || refusedFinal.stdout, /Resolve code impact applicability/);
  const afterRefusal = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(afterRefusal.status, beforeFinal.status);
  assert.deepEqual(afterRefusal.lastCommit, beforeFinal.lastCommit);
  assert.ok(
    afterRefusal.judgment.resolution.evidence.unsatisfiedRequiredActions.includes(
      "Resolve code impact applicability"
    )
  );
  assert.equal(fs.readFileSync(receiptLog, "utf8").trim().split("\n").length, 2);

  for (const evidence of ["passed:code impact", "passed:code impact applicability inspection"]) {
    const refusedLabel = run([...finalArgs, "--evidence", evidence]);
    assert.notEqual(
      refusedLabel.status,
      0,
      "Free-text impact evidence cannot repair the captured applicability gap"
    );
    const stillPending = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.equal(stillPending.status, beforeFinal.status);
    assert.deepEqual(stillPending.lastCommit, beforeFinal.lastCommit);
    assert.ok(
      stillPending.judgment.resolution.evidence.unsatisfiedRequiredActions.includes(
        "Resolve code impact applicability"
      )
    );
    assert.equal(fs.readFileSync(receiptLog, "utf8").trim().split("\n").length, 2);
  }

  // Repair the actual public producer, then refresh the immutable judgment.
  env.SNIPARA_TEST_COMPLETE_CODE_IMPACT = "1";
  const refreshed = run(["workflow", "judgment", "--refresh", "--json"]);
  assert.equal(refreshed.status, 0, refreshed.stderr || refreshed.stdout);
  assert.equal(
    JSON.parse(refreshed.stdout).judgment.card.requiredActions.some(
      (action) => action.title === "Resolve code impact applicability"
    ),
    false
  );
  const respondedAfterRefresh = run([
    "workflow",
    "judgment-respond",
    recommendationId,
    "--decision",
    "modified",
    "--plan-before",
    "Implement\nClose",
    "--plan-after",
    "Implement\nRun workflow tests\nClose",
    "--json",
  ]);
  assert.equal(
    respondedAfterRefresh.status,
    0,
    respondedAfterRefresh.stderr || respondedAfterRefresh.stdout
  );

  const finalized = run([
    ...finalArgs,
    "--evidence",
    "passed:code impact applicability inspection",
  ]);
  assert.equal(finalized.status, 0, finalized.stderr || finalized.stdout);
  const finalPayload = JSON.parse(finalized.stdout.slice(finalized.stdout.indexOf("{")));
  assert.equal(finalPayload.judgmentReceipts[0].status, "recorded");

  const calls = fs
    .readFileSync(receiptLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(calls.length, 4);
  assert.deepEqual(
    calls.map((call) => [call.recommendation.id, call.agentDecision]),
    [
      [recommendationId, "modified"],
      [recommendationId, "modified"],
      [recommendationId, "modified"],
      [recommendationId, "modified"],
    ]
  );
  assert.deepEqual(
    calls.map((call) => call.metadata.advisorInfluenceLifecycle.state),
    ["applied", "verified", "applied", "verified"]
  );
  assert.equal(
    calls[0].metadata.receiptAutomation.trigger,
    "snipara-companion workflow judgment-respond"
  );
  assert.equal(
    calls[1].metadata.receiptAutomation.trigger,
    "snipara-companion workflow phase-commit"
  );
  assert.equal(
    calls[2].metadata.receiptAutomation.trigger,
    "snipara-companion workflow judgment-respond"
  );
  assert.equal(
    calls[3].metadata.receiptAutomation.trigger,
    "snipara-companion workflow final-commit"
  );
  assert.equal(calls[3].metadata.source, "snipara-companion:workflow");
  assert.ok(calls[3].verificationExecuted.length >= 2);

  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.status, "completed");
  assert.equal(current.judgment.responses[0].decision, "modified");
  assert.equal(current.judgment.responses[0].source, "explicit");
  assert.equal(current.judgment.responseHistory[0].source, "policy_auto");
  assert.equal(current.judgmentHistory.length, 1);
  const originalJudgment = current.judgmentHistory[0];
  assert.equal(originalJudgment.responses[0].decision, "modified");
  assert.ok(
    originalJudgment.card.requiredActions.some(
      (action) => action.title === "Resolve code impact applicability"
    )
  );
  assert.equal(originalJudgment.responses[0].outcomeReceipts.length, 1);
  assert.equal(current.judgment.responses[0].outcomeReceipts.length, 1);
  assert.equal(
    originalJudgment.responses[0].outcomeReceipts[0].verification.evidence.some(
      (item) => item.status === "passed" && item.label === "pnpm --filter snipara-companion test"
    ),
    true
  );
  assert.equal(current.judgment.responses[0].closeoutReceipt.status, "recorded");
  const finalReceipt = current.judgment.responses[0].outcomeReceipts.find((receipt) =>
    receipt.sourceRef.endsWith(":final")
  );
  const finalEvidence = finalReceipt.verification.evidence;
  assert.ok(
    finalEvidence.some(
      (item) => item.status === "passed" && item.label === "production workflow smoke"
    )
  );
  assert.ok(
    finalEvidence.some(
      (item) =>
        item.status === "passed" &&
        item.source === "manual" &&
        item.label === "code impact applicability inspection"
    )
  );
});

test("managed workflow judgment refresh archives the prior immutable card and responses", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-judgment-refresh-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  const preloadPath = writeWorkflowPreload(dir);
  const recommendationId = "advisor:refresh-watch";
  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
    SNIPARA_TEST_WORKFLOW_JUDGMENT: JSON.stringify({
      servedJudgmentId: "served_refresh",
      advisorRecommendations: [
        {
          id: recommendationId,
          source: "verification",
          severity: "watch",
          title: "Review workflow proof",
          reasonCodes: ["workflow_watch"],
          recommendedVerification: ["Run tests"],
        },
      ],
    }),
  };
  const run = (args) => runCli(args, { cwd: dir, env, nodeArgs: ["--require", preloadPath] });

  assert.equal(
    run(["workflow", "start", "--goal", "Refresh a managed judgment", "--json"]).status,
    0
  );
  assert.equal(run(["workflow", "judgment", "--json"]).status, 0);
  assert.equal(
    run(["workflow", "judgment-respond", recommendationId, "--decision", "accepted", "--json"])
      .status,
    0
  );

  const refreshed = run(["workflow", "judgment", "--refresh", "--json"]);
  assert.equal(refreshed.status, 0, refreshed.stderr || refreshed.stdout);
  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.judgmentHistory.length, 1);
  assert.equal(current.judgmentHistory[0].responses[0].source, "explicit");
  assert.equal(
    current.judgment.card.generatedAt,
    JSON.parse(refreshed.stdout).judgment.card.generatedAt
  );
  assert.equal(current.judgment.responses[0].source, "policy_auto");
});

for (const [phaseStatus, taskStatus] of [
  ["blocked", "completed"],
  ["pending", "completed"],
  ["in_progress", "completed"],
  ["completed", "blocked"],
  ["completed", "pending"],
  ["completed", "in_progress"],
]) {
  test(`final-commit rejects ${phaseStatus} phase / ${taskStatus} task without context requests`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-final-incomplete-"));
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    writeWorkflowState(dir, { completed: true });
    const statePath = path.join(dir, ".snipara", "workflow", "current.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    state.status = "active";
    state.currentPhaseId = "verify";
    state.phases[1].status = phaseStatus;
    state.phases[1].tasks = [
      {
        id: "verify-check",
        title: "Verify check",
        query: "Verify check",
        status: taskStatus,
        attempt: 2,
        maxAttempts: 3,
        attemptHistory: [{ attempt: 1, outcome: "blocked", summary: "Missing proof" }],
      },
    ];
    const before = JSON.stringify(state, null, 2);
    fs.writeFileSync(statePath, before, "utf8");
    const commitLog = path.join(dir, "workflow-commit.jsonl");
    const result = runCli(
      ["workflow", "final-commit", "--summary", "Must remain unresolved", "--json"],
      {
        cwd: dir,
        nodeArgs: ["-r", writeWorkflowPreload(dir)],
        env: {
          SNIPARA_API_KEY: "test-key",
          SNIPARA_PROJECT_ID: "project_1",
          SNIPARA_API_URL: "https://api.example.test",
          SNIPARA_TEST_COMMIT_LOG: commitLog,
        },
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Phase 'verify' must complete its tasks before final completion/);
    assert.equal(fs.readFileSync(statePath, "utf8"), before);
    assert.equal(fs.existsSync(commitLog), false);
    assert.equal(fs.existsSync(path.join(dir, FINAL_COMMIT_REPORT_RELATIVE_PATH)), false);
  });
}

test("final-commit accepts completed and explicitly skipped work without context requests", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-final-skipped-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir, { completed: true });
  const statePath = path.join(dir, ".snipara", "workflow", "current.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.phases[1].status = "skipped";
  state.phases[1].tasks = [
    {
      id: "verify-check",
      title: "Verify check",
      query: "Verify check",
      status: "skipped",
      attempt: 2,
      maxAttempts: 3,
    },
  ];
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
  const result = runCli(["workflow", "final-commit", "--summary", "All work resolved", "--json"], {
    cwd: dir,
    nodeArgs: ["-r", writeWorkflowPreload(dir)],
    env: {
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "project_1",
      SNIPARA_API_URL: "https://api.example.test",
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const current = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(current.status, "completed");
  assert.equal(current.phases[1].tasks[0].status, "skipped");
  assert.equal(current.phases[1].tasks[0].attempt, 2);
});

test("final-commit can record a partial outcome without erasing unresolved task history", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-final-partial-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir);
  const statePath = path.join(dir, ".snipara", "workflow", "current.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.phases[1].status = "blocked";
  state.phases[1].tasks = [
    {
      id: "verify-check",
      title: "Verify check",
      query: "Verify check",
      status: "blocked",
      attempt: 2,
      maxAttempts: 3,
      recoveryTaskId: "recover-proof",
      lastError: "Missing proof",
      attemptHistory: [{ attempt: 1, outcome: "blocked", summary: "Missing proof" }],
    },
  ];
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
  const result = runCli(
    [
      "workflow",
      "final-commit",
      "--summary",
      "Proof still missing",
      "--outcome",
      "partial",
      "--json",
    ],
    {
      cwd: dir,
      nodeArgs: ["-r", writeWorkflowPreload(dir)],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.example.test",
      },
    }
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const current = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(current.status, "blocked");
  assert.equal(current.phases[1].status, "blocked");
  assert.equal(current.phases[1].tasks[0].status, "blocked");
  assert.equal(current.phases[1].tasks[0].attempt, 2);
  assert.equal(current.phases[1].tasks[0].maxAttempts, 3);
  assert.equal(current.phases[1].tasks[0].recoveryTaskId, "recover-proof");
  assert.equal(current.phases[1].tasks[0].lastError, "Missing proof");
  assert.deepEqual(
    current.phases[1].tasks[0].attemptHistory,
    state.phases[1].tasks[0].attemptHistory
  );
});

test("final-commit without managed state retains its standalone handoff behavior", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-final-unmanaged-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const result = runCli(["final-commit", "--summary", "Completed standalone work", "--json"], {
    cwd: dir,
    nodeArgs: ["-r", writeWorkflowPreload(dir)],
    env: {
      SNIPARA_API_KEY: "test-key",
      SNIPARA_PROJECT_ID: "project_1",
      SNIPARA_API_URL: "https://api.example.test",
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).commit.team_sync_handoff.status, "created");
  assert.equal(fs.existsSync(path.join(dir, ".snipara", "workflow", "current.json")), false);
});

test("final-commit still requires explicit authority for a risk recommendation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-judgment-required-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  writeWorkflowState(dir, { completed: true });
  const statePath = path.join(dir, ".snipara", "workflow", "current.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.judgment = {
    version: "snipara.workflow.judgment.v1",
    generatedAt: "2026-07-18T10:00:00.000Z",
    runEnvelope: {
      version: "project-intelligence.judgment-run-envelope.v1",
      runId: "judgment-run:test",
      identitySource: "generated",
      startedAt: "2026-07-18T10:00:00.000Z",
    },
    brief: {
      version: "project-intelligence-brief-v1",
      generatedAt: "2026-07-18T10:00:00.000Z",
      servedJudgmentId: "served_required",
      task: state.goal,
      changedFiles: [],
      recentFiles: [],
      errors: [],
      suggestedCommands: [],
    },
    card: {
      version: "project-intelligence.judgment-card.v1",
      generatedAt: "2026-07-18T10:00:00.000Z",
      target: { changedFiles: [] },
      score: 80,
      band: "high",
      state: "watch",
      canProceed: "review",
      summary: "Explicit response required",
      reasons: [],
      requiredActions: [],
      advisories: [],
      advisorRecommendations: [
        {
          id: "advisor:required",
          source: "verification",
          severity: "risk",
          title: "Review verification",
          reasonCodes: ["verification_required"],
          recommendedVerification: ["Run tests"],
        },
      ],
      evidence: [],
      caveats: [],
    },
    responses: [],
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

  const result = runCli(
    ["workflow", "final-commit", "--summary", "Do not infer a response", "--json"],
    { cwd: dir }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /pending_risk_recommendation|Pending authority/i);
});

test("final-commit auto-handles a legacy watch recommendation and persists its audit source", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-judgment-auto-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  writeWorkflowState(dir, { completed: true });
  const statePath = path.join(dir, ".snipara", "workflow", "current.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.judgment = managedJudgmentFixture({
    advisorRecommendations: [
      {
        id: "advisor:legacy-watch",
        source: "verification",
        severity: "watch",
        title: "Keep an eye on workflow proof",
        reasonCodes: ["workflow_watch"],
        recommendedVerification: ["Run tests"],
      },
    ],
  });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
  const preloadPath = writeWorkflowPreload(dir);

  const result = runCli(
    [
      "workflow",
      "final-commit",
      "--summary",
      "Close a low-risk watched workflow",
      "--evidence",
      "passed:workflow tests",
      "--json",
    ],
    {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.example.test",
      },
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const current = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(current.judgment.responses[0].source, "policy_auto");
  assert.equal(current.judgment.responses[0].decision, "accepted");
  assert.equal(current.judgment.resolution.canProceed, "yes");
  assert.equal(current.judgment.resolution.originalCard.state, "watch");
});

test("final-commit surfaces the backend Team Sync handoff invariant", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-final-commit-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir, { completed: true });
  const preloadPath = writeWorkflowPreload(dir);
  const commitLog = path.join(dir, "workflow-commit.jsonl");
  const whyCaptureLog = path.join(dir, "workflow-final-why-capture.jsonl");

  const result = runCli(
    [
      "final-commit",
      "--summary",
      "Closed the managed workflow",
      "--decision",
      "Keep final rationale on the handoff commit",
      "--why",
      "Make closeout memory status explicit without auto-approving rationale",
      "--alternative",
      "Send a second Why Capture request",
      "--constraint",
      "Keep the candidate review-pending",
      "--observed-outcome",
      "One hosted response contains the handoff and candidate",
      "--evidence",
      "passed:pnpm --filter snipara-companion test",
      "--evidence",
      "not-run:production smoke",
      "--risk",
      "Published package still needs registry verification",
      "--next-step",
      "Publish and verify the package",
      "--files",
      "packages/cli/src/commands/workflows.ts",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
        SNIPARA_TEST_COMMIT_LOG: commitLog,
        SNIPARA_TEST_WHY_CAPTURE_LOG: whyCaptureLog,
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.commit.team_sync_handoff.status, "created");
  assert.equal(payload.commit.team_sync_handoff.memory_id, "mem_handoff");
  assert.equal(payload.whyCapture.status, "captured");
  assert.equal(payload.whyCapture.sourceKind, "final_commit");
  assert.equal(payload.report.version, FINAL_COMMIT_REPORT_VERSION);
  assert.equal(payload.report.rationale.status, "provided");
  assert.equal(payload.report.evidence.counts.passed, 1);
  assert.equal(payload.report.evidence.counts.not_run, 1);
  assert.equal(payload.report.retainedDecisions.status, "confirmed");
  assert.equal(payload.report.retainedDecisions.items[0].memoryId, "mem_kept_decision");
  assert.equal(payload.report.pendingDecisions.status, "pending_review");
  assert.equal(payload.report.pendingDecisions.items[0].memoryId, "decision_pending_1");
  assert.ok(
    payload.report.notPersisted.items.some((item) => item.reason === "handoff_only_by_design")
  );
  assert.deepEqual(payload.report.closeout.risks, [
    "Published package still needs registry verification",
    "1 verification item(s) were not run.",
  ]);
  assert.equal(payload.report.closeout.nextStep, "Publish and verify the package");
  assert.equal(payload.reportArtifact.status, "written");
  assert.equal(payload.reportArtifact.relativePath, FINAL_COMMIT_REPORT_RELATIVE_PATH);
  assert.match(payload.reportArtifact.hash, /^sha256:/);
  assert.equal(fs.existsSync(whyCaptureLog), false);
  assert.equal(payload.producerLoopArtifact.status, "written");
  assert.equal(payload.producerLoopArtifact.schemaVersion, PRODUCER_LOOP_ARTIFACT_VERSION);
  assert.match(payload.producerLoopArtifact.relativePath, /^\.snipara\/producer-loop\//);
  const finalProducerArtifact = JSON.parse(
    fs.readFileSync(payload.producerLoopArtifact.path, "utf8")
  );
  assert.equal(finalProducerArtifact.schemaVersion, PRODUCER_LOOP_ARTIFACT_VERSION);
  assert.equal(finalProducerArtifact.producer.kind, "workflow_final_commit");
  assert.equal(finalProducerArtifact.producer.workflowId, "agentic-work");
  assert.deepEqual(finalProducerArtifact.producer.files, [
    "packages/cli/src/commands/workflows.ts",
  ]);
  assert.equal(finalProducerArtifact.ledger.version, "snipara.coding_intelligence_ledger.v0");
  assert.equal(finalProducerArtifact.calibration.hardGateReady, false);

  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.status, "completed");
  assert.equal(current.lastCommit.category, "final-commit");
  assert.equal(current.finalReport.version, FINAL_COMMIT_REPORT_VERSION);
  const savedReport = JSON.parse(
    fs.readFileSync(path.join(dir, FINAL_COMMIT_REPORT_RELATIVE_PATH), "utf8")
  );
  assert.equal(savedReport.version, FINAL_COMMIT_REPORT_VERSION);
  assert.equal(savedReport.pendingDecisions.items[0].reviewStatus, "PENDING");

  const logged = fs
    .readFileSync(commitLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(logged.length, 1);
  assert.equal(logged[0].category, "final-commit");
  assert.equal(logged[0].handoff_only, false);
  assert.equal(logged[0].task, "Ship companion continuity commands");
  assert.deepEqual(logged[0].persist_types, ["decision", "learning", "workflow"]);
  assert.deepEqual(logged[0].why, {
    decision: "Keep final rationale on the handoff commit",
    rationale: "Make closeout memory status explicit without auto-approving rationale",
    alternatives: ["Send a second Why Capture request"],
    constraints: ["Keep the candidate review-pending"],
    observed_outcome: "One hosted response contains the handoff and candidate",
  });
  assert.ok(logged[0].summary.length <= 1200);
  assert.deepEqual(logged[0].files_touched, ["packages/cli/src/commands/workflows.ts"]);
});

test("final-commit completes the matching local Team Sync work item", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-final-team-sync-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir, { completed: true });
  const teamSyncState = createEmptyTeamSyncState(new Date("2026-05-31T10:00:00.000Z"));
  teamSyncState.work.push(
    buildTeamSyncStartWorkRecord({
      summary: "Ship companion continuity commands",
      files: ["packages/cli/src/commands/workflows.ts"],
      now: new Date("2026-05-31T10:05:00.000Z"),
    }),
    buildTeamSyncStartWorkRecord({
      summary: "Promote unrelated frontend release",
      files: ["apps/web/src/app/page.tsx"],
      now: new Date("2026-05-31T10:06:00.000Z"),
    })
  );
  saveTeamSyncState(teamSyncState, dir);
  const preloadPath = writeWorkflowPreload(dir);

  const result = runCli(
    [
      "final-commit",
      "--summary",
      "Closed the managed workflow",
      "--files",
      "packages/cli/src/commands/workflows.ts",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.teamSyncCompletedWork.length, 1);
  assert.equal(payload.teamSyncCompletedWork[0].summary, "Ship companion continuity commands");

  const loaded = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "team-sync", "session.json"), "utf8")
  );
  assert.equal(loaded.work[0].status, "completed");
  assert.match(loaded.work[0].completionReason, /Workflow agentic-work completed by final-commit/);
  assert.equal(loaded.work[1].status, "active");
});

test("final-commit prints the seven closeout sections in stable order", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-final-report-text-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir, { completed: true });
  const preloadPath = writeWorkflowPreload(dir);

  const result = runCli(
    [
      "final-commit",
      "--summary",
      "Closed the workflow with a transparent report",
      "--why",
      "Operators need attributable closeout evidence",
      "--evidence",
      "passed:focused tests",
      "--next-step",
      "Verify the published package",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const headings = [
    "1. What changed",
    "2. Why",
    "3. Evidence",
    "4. Decisions kept",
    "5. Decisions proposed for review",
    "6. Not persisted",
    "7. Risks and next step",
  ];
  let previousIndex = -1;
  for (const heading of headings) {
    const index = result.stdout.indexOf(heading);
    assert.ok(index > previousIndex, `Expected '${heading}' after the previous section`);
    previousIndex = index;
  }
  assert.match(result.stdout, /\[passed\] focused tests/);
  assert.match(result.stdout, /\[PENDING\]/);
  assert.match(result.stdout, /handoff_only_by_design/);
});

test("final-commit keeps custom categories on the final handoff-only path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-final-category-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir, { completed: true });
  const preloadPath = writeWorkflowPreload(dir);
  const commitLog = path.join(dir, "workflow-commit.jsonl");

  const result = runCli(
    [
      "final-commit",
      "--summary",
      "Closed the managed workflow for release handoff validation",
      "--category",
      "release",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
        SNIPARA_TEST_COMMIT_LOG: commitLog,
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.lastCommit.category, "final-commit:release");

  const logged = fs
    .readFileSync(commitLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(logged.length, 1);
  assert.equal(logged[0].category, "final-commit:release");
  assert.equal(logged[0].handoff_only, true);
  assert.deepEqual(logged[0].persist_types, []);
});

test("final-commit writes local workflow and handoff fallback when hosted commit times out", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-final-fallback-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  writeWorkflowState(dir, { completed: true });
  const preloadPath = writeWorkflowPreload(dir);
  const commitLog = path.join(dir, "workflow-commit.jsonl");

  const result = runCli(
    [
      "final-commit",
      "--summary",
      "Closed the managed workflow after completing companion final commit timeout hardening.",
      "--files",
      "packages/cli/src/commands/workflows.ts",
      "--json",
    ],
    {
      cwd: dir,
      env: {
        SNIPARA_API_KEY: "snp-test",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.snipara.com",
        SNIPARA_SESSION_ID: "session_1",
        SNIPARA_AUTOMATION_CLIENT: "codex",
        SNIPARA_TEST_COMMIT_LOG: commitLog,
        SNIPARA_TEST_FINAL_COMMIT_TIMEOUT: "always",
      },
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.commit.team_sync_handoff.status, "local_fallback");
  assert.equal(payload.commit.hosted_final_commit.status, "error");
  assert.equal(payload.commit.hosted_final_commit.attempts.length, 2);

  const current = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8")
  );
  assert.equal(current.status, "completed");
  assert.equal(current.lastCommit.category, "final-commit");

  const teamSyncState = JSON.parse(
    fs.readFileSync(path.join(dir, ".snipara", "team-sync", "session.json"), "utf8")
  );
  assert.equal(teamSyncState.handoffs.length, 1);
  assert.equal(teamSyncState.handoffs[0].attention, "watch");
  assert.match(teamSyncState.handoffs[0].summary, /Closed the managed workflow/);

  const logged = fs
    .readFileSync(commitLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(logged.length, 2);
  assert.equal(logged[0].category, "final-commit");
  assert.equal(logged[0].handoff_only, true);
  assert.deepEqual(logged[0].persist_types, []);
  assert.ok(logged[0].summary.length <= 1200);
  assert.ok(logged[1].summary.length <= 600);
});

test("adaptive work routing remains recommendation-only and local-capable", () => {
  const adaptiveRouting = buildAdaptiveWorkRoutingRecommendation({
    query: "Reason with the main agent, then let a local worker code the docs update",
    mode: "full",
    changedFiles: ["docs/roadmap.md"],
    preferredEndpointTypes: ["local"],
    workerRole: "coding",
  });

  const routing = adaptiveRouting;
  assert.equal(routing.workProfile.taskType, "documentation");
  assert.equal(routing.requirements.workerRole, "coding");
  assert.equal(routing.requirements.plannerRetainsReasoning, true);
  assert.deepEqual(routing.requirements.preferredEndpointTypes, ["local"]);
  assert.deepEqual(routing.requirements.writeScope, ["docs/roadmap.md"]);
  assert.equal(routing.routingCard.mode, "dry_run");
  assert.equal(routing.routingCard.humanApprovalRequired, true);
  assert.equal(routing.routingCard.fallback, "main_agent");
  assert.match(
    routing.routingCard.reasons.join(" "),
    /runtime catalog resolution happens before any delegated execution/
  );
  assert.doesNotMatch(JSON.stringify(routing), /api[_-]?key|secret value/i);
});

test("adaptive routing advertises a bounded strong-repair contract without spawning a worker", () => {
  const adaptiveRouting = buildAdaptiveWorkRoutingRecommendation({
    query: "Use a local worker for a bounded docs change and repair only failed proof",
    mode: "full",
    changedFiles: ["docs/roadmap.md"],
    preferredEndpointTypes: ["local"],
    workerRole: "coding",
    strongRepair: true,
  });

  assert.deepEqual(adaptiveRouting.strongRepair, {
    enabled: true,
    maxAttempts: 1,
    finalAuthority: "strong_adapter",
    proofRequired: true,
    scopePreserved: true,
    fallback: "main_agent",
  });
  assert.match(JSON.stringify(adaptiveRouting), /strong_adapter/);
  assert.match(JSON.stringify(adaptiveRouting), /fallback/);
});

test("adaptive routing infers profile strengths and structured output for local coding work", () => {
  const routing = buildAdaptiveWorkRoutingRecommendation({
    query: "Implement a cross-file refactor with structured JSON patch output across the repo",
    mode: "full",
    changedFiles: [
      "packages/cli/src/index.ts",
      "packages/cli/src/runtime/adaptive-routing.ts",
      "packages/cli/test/workflows.test.js",
      "packages/agentic-orchestrator/src/snipara_orchestrator/cli.py",
      "packages/agentic-orchestrator/src/snipara_orchestrator/routing/resolver.py",
      "docs/benchmarks/LOCAL_MODEL_CONTEXT_BENCHMARK_20260626.md",
    ],
    preferredEndpointTypes: ["local"],
    workerRole: "coding",
  });

  assert.equal(routing.requirements.structuredOutputRequired, true);
  assert.ok(routing.workProfile.preferredProfileStrengths.includes("code"));
  assert.ok(routing.workProfile.preferredProfileStrengths.includes("structured_output"));
  assert.ok(routing.workProfile.preferredProfileStrengths.includes("refactor"));
  assert.ok(routing.workProfile.preferredProfileStrengths.includes("long_context"));
  assert.ok(routing.workProfile.preferredProfileStrengths.includes("repo_scan"));
});

test("workflow run emits adaptive routing dry-run metadata without writing a handoff", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-adaptive-routing-run-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".snipara", "workflow", "current.json"),
      JSON.stringify(
        {
          schemaVersion: "snipara.workflow.v2",
          workflowId: "adaptive-routing-cli",
          goal: "Prepare adaptive routing handoff",
          status: "active",
          currentPhaseId: "docs-worker",
          planSource: "inline",
          createdAt: "2026-06-18T21:30:00.000Z",
          updatedAt: "2026-06-18T21:30:00.000Z",
          phases: [
            {
              id: "docs-worker",
              title: "Docs worker",
              query: "Update docs through a scoped worker",
              status: "in_progress",
              files: ["docs/roadmap.md"],
            },
          ],
        },
        null,
        2
      ),
      "utf8"
    );

    const preloadPath = writeWorkflowPreload(dir);
    const localModelsLog = path.join(dir, "local-models.log");
    const result = runCli(
      [
        "workflow",
        "run",
        "--mode",
        "standard",
        "--query",
        "Reason with the main planner then use a local worker for a docs update",
        "--adaptive-routing-dry-run",
        "--route-local-workers",
        "--routing-worker-role",
        "coding",
        "--json",
      ],
      {
        cwd: dir,
        env: {
          SNIPARA_API_KEY: "snp-test",
          SNIPARA_PROJECT_ID: "project_1",
          SNIPARA_API_URL: "https://api.snipara.com",
          SNIPARA_TEST_LOCAL_MODELS_LOG: localModelsLog,
          // Only the model server is faked: the catalog and the resolver run for real.
          SNIPARA_TEST_LOCAL_MODELS_RESPONSE: JSON.stringify({
            data: [
              { id: "text-embedding-nomic-embed-text-v1.5" },
              { id: "ggml-org/devstral-small-2-24b-instruct-2512-gguf" },
            ],
          }),
        },
        nodeArgs: ["-r", preloadPath],
      }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.adaptive_routing.requirements.workerRole, "coding");
    assert.equal(payload.adaptive_routing.requirements.plannerRetainsReasoning, true);
    assert.deepEqual(payload.adaptive_routing.requirements.preferredEndpointTypes, ["local"]);
    assert.deepEqual(payload.adaptive_routing.requirements.writeScope, ["docs/roadmap.md"]);
    const devstralId =
      "lm-studio:http---127-0-0-1-1234:ggml-org-devstral-small-2-24b-instruct-2512-gguf";
    assert.equal(payload.adaptive_routing.gateway.source, "companion_local");
    assert.equal(payload.adaptive_routing.gateway.success, true);
    // The embedding model is not a worker: one candidate, not two.
    assert.equal(payload.adaptive_routing.gateway.candidateCount, 1);
    assert.equal(
      payload.adaptive_routing.runtimeCatalog.workerProfiles["local-devstral-refactor"].profileId,
      "local-devstral-refactor"
    );
    assert.equal(payload.adaptive_routing.runtimeCatalog.candidates[0].candidateId, devstralId);
    assert.equal(
      payload.adaptive_routing.runtimeCatalog.workerEndpoints[devstralId].model,
      "ggml-org/devstral-small-2-24b-instruct-2512-gguf"
    );
    assert.equal(payload.adaptive_routing.resolution.status, "resolved");
    assert.equal(payload.adaptive_routing.resolution.selected.candidate.candidateId, devstralId);
    assert.equal(payload.adaptive_routing.resolution.policyDecision.mode, "approval_required");
    assert.match(
      payload.adaptive_routing.gateway.warnings.join(" "),
      /high timeout risk; keep execution chunked and checkpointed/
    );
    assert.equal(payload.adaptive_routing.routingCard.recommendedWorkerClass, "coding");
    assert.equal(payload.adaptive_routing.workProfile.taskType, "documentation");
    assert.equal(payload.adaptive_routing.routingCard.humanApprovalRequired, true);
    assert.equal(payload.adaptive_routing.runtimeCatalog.candidates[0].endpointType, "local");
    assert.equal(payload.adaptive_routing.resolution.selected.candidate.endpointType, "local");
    assert.match(
      payload.adaptive_routing.routingCard.warnings.join(" "),
      /companion does not launch or claim workers/
    );
    // The Controller handoff left Companion with the frozen Orchestrator.
    assert.equal("orchestrator_handoff" in payload, false);
    assert.equal(fs.existsSync(path.join(dir, ".snipara", "orchestrator")), false);
    // The model server was probed in process, never through a subprocess.
    assert.deepEqual(fs.readFileSync(localModelsLog, "utf8").trim().split("\n"), [
      "http://127.0.0.1:1234/v1/models",
    ]);
    // No key material: requiresApiKey is a boolean flag, a field named apiKey would be a leak.
    assert.doesNotMatch(
      JSON.stringify(payload.adaptive_routing),
      /"api[_-]?key"\s*:|secret value/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow run applies the hosted project routing policy without a catalog lookup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-adaptive-routing-policy-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".snipara", "workflow", "current.json"),
      JSON.stringify(
        {
          schemaVersion: "snipara.workflow.v2",
          workflowId: "adaptive-routing-policy",
          goal: "Prepare adaptive routing handoff",
          status: "active",
          currentPhaseId: "docs-worker",
          planSource: "inline",
          createdAt: "2026-06-18T21:30:00.000Z",
          updatedAt: "2026-06-18T21:30:00.000Z",
          phases: [
            {
              id: "docs-worker",
              title: "Docs worker",
              query: "Update docs through a scoped worker",
              status: "in_progress",
              files: ["docs/roadmap.md"],
            },
          ],
        },
        null,
        2
      ),
      "utf8"
    );

    const preloadPath = writeWorkflowPreload(dir);
    const result = runCli(
      [
        "workflow",
        "run",
        "--mode",
        "standard",
        "--query",
        "Reason with the main planner then use a local worker for a docs update",
        "--json",
      ],
      {
        cwd: dir,
        env: {
          SNIPARA_API_KEY: "snp-test",
          SNIPARA_PROJECT_ID: "project_1",
          SNIPARA_API_URL: "https://api.snipara.com",
          SNIPARA_TEST_AUTOMATION_SETTINGS: JSON.stringify({
            adaptiveRoutingMode: "recommend",
            adaptiveRoutingRequireApproval: true,
            adaptiveRoutingPlannerRetainsReasoning: true,
            adaptiveRoutingPreferLocalWorkers: true,
            adaptiveRoutingAllowedEndpointTypes: ["cloud", "local"],
            adaptiveRoutingPreferredEndpointTypes: ["local"],
            adaptiveRoutingAllowedWorkerClasses: ["documentation", "tests", "review"],
            adaptiveRoutingFallback: "main_agent",
            adaptiveRoutingDailyBudgetCents: 500,
            adaptiveRoutingMonthlyBudgetCents: 2000,
          }),
        },
        nodeArgs: ["-r", preloadPath],
      }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.adaptive_routing.requirements.workerRole, "documentation");
    assert.equal(payload.adaptive_routing.requirements.plannerRetainsReasoning, true);
    assert.deepEqual(payload.adaptive_routing.requirements.allowedEndpointTypes, [
      "cloud",
      "local",
    ]);
    assert.deepEqual(payload.adaptive_routing.requirements.preferredEndpointTypes, ["local"]);
    assert.equal(payload.adaptive_routing.requirements.dailyBudgetCents, 500);
    assert.equal(payload.adaptive_routing.requirements.monthlyBudgetCents, 2000);
    assert.equal(payload.adaptive_routing.gateway, undefined);
    assert.match(
      payload.adaptive_routing.routingCard.reasons.join(" "),
      /project adaptive routing policy mode is recommend/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow run explains when project policy blocks requested local routing", () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), "snipara-adaptive-routing-policy-blocks-local-")
  );
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".snipara", "workflow", "current.json"),
      JSON.stringify(
        {
          schemaVersion: "snipara.workflow.v2",
          workflowId: "adaptive-routing-policy-blocks-local",
          goal: "Prepare local worker handoff",
          status: "active",
          currentPhaseId: "docs-worker",
          planSource: "inline",
          createdAt: "2026-06-18T21:30:00.000Z",
          updatedAt: "2026-06-18T21:30:00.000Z",
          phases: [
            {
              id: "docs-worker",
              title: "Docs worker",
              query: "Update docs through a scoped worker",
              status: "in_progress",
              files: ["docs/roadmap.md"],
            },
          ],
        },
        null,
        2
      ),
      "utf8"
    );

    const preloadPath = writeWorkflowPreload(dir);
    const result = runCli(
      [
        "workflow",
        "run",
        "--mode",
        "standard",
        "--query",
        "Reason with the main planner then use a local worker for a docs update",
        "--adaptive-routing-dry-run",
        "--route-local-workers",
        "--routing-worker-role",
        "coding",
        "--routing-local-base-url",
        "http://127.0.0.1:1234",
        "--routing-local-model",
        "qwen/qwen3-coder-30b",
        "--json",
      ],
      {
        cwd: dir,
        env: {
          SNIPARA_API_KEY: "snp-test",
          SNIPARA_PROJECT_ID: "project_1",
          SNIPARA_API_URL: "https://api.snipara.com",
          SNIPARA_TEST_AUTOMATION_SETTINGS: JSON.stringify({
            adaptiveRoutingMode: "off",
            adaptiveRoutingAllowedEndpointTypes: ["cloud"],
            adaptiveRoutingPreferredEndpointTypes: [],
            adaptiveRoutingAllowedWorkerClasses: ["documentation", "tests", "review"],
          }),
        },
        nodeArgs: ["-r", preloadPath],
      }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.adaptive_routing.gateway, undefined);
    assert.deepEqual(payload.adaptive_routing.requirements.allowedEndpointTypes, ["cloud"]);
    assert.deepEqual(payload.adaptive_routing.requirements.preferredEndpointTypes ?? [], []);
    assert.match(
      payload.adaptive_routing.routingCard.warnings.join(" "),
      /Local worker routing was requested, but the effective Adaptive Work Routing policy does not allow local endpoints/
    );
    assert.match(
      payload.adaptive_routing.routingCard.warnings.join(" "),
      /Companion skipped local worker routing/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("local worker declarations feed workflow run routing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-local-worker-routing-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".snipara", "workflow", "current.json"),
      JSON.stringify(
        {
          schemaVersion: "snipara.workflow.v2",
          workflowId: "local-worker-routing",
          goal: "Use local GPT-OSS coding worker",
          status: "active",
          currentPhaseId: "coding-worker",
          planSource: "inline",
          createdAt: "2026-06-18T21:30:00.000Z",
          updatedAt: "2026-06-18T21:30:00.000Z",
          phases: [
            {
              id: "coding-worker",
              title: "Coding worker",
              query: "Let a local coding worker update a small file",
              status: "in_progress",
              files: ["src/example.ts"],
            },
          ],
        },
        null,
        2
      ),
      "utf8"
    );

    const addResult = runCli(
      [
        "workers",
        "local",
        "add",
        "--id",
        "local-gpt-oss-20b-coding",
        "--role",
        "coding",
        "--provider",
        "lm-studio",
        "--base-url",
        "http://127.0.0.1:1234",
        "--model",
        "openai/gpt-oss-20b",
        "--json",
      ],
      { cwd: dir }
    );
    assert.equal(addResult.status, 0, addResult.stderr || addResult.stdout);
    const addPayload = JSON.parse(addResult.stdout);
    assert.equal(addPayload.worker.id, "local-gpt-oss-20b-coding");
    assert.equal(addPayload.worker.workerRole, "coding");
    assert.equal(addPayload.worker.model, "openai/gpt-oss-20b");
    assert.deepEqual(addPayload.worker.writeScope, []);

    const workerConfig = JSON.parse(
      fs.readFileSync(
        path.join(dir, ".snipara", "workers", "local-gpt-oss-20b-coding.json"),
        "utf8"
      )
    );
    assert.equal(workerConfig.workerId, "local-gpt-oss-20b-coding");
    assert.equal(workerConfig.capabilities.roles.includes("coding"), true);
    const policy = JSON.parse(
      fs.readFileSync(path.join(dir, ".snipara", "adaptive-routing.json"), "utf8")
    );
    assert.ok(policy.allowedEndpointTypes.includes("local"));
    assert.ok(policy.preferredEndpointTypes.includes("local"));

    const preloadPath = writeWorkflowPreload(dir);
    const localModelsLog = path.join(dir, "local-models.log");
    const result = runCli(
      [
        "workflow",
        "run",
        "--mode",
        "standard",
        "--query",
        "Use the declared local coding worker for a small implementation task",
        "--adaptive-routing-dry-run",
        "--routing-local-worker",
        "local-gpt-oss-20b-coding",
        "--json",
      ],
      {
        cwd: dir,
        env: {
          SNIPARA_API_KEY: "snp-test",
          SNIPARA_PROJECT_ID: "project_1",
          SNIPARA_API_URL: "https://api.snipara.com",
          SNIPARA_TEST_LOCAL_MODELS_LOG: localModelsLog,
          SNIPARA_TEST_AUTOMATION_SETTINGS: JSON.stringify({
            adaptiveRoutingMode: "off",
            adaptiveRoutingAllowedEndpointTypes: ["cloud"],
          }),
          // Only the model server is faked: the catalog and the resolver run for real.
          SNIPARA_TEST_LOCAL_MODELS_RESPONSE: JSON.stringify({
            data: [{ id: "openai/gpt-oss-20b" }, { id: "qwen/qwen3-coder-30b" }],
          }),
        },
        nodeArgs: ["-r", preloadPath],
      }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.local_worker.id, "local-gpt-oss-20b-coding");
    assert.equal(payload.adaptive_routing.gateway.source, "companion_local");
    assert.equal(payload.adaptive_routing.gateway.success, true);
    assert.equal(payload.adaptive_routing.requirements.workerRole, "coding");
    assert.deepEqual(payload.adaptive_routing.requirements.allowedEndpointTypes, ["local"]);
    assert.deepEqual(payload.adaptive_routing.requirements.preferredEndpointTypes, ["local"]);
    assert.match(
      payload.adaptive_routing.routingCard.warnings.join(" "),
      /Declared local worker local-gpt-oss-20b-coding selected/
    );

    // The declared model was the one put in the catalog, out of the two the server offers.
    assert.deepEqual(
      payload.adaptive_routing.runtimeCatalog.candidates.map(
        (candidate) => candidate.workerProfileId
      ),
      ["local-gpt-oss-code-strict"]
    );
    assert.equal(
      payload.adaptive_routing.resolution.selected.candidate.workerProfileId,
      "local-gpt-oss-code-strict"
    );
    assert.deepEqual(fs.readFileSync(localModelsLog, "utf8").trim().split("\n"), [
      "http://127.0.0.1:1234/v1/models",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workers local list and remove manage per-worker registry files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-local-workers-list-remove-"));
  try {
    const preloadPath = writeWorkflowPreload(dir);

    const addResult = runCli(
      [
        "workers",
        "local",
        "add",
        "--id",
        "local-gpt-oss-20b-coding",
        "--role",
        "coding",
        "--provider",
        "lm-studio",
        "--base-url",
        "http://127.0.0.1:1234",
        "--model",
        "openai/gpt-oss-20b",
        "--json",
      ],
      {
        cwd: dir,
        nodeArgs: ["-r", preloadPath],
      }
    );
    assert.equal(addResult.status, 0, addResult.stderr || addResult.stdout);
    const addPayload = JSON.parse(addResult.stdout);
    assert.equal(addPayload.worker.reasoning, "medium");

    const addSecondResult = runCli(
      [
        "workers",
        "local",
        "add",
        "--id",
        "local-codex-mini",
        "--role",
        "documentation",
        "--transport",
        "cli",
        "--command",
        "codex",
        "--reasoning",
        "high",
        "--json",
      ],
      {
        cwd: dir,
        nodeArgs: ["-r", preloadPath],
      }
    );
    assert.equal(addSecondResult.status, 0, addSecondResult.stderr || addSecondResult.stdout);
    const addSecondPayload = JSON.parse(addSecondResult.stdout);
    assert.equal(addSecondPayload.worker.reasoning, "high");

    const listResult = runCli(["workers", "local", "list", "--json"], {
      cwd: dir,
    });
    assert.equal(listResult.status, 0, listResult.stderr || listResult.stdout);
    const listPayload = JSON.parse(listResult.stdout);
    assert.equal(listPayload.configured, true);
    assert.equal(listPayload.workers.length, 2);

    const removeResult = runCli(
      ["workers", "local", "remove", "local-gpt-oss-20b-coding", "--json"],
      {
        cwd: dir,
      }
    );
    assert.equal(removeResult.status, 0, removeResult.stderr || removeResult.stdout);
    const removePayload = JSON.parse(removeResult.stdout);
    assert.equal(removePayload.removed.id, "local-gpt-oss-20b-coding");
    assert.equal(removePayload.config.workers.length, 1);

    assert.ok(
      !fs.existsSync(path.join(dir, ".snipara", "workers", "local-gpt-oss-20b-coding.json")),
      "expected removed worker profile file to be deleted"
    );

    const listAfterResult = runCli(["workers", "local", "list", "--json"], {
      cwd: dir,
    });
    const listAfterPayload = JSON.parse(listAfterResult.stdout);
    assert.equal(listAfterPayload.workers.length, 1);
    assert.equal(listAfterPayload.workers[0].id, "local-codex-mini");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workers local probe drafts a persisted declaration suggestion", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-local-workers-probe-"));
  try {
    const preloadPath = writeWorkflowPreload(dir);
    const probeResult = runCli(
      [
        "workers",
        "local",
        "probe",
        "--base-url",
        "http://127.0.0.1:1234",
        "--provider",
        "lm-studio",
        "--role",
        "coding",
        "--model",
        "tiny-coder",
        "--worker-id",
        "local-gpt-oss-20b-coding",
        "--json",
      ],
      {
        cwd: dir,
        nodeArgs: ["-r", preloadPath],
        env: {
          // Fake the model server: a real one may be listening on 1234 (LM Studio's default).
          SNIPARA_TEST_LOCAL_MODELS_RESPONSE: JSON.stringify({
            data: [{ id: "openai/gpt-oss-20b" }],
          }),
          SNIPARA_TEST_LOCAL_MODELS_LOG: path.join(dir, "local-models.log"),
        },
      }
    );
    assert.equal(probeResult.status, 0, probeResult.stderr || probeResult.stdout);
    assert.equal(
      fs.readFileSync(path.join(dir, "local-models.log"), "utf8").trim(),
      "http://127.0.0.1:1234/v1/models"
    );
    const payload = JSON.parse(probeResult.stdout);
    assert.deepEqual(payload.catalog.models, ["openai/gpt-oss-20b"]);
    assert.equal(payload.suggestion.id, "local-gpt-oss-20b-coding");
    assert.equal(payload.suggestion.model, "tiny-coder");
    assert.equal(payload.suggestion.reasoning, "low");
    assert.equal(payload.suggestion.workerRole, "coding");
    assert.equal(payload.suggestion.baseUrl, "http://127.0.0.1:1234");
    assert.deepEqual(payload.suggestion.writeScope, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow run uses local adaptive routing policy without hosted configuration", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-adaptive-routing-local-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    fs.mkdirSync(path.join(dir, ".snipara", "workflow"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".snipara", "workflow", "current.json"),
      JSON.stringify(
        {
          schemaVersion: "snipara.workflow.v2",
          workflowId: "adaptive-routing-local",
          goal: "Prepare local adaptive routing handoff",
          status: "active",
          currentPhaseId: "docs-worker",
          planSource: "inline",
          createdAt: "2026-06-18T21:30:00.000Z",
          updatedAt: "2026-06-18T21:30:00.000Z",
          phases: [
            {
              id: "docs-worker",
              title: "Docs worker",
              query: "Update docs through a scoped worker",
              status: "in_progress",
              files: ["docs/roadmap.md"],
            },
          ],
        },
        null,
        2
      ),
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir, ".snipara", "adaptive-routing.json"),
      JSON.stringify(
        {
          mode: "recommend",
          plannerRetainsReasoning: true,
          preferLocalWorkers: true,
          allowedEndpointTypes: ["local", "cloud"],
          preferredEndpointTypes: ["local"],
          allowedWorkerClasses: ["documentation", "tests", "review"],
        },
        null,
        2
      ),
      "utf8"
    );

    const result = runCli(
      [
        "workflow",
        "run",
        "--mode",
        "standard",
        "--query",
        "Reason with the main planner then use a local worker for a docs update",
        "--json",
      ],
      { cwd: dir }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.local_only, true);
    assert.equal(payload.context, undefined);
    assert.equal(payload.adaptive_routing.gateway, undefined);
    assert.equal(payload.adaptive_routing.requirements.workerRole, "documentation");
    assert.deepEqual(payload.adaptive_routing.requirements.preferredEndpointTypes, ["local"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("memory guard detects publishable npm and PyPI release surfaces generically", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-memory-guard-"));
  try {
    fs.mkdirSync(path.join(dir, "packages", "cli", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "packages", "cli", "package.json"),
      JSON.stringify({ name: "example-cli", version: "1.2.3" }),
      "utf8"
    );
    fs.writeFileSync(path.join(dir, "packages", "cli", "src", "index.ts"), "", "utf8");

    fs.mkdirSync(path.join(dir, "python", "lib", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "python", "lib", "pyproject.toml"),
      ["[project]", 'name = "example-py"', 'version = "0.4.0"', ""].join("\n"),
      "utf8"
    );
    fs.writeFileSync(path.join(dir, "python", "lib", "src", "module.py"), "", "utf8");

    fs.mkdirSync(path.join(dir, "apps", "web"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "apps", "web", "package.json"),
      JSON.stringify({ name: "private-web", version: "1.0.0", private: true }),
      "utf8"
    );

    const surfaces = detectReleaseSurfacesFromFiles(dir, [
      "packages/cli/src/index.ts",
      "python/lib/src/module.py",
      "apps/web/package.json",
    ]);

    assert.deepEqual(
      surfaces.map((surface) => `${surface.ecosystem}:${surface.name}@${surface.version}`),
      ["npm:example-cli@1.2.3", "pypi:example-py@0.4.0"]
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("memory guard normalizes guard tags into memory categories", () => {
  assert.equal(normalizeGuardTag("guard:pre-commit"), "pre-commit");
  assert.equal(normalizeGuardTag(" commit "), "commit");
});

test("workflow auto mode is an alias for STANDARD and ignores query keywords", () => {
  // AGENTS.md: depth is chosen from consequences, never from keywords. These
  // queries used to be routed to lite, full or orchestrate by their wording.
  for (const query of [
    "show what changed in this repo",
    "fix typo in README small diff",
    "implement login error handling",
    "ship a multi-phase schema migration plan",
    "coordinate production proof gate with workers",
    "corriger une faute dans le README",
    "préparer une migration de schéma en production",
    "coordonner des sous-agents avec une preuve de déploiement",
  ]) {
    assert.equal(resolveAutoWorkflowMode(query), "standard", query);
  }
});

test("automatic setup selects Companion and hosted memory without silently enabling standalone memory", () => {
  const auto = resolveAutomaticSetup(
    "coordonner des sous-agents avec une preuve de déploiement",
    "auto",
    {
      hostedConfigured: true,
    }
  );
  assert.equal(auto.effectiveMode, "standard");
  assert.equal(auto.companion, "active");
  assert.equal(auto.memory, "hosted");
  assert.equal(auto.standaloneMemory, "not_selected");
  assert.equal(auto.workers, "none");
  assert.equal(auto.tokenStrategy, "minimal");
  assert.match(auto.reasons[0], /alias for STANDARD/);

  const lite = resolveAutomaticSetup("corriger une faute", "lite", { hostedConfigured: true });
  assert.equal(lite.effectiveMode, "lite");
  assert.equal(lite.memory, "none");

  const full = resolveAutomaticSetup("préparer une migration de schéma", "full", {
    hostedConfigured: true,
  });
  assert.equal(full.effectiveMode, "full");
  assert.equal(full.memory, "hosted");
  assert.equal(full.tokenStrategy, "budgeted");
  assert.match(full.reasons[0], /FULL was declared/);

  // A declared orchestrate mode runs through Companion and flags workers as
  // policy-gated; no setup selects the frozen Orchestrator.
  const declared = resolveAutomaticSetup("coordonner des sous-agents", "orchestrate", {
    hostedConfigured: true,
  });
  assert.equal(declared.effectiveMode, "orchestrate");
  assert.equal("orchestrator" in declared, false);
  assert.match(declared.reasons.join(" "), /runs through Companion/);
  assert.equal(declared.workers, "policy_gated");
});

test("workflow lite mode does not require hosted configuration", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-lite-no-config-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    const result = runCli(
      ["workflow", "run", "--mode", "lite", "--query", "fix typo in README", "--json"],
      { cwd: dir }
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.effective_mode, "lite");
    assert.deepEqual(payload.retrieval_policy.mandatory_calls, []);
    assert.equal(payload.context, undefined);
    assert.equal(payload.session_bootstrap, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ordinary workflow LITE makes no hosted requests even with hosted routing preferences", () => {
  // Only a declared LITE: auto is an alias for STANDARD and retrieves context.
  for (const mode of ["lite"]) {
    for (const localPolicy of [null, { mode: "off" }]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-auto-lite-"));
      try {
        fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
        if (localPolicy) {
          fs.mkdirSync(path.join(dir, ".snipara"));
          fs.writeFileSync(
            path.join(dir, ".snipara", "adaptive-routing.json"),
            JSON.stringify(localPolicy)
          );
        }
        const preloadPath = writeWorkflowPreload(dir);
        const requestLogPath = path.join(dir, "requests.log");
        const result = runCli(
          ["workflow", "run", "--mode", mode, "--query", "fix typo in README small diff", "--json"],
          {
            cwd: dir,
            nodeArgs: ["--require", preloadPath],
            env: {
              SNIPARA_API_KEY: "test-key",
              SNIPARA_PROJECT_ID: "proj_test",
              SNIPARA_API_URL: "https://api.test",
              SNIPARA_TEST_REQUEST_LOG: requestLogPath,
              SNIPARA_TEST_AUTOMATION_SETTINGS: JSON.stringify({
                adaptiveRoutingMode: "recommend",
              }),
            },
          }
        );

        assert.equal(result.status, 0, result.stderr || result.stdout);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.effective_mode, "lite");
        assert.deepEqual(payload.retrieval_policy.mandatory_calls, []);
        assert.equal(payload.adaptive_routing, null);
        assert.equal("orchestrator_handoff" in payload, false);
        assert.equal(
          fs.existsSync(requestLogPath),
          false,
          "LITE unexpectedly requested hosted data"
        );
        assert.equal(fs.existsSync(path.join(dir, ".snipara", "orchestrator")), false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

test("workflow LITE retains hosted routing policy for explicit routing and local demand", () => {
  for (const entry of [
    { args: ["--adaptive-routing-dry-run"] },
    { args: ["--route-local-workers"] },
    { args: [], localPolicy: { mode: "recommend" } },
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-lite-routing-"));
    try {
      fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
      if (entry.localPolicy) {
        fs.mkdirSync(path.join(dir, ".snipara"));
        fs.writeFileSync(
          path.join(dir, ".snipara", "adaptive-routing.json"),
          JSON.stringify(entry.localPolicy)
        );
      }
      const preloadPath = writeWorkflowPreload(dir);
      const requestLogPath = path.join(dir, "requests.log");
      const toolLogPath = path.join(dir, "tools.log");
      const result = runCli(
        [
          "workflow",
          "run",
          "--mode",
          "lite",
          "--query",
          "fix typo in README",
          ...entry.args,
          "--json",
        ],
        {
          cwd: dir,
          nodeArgs: ["--require", preloadPath],
          env: {
            SNIPARA_API_KEY: "test-key",
            SNIPARA_PROJECT_ID: "proj_test",
            SNIPARA_API_URL: "https://api.test",
            SNIPARA_TEST_REQUEST_LOG: requestLogPath,
            SNIPARA_TEST_TOOL_LOG: toolLogPath,
            SNIPARA_TEST_AUTOMATION_SETTINGS: JSON.stringify({
              adaptiveRoutingMode: "recommend",
              adaptiveRoutingAllowedEndpointTypes: ["cloud"],
              adaptiveRoutingDailyBudgetCents: 50,
            }),
          },
        }
      );
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.effective_mode, "lite");
      assert.match(fs.readFileSync(requestLogPath, "utf8"), /\/automation\n/);
      assert.equal(fs.existsSync(toolLogPath), false, "no hosted catalog tool call is made");
      assert.deepEqual(payload.adaptive_routing.requirements.allowedEndpointTypes, ["cloud"]);
      assert.equal(payload.adaptive_routing.requirements.dailyBudgetCents, 50);
      if (entry.args.includes("--route-local-workers")) {
        assert.notEqual(payload.adaptive_routing.gateway?.source, "hosted_mcp");
        assert.match(
          payload.adaptive_routing.routingCard.warnings.join(" "),
          /does not allow local endpoints/
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("session-bootstrap text output is silent for an empty pushed brief", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-bootstrap-empty-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    const preloadPath = writeWorkflowPreload(dir);
    const result = runCli(["session-bootstrap"], {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "proj_test",
        SNIPARA_API_URL: "https://api.test",
      },
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout.trim(), "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session-bootstrap text output is silent in an unconfigured empty project", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-bootstrap-blank-project-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    const result = runCli(["session-bootstrap", "--include-session-context"], {
      cwd: dir,
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout.trim(), "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session-bootstrap text output is tiny and high-signal", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-bootstrap-signal-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    const preloadPath = writeWorkflowPreload(dir);
    const sessionMemories = {
      critical: {
        memories: [
          {
            id: "old_env",
            content:
              "Symlinked .env files structure: /Users/alopez/Devs/Snipara/.env is the source of truth.",
            type: "FACT",
            category: "configuration",
            confidence: 0.23,
            created_at: "2026-02-06T11:55:45.516Z",
          },
          {
            id: "old_injection",
            content:
              "Memory Injection feature is complete and working. The hooks use rlm_remember and rlm_recall.",
            type: "DECISION",
            category: "architecture",
            confidence: 0.67,
            created_at: "2026-01-25T21:59:29.495Z",
          },
        ],
        count: 2,
        tokens: 300,
      },
      daily: {
        memories: [
          {
            id: "today_final",
            content:
              "Checkpoint: workflow:final-commit. Implemented and released true Control Plane Lite lifecycle. LITE has zero mandatory Snipara calls and snipara-companion@3.2.7 is published.",
            type: "CONTEXT",
            category: `journal:${new Date().toISOString().slice(0, 10)}`,
            confidence: 1,
            created_at: new Date().toISOString(),
          },
        ],
        count: 1,
        tokens: 120,
      },
      total_tokens: 420,
    };
    const result = runCli(["session-bootstrap", "--include-session-context"], {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "proj_test",
        SNIPARA_API_URL: "https://api.test",
        SNIPARA_TEST_SESSION_MEMORIES: JSON.stringify(sessionMemories),
      },
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Control Plane Lite lifecycle/);
    assert.doesNotMatch(result.stdout, /Symlinked \.env files/);
    assert.doesNotMatch(result.stdout, /Memory Injection feature/);
    assert.doesNotMatch(result.stdout, /more available on demand/);
    assert.ok(result.stdout.trim().split("\n").length <= 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("continue-workspace emits stable continuity contract for editor integrations", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-continuity-contract-"));
  try {
    fs.mkdirSync(path.join(dir, ".snipara", "source"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
    fs.writeFileSync(
      path.join(dir, ".snipara", "source", "latest.json"),
      JSON.stringify(
        {
          version: "snipara.local_source_snapshot.v1",
          generatedAt: "2026-07-05T09:00:00.000Z",
          root: dir,
          provider: "local_folder",
          revision: "rev_local",
          summary: { totalFiles: 2, totalBytes: 120, skipped: 0 },
        },
        null,
        2
      ),
      "utf8"
    );
    saveTeamSyncState(
      {
        ...createEmptyTeamSyncState(),
        handoffs: [
          {
            id: "handoff_1",
            type: "handoff",
            summary: "Activation complete",
            next: "Open the first brief",
            files: ["README.md"],
            attention: "watch",
            createdAt: "2026-07-05T09:00:00.000Z",
          },
        ],
      },
      dir
    );
    writeSessionSnapshot({ cwd: dir });

    const preloadPath = writeWorkflowPreload(dir);
    const sessionMemories = {
      critical: {
        memories: [
          {
            id: "decision_1",
            content: "Use create-snipara as the canonical activation engine.",
            type: "DECISION",
            category: "activation",
            confidence: 0.98,
            created_at: new Date().toISOString(),
          },
        ],
        count: 1,
        tokens: 24,
      },
      daily: { memories: [], count: 0, tokens: 0 },
      total_tokens: 24,
    };

    const result = runCli(["continue-workspace", "--include-session-context", "--json"], {
      cwd: dir,
      nodeArgs: ["--require", preloadPath],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "proj_test",
        SNIPARA_API_URL: "https://api.test",
        SNIPARA_SESSION_ID: "sess_test",
        SNIPARA_TEST_SESSION_MEMORIES: JSON.stringify(sessionMemories),
      },
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.version, "snipara.companion.continuity.v1");
    assert.equal(payload.configured, true);
    assert.equal(payload.project.projectId, "proj_test");
    assert.equal(payload.project.sessionId, "sess_test");
    assert.equal(payload.bootstrap.critical.count, 1);
    assert.deepEqual(payload.bootstrapQuality.warnings, []);
    assert.equal(payload.bootstrapQuality.counts.critical_memories, 1);
    assert.equal(payload.sessionContext.included, true);
    assert.equal(payload.source.status, "present");
    assert.equal(payload.source.snapshotPath, ".snipara/source/latest.json");
    assert.equal(payload.teamSync.handoffCount, 1);
    assert.equal(payload.teamSync.latestHandoff.summary, "Activation complete");
    assert.equal(payload.artifacts.workflowStatePath, WORKFLOW_STATE_RELATIVE_PATH);
    assert.ok(payload.nextActions.some((action) => action.id === "refresh_source_snapshot"));
    assert.ok(payload.nextActions.some((action) => action.id === "run_impact_gate"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("memory guard treats explicit failure triggers and npm E-codes as failures", async () => {
  const result = await runMemoryGuardCheck({
    trigger: "failure",
    command: "npm publish --auth-type=web",
    result: "npm E404 on web auth challenge",
    strict: true,
    includeContext: false,
    recentFailures: false,
  });

  assert.equal(result.triggered, true);
  // "npm publish" is a release step: strict mode blocks it until the user confirms.
  assert.equal(result.shouldBlock, true);
  assert.equal(result.blockReason, "confirmation_required");
  assert.equal(result.findings[0].code, "recent_failure");
});

test("memory guard always recalls workflow policy for commit-like gates", async () => {
  const result = await runMemoryGuardCheck({
    trigger: "commit",
    includeContext: false,
    recentFailures: false,
  });

  assert.equal(result.triggered, false);
  assert.ok(result.categories.includes("workflow-policy"));
});

test("memory guard gives source context a longer bounded timeout than recall", () => {
  assert.equal(MEMORY_GUARD_RECALL_TIMEOUT_MS, 15_000);
  assert.equal(MEMORY_GUARD_CONTEXT_TIMEOUT_MS, 30_000);
  assert.ok(MEMORY_GUARD_CONTEXT_TIMEOUT_MS > MEMORY_GUARD_RECALL_TIMEOUT_MS);
});

test("activity timeline appends events and builds fail-closed session snapshot", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-activity-"));
  try {
    appendActivityEvent({
      cwd: dir,
      source: "workflow",
      kind: "phase-start",
      title: "Build local timeline",
      workflowId: "workflow_1",
      phaseId: "phase_1",
      files: ["packages/cli/src/commands/activity.ts"],
      metadata: { action: "read" },
      timestamp: "2026-07-02T20:00:00.000Z",
    });
    appendActivityEvent({
      cwd: dir,
      source: "team-sync",
      kind: "team-sync-handoff",
      title: "Parallel work visible",
      refs: ["handoff_1"],
      metadata: { action: "read" },
      timestamp: "2026-07-02T20:01:00.000Z",
    });

    const events = readActivityTimeline({ cwd: dir });
    assert.equal(events.length, 2);
    assert.equal(events[0].kind, "team-sync-handoff");

    const snapshot = writeSessionSnapshot({ cwd: dir });
    assert.equal(snapshot.schemaVersion, "snipara.session_snapshot.v0");
    assert.equal(snapshot.activity.totalEvents, 2);
    assert.equal(snapshot.summary.latestActivityTitle, "Parallel work visible");
    assert.equal(snapshot.summary.latestActivityKind, "team-sync-handoff");
    assert.deepEqual(snapshot.summary.touchedFiles, ["packages/cli/src/commands/activity.ts"]);
    assert.equal(snapshot.summary.risk, "none");
    assert.match(snapshot.summary.recommendedNextAction, /Review the latest activity/);
    assert.equal(snapshot.intentDetection.intent, "investigating");
    assert.equal(snapshot.intentDetection.hardRoutingAllowed, false);
    assert.equal(snapshot.intentDetection.advisoryRouting.hardRoutingAllowed, false);
    assert.equal(snapshot.routing.hardRoutingAllowed, false);
    assert.ok(snapshot.performance.buildMs < 1000);

    const rebuilt = buildSessionSnapshot({ cwd: dir, limit: 1 });
    assert.equal(rebuilt.activity.latestEvents.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow resume includes the local session snapshot", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-resume-session-"));
  try {
    writeWorkflowState(dir);
    appendActivityEvent({
      cwd: dir,
      source: "workflow",
      kind: "phase-start",
      title: "Resume consumes local activity",
      workflowId: "agentic-work",
      phaseId: "verify",
      files: ["packages/cli/src/commands/workflows.ts"],
      metadata: { action: "write" },
      timestamp: "2026-07-02T21:00:00.000Z",
    });
    const preloadPath = writeWorkflowPreload(dir);

    const result = runCli(
      ["workflow", "resume", "--detail", "--include-session-context", "--json"],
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
    assert.equal(payload.local_session_snapshot.schemaVersion, "snipara.session_snapshot.v0");
    assert.equal(
      payload.local_session_snapshot.summary.latestActivityTitle,
      "Resume consumes local activity"
    );
    assert.equal(payload.local_session_snapshot.summary.risk, "none");
    assert.deepEqual(payload.local_session_snapshot.summary.touchedFiles, [
      "packages/cli/src/commands/workflows.ts",
    ]);
    assert.equal(payload.local_session_snapshot.intentDetection.intent, "implementing_feature");
    assert.equal(payload.local_session_snapshot.intentDetection.hardRoutingAllowed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow session prints advisory intent detection", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-session-intent-"));
  try {
    writeWorkflowState(dir);
    appendActivityEvent({
      cwd: dir,
      source: "workflow",
      kind: "test",
      title: "node --test failed",
      outcome: "failed",
      files: ["packages/cli/test/workflows.test.js", "packages/cli/src/commands/workflows.ts"],
      metadata: { action: "test" },
      timestamp: "2026-07-02T21:30:00.000Z",
    });
    appendActivityEvent({
      cwd: dir,
      source: "workflow",
      kind: "phase-commit",
      title: "Fix workflow session output",
      files: ["packages/cli/src/commands/workflows.ts"],
      metadata: { action: "write" },
      timestamp: "2026-07-02T21:31:00.000Z",
    });

    const result = runCli(["workflow", "session"], { cwd: dir });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Intent:\s+debugging \(high\)/);
    assert.match(result.stdout, /Suggested mode:\s+standard \(advisory\)/);
    assert.match(result.stdout, /Hard routing allowed:\s+false/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow decide creates review-only policy suggestion for repeated receipts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-policy-suggestion-"));
  try {
    const pendingDir = path.join(dir, ".snipara", "decisions", "pending");
    fs.mkdirSync(pendingDir, { recursive: true });

    function writePendingRequest(sourceRef) {
      const request = {
        schemaVersion: "snipara.decision_request.v0",
        requestId: `decision-${sourceRef}`,
        fingerprint: `fingerprint-${sourceRef}`,
        createdAt: "2026-07-02T20:00:00.000Z",
        producer: {
          kind: "memory_review_queue",
          command: "memory reviews",
          sourceRef,
        },
        decision: "reject_memory_candidate",
        question: `Reject memory candidate ${sourceRef}?`,
        blocking: false,
        expiresAt: null,
        evidence: {
          summary: "Repeated pi-hermes-ops memory should be rejected.",
          refs: [sourceRef],
          items: [
            {
              ref: `memory:${sourceRef}`,
              title: `pi-hermes memory ${sourceRef}`,
              summary: "pi-hermes-ops memory candidate",
              kind: "memory_review_queue",
              metadata: {
                category: "pi-hermes-ops",
                type: "decision",
              },
            },
          ],
          reasonCodes: ["duplicate_ops_memory", "human_rejected"],
          applyPath: "manual_context_review",
          applyCommand: "Review memory queue manually.",
        },
        options: ["accept", "reject"],
        recommendation: "reject",
      };
      fs.writeFileSync(
        path.join(pendingDir, `${request.requestId}.json`),
        `${stableTestJsonStringify(request)}\n`,
        "utf8"
      );
      return request;
    }

    const first = writePendingRequest("mem_1");
    let result = runCli(
      [
        "workflow",
        "decide",
        first.requestId,
        "--choose",
        "reject",
        "--reviewer",
        "alopez",
        "--note",
        "pi-hermes duplicate from old deployment notes",
        "--json",
      ],
      { cwd: dir }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).policySuggestionWrite, undefined);

    const second = writePendingRequest("mem_2");
    result = runCli(
      [
        "workflow",
        "decide",
        second.requestId,
        "--choose",
        "reject",
        "--reviewer",
        "alopez",
        "--note",
        "pi-hermes backfill resurrected obsolete notes",
        "--json",
      ],
      { cwd: dir }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.policySuggestionWrite.status, "written");
    assert.equal(payload.policySuggestion.producer.kind, "policy_suggestion");
    assert.equal(payload.policySuggestion.evidence.applyPath, "manual_context_review");
    assert.match(payload.policySuggestion.evidence.applyCommand, /manually/);

    const timeline = JSON.parse(
      fs
        .readFileSync(path.join(dir, ".snipara", "activity", "timeline.jsonl"), "utf8")
        .trim()
        .split("\n")
        .at(-1)
    );
    assert.equal(timeline.kind, "policy-suggestion-created");
    assert.equal(timeline.metadata.manualApplyRequired, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow policy-ledger summarizes pending and resolved policy decisions for agents", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-policy-ledger-"));
  try {
    const pendingDir = path.join(dir, ".snipara", "decisions", "pending");
    fs.mkdirSync(pendingDir, { recursive: true });
    const policyRequest = {
      schemaVersion: "snipara.decision_request.v0",
      requestId: "decision-policy-auth",
      fingerprint: "fingerprint-policy-auth",
      createdAt: "2026-07-06T08:00:00.000Z",
      producer: {
        kind: "project_policy_review",
        command: "run --emit-policy-decisions",
        sourceRef: "policy:auth",
      },
      decision: "project_policy_require_review",
      question: "May the agent proceed once on the auth policy change?",
      blocking: true,
      expiresAt: null,
      evidence: {
        summary: "Project Policy requires review before auth changes.",
        refs: ["policy:auth"],
        reasonCodes: ["project_policy_review"],
        files: ["src/auth.ts"],
        applyPath: "manual_project_policy_review",
        applyCommand: "Resolve with snipara-companion workflow decide.",
      },
      options: ["approve_once", "require_changes", "mark_policy_stale", "keep_advisory"],
      recommendation: "require_changes",
    };
    fs.writeFileSync(
      path.join(pendingDir, `${policyRequest.requestId}.json`),
      `${stableTestJsonStringify(policyRequest)}\n`,
      "utf8"
    );

    let result = runCli(["workflow", "policy-ledger", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    let payload = JSON.parse(result.stdout);
    assert.equal(payload.summary.pending, 1);
    assert.equal(payload.summary.refused, 0);
    assert.equal(payload.entries[0].producerKind, "project_policy_review");
    assert.match(payload.agentPrompt[0], /Ask the user/);
    assert.match(payload.agentPrompt[0], /workflow decide decision-policy-auth/);

    result = runCli(
      [
        "workflow",
        "decide",
        policyRequest.requestId,
        "--choose",
        "require_changes",
        "--reviewer",
        "alopez",
        "--note",
        "auth policy needs a narrower plan",
        "--json",
      ],
      { cwd: dir }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);

    result = runCli(["workflow", "policy-ledger", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    payload = JSON.parse(result.stdout);
    assert.equal(payload.summary.pending, 0);
    assert.equal(payload.summary.refused, 1);
    assert.equal(payload.entries[0].status, "refused");
    assert.equal(payload.entries[0].humanChoice, "require_changes");
    assert.equal(
      payload.agentPrompt[0],
      "No pending Project Policy decision needs a human response right now."
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow apply-decisions previews and writes policy suggestion drafts idempotently", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-apply-decisions-"));
  try {
    const resolvedDir = path.join(dir, ".snipara", "decisions", "resolved");
    fs.mkdirSync(resolvedDir, { recursive: true });
    const record = {
      schemaVersion: "snipara.decision_resolution.v0",
      request: {
        schemaVersion: "snipara.decision_request.v0",
        requestId: "decision-promote-policy",
        fingerprint: "fingerprint-promote-policy",
        createdAt: "2026-07-06T08:00:00.000Z",
        producer: {
          kind: "policy_suggestion",
          command: "workflow decide",
          sourceRef: ".snipara/decisions/resolved",
        },
        decision: "promote_recurring_decision_policy",
        question: "Create a reusable triage policy?",
        blocking: false,
        expiresAt: null,
        evidence: {
          summary: "Repeated decisions should become a reviewable Project Policy draft.",
          refs: ["decision-a", "decision-b"],
          reasonCodes: ["recurring_decision_receipts", "project_policy"],
          files: ["AGENTS.md"],
          applyPath: "manual_context_review",
          applyCommand: "Review the suggested rule manually.",
        },
        options: ["create_policy_suggestion", "ignore_once", "reject_policy_suggestion"],
        recommendation: "create_policy_suggestion",
      },
      response: {
        schemaVersion: "snipara.decision_response.v0",
        requestId: "decision-promote-policy",
        choice: "create_policy_suggestion",
        reviewer: "alopez",
        note: "Make it a local draft first.",
        appliedActions: [],
        resolvedAt: "2026-07-06T08:05:00.000Z",
      },
    };
    fs.writeFileSync(
      path.join(resolvedDir, `${record.request.requestId}.json`),
      `${stableTestJsonStringify(record)}\n`,
      "utf8"
    );

    let result = runCli(["workflow", "apply-decisions", "--dry-run", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    let payload = JSON.parse(result.stdout);
    assert.equal(payload.dryRun, true);
    assert.equal(payload.summary.needsApply, 1);
    assert.equal(payload.summary.written, 0);
    assert.equal(payload.items[0].state, "needs_apply");
    assert.match(payload.items[0].policyDraftPath, /\.snipara\/policies\/drafts/);
    assert.equal(
      fs.existsSync(
        path.join(dir, ".snipara", "policies", "drafts", "decision-promote-policy.json")
      ),
      false
    );

    result = runCli(["workflow", "apply-decisions", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    payload = JSON.parse(result.stdout);
    assert.equal(payload.dryRun, false);
    assert.equal(payload.summary.written, 1);
    assert.equal(payload.summary.applied, 1);
    assert.equal(payload.items[0].state, "applied");
    assert.equal(
      fs.existsSync(
        path.join(dir, ".snipara", "policies", "drafts", "decision-promote-policy.json")
      ),
      true
    );

    result = runCli(["workflow", "apply-decisions", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    payload = JSON.parse(result.stdout);
    assert.equal(payload.summary.written, 0);
    assert.equal(payload.summary.applied, 1);
    assert.equal(payload.items[0].alreadyApplied, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow sync-policy-ledger dry-run collects local policy receipts without network", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-sync-policy-ledger-"));
  try {
    const resolvedDir = path.join(dir, ".snipara", "decisions", "resolved");
    fs.mkdirSync(resolvedDir, { recursive: true });
    const record = {
      schemaVersion: "snipara.decision_resolution.v0",
      request: {
        schemaVersion: "snipara.decision_request.v0",
        requestId: "decision-sync-policy",
        fingerprint: "fingerprint-sync-policy",
        createdAt: "2026-07-06T08:00:00.000Z",
        producer: {
          kind: "policy_suggestion",
          command: "workflow decide",
          sourceRef: ".snipara/decisions/resolved",
        },
        decision: "promote_sync_policy",
        question: "Create a reusable sync policy?",
        blocking: false,
        expiresAt: null,
        evidence: {
          summary: "Repeated decisions should be visible in the hosted ledger.",
          refs: ["decision-sync-policy"],
          reasonCodes: ["project_policy"],
          files: ["AGENTS.md"],
          applyPath: "manual_context_review",
          applyCommand: "Review the suggested rule manually.",
        },
        options: ["create_policy_suggestion", "reject_policy_suggestion"],
        recommendation: "create_policy_suggestion",
      },
      response: {
        schemaVersion: "snipara.decision_response.v0",
        requestId: "decision-sync-policy",
        choice: "create_policy_suggestion",
        reviewer: "alopez",
        note: "Sync this receipt.",
        appliedActions: [],
        resolvedAt: "2026-07-06T08:05:00.000Z",
      },
    };
    fs.writeFileSync(
      path.join(resolvedDir, `${record.request.requestId}.json`),
      `${stableTestJsonStringify(record)}\n`,
      "utf8"
    );

    let result = runCli(["workflow", "apply-decisions", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);

    result = runCli(["workflow", "sync-policy-ledger", "--dry-run", "--json"], { cwd: dir });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.dryRun, true);
    assert.equal(payload.summary.resolvedDecisions, 1);
    assert.equal(payload.summary.applyReceipts, 1);
    assert.equal(payload.summary.policyDrafts, 1);
    assert.equal(payload.summary.total, 3);
    assert.deepEqual(payload.artifacts.map((artifact) => artifact.kind).sort(), [
      "apply_receipt",
      "decision_resolution",
      "policy_draft",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("passed labels remain declarations rather than independently verified completion", () => {
  const report = buildFinalCommitReport({
    cwd: os.tmpdir(),
    summary: "done",
    outcome: "completed",
    evidence: ["passed:all tests", "passed:objective accepted"],
    whyCapture: {
      status: "skipped",
      sourceKind: "final_commit",
      previewCandidates: [],
      pendingMemories: [],
      duplicates: [],
      failed: [],
    },
    finalCommitResult: {},
  });
  assert.equal(report.evidence.counts.passed, 2);
  assert.equal(report.completionEvidence.taskProofs, "not_checked");
  assert.equal(report.completionEvidence.objectiveAcceptance, "not_checked");
});
for (const preset of ["bugfix", "feature", "legacy"]) {
  test(`portable ${preset} scaffold round-trips through current loader and public CLI`, () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-portable-preset-"));
    try {
      const result = runCli(
        ["workflow", "scaffold", "--preset", preset, "--goal", "Bounded example", "--json"],
        { cwd: d }
      );
      assert.equal(result.status, 0, result.stderr);
      const output = JSON.parse(result.stdout);
      const file = output.output_path;
      const plan = JSON.parse(fs.readFileSync(file));
      assert.equal(plan.goal, "Bounded example");
      assert.equal(plan.mode, preset === "bugfix" ? "standard" : "full");
      const phases = normalizeWorkflowPlanInput(plan, plan.goal);
      assert.equal(phases.length, plan.steps.length);
      assert.ok(phases.every((phase) => phase.acceptance && phase.query && phase.gates.length));
      assert.ok(!JSON.stringify(plan).includes("orchestrator"));
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
}

test("workflow sessions separate logical identity from persisted IDs across resumes and actors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-session-identity-"));
  const planFile = path.join(dir, "plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({ mode: "full", steps: [{ id: "fix", title: "Fix", files: ["src/a.ts"] }] })
  );
  const preloadPath = writeWorkflowPreload(dir);
  const log = path.join(dir, "calls.jsonl");
  const baseEnv = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
    SNIPARA_TEST_COLLAB_LOG: log,
  };
  const start = (id, actor) => {
    const result = runCli(
      [
        "workflow",
        "start",
        "--id",
        id,
        "--goal",
        "Verify identity",
        "--plan-file",
        planFile,
        "--skip-agent-context",
        "--force",
        "--json",
      ],
      {
        cwd: dir,
        nodeArgs: ["--require", preloadPath],
        env: { ...baseEnv, SNIPARA_AGENT_ID: actor },
      }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const receipt = JSON.parse(result.stdout).coordination.startReceipt;
    assert.equal(receipt.hostedSessionStatus, "ok");
    assert.equal(receipt.hostedClaimStatus, "ok");
    assert.ok(receipt.leaseCount > 0);
    return receipt.workSessionId;
  };
  const a = start("alpha", "alice");
  assert.equal(start("alpha", "alice"), a);
  assert.notEqual(start("beta", "alice"), a);
  assert.notEqual(start("alpha", "bob"), a);
  assert.equal(start("alpha", "alice"), a);
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  const sessions = calls.filter((c) => c.pathname.endsWith("/collaboration/sessions"));
  assert.equal(sessions[0].body.workSessionId, undefined);
  assert.ok(sessions[0].body.sessionId.startsWith("workflow:alpha:"));
  assert.equal(sessions[1].body.workSessionId, a);
  assert.equal(sessions[2].body.workSessionId, undefined);
  assert.equal(sessions[3].body.workSessionId, undefined);
  for (const c of calls.filter((c) => c.pathname.endsWith("/collaboration/leases")))
    assert.ok(c.body.workSessionId.startsWith("hosted_"));
});

test("workflow does not claim hosted leases when session creation is refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-session-refused-"));
  const plan = path.join(dir, "plan.json");
  fs.writeFileSync(
    plan,
    JSON.stringify({ mode: "full", steps: [{ id: "edit", title: "Edit", files: ["src/a.ts"] }] })
  );
  const preload = writeWorkflowPreload(dir);
  const log = path.join(dir, "calls.jsonl");
  const result = runCli(
    [
      "workflow",
      "start",
      "--goal",
      "Refused session",
      "--plan-file",
      plan,
      "--skip-agent-context",
      "--json",
    ],
    {
      cwd: dir,
      nodeArgs: ["--require", preload],
      env: {
        SNIPARA_API_KEY: "test-key",
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.example.test",
        SNIPARA_TEST_COLLAB_LOG: log,
        SNIPARA_TEST_SESSION_REFUSED: "1",
      },
    }
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const receipt = JSON.parse(result.stdout).coordination.startReceipt;
  assert.equal(receipt.hostedSessionStatus, "error");
  assert.equal(receipt.hostedClaimStatus, "skipped");
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.filter((c) => c.pathname.endsWith("/collaboration/leases")).length, 0);
});

test("partial commits close work without blocking the workflow, and --done-by records another session's task", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-workflow-partial-"));
  const planFile = path.join(dir, "workflow-plan.json");
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      mode: "standard",
      steps: [
        {
          id: "build",
          title: "Build",
          query: "Build the feature",
          tasks: [
            { id: "mine", title: "Mine", query: "Build my part", files: ["src/mine.ts"] },
            { id: "theirs", title: "Theirs", query: "Build their part", files: ["src/theirs.ts"] },
          ],
        },
        {
          id: "ship",
          title: "Ship",
          query: "Ship it",
          depends_on: ["build"],
          tasks: [{ id: "release", title: "Release", query: "Release it" }],
        },
      ],
    }),
    "utf8"
  );
  const preloadPath = writeWorkflowPreload(dir);
  const env = {
    SNIPARA_API_KEY: "test-key",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.example.test",
  };
  const run = (args) => runCli(args, { cwd: dir, nodeArgs: ["--require", preloadPath], env });
  const state = () =>
    JSON.parse(fs.readFileSync(path.join(dir, ".snipara", "workflow", "current.json"), "utf8"));
  const ok = (result) => assert.equal(result.status, 0, result.stderr || result.stdout);

  ok(run(["workflow", "start", "--goal", "Ship with gaps", "--plan-file", planFile, "--json"]));
  ok(run(["workflow", "task-start", "build", "mine", "--json"]));
  const partial = run([
    "workflow",
    "task-commit",
    "build",
    "mine",
    "--summary",
    "Done; the slow test was not run",
    "--outcome",
    "partial",
    "--json",
  ]);
  ok(partial);
  assert.equal(JSON.parse(partial.stdout).task.status, "partial");
  assert.equal(state().status, "active");
  assert.equal(state().phases[0].status, "in_progress");

  const refused = run([
    "workflow",
    "task-commit",
    "build",
    "theirs",
    "--summary",
    "Done elsewhere",
    "--json",
  ]);
  assert.notEqual(refused.status, 0);
  assert.match(
    `${refused.stderr}${refused.stdout}`,
    /only in-progress tasks can be committed\. For work another session did, pass --done-by/
  );

  const elsewhere = run([
    "workflow",
    "task-commit",
    "build",
    "theirs",
    "--summary",
    "Merged by the other session",
    "--done-by",
    "session S-502, PR #70",
    "--json",
  ]);
  ok(elsewhere);
  const theirs = state().phases[0].tasks.find((task) => task.id === "theirs");
  assert.equal(theirs.status, "completed");
  assert.equal(theirs.doneBy, "session S-502, PR #70");

  ok(
    run([
      "workflow",
      "phase-commit",
      "build",
      "--summary",
      "Built; one check left",
      "--outcome",
      "partial",
      "--json",
    ])
  );
  const afterPhase = state();
  assert.equal(afterPhase.phases[0].status, "partial");
  assert.equal(afterPhase.phases[0].tasks.find((task) => task.id === "mine").status, "partial");
  assert.equal(afterPhase.status, "active");
  assert.equal(afterPhase.currentPhaseId, "ship");
  ok(run(["workflow", "phase-start", "ship", "--json"]));
});

test("config --json reports the configuration without the key and exits 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-config-json-"));
  const key = ["config", "json", "fixture", "value"].join("-");
  const result = runCli(["config", "--json"], {
    cwd: dir,
    env: { HOME: dir, SNIPARA_API_KEY: key, SNIPARA_PROJECT_ID: "project_1" },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(!result.stdout.includes(key));
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.apiKeySet, true);
  assert.equal(typeof payload.configPath, "string");
});

test("resume and phase-start flag stale receipts in text, compact JSON and detail JSON", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-stale-receipts-"));
  try {
    writeWorkflowState(dir);
    runGit(dir, ["init", "-q", "-b", "main"]);
    runGit(dir, ["config", "user.name", "Fixture"]);
    runGit(dir, ["config", "user.email", "fixture@example.com"]);
    fs.writeFileSync(path.join(dir, ".gitignore"), ".snipara/\n");
    fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-qm", "base"]);
    runGit(dir, ["checkout", "-qb", "feature"]);
    fs.appendFileSync(path.join(dir, "a.txt"), "feature\n");
    runGit(dir, ["commit", "-qam", "feature"]);
    const run = (args) =>
      runCli(args, {
        cwd: dir,
        env: { SNIPARA_LOCAL_ONLY: "1", SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1" },
      });
    const noReceipts = run(["workflow", "resume", "--json"]);
    assert.equal(JSON.parse(noReceipts.stdout).receiptStatus, undefined);
    const reviewed = run([
      "review",
      "--no-memory",
      "--reviewer",
      `cat >/dev/null; echo '{"findings":[]}'`,
      "--json",
    ]);
    assert.equal(reviewed.status, 0, reviewed.stderr || reviewed.stdout);
    const old = JSON.parse(reviewed.stdout);
    const recorded = run(["verdict", "record-check", "--name", "unit", "--json"]);
    assert.equal(recorded.status, 0, recorded.stderr || recorded.stdout);
    assert.doesNotMatch(run(["workflow", "resume"]).stdout, /Receipts:/);
    assert.equal(
      JSON.parse(run(["workflow", "phase-start", "verify", "--no-brief", "--json"]).stdout)
        .receiptStatus,
      undefined
    );
    // An unrelated committed file changes the tree, but leaves the branch's a.txt diff identical.
    fs.writeFileSync(path.join(dir, "b.txt"), "new\n");
    runGit(dir, ["add", "b.txt"]);
    runGit(dir, ["commit", "-qm", "new file"]);
    for (const command of [
      ["workflow", "resume"],
      ["workflow", "phase-start", "verify", "--no-brief"],
    ]) {
      for (const flags of [[], ["--json"], ["--json", "--detail"]]) {
        const result = run([...command, ...flags]);
        assert.match(result.stdout, /Receipts:/, result.stderr);
        assert.match(result.stdout, new RegExp(old.tree.slice(0, 8)));
        assert.match(result.stdout, /Run the checks again/);
        assert.match(result.stdout, /carried over for 1 of 2 files/);
        if (flags.includes("--json")) {
          const status = JSON.parse(result.stdout).receiptStatus;
          assert.equal(status.carriedFiles, 1);
          assert.equal(status.tree, runGit(dir, ["rev-parse", "HEAD^{tree}"]));
        }
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resume drops hosted review-pack advice with no CLI command and keeps actionable recommendations", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-resume-advice-"));
  try {
    writeWorkflowState(dir);
    const preloadPath = writeWorkflowPreload(dir);
    const vague =
      "Confirm the requested branch has recent review packs before relying on this surface.";
    for (const flags of [["--json"], ["--detail", "--json"], ["--detail"]]) {
      const result = runCli(["workflow", "resume", ...flags], {
        cwd: dir,
        nodeArgs: ["--require", preloadPath],
        env: {
          SNIPARA_API_KEY: ["fixture", "credential"].join("-"),
          SNIPARA_PROJECT_ID: "snipara",
          SNIPARA_API_URL: "https://api.snipara.com",
          SNIPARA_TEST_RESUME_ACTIONS: JSON.stringify([vague, "Run snipara-companion verdict"]),
        },
      });
      assert.doesNotMatch(result.stdout, /Confirm the requested branch/);
      assert.match(result.stdout, /Run snipara-companion verdict/, result.stderr);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow commit commands reject free-text outcomes and list allowed values", () => {
  for (const command of [
    ["workflow", "phase-commit", "verify"],
    ["workflow", "task-commit", "verify", "check"],
    ["workflow", "final-commit"],
    ["task-commit"],
    ["final-commit"],
  ]) {
    const result = runCli([...command, "-s", "A summary", "-o", "A sentence about the result"], {
      usage: false,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Allowed choices are completed, partial, blocked, abandoned/);
  }
});

test("workflow start help and missing-files advice show phase and task files JSON", () => {
  const help = runCli(["workflow", "start", "--help"]);
  assert.equal(help.status, 0, help.stderr);
  const examples = [help.stdout, phasePlanAdvice([{ id: "build" }])[0]];
  for (const text of examples) {
    const example = JSON.parse(text.slice(text.indexOf("{")).trim());
    assert.deepEqual(example.phases[0].files, ["src/app.ts"]);
    assert.deepEqual(example.phases[0].tasks[0].files, ["src/app.ts"]);
  }
});

for (const command of ["phase-commit", "final-commit", "standalone-final-commit"]) {
  test(`${command} defaults its summary from the managed plan`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-default-summary-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    writeWorkflowState(dir, { completed: command !== "phase-commit" });
    const args = command === "standalone-final-commit" ? ["final-commit"] : ["workflow", command];
    const result = runCli([...args, ...(command === "phase-commit" ? ["verify"] : []), "--json"], {
      cwd: dir,
      nodeArgs: ["-r", writeWorkflowPreload(dir)],
      env: {
        SNIPARA_API_KEY: ["test", "key"].join("-"),
        SNIPARA_PROJECT_ID: "project_1",
        SNIPARA_API_URL: "https://api.example.test",
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const state = JSON.parse(
      fs.readFileSync(path.join(dir, ".snipara/workflow/current.json"), "utf8")
    );
    assert.equal(
      command === "phase-commit" ? state.phases[1].summary : state.lastCommit.summary,
      command === "phase-commit"
        ? "Verify commands: completed"
        : "Ship companion continuity commands: completed"
    );
  });
}

for (const command of ["phase-commit", "task-commit"]) {
  test(`blocked ${command} prints the exact task-retry command`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-blocked-retry-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    writeWorkflowState(dir);
    const statePath = path.join(dir, ".snipara/workflow/current.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    state.phases[1].tasks = [
      {
        id: "check",
        title: "Check",
        query: "Check",
        status: "in_progress",
        attempt: 1,
        maxAttempts: 3,
      },
    ];
    fs.writeFileSync(statePath, JSON.stringify(state));
    const result = runCli(
      [
        "workflow",
        command,
        "verify",
        ...(command === "task-commit" ? ["check", "-s", "Needs repair"] : []),
        "-o",
        "blocked",
      ],
      {
        cwd: dir,
        nodeArgs: ["-r", writeWorkflowPreload(dir)],
        env: {
          SNIPARA_API_KEY: ["test", "key"].join("-"),
          SNIPARA_PROJECT_ID: "project_1",
          SNIPARA_API_URL: "https://api.example.test",
        },
      }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(
      result.stdout.includes(
        'snipara-companion workflow task-retry verify check -r "<what should change>"'
      ),
      result.stdout
    );
    if (command === "phase-commit") {
      assert.equal(
        JSON.parse(fs.readFileSync(statePath, "utf8")).phases[1].summary,
        "Verify commands: blocked"
      );
    }
    const retry = runCli(
      ["workflow", "task-retry", "verify", "check", "-r", "Repair the check", "--json"],
      { cwd: dir }
    );
    assert.equal(retry.status, 0, retry.stderr || retry.stdout);
  });
}
