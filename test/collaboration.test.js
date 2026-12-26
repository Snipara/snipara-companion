const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const {
  COLLABORATION_STATE_RELATIVE_PATH,
  buildCollaborationActor,
  buildCollaborationGuardActionCards,
  buildHostedGuardPayload,
  buildCollaborationHooksInstallPlan,
  compactHostedGuardResources,
  createEmptyCollaborationState,
  getCollaborationStatePath,
  deriveLocalCollaborationResourcesFromFiles,
  loadCollaborationState,
  normalizeCollaborationFiles,
  parseCollaborationResources,
  saveCollaborationState,
  shouldFailCollaborationGuard,
} = require("../dist/index.js");

const cliPath = path.join(__dirname, "..", "dist", "index.js");

function runCli(args, options = {}) {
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

  return spawnSync(process.execPath, [...(options.nodeArgs ?? []), cliPath, ...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env,
  });
}

function writeHostedCollaborationPreload(dir) {
  const preloadPath = path.join(dir, "collaboration-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      "globalThis.fetch = async (url, init = {}) => {",
      "  const parsedUrl = new URL(String(url));",
      "  const path = parsedUrl.pathname;",
      "  const body = init.body ? JSON.parse(init.body) : {};",
      "  const logPath = process.env.SNIPARA_TEST_COLLAB_LOG;",
      "  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify({ path, method: init.method, body })}\\n`, 'utf8');",
      "  const project = { id: 'project_1', name: 'App', slug: 'app' };",
      "  if (path.endsWith('/collaboration/sessions') && init.method === 'POST') {",
      "    const resources = [",
      "      ...(body.resources || []),",
      "      ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file })),",
      "    ];",
      "    return ok({",
      "      project,",
      "      session: {",
      "        id: body.workSessionId || 'work_1',",
      "        actorId: body.actorId || 'agent_1',",
      "        actorType: body.actorType || 'AGENT',",
      "        actorLabel: body.actorLabel || 'Codex',",
      "        sessionId: body.sessionId || 'session_1',",
      "        client: body.client || 'snipara-companion',",
      "        repository: body.repository || 'acme/app',",
      "        branch: body.branch || 'dev',",
      "        task: body.task || null,",
      "        status: 'ACTIVE',",
      "        dirtyFiles: body.files || [],",
      "        startedAt: '2026-06-09T12:00:00.000Z',",
      "        lastHeartbeatAt: '2026-06-09T12:00:00.000Z',",
      "      },",
      "      resources,",
      "    }, 201);",
      "  }",
      "  if (path.endsWith('/collaboration/sessions') && init.method === 'GET') {",
      "    return ok({",
      "      project,",
      "      sessions: [{ id: 'work_1', actorId: 'agent_1', actorType: 'AGENT', status: 'ACTIVE', dirtyFiles: ['src/index.ts'] }],",
      "      leases: [{ id: 'lease_1', resourceKind: 'FILE', resourceId: 'src/index.ts', mode: 'EXCLUSIVE', status: 'ACTIVE', claimedByActorId: 'agent_1', claimedByActorType: 'AGENT' }],",
      "      events: [{ id: 'event_1', eventType: 'guard.evaluate', severity: 'WARNING', summary: 'Review overlap', createdAt: '2026-06-09T12:02:00.000Z' }],",
      "      sessionSnapshots: [],",
      "      leaseSnapshots: [],",
      "    });",
      "  }",
      "  if (path.endsWith('/collaboration/leases') && init.method === 'POST') {",
      "    const resources = [",
      "      ...(body.resources || []),",
      "      ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file })),",
      "    ];",
      "    return ok({",
      "      project,",
      "      resources,",
      "      leases: resources.map((resource, index) => ({",
      "        id: `lease_${index + 1}`,",
      "        workSessionId: body.workSessionId || 'work_1',",
      "        resourceKind: resource.kind,",
      "        resourceId: resource.id,",
      "        resourceLabel: resource.label || null,",
      "        mode: body.mode || 'ADVISORY',",
      "        status: 'ACTIVE',",
      "        claimedByActorId: body.actorId || 'agent_1',",
      "        claimedByActorType: body.actorType || 'AGENT',",
      "        claimedByLabel: body.actorLabel || 'Codex',",
      "        reason: body.reason || null,",
      "        claimedAt: '2026-06-09T12:01:00.000Z',",
      "        heartbeatAt: '2026-06-09T12:01:00.000Z',",
      "        expiresAt: body.ttlSeconds ? new Date(Date.now() + body.ttlSeconds * 1000).toISOString() : null,",
      "      })),",
      "    }, 201);",
      "  }",
      "  if (path.includes('/collaboration/leases/') && init.method === 'PATCH') {",
      "    const leaseId = path.split('/').pop();",
      "    return ok({",
      "      project,",
      "      lease: { id: leaseId, resourceKind: 'FILE', resourceId: 'src/index.ts', mode: 'EXCLUSIVE', status: 'RELEASED', claimedByActorId: 'agent_1', claimedByActorType: 'AGENT' },",
      "    });",
      "  }",
      "  if (path.endsWith('/collaboration/guard') && init.method === 'POST') {",
      "    const resources = [",
      "      ...(body.resources || []),",
      "      ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file })),",
      "    ];",
      "    return ok({",
      "      project,",
      "      resources,",
      "      evaluation: {",
      "        decision: 'BLOCKED',",
      "        severity: 'CRITICAL',",
      "        evaluatedAt: '2026-06-09T12:02:00.000Z',",
      "        resources,",
      "        conflicts: [{",
      "          code: 'hard_block_lease_overlap',",
      "          decision: 'BLOCKED',",
      "          severity: 'CRITICAL',",
      "          resource: resources[0],",
      "          conflictingActor: { actorId: 'agent_2', actorType: 'AGENT', actorLabel: 'Other agent' },",
      "          reason: 'Other agent has a hard block on FILE:src/index.ts.',",
      "          recommendedAction: 'Wait for release or coordinate override.',",
      "          leaseId: 'lease_blocking',",
      "        }],",
      "        recommendedActions: ['Wait for release or coordinate override.'],",
      "      },",
      "      guardEvent: { id: 'guard_1' },",
      "    });",
      "  }",
      "  return ok({});",
      "};",
      "function ok(data, status = 200) {",
      "  return {",
      "    ok: true,",
      "    status,",
      "    statusText: 'OK',",
      "    json: async () => ({ success: true, data }),",
      "  };",
      "}",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

function writeHostedReviewOnlyGuardPreload(dir) {
  const preloadPath = path.join(dir, "collaboration-review-only-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      "globalThis.fetch = async (url, init = {}) => {",
      "  const parsedUrl = new URL(String(url));",
      "  const path = parsedUrl.pathname;",
      "  const body = init.body ? JSON.parse(init.body) : {};",
      "  const logPath = process.env.SNIPARA_TEST_COLLAB_LOG;",
      "  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify({ path, method: init.method, body })}\\n`, 'utf8');",
      "  const project = { id: 'project_1', name: 'App', slug: 'app' };",
      "  if (path.endsWith('/collaboration/guard') && init.method === 'POST') {",
      "    const resources = [",
      "      ...(body.resources || []),",
      "      ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file })),",
      "    ];",
      "    return ok({",
      "      project,",
      "      resources,",
      "      evaluation: {",
      "        decision: 'REVIEW_REQUIRED',",
      "        severity: 'WARNING',",
      "        evaluatedAt: '2026-06-09T12:02:00.000Z',",
      "        resources,",
      "        conflicts: [",
      "          {",
      "            code: 'stale_session_overlap',",
      "            decision: 'WATCH',",
      "            severity: 'WATCH',",
      "            resource: resources[0],",
      "            conflictingActor: { actorId: body.actorId || 'agent_1', actorType: 'AGENT', actorLabel: 'Codex' },",
      "            reason: 'Codex has stale activity on snipara-web.',",
      "            recommendedAction: 'Refresh collaboration state before treating this resource as free.',",
      "            workSessionId: body.workSessionId || 'work_1',",
      "          },",
      "          {",
      "            code: 'decision_consistency_review',",
      "            decision: 'REVIEW_REQUIRED',",
      "            severity: 'WARNING',",
      "            resource: resources[0],",
      "            conflictingActor: { actorId: 'memory', actorType: 'SYSTEM', actorLabel: 'Decision Consistency' },",
      "            reason: 'Change touches approved decision mem_1; review consistency before proceeding.',",
      "            recommendedAction: 'Review the recorded decision and update or supersede it if this change is intentional.',",
      "          },",
      "        ],",
      "        recommendedActions: [",
      "          'Refresh collaboration state before treating this resource as free.',",
      "          'Review the recorded decision and update or supersede it if this change is intentional.',",
      "        ],",
      "      },",
      "      guardEvent: { id: 'guard_1' },",
      "    });",
      "  }",
      "  return ok({});",
      "};",
      "function ok(data, status = 200) {",
      "  return {",
      "    ok: true,",
      "    status,",
      "    statusText: 'OK',",
      "    json: async () => ({ success: true, data }),",
      "  };",
      "}",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

function writeHostedGoGuardPreload(dir) {
  const preloadPath = path.join(dir, "collaboration-go-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "globalThis.fetch = async (url, init = {}) => {",
      "  const parsedUrl = new URL(String(url));",
      "  const path = parsedUrl.pathname;",
      "  const body = init.body ? JSON.parse(init.body) : {};",
      "  const project = { id: 'project_1', name: 'App', slug: 'app' };",
      "  if (path.endsWith('/collaboration/guard') && init.method === 'POST') {",
      "    const resources = [",
      "      ...(body.resources || []),",
      "      ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file })),",
      "    ];",
      "    return ok({",
      "      project,",
      "      resources,",
      "      evaluation: {",
      "        decision: 'CLEAR',",
      "        severity: 'INFO',",
      "        evaluatedAt: '2026-06-09T12:02:00.000Z',",
      "        resources,",
      "        conflicts: [],",
      "        recommendedActions: [],",
      "      },",
      "      guardEvent: { id: 'guard_1' },",
      "    });",
      "  }",
      "  return ok({});",
      "};",
      "function ok(data, status = 200) {",
      "  return { ok: true, status, statusText: 'OK', json: async () => ({ success: true, data }) };",
      "}",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

function hostedEnv(extra = {}) {
  return {
    SNIPARA_API_KEY: "snp-test",
    SNIPARA_PROJECT_ID: "project_1",
    SNIPARA_API_URL: "https://api.snipara.com",
    SNIPARA_SESSION_ID: "session_1",
    SNIPARA_AUTOMATION_CLIENT: "codex",
    ...extra,
  };
}

test("collaboration helpers normalize files, resources, and local state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-state-"));
  const resources = parseCollaborationResources(["file:./src/index.ts", "ROUTE:/api/projects"]);
  const state = createEmptyCollaborationState(new Date("2026-06-09T12:00:00.000Z"));

  state.workSessionId = "work_1";
  state.files = normalizeCollaborationFiles(["./src/index.ts", "src/index.ts"]);
  state.resources = resources;
  saveCollaborationState(state, dir);

  assert.equal(getCollaborationStatePath(dir), path.join(dir, COLLABORATION_STATE_RELATIVE_PATH));
  const loaded = loadCollaborationState(dir);
  assert.equal(loaded.schemaVersion, "snipara.collaboration.v1");
  assert.deepEqual(loaded.files, ["src/index.ts"]);
  assert.deepEqual(loaded.resources, [
    { kind: "FILE", id: "src/index.ts" },
    { kind: "ROUTE", id: "/api/projects" },
  ]);

  fs.writeFileSync(getCollaborationStatePath(dir), "{not-json", "utf8");
  const recovered = loadCollaborationState(dir);
  assert.equal(recovered.schemaVersion, "snipara.collaboration.v1");
  assert.deepEqual(recovered.files, []);
});

test("collaboration local state expires stale active leases on load", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-expired-"));
  const state = createEmptyCollaborationState(new Date("2026-06-09T12:00:00.000Z"));
  state.workSessionId = "workflow:lease-hygiene";
  state.leases = [
    {
      id: "lease_expired",
      mode: "ADVISORY",
      status: "ACTIVE",
      resources: [{ kind: "FILE", id: "src/index.ts" }],
      claimedAt: "2026-06-09T12:00:00.000Z",
      expiresAt: "2020-01-01T00:00:00.000Z",
      workSessionId: "workflow:lease-hygiene",
    },
  ];
  saveCollaborationState(state, dir);

  const loaded = loadCollaborationState(dir);
  assert.equal(loaded.leases[0].status, "EXPIRED");
});

test("collaboration local state keeps active leases and only the newest 200 released or expired", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-prune-"));
  const state = createEmptyCollaborationState();
  const at = (minute) => new Date(Date.UTC(2026, 10, 25, 0, minute)).toISOString();
  const lease = (id, status, minute) => ({
    id,
    mode: "EXCLUSIVE",
    status,
    claimedAt: at(minute),
    expiresAt: "2099-01-01T00:00:00.000Z",
    resources: [{ kind: "SURFACE", id: "checkout-git-write" }],
  });
  state.leases = [lease("active_oldest", "ACTIVE", 0)];
  for (let minute = 1; minute <= 300; minute++)
    state.leases.push(lease(`old_${minute}`, minute % 2 ? "RELEASED" : "EXPIRED", minute));
  saveCollaborationState(state, dir);

  const ids = loadCollaborationState(dir).leases.map((item) => item.id);
  assert.equal(ids.length, 201);
  assert.ok(ids.includes("active_oldest") && ids.includes("old_300") && ids.includes("old_101"));
  assert.ok(!ids.includes("old_100"));
});

test("collaboration helpers derive file surfaces and omit symbols when ranges are unknown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-resources-"));
  fs.mkdirSync(path.join(dir, "apps/web/src/app/api/projects/[projectId]/guard"), {
    recursive: true,
  });
  const routePath = "apps/web/src/app/api/projects/[projectId]/guard/route.ts";
  fs.writeFileSync(
    path.join(dir, routePath),
    "export function POST() { return Response.json({ ok: true }); }\n",
    "utf8"
  );

  const resources = deriveLocalCollaborationResourcesFromFiles([routePath], dir, 100);
  const keys = resources.map((resource) => `${resource.kind}:${resource.id}`);

  assert.ok(keys.includes(`FILE:${routePath}`));
  assert.ok(keys.includes("ROUTE:/api/projects/:projectId/guard"));
  assert.ok(keys.includes("PACKAGE:snipara-web"));
  assert.equal(resources.filter((resource) => resource.kind === "SYMBOL").length, 0);
  assert.ok(keys.includes("SURFACE:tests:apps/web/src/app/api/projects/[projectId]/guard/route"));
});

test("collaboration guard payload caps hosted files and symbol resources", () => {
  const files = Array.from({ length: 520 }, (_, index) => `src/file-${index}.ts`);
  const resources = [
    { kind: "DEPLOY", id: "production-deployment" },
    { kind: "SURFACE", id: "deployment" },
    ...Array.from({ length: 980 }, (_, index) => ({
      kind: "SYMBOL",
      id: `symbol:${index.toString().padStart(4, "0")}`,
      sourcePath: `src/file-${index % 20}.ts`,
    })),
  ];

  const payload = buildHostedGuardPayload(files, resources);
  assert.equal(payload.files.length, 450);
  assert.equal(payload.filesTruncated, true);
  assert.equal(payload.resources.length <= 850, true);
  assert.equal(payload.resourcesTruncated, true);
  assert.equal(
    payload.resources.some(
      (resource) => resource.kind === "CUSTOM" && resource.id === "hosted-guard-resource-summary"
    ),
    true
  );
  assert.equal(
    payload.resources.some(
      (resource) => resource.kind === "DEPLOY" && resource.id === "production-deployment"
    ),
    true
  );

  const compactedResources = compactHostedGuardResources(resources);
  assert.equal(compactedResources.length <= 850, true);
});

test("collaboration start publishes a hosted work session and stores local state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-start-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");

  const result = runCli(
    [
      "collaboration",
      "start",
      "--summary",
      "Add safe collaboration guards",
      "--files",
      "src/index.ts",
      "--actor-id",
      "agent_1",
      "--actor",
      "Codex",
      "--branch",
      "dev",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hosted.status, "ok");
  assert.equal(payload.state.workSessionId, "work_1");
  assert.equal(payload.state.actorId, "agent_1");
  assert.deepEqual(payload.state.files, ["src/index.ts"]);
  assert.equal(fs.existsSync(path.join(dir, COLLABORATION_STATE_RELATIVE_PATH)), true);

  const logged = fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(logged[0].body.actorId, "agent_1");
  assert.equal(logged[0].body.task, "Add safe collaboration guards");
});

test("collaboration watch publishes presence and auto-claims resources once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-watch-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/index.ts"), "export const value = 1;\n", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");

  const result = runCli(
    [
      "collaboration",
      "watch",
      "--once",
      "--files",
      "src/index.ts",
      "--actor-id",
      "agent_1",
      "--branch",
      "dev",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hosted.status, "ok");
  assert.equal(payload.watch.claimHosted.status, "ok");
  assert.equal(payload.state.leases.length > 0, true);

  const logged = fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(
    logged.some((entry) => entry.path.endsWith("/collaboration/sessions")),
    true
  );
  assert.equal(
    logged.some((entry) => entry.path.endsWith("/collaboration/leases")),
    true
  );
});

test("collaboration claim creates hosted leases and keeps local lease state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-claim-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);

  const result = runCli(
    [
      "collaboration",
      "claim",
      "--files",
      "src/index.ts",
      "--mode",
      "EXCLUSIVE",
      "--reason",
      "editing entrypoint",
      "--actor-id",
      "agent_1",
      "--branch",
      "dev",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hosted.status, "ok");
  assert.equal(payload.hosted.data.leases[0].mode, "EXCLUSIVE");
  assert.equal(payload.state.leases[0].id, "lease_1");
  assert.equal(loadCollaborationState(dir).leases[0].status, "ACTIVE");
});

test("collaboration heartbeat and release preserve the lease owner identity", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-lease-owner-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/index.ts"), "export const value = 1;\n", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");
  const identityArgs = [
    "--actor-id",
    "agent_1",
    "--actor-type",
    "AGENT",
    "--actor",
    "Codex lease owner",
    "--session-id",
    "session_1",
  ];
  const options = {
    cwd: dir,
    env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
    nodeArgs: ["-r", preloadPath],
  };

  const claimed = runCli(
    ["collaboration", "claim", "--files", "src/index.ts", ...identityArgs, "--json"],
    options
  );
  assert.equal(claimed.status, 0, claimed.stderr || claimed.stdout);

  const watched = runCli(
    ["collaboration", "watch", "--once", "--files", "src/index.ts", ...identityArgs, "--json"],
    options
  );
  assert.equal(watched.status, 0, watched.stderr || watched.stdout);

  const released = runCli(
    ["collaboration", "release", "--all", ...identityArgs, "--json"],
    options
  );
  assert.equal(released.status, 0, released.stderr || released.stdout);

  const patchBodies = fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((entry) => entry.method === "PATCH")
    .map((entry) => entry.body);
  assert.equal(
    patchBodies.some((body) => body.action === "heartbeat"),
    true
  );
  assert.equal(
    patchBodies.some((body) => body.action === "release"),
    true
  );
  for (const body of patchBodies) {
    assert.equal(body.actorId, "agent_1");
    assert.equal(body.actorType, "AGENT");
    assert.equal(body.actorLabel, "Codex lease owner");
    assert.equal(body.sessionId, "session_1");
  }
});

test("collaboration release --claimed-for releases only the leases claimed with that reason", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-claimed-for-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");
  const state = createEmptyCollaborationState();
  const lease = (id, reason) => ({
    id,
    mode: "EXCLUSIVE",
    status: "ACTIVE",
    reason,
    claimedAt: new Date().toISOString(),
    expiresAt: "2099-01-01T00:00:00.000Z",
    resources: [{ kind: "SURFACE", id: "checkout-git-write" }],
  });
  state.leases = [
    lease("commit_1", "pre-commit git write"),
    lease("commit_2", "pre-commit git write"),
    lease("workflow_1", "Workflow start: plan"),
  ];
  saveCollaborationState(state, dir);
  const options = {
    cwd: dir,
    env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
    nodeArgs: ["-r", preloadPath],
  };

  const released = runCli(
    ["collaboration", "release", "--claimed-for", "pre-commit git write", "--json"],
    options
  );
  assert.equal(released.status, 0, released.stderr || released.stdout);
  const patched = fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((entry) => entry.method === "PATCH")
    .map((entry) => entry.path.split("/").pop())
    .sort();
  assert.deepEqual(patched, ["commit_1", "commit_2"]);
  const statuses = Object.fromEntries(
    loadCollaborationState(dir).leases.map((item) => [item.id, item.status])
  );
  assert.deepEqual(statuses, { commit_1: "RELEASED", commit_2: "RELEASED", workflow_1: "ACTIVE" });

  const none = runCli(
    ["collaboration", "release", "--claimed-for", "pre-push git write", "--json"],
    options
  );
  assert.equal(none.status, 0, none.stderr || none.stdout);
});

test("a stored guard keeps at most 20 well-formed conflicts, and an older state file has none", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-last-guard-"));
  const statePath = getCollaborationStatePath(dir);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const guard = {
    decision: "REVIEW_REQUIRED",
    severity: "WARNING",
    checkedAt: "2026-12-15T10:42:01.627Z",
    action: "pre-push",
    resources: [],
    conflictCount: 27,
  };
  const conflict = (index) => ({
    code: "sibling_worktree_overlap",
    decision: "REVIEW_REQUIRED",
    severity: "WARNING",
    resource: { kind: "FILE", id: `src/file-${index}.ts` },
    conflictingActor: { actorId: "agent_2", actorType: "AGENT" },
    reason: `src/file-${index}.ts overlaps another worktree`,
    recommendedAction: "Coordinate before continuing.",
  });
  const write = (lastGuard) =>
    fs.writeFileSync(statePath, JSON.stringify({ ...createEmptyCollaborationState(), lastGuard }));

  // Written before conflicts were kept: the count is all there is.
  write(guard);
  assert.deepEqual(loadCollaborationState(dir).lastGuard.conflicts, []);

  write({
    ...guard,
    conflicts: [
      null,
      "text",
      { code: "no_reason" },
      ...Array.from({ length: 25 }, (_, i) => conflict(i)),
    ],
  });
  const stored = loadCollaborationState(dir).lastGuard;
  assert.equal(stored.conflictCount, 27);
  assert.equal(stored.conflicts.length, 20);
  assert.equal(stored.conflicts[0].resource.id, "src/file-0.ts");
});

test("collaboration guard exits non-zero for hosted blocking conflicts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-guard-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);

  const result = runCli(
    [
      "collaboration",
      "guard",
      "--files",
      "src/index.ts",
      "--action",
      "edit",
      "--actor-id",
      "agent_1",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 2, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hosted.status, "ok");
  assert.equal(payload.hosted.data.evaluation.decision, "BLOCKED");
  assert.equal(payload.actionCards[0].kind, "blocking_conflict");
  assert.equal(payload.actionCards[0].safeToAck, false);
  assert.equal(payload.state.lastGuard.decision, "BLOCKED");
  const stored = loadCollaborationState(dir).lastGuard;
  assert.equal(stored.conflictCount, 1);
  // The hooks send the guard's output to /dev/null: the finding itself has to stay in the state file.
  assert.deepEqual(stored.conflicts, payload.hosted.data.evaluation.conflicts);
  assert.ok(stored.conflicts[0].reason && stored.conflicts[0].recommendedAction);
});

test("collaboration guard success is one line unless verbose", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-guard-go-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedGoGuardPreload(dir);

  const result = runCli(
    [
      "collaboration",
      "guard",
      "--files",
      "src/index.ts",
      "--action",
      "edit",
      "--actor-id",
      "agent_1",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout.trim(), "Collaboration guard: go");

  const verbose = runCli(
    [
      "collaboration",
      "guard",
      "--files",
      "src/index.ts",
      "--action",
      "edit",
      "--actor-id",
      "agent_1",
      "--verbose",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(verbose.status, 0, verbose.stderr || verbose.stdout);
  assert.match(verbose.stdout, /Collaboration guard/);
  assert.match(verbose.stdout, /State:/);
  assert.match(verbose.stdout, /Guard: CLEAR/);
});

test("collaboration guard can acknowledge review-only release warnings", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-review-only-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedReviewOnlyGuardPreload(dir);

  const blocked = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-deploy",
      "--action",
      "pre-deploy",
      "--actor-id",
      "agent_1",
      "--enforce",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(blocked.status, 2, blocked.stderr || blocked.stdout);
  const blockedPayload = JSON.parse(blocked.stdout);
  assert.equal(blockedPayload.hosted.data.evaluation.decision, "REVIEW_REQUIRED");
  assert.equal(blockedPayload.enforcement.reviewOnlyAcknowledged, false);
  // The hooks send stdout to /dev/null: stderr alone must say what was found and how to acknowledge it.
  assert.match(
    blocked.stderr,
    /REVIEW_REQUIRED decision_consistency_review on .*: Change touches approved decision mem_1/
  );
  assert.match(blocked.stderr, /Review-only: after reading the above, rerun .*--ack-review-only/);

  const acknowledged = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-deploy",
      "--action",
      "pre-deploy",
      "--actor-id",
      "agent_1",
      "--enforce",
      "--ack-review-only",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(acknowledged.status, 0, acknowledged.stderr || acknowledged.stdout);
  const payload = JSON.parse(acknowledged.stdout);
  assert.equal(payload.hosted.data.evaluation.decision, "REVIEW_REQUIRED");
  assert.equal(payload.enforcement.reviewOnlyAcknowledged, true);
  assert.equal(payload.enforcement.ackSource, "explicit");
  assert.equal(payload.enforcement.failed, false);
  assert.ok(payload.actionCards.some((card) => card.kind === "safe_to_ack" && card.safeToAck));
  assert.ok(payload.actionCards.some((card) => card.kind === "needs_handoff"));
  assert.equal(payload.state.lastGuard.decision, "REVIEW_REQUIRED");
  assert.equal(loadCollaborationState(dir).lastGuard.conflictCount, 2);
  assert.equal(loadCollaborationState(dir).lastGuard.conflicts.length, 2);
  assert.equal(loadCollaborationState(dir).reviewOnlyAcknowledgements.length, 1);

  const hookRerun = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-deploy",
      "--action",
      "pre-deploy",
      "--actor-id",
      "agent_1",
      "--enforce",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(hookRerun.status, 0, hookRerun.stderr || hookRerun.stdout);
  const hookPayload = JSON.parse(hookRerun.stdout);
  assert.equal(hookPayload.enforcement.reviewOnlyAcknowledged, true);
  assert.equal(hookPayload.enforcement.ackSource, "persisted");
  assert.equal(loadCollaborationState(dir).reviewOnlyAcknowledgements.length, 0);

  const secondHookRerun = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-deploy",
      "--action",
      "pre-deploy",
      "--actor-id",
      "agent_1",
      "--enforce",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );
  assert.equal(secondHookRerun.status, 2, secondHookRerun.stderr || secondHookRerun.stdout);
});

test("collaboration guard stores state at the git root from nested package invocations", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-git-root-"));
  const nestedDir = path.join(dir, "packages", "cli");
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const gitInit = spawnSync("git", ["init", "-q"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(gitInit.status, 0, gitInit.stderr);
  const preloadPath = writeHostedReviewOnlyGuardPreload(dir);

  const result = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-commit",
      "--action",
      "pre-commit",
      "--resource",
      "SURFACE:checkout-git-write",
      "--actor-id",
      "agent_1",
      "--enforce",
      "--ack-review-only",
      "--json",
    ],
    {
      cwd: nestedDir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(
    payload.statePath,
    path.join(fs.realpathSync(dir), COLLABORATION_STATE_RELATIVE_PATH)
  );
  assert.equal(fs.existsSync(payload.statePath), true);
  assert.equal(fs.existsSync(path.join(nestedDir, COLLABORATION_STATE_RELATIVE_PATH)), false);
});

test("collaboration guard action cards classify missing evaluations", () => {
  const cards = buildCollaborationGuardActionCards(undefined);
  assert.equal(cards[0].kind, "guard_unavailable");
  assert.equal(cards[0].safeToAck, false);
});

test("collaboration guard fails open for hosted outages but fails closed for blocking conflicts", () => {
  assert.equal(
    shouldFailCollaborationGuard({
      hostedStatus: "error",
      evaluation: undefined,
      enforce: true,
      ackReviewOnly: false,
    }),
    false
  );

  assert.equal(
    shouldFailCollaborationGuard({
      hostedStatus: "ok",
      evaluation: {
        decision: "BLOCKED",
        severity: "CRITICAL",
        evaluatedAt: "2026-07-06T00:00:00.000Z",
        resources: [],
        conflicts: [],
        recommendedActions: [],
      },
      enforce: true,
      ackReviewOnly: false,
    }),
    true
  );
});

test("collaboration guard profile expands blocking deployment resources", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-guard-profile-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");

  const result = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-deploy",
      "--action",
      "pre-deploy",
      "--actor-id",
      "agent_1",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 2, result.stderr || result.stdout);
  const logged = fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  const guardBody = logged.find((entry) => entry.path.endsWith("/collaboration/guard")).body;
  assert.equal(guardBody.action, "pre-deploy");
  assert.equal(
    guardBody.resources.some(
      (resource) => resource.kind === "DEPLOY" && resource.id === "production-deployment"
    ),
    true
  );
  assert.equal(
    guardBody.resources.some(
      (resource) => resource.kind === "SURFACE" && resource.id === "deployment"
    ),
    true
  );
});

test("collaboration git write profiles include checkout claim surface", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-git-write-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");

  const result = runCli(
    [
      "collaboration",
      "guard",
      "--profile",
      "pre-commit",
      "--action",
      "pre-commit",
      "--files",
      "src/index.ts",
      "--actor-id",
      "agent_1",
      "--json",
    ],
    {
      cwd: dir,
      env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 2, result.stderr || result.stdout);
  const logged = fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  const guardBody = logged.find((entry) => entry.path.endsWith("/collaboration/guard")).body;
  assert.equal(
    guardBody.resources.some(
      (resource) => resource.kind === "SURFACE" && resource.id === "checkout-git-write"
    ),
    true
  );
});

test("collaboration guard reads dirty git files with spaces", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-dirty-"));
  spawnSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "with space.ts"), "export const value = 1;\n", "utf8");
  spawnSync("git", ["add", "-N", "src/with space.ts"], {
    cwd: dir,
    stdio: "ignore",
  });
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");

  const result = runCli(
    ["collaboration", "guard", "--action", "edit", "--actor-id", "agent_1", "--json"],
    {
      cwd: dir,
      env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    }
  );

  assert.equal(result.status, 2, result.stderr || result.stdout);
  const logged = fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  const guardBody = logged.find((entry) => entry.path.endsWith("/collaboration/guard")).body;
  assert.ok(guardBody.files.includes("src/with space.ts"));
});

test("collaboration hooks install plan writes blocking managed hooks", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-hooks-"));
  spawnSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  const result = buildCollaborationHooksInstallPlan({ dir });

  assert.equal(result.mode, "blocking");
  assert.deepEqual(
    result.hooks.map((hook) => hook.hook),
    ["pre-commit", "pre-push", "post-commit"]
  );
  assert.equal(
    result.hooks.every((hook) => hook.action === "created"),
    true
  );
  const preCommitHook = fs.readFileSync(path.join(dir, ".git", "hooks", "pre-commit"), "utf8");
  const prePushHook = fs.readFileSync(path.join(dir, ".git", "hooks", "pre-push"), "utf8");
  assert.match(preCommitHook, /snipara_companion_hook collaboration guard --profile pre-commit/);
  assert.match(preCommitHook, /pnpm --filter snipara-companion exec tsx src\/index\.ts/);
  assert.match(preCommitHook, /snipara-companion "\$@"/);
  assert.match(preCommitHook, /collaboration claim --resource SURFACE:checkout-git-write/);
  assert.match(
    preCommitHook,
    /collaboration claim .*--json >\/dev\/null \|\| \{.*collaboration claim.*exit/
  );
  assert.match(prePushHook, /collaboration claim .*--json >\/dev\/null \|\| \{.*true/);
  assert.match(preCommitHook, /guard --profile pre-commit .*--resource SURFACE:checkout-git-write/);
  assert.match(preCommitHook, /--mode EXCLUSIVE --ttl-seconds 300/);
  assert.match(preCommitHook, /SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY/);
  assert.match(preCommitHook, /snipara_companion_guard --ack-review-only/);
  assert.match(preCommitHook, /snipara_companion_guard\n\s+snipara_guard_status=\$\?/);
  assert.match(prePushHook, /SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY/);
  assert.match(prePushHook, /snipara_companion_guard --ack-review-only/);
  assert.doesNotMatch(preCommitHook, /snipara-companion@latest/);
  assert.match(preCommitHook, /SNIPARA_COLLABORATION_GUARD=0/);
  assert.match(preCommitHook, /return 127/);
  const postCommitHook = fs.readFileSync(path.join(dir, ".git", "hooks", "post-commit"), "utf8");
  const release = (profile) => `collaboration release --claimed-for "${profile} git write"`;
  assert.ok(postCommitHook.includes(release("pre-commit")));
  assert.match(
    preCommitHook,
    /trap '.*-eq 0 \] \|\| snipara_companion_hook collaboration release --claimed-for "pre-commit git write"/
  );
  assert.ok(prePushHook.includes(release("pre-push")));
});

test("generated pre-commit guard precedes existing commands and reinstalls idempotently", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-hook-order-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  spawnSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  const hookPath = path.join(dir, ".git", "hooks", "pre-commit");
  const original = '#!/usr/bin/env sh\nprintf "user\\n" >> "$SNIPARA_HOOK_CALL_LOG"\n';
  fs.writeFileSync(hookPath, original, { mode: 0o755 });
  buildCollaborationHooksInstallPlan({ dir });
  const installed = fs.readFileSync(hookPath, "utf8");
  assert.ok(installed.indexOf("collaboration claim") < installed.indexOf('printf "user'));
  assert.ok(installed.includes(original.split("\n").slice(1).join("\n")));
  buildCollaborationHooksInstallPlan({ dir });
  assert.equal(fs.readFileSync(hookPath, "utf8"), installed);
  const start = installed.indexOf("# snipara:collaboration-guard pre-commit:start");
  const endMarker = "# snipara:collaboration-guard pre-commit:end";
  const end = installed.indexOf(endMarker) + endMarker.length;
  fs.writeFileSync(hookPath, `${original}\n${installed.slice(start, end)}\n`);
  buildCollaborationHooksInstallPlan({ dir });
  const relocated = fs.readFileSync(hookPath, "utf8");
  assert.ok(relocated.indexOf("collaboration claim") < relocated.indexOf('printf "user'));
  assert.ok(relocated.includes(original.split("\n").slice(1).join("\n")));
  buildCollaborationHooksInstallPlan({ dir });
  assert.equal(fs.readFileSync(hookPath, "utf8"), relocated);

  const bin = path.join(dir, "bin"),
    logPath = path.join(dir, "calls.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "snipara-companion"),
    '#!/usr/bin/env sh\nprintf "%s\\n" "$2" >> "$SNIPARA_HOOK_CALL_LOG"\n[ "$2" != "$SNIPARA_HOOK_FAIL" ] || exit 23\n',
    { mode: 0o755 }
  );
  for (const [failure, expected] of [
    ["claim", ["claim"]],
    ["guard", ["claim", "guard", "release"]],
    ["", ["claim", "guard", "user"]],
  ]) {
    fs.writeFileSync(logPath, "");
    const result = spawnSync("sh", [hookPath], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        SNIPARA_HOOK_CALL_LOG: logPath,
        SNIPARA_HOOK_FAIL: failure,
        SNIPARA_COLLABORATION_GUARD: "1",
        SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY: "0",
      },
    });
    assert.equal(result.status, failure ? 23 : 0, result.stderr);
    if (failure)
      assert.match(result.stderr, new RegExp(`failed: collaboration ${failure} \\(exit 23\\)`));
    assert.deepEqual(fs.readFileSync(logPath, "utf8").trim().split("\n"), expected);
  }
});

test("managed hooks forward and consume one-shot review-only acknowledgements", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-hook-ack-"));
  spawnSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  const result = buildCollaborationHooksInstallPlan({ dir });
  assert.equal(
    result.hooks.every((hook) => hook.action === "created"),
    true
  );

  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const logPath = path.join(dir, "hook-calls.log");
  const companionPath = path.join(binDir, "snipara-companion");
  fs.writeFileSync(
    companionPath,
    ["#!/usr/bin/env sh", 'printf "%s\\n" "$*" >> "$SNIPARA_HOOK_CALL_LOG"', "exit 0", ""].join(
      "\n"
    ),
    "utf8"
  );
  fs.chmodSync(companionPath, 0o755);

  const hookPath = path.join(dir, ".git", "hooks", "pre-commit");
  const hookResult = spawnSync("sh", [hookPath], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      SNIPARA_HOOK_CALL_LOG: logPath,
      SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY: "1",
    },
  });

  assert.equal(hookResult.status, 0, hookResult.stderr || hookResult.stdout);
  const calls = fs.readFileSync(logPath, "utf8").trim().split("\n");
  assert.equal(calls.length, 3);
  assert.match(calls[0], /collaboration claim/);
  assert.match(calls[1], /collaboration guard .*--enforce --ack-review-only --json/);
  assert.match(calls[2], /collaboration guard .*--enforce --json/);
  assert.doesNotMatch(calls[2], /--ack-review-only/);
});

test("collaboration status reads hosted active sessions and leases", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-status-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);

  const result = runCli(["collaboration", "status", "--json"], {
    cwd: dir,
    env: hostedEnv(),
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hosted.status, "ok");
  assert.equal(payload.hosted.data.sessions.length, 1);
  assert.equal(payload.hosted.data.leases.length, 1);
});

test("collaboration ide-status prints compact local and hosted JSON for extensions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-ide-status-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeHostedCollaborationPreload(dir);

  const result = runCli(["collaboration", "ide-status"], {
    cwd: dir,
    env: hostedEnv(),
    nodeArgs: ["-r", preloadPath],
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.version, "snipara.collaboration.ide-status.v1");
  assert.equal(payload.hosted.status, "ok");
  assert.equal(payload.hosted.activeSessions.length, 1);
  assert.equal(payload.hosted.recentEvents.length, 1);
});

test("enforced pre-commit guard sends staged files only and explains rejection on stderr", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-staged-guard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(path.join(dir, "staged doc.md"), "staged");
  fs.writeFileSync(path.join(dir, "unrelated.ts"), "unstaged");
  for (const args of [["init"], ["add", "staged doc.md"]]) {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const preload = writeHostedCollaborationPreload(dir),
    log = path.join(dir, "requests.jsonl");
  const result = runCli(
    ["collaboration", "guard", "--profile", "pre-commit", "--enforce", "--json"],
    {
      cwd: dir,
      nodeArgs: ["-r", preload],
      env: hostedEnv({ SNIPARA_TEST_COLLAB_LOG: log }),
    }
  );
  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stderr, /Collaboration guard failed \(pre-commit\): BLOCKED/);
  assert.doesNotThrow(() => JSON.parse(result.stdout));
  const request = fs
    .readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse)
    .find((item) => item.path.endsWith("/collaboration/guard"));
  assert.deepEqual(request.body.files, ["staged doc.md"]);
});

// All Git writes in these regressions are confined to disposable fixture repositories.
function identityGit(dir, ...args) {
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"])
    delete env[key];
  const result = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function identityRepository(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "companion-identity-"));
  const dir = path.join(parent, "main");
  fs.mkdirSync(dir);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  identityGit(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(
    path.join(dir, "example.ts"),
    "export function AccountTab() {\n  return 1;\n}\n\nexport function OtherTab() {\n  return 2;\n}\n"
  );
  identityGit(dir, "add", ".");
  identityGit(dir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture base");
  identityGit(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  identityGit(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const sibling = path.join(parent, "sibling worktree");
  identityGit(dir, "worktree", "add", "-qb", "topic/sibling", sibling);
  return { dir, sibling };
}

test("config actor identity is stable per worktree and explicit actors stay unchanged", (t) => {
  const { dir, sibling } = identityRepository(t);
  const previous = process.env.SNIPARA_AGENT_ID;
  delete process.env.SNIPARA_AGENT_ID;
  try {
    const config = { sessionId: "shared-session" };
    const main = buildCollaborationActor({}, config, dir).actorId;
    const other = buildCollaborationActor({}, config, sibling).actorId;
    assert.match(main, /^shared-session:wt-[a-f0-9]{12}$/);
    assert.notEqual(main, other);
    fs.mkdirSync(path.join(dir, "nested"));
    assert.equal(buildCollaborationActor({}, config, path.join(dir, "nested")).actorId, main);
    assert.equal(
      buildCollaborationActor({ actorId: "explicit" }, config, sibling).actorId,
      "explicit"
    );
    process.env.SNIPARA_AGENT_ID = "environment-actor";
    assert.equal(buildCollaborationActor({}, config, sibling).actorId, "environment-actor");
  } finally {
    if (previous === undefined) delete process.env.SNIPARA_AGENT_ID;
    else process.env.SNIPARA_AGENT_ID = previous;
  }
});

test("claims refresh actor and branch on an existing session, defaulting to the worktree branch", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  const state = createEmptyCollaborationState();
  Object.assign(state, {
    workSessionId: "existing-work",
    actorLabel: "old workflow",
    branch: "old-branch",
  });
  saveCollaborationState(state, sibling);
  const options = {
    cwd: sibling,
    env: hostedEnv({
      SNIPARA_AGENT_ID: "",
      SNIPARA_TEST_COLLAB_LOG: path.join(sibling, "collaboration-fetch.log"),
    }),
    nodeArgs: ["-r", preloadPath],
  };
  const claim = (extra) => {
    const result = runCli(
      ["collab", "claim", "--files", "example.ts", "--actor", "D58 screens", ...extra, "--json"],
      options
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  const explicit = claim(["--branch", "topic/explicit"]);
  assert.equal(explicit.state.actorLabel, "D58 screens");
  assert.equal(explicit.state.branch, "topic/explicit");
  assert.equal(claim([]).state.branch, "topic/sibling");
  const log = fs
    .readFileSync(path.join(sibling, "collaboration-fetch.log"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const sessions = log.filter((entry) => entry.path.endsWith("/collaboration/sessions"));
  assert.equal(sessions.at(-1).body.branch, "topic/sibling");
  assert.equal(sessions.at(-1).body.actorLabel, "D58 screens");
  assert.equal(sessions.at(-1).body.workSessionId, "existing-work");
});

test("manual claims send a four hour default TTL and allow an explicit TTL", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "companion-claim-ttl-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    const preloadPath = writeHostedCollaborationPreload(dir);
    for (const extra of [[], ["--ttl-seconds", "120"]]) {
      const result = runCli(["collab", "claim", "--files", "example.ts", ...extra], {
        cwd: dir,
        env: hostedEnv({
          SNIPARA_AGENT_ID: "",
          SNIPARA_TEST_COLLAB_LOG: path.join(dir, "collaboration-fetch.log"),
        }),
        nodeArgs: ["-r", preloadPath],
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.match(result.stdout, /Claim resources: 1 files, \d+ symbols, \d+ surfaces/);
      const remaining = Date.parse(loadCollaborationState(dir).leases[0].expiresAt) - Date.now();
      const expected = extra.length ? 120000 : 14400000;
      assert.ok(remaining > expected - 30000 && remaining <= expected);
    }
    const log = fs
      .readFileSync(path.join(dir, "collaboration-fetch.log"), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.deepEqual(
      log
        .filter((entry) => entry.path.endsWith("/collaboration/leases"))
        .map((entry) => entry.body.ttlSeconds),
      [14400, 120]
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("symbol claims retain original case and include only changed function ranges", (t) => {
  const { dir } = identityRepository(t);
  fs.writeFileSync(
    path.join(dir, "example.ts"),
    "export function AccountTab() {\n  return 3;\n}\n\nexport function OtherTab() {\n  return 2;\n}\n"
  );
  const symbols = deriveLocalCollaborationResourcesFromFiles(["example.ts"], dir).filter(
    (resource) => resource.kind === "SYMBOL"
  );
  assert.deepEqual(
    symbols.map((resource) => resource.id),
    ["function:AccountTab@example.ts:1"]
  );
  identityGit(dir, "add", "example.ts");
  identityGit(dir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "change function");
  assert.deepEqual(
    deriveLocalCollaborationResourcesFromFiles(["example.ts"], dir).filter(
      (resource) => resource.kind === "SYMBOL"
    ),
    symbols
  );
  fs.writeFileSync(path.join(dir, "unknown.go"), "package example\nfunc Unknown() {}\n");
  identityGit(dir, "add", "unknown.go");
  assert.equal(
    deriveLocalCollaborationResourcesFromFiles(["unknown.go"], dir).filter(
      (resource) => resource.kind === "SYMBOL"
    ).length,
    0
  );
});

test("hosted lowercase symbol responses do not duplicate original local resources", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "companion-symbol-case-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    const preloadPath = writeHostedCollaborationPreload(dir);
    let source = fs.readFileSync(preloadPath, "utf8");
    source = source.replaceAll(
      "...(body.resources || []),",
      "...(body.resources || []).map((r) => r.kind === 'SYMBOL' ? { ...r, id: r.id.toLowerCase() } : r),"
    );
    fs.writeFileSync(preloadPath, source);
    const result = runCli(
      ["collab", "claim", "--resource", "SYMBOL:function:AccountTab@example.ts:1", "--json"],
      {
        cwd: dir,
        env: hostedEnv({
          SNIPARA_AGENT_ID: "",
          SNIPARA_TEST_COLLAB_LOG: path.join(dir, "collaboration-fetch.log"),
        }),
        nodeArgs: ["-r", preloadPath],
      }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.deepEqual(
      payload.state.resources.filter((r) => r.kind === "SYMBOL").map((r) => r.id),
      ["function:AccountTab@example.ts:1"]
    );
    assert.equal(
      payload.state.leases.find((lease) => lease.resources.some((r) => r.kind === "SYMBOL"))
        .resources[0].id,
      "function:AccountTab@example.ts:1"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("main checkout releases historical bare-session leases with their original owner", (t) => {
  const { dir } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  const state = createEmptyCollaborationState();
  state.actorId = "session_1";
  state.workSessionId = "legacy-work";
  state.leases = [{ id: "legacy-lease", status: "ACTIVE", mode: "ADVISORY", resources: [] }];
  saveCollaborationState(state, dir);
  const options = {
    cwd: dir,
    env: hostedEnv({
      SNIPARA_AGENT_ID: "",
      SNIPARA_TEST_COLLAB_LOG: path.join(dir, "collaboration-fetch.log"),
    }),
    nodeArgs: ["-r", preloadPath],
  };
  const claimed = runCli(["collab", "claim", "--files", "example.ts", "--json"], options);
  assert.equal(claimed.status, 0, claimed.stderr || claimed.stdout);
  const actorId = JSON.parse(claimed.stdout).state.actorId;
  assert.match(actorId, /^session_1:wt-/);
  const status = runCli(["collab", "status", "--json", "--detail"], options);
  assert.equal(status.status, 0, status.stderr || status.stdout);
  assert.equal(JSON.parse(status.stdout).state.actorId, actorId);
  const released = runCli(["collab", "release", "--all", "--json"], options);
  assert.equal(released.status, 0, released.stderr || released.stdout);
  const updatedLog = fs
    .readFileSync(path.join(dir, "collaboration-fetch.log"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(
    updatedLog.find((entry) => entry.path.endsWith("/legacy-lease")).body.actorId,
    "session_1"
  );
  assert.equal(updatedLog.find((entry) => entry.path.endsWith("/lease_1")).body.actorId, actorId);
  assert.equal(
    updatedLog.find((entry) => entry.path.endsWith("/collaboration/sessions")).body.workSessionId,
    undefined
  );
});

test("guard flags unclaimed sibling branch and dirty file overlaps for review even when hosted is CLEAR", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedGoGuardPreload(dir);
  fs.writeFileSync(path.join(sibling, "example.ts"), "export const Changed = 1;\n");
  identityGit(sibling, "add", "example.ts");
  identityGit(sibling, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "sibling change");
  fs.writeFileSync(path.join(sibling, "dirty.ts"), "export const Dirty = 1;\n");
  const options = { cwd: dir, env: hostedEnv(), nodeArgs: ["-r", preloadPath] };
  for (const file of ["example.ts", "dirty.ts"]) {
    const advisory = runCli(["collab", "guard", "--files", file, "--json"], options);
    assert.equal(advisory.status, 0, advisory.stderr || advisory.stdout);
    const payload = JSON.parse(advisory.stdout);
    assert.equal(payload.hosted.data.evaluation.decision, "REVIEW_REQUIRED");
    assert.equal(payload.localConflicts[0].resource.id, file);
    assert.equal(payload.localConflicts[0].severity, "WARNING");
    assert.ok(payload.localConflicts[0].reason.includes(sibling));
    assert.match(payload.localConflicts[0].reason, /topic\/sibling/);

    const enforced = runCli(["collab", "guard", "--files", file, "--enforce", "--json"], options);
    assert.equal(enforced.status, 2, enforced.stderr || enforced.stdout);
    const acknowledged = runCli(
      ["collab", "guard", "--files", file, "--enforce", "--ack-review-only", "--json"],
      options
    );
    assert.equal(acknowledged.status, 0, acknowledged.stderr || acknowledged.stdout);
  }
  const clear = runCli(
    ["collab", "guard", "--files", "unrelated.ts", "--enforce", "--json"],
    options
  );
  assert.equal(clear.status, 0, clear.stderr || clear.stdout);
  const offlineOptions = { cwd: dir, env: { SNIPARA_API_KEY: "", SNIPARA_AGENT_ID: "" } };
  const offline = runCli(["collab", "guard", "--files", "example.ts", "--json"], offlineOptions);
  assert.equal(offline.status, 0, offline.stderr || offline.stdout);
  assert.equal(JSON.parse(offline.stdout).evaluation.decision, "REVIEW_REQUIRED");
  const offlineEnforced = runCli(
    ["collab", "guard", "--files", "example.ts", "--enforce", "--json"],
    offlineOptions
  );
  assert.equal(offlineEnforced.status, 2, offlineEnforced.stderr || offlineEnforced.stdout);
});

test("guard ignores the committed changes of a sibling branch already in the default branch", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedGoGuardPreload(dir);
  fs.writeFileSync(path.join(sibling, "example.ts"), "export const Changed = 1;\n");
  identityGit(sibling, "add", "example.ts");
  identityGit(sibling, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "sibling change");
  identityGit(
    dir,
    "update-ref",
    "refs/remotes/origin/main",
    identityGit(sibling, "rev-parse", "HEAD")
  );
  fs.writeFileSync(path.join(sibling, "dirty.ts"), "export const Dirty = 1;\n");
  const options = { cwd: dir, env: hostedEnv(), nodeArgs: ["-r", preloadPath] };
  const merged = runCli(
    ["collab", "guard", "--files", "example.ts", "--enforce", "--json"],
    options
  );
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  assert.deepEqual(JSON.parse(merged.stdout).localConflicts, []);
  const dirty = runCli(["collab", "guard", "--files", "dirty.ts", "--json"], options);
  assert.equal(JSON.parse(dirty.stdout).localConflicts[0].resource.id, "dirty.ts");
});

function readCollaborationLog(logPath) {
  return fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
}

for (const command of ["start", "claim", "guard", "release", "watch"]) {
  test(`${command} migrates only local actor-less legacy leases once before hosted work`, (t) => {
    const { dir, sibling } = identityRepository(t);
    const preloadPath = writeHostedCollaborationPreload(dir);
    fs.writeFileSync(
      preloadPath,
      fs.readFileSync(preloadPath, "utf8").replace("decision: 'BLOCKED'", "decision: 'CLEAR'")
    );
    const logPath = path.join(dir, "migration.log");
    const state = createEmptyCollaborationState();
    Object.assign(state, {
      actorId: "session_1",
      workSessionId: "legacy-work",
      leases: [
        { id: "legacy", status: "ACTIVE", mode: "ADVISORY", resources: [], expiresAt: null },
        { id: "owned", status: "ACTIVE", mode: "ADVISORY", resources: [], actorId: "other" },
        { id: "old", status: "RELEASED", mode: "ADVISORY", resources: [] },
      ],
    });
    saveCollaborationState(state, sibling);
    const original = fs.readFileSync(getCollaborationStatePath(sibling), "utf8");
    assert.equal(loadCollaborationState(sibling).leases[0].status, "ACTIVE");
    assert.equal(fs.readFileSync(getCollaborationStatePath(sibling), "utf8"), original);
    const options = {
      cwd: sibling,
      env: hostedEnv({ SNIPARA_AGENT_ID: "", SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    };
    const args = ["collab", command, "--json"];
    if (command === "release") args.push("--lease-id", "legacy");
    else args.push("--files", "example.ts");
    if (command === "watch") args.push("--once", "--no-auto-claim");
    const first = runCli(args, options);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(
      first.stderr,
      /Released 1 of 1 leases recorded under the shared actor before per-worktree identities/
    );
    assert.equal(JSON.parse(first.stdout).state.actorId.startsWith("session_1:wt-"), true);
    assert.equal(
      loadCollaborationState(sibling).leases.find((l) => l.id === "legacy").status,
      "RELEASED"
    );
    const requests = readCollaborationLog(logPath);
    assert.equal(requests[0].path.endsWith("/legacy"), true);
    assert.equal(requests[0].body.actorId, "session_1");
    assert.equal(requests[0].body.action, "release");
    assert.equal(requests.filter((r) => r.method === "PATCH").length, 1);
    const second = runCli(args, options);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.doesNotMatch(second.stderr, /leases recorded under the shared actor/);
    assert.equal(readCollaborationLog(logPath).filter((r) => r.path.endsWith("/legacy")).length, 1);
  });
}

test("legacy migration keeps a lease whose release failed and names the command to release it", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  fs.appendFileSync(
    preloadPath,
    `
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (init?.method === 'PATCH') throw new Error('fixture release failure');
  return originalFetch(url, init);
};
`
  );
  const state = createEmptyCollaborationState();
  state.actorId = "session_1";
  state.leases = [
    { id: "legacy", status: "ACTIVE", mode: "ADVISORY", resources: [] },
    { id: "local:offline:file:example.ts", status: "ACTIVE", mode: "ADVISORY", resources: [] },
  ];
  saveCollaborationState(state, sibling);
  const options = {
    cwd: sibling,
    env: hostedEnv({ SNIPARA_AGENT_ID: "" }),
    nodeArgs: ["-r", preloadPath],
  };
  const args = ["collab", "start", "--files", "example.ts", "--json"];
  const result = runCli(args, options);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stderr, /Shared actor lease release failed \(legacy\)/);
  assert.match(result.stderr, /Released 0 of 1 leases .*collab release --lease-id legacy/);
  const leases = JSON.parse(result.stdout).state.leases;
  assert.equal(leases.find((l) => l.id === "legacy").status, "ACTIVE");
  assert.equal(leases.find((l) => l.id === "local:offline:file:example.ts").status, "ACTIVE");
  // The migration runs once; the lease is left for an explicit release.
  assert.doesNotMatch(runCli(args, options).stderr, /Shared actor lease release failed/);
});

test("legacy migration with a read-only key does not suggest a release that would be refused", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  fs.appendFileSync(
    preloadPath,
    `
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (init?.method === 'PATCH') {
    return { ok: false, status: 403, statusText: 'Refused', json: async () => ({ error: { code: 'PROJECT_WRITE_REQUIRED' } }) };
  }
  return originalFetch(url, init);
};
`
  );
  const state = createEmptyCollaborationState();
  state.actorId = "session_1";
  state.leases = [{ id: "legacy", status: "ACTIVE", mode: "ADVISORY", resources: [] }];
  saveCollaborationState(state, sibling);
  const result = runCli(["collab", "start", "--files", "example.ts", "--json"], {
    cwd: sibling,
    env: hostedEnv({ SNIPARA_AGENT_ID: "" }),
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(
    result.stderr,
    /Shared actor lease release refused \(legacy\): this key is read-only on this project; the shared-actor lease stays until it expires or an admin overrides it\./
  );
  assert.match(result.stderr, /Released 0 of 1 leases recorded under the shared actor/);
  assert.doesNotMatch(result.stderr, /collab release --lease-id/);
  assert.equal(JSON.parse(result.stdout).state.leases[0].status, "ACTIVE");
});

test("a linked worktree heartbeats and releases its actor-less leases under their legacy owner", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "legacy-owner.log");
  const state = createEmptyCollaborationState();
  state.actorId = buildCollaborationActor({}, { sessionId: "session_1" }, sibling).actorId;
  state.leases = [
    {
      id: "legacy",
      status: "ACTIVE",
      mode: "ADVISORY",
      resources: [{ kind: "FILE", id: "example.ts" }],
    },
  ];
  saveCollaborationState(state, sibling);
  const options = {
    cwd: sibling,
    env: hostedEnv({ SNIPARA_AGENT_ID: "", SNIPARA_TEST_COLLAB_LOG: logPath }),
    nodeArgs: ["-r", preloadPath],
  };
  for (const args of [
    ["watch", "--once", "--files", "example.ts"],
    ["release", "--lease-id", "legacy"],
  ]) {
    const result = runCli(["collab", ...args, "--json"], options);
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
  const patches = readCollaborationLog(logPath).filter((r) => r.path.endsWith("/legacy"));
  assert.deepEqual(
    patches.map((r) => [r.body.action, r.body.actorId]),
    [
      ["heartbeat", "session_1"],
      ["release", "session_1"],
    ]
  );
});

test("guard checks dirty siblings even without a remote default branch", (t) => {
  const { dir, sibling } = identityRepository(t);
  identityGit(dir, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  identityGit(dir, "update-ref", "-d", "refs/remotes/origin/main");
  fs.writeFileSync(path.join(sibling, "example.ts"), "export const Dirty = 1;\n");
  const result = runCli(["collab", "guard", "--files", "example.ts", "--json"], {
    cwd: dir,
    env: hostedEnv(),
    nodeArgs: ["-r", writeHostedGoGuardPreload(dir)],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).localConflicts[0].resource.id, "example.ts");
});

test("untracked source files claim all their symbols", (t) => {
  const { dir } = identityRepository(t);
  fs.writeFileSync(
    path.join(dir, "new.ts"),
    "export function First() { return 1; }\nexport function Second() { return 2; }\n"
  );
  const symbols = deriveLocalCollaborationResourcesFromFiles(["new.ts"], dir).filter(
    (r) => r.kind === "SYMBOL"
  );
  assert.deepEqual(symbols.map((r) => r.id).sort(), [
    "function:First@new.ts:1",
    "function:Second@new.ts:2",
  ]);
});

// Observe Git calls in the CLI subprocess without changing the parent test runner.
function appendGitObserver(preloadPath, source) {
  fs.appendFileSync(
    preloadPath,
    `
const childProcess = require('node:child_process');
const originalExec = childProcess.execFileSync;
childProcess.execFileSync = function(command, args, options) {
  if (command === 'git') { ${source} }
  return originalExec.call(this, command, args, options);
};
`
  );
}

test("changed ranges batch Git reads and keep hunks attached to each file", (t) => {
  const { dir } = identityRepository(t);
  const second = "space name.ts";
  fs.copyFileSync(path.join(dir, "example.ts"), path.join(dir, second));
  identityGit(dir, "add", second);
  identityGit(dir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "second file");
  identityGit(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  for (const [file, before, after] of [
    ["example.ts", "return 1", "return 3"],
    [second, "return 2", "return 4"],
  ]) {
    const target = path.join(dir, file);
    fs.writeFileSync(target, fs.readFileSync(target, "utf8").replace(before, after));
  }
  const preloadPath = writeHostedCollaborationPreload(dir);
  const logPath = path.join(dir, "git-calls.log");
  appendGitObserver(
    preloadPath,
    `require('node:fs').appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + '\\n');`
  );
  const result = runCli(["collab", "claim", "--files", "example.ts", second, "--json"], {
    cwd: dir,
    env: hostedEnv(),
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const calls = readCollaborationLog(logPath);
  const diffs = calls.filter((args) => args.includes("--unified=0"));
  assert.equal(diffs.length, 1);
  assert.deepEqual(diffs[0].slice(diffs[0].indexOf("--") + 1), ["example.ts", second]);
  assert.equal(
    calls.filter((args) => args.includes("ls-files") && args.includes("example.ts")).length,
    1
  );
  assert.deepEqual(
    JSON.parse(result.stdout)
      .state.resources.filter((r) => r.kind === "SYMBOL")
      .map((r) => r.id)
      .sort(),
    ["function:AccountTab@example.ts:1", "function:OtherTab@space name.ts:5"]
  );
});

test("guard detects a gone upstream without using localized tracking text", (t) => {
  const { dir, sibling } = identityRepository(t);
  identityGit(dir, "remote", "add", "origin", path.join(dir, "unused-remote"));
  identityGit(dir, "config", "branch.topic/sibling.remote", "origin");
  identityGit(dir, "config", "branch.topic/sibling.merge", "refs/heads/topic/sibling");
  fs.writeFileSync(path.join(sibling, "example.ts"), "export const Changed = 1;\n");
  identityGit(sibling, "add", "example.ts");
  identityGit(sibling, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "sibling change");
  const preloadPath = writeHostedGoGuardPreload(dir);
  appendGitObserver(
    preloadPath,
    `if (args.includes('--format=%(upstream:track)')) return '[disparu]\\n';`
  );
  const options = { cwd: dir, env: hostedEnv(), nodeArgs: ["-r", preloadPath] };
  const result = runCli(["collab", "guard", "--files", "example.ts", "--json"], options);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout).localConflicts, []);
  fs.writeFileSync(path.join(sibling, "example.ts"), "export const Dirty = 2;\n");
  const dirty = runCli(["collab", "guard", "--files", "example.ts", "--json"], options);
  assert.equal(JSON.parse(dirty.stdout).localConflicts[0].resource.id, "example.ts");
});

test("guard excludes its own worktree listed through a symlink", (t) => {
  const { dir } = identityRepository(t);
  const alias = path.join(path.dirname(dir), "alias");
  fs.symlinkSync(dir, alias, "dir");
  fs.writeFileSync(path.join(dir, "example.ts"), "export const Dirty = 1;\n");
  const preloadPath = writeHostedGoGuardPreload(dir);
  appendGitObserver(
    preloadPath,
    `if (args.includes('worktree') && args.includes('list')) {
    return originalExec.call(this, command, args, options).replace('worktree ' + ${JSON.stringify(fs.realpathSync(dir))} + '\\0', 'worktree ' + ${JSON.stringify(alias)} + '\\0');
  }`
  );
  const result = runCli(["collab", "guard", "--files", "example.ts", "--json"], {
    cwd: dir,
    env: hostedEnv(),
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout).localConflicts, []);
});

for (const marker of ["bare", "prunable", "prunable gitdir file points to non-existent location"]) {
  test(`guard skips worktree entries marked ${marker}`, (t) => {
    const { dir, sibling } = identityRepository(t);
    fs.writeFileSync(path.join(sibling, "example.ts"), "export const Dirty = 1;\n");
    const preloadPath = writeHostedGoGuardPreload(dir);
    appendGitObserver(
      preloadPath,
      `if (args.includes('worktree') && args.includes('list')) {
      return 'worktree ' + ${JSON.stringify(sibling)} + '\\0' + ${JSON.stringify(marker)} + '\\0\\0';
    }`
    );
    const result = runCli(["collab", "guard", "--files", "example.ts", "--json"], {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).localConflicts, []);
  });
}

test("guard does not list siblings when there are no selected files", (t) => {
  const { dir } = identityRepository(t);
  const preloadPath = writeHostedGoGuardPreload(dir);
  const logPath = path.join(dir, "worktree-list.log");
  appendGitObserver(
    preloadPath,
    `if (args.includes('worktree') && args.includes('list')) require('node:fs').writeFileSync(${JSON.stringify(logPath)}, 'called');`
  );
  const result = runCli(
    ["collab", "guard", "--profile", "pre-commit", "--resource", "SURFACE:example", "--json"],
    {
      cwd: dir,
      env: hostedEnv(),
      nodeArgs: ["-r", preloadPath],
    }
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout).localConflicts, []);
  assert.equal(fs.existsSync(logPath), false);
});

test("workflow start migrates shared-actor leases before it saves the per-worktree actor (Codex P2 on #172)", (t) => {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  fs.writeFileSync(
    preloadPath,
    fs.readFileSync(preloadPath, "utf8").replace("decision: 'BLOCKED'", "decision: 'CLEAR'")
  );
  const logPath = path.join(dir, "workflow-migration.log");
  const state = createEmptyCollaborationState();
  state.actorId = "session_1";
  state.leases = [
    { id: "legacy", status: "ACTIVE", mode: "EXCLUSIVE", resources: [], expiresAt: null },
  ];
  saveCollaborationState(state, sibling);
  const result = runCli(
    [
      "workflow",
      "start",
      "--goal",
      "Migrate first",
      "--id",
      "wf-migrate",
      "--skip-agent-context",
      "--json",
    ],
    {
      cwd: sibling,
      env: hostedEnv({ SNIPARA_AGENT_ID: "", SNIPARA_TEST_COLLAB_LOG: logPath }),
      nodeArgs: ["-r", preloadPath],
    }
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stderr, /Released 1 of 1 leases recorded under the shared actor/);
  const release = readCollaborationLog(logPath).find(
    (r) => r.method === "PATCH" && r.path.endsWith("/legacy")
  );
  assert.equal(release?.body.actorId, "session_1");
  assert.equal(release?.body.action, "release");
  const saved = loadCollaborationState(sibling);
  assert.equal(saved.leases.find((l) => l.id === "legacy").status, "RELEASED");
  assert.equal(saved.actorId.startsWith("session_1:wt-"), true);
});

function guardRequest(logPath) {
  return readCollaborationLog(logPath).find((r) => r.path.endsWith("/collaboration/guard")).body;
}

function unpushedWorktree(t) {
  const { dir, sibling } = identityRepository(t);
  const preloadPath = writeHostedCollaborationPreload(dir);
  fs.writeFileSync(
    preloadPath,
    fs.readFileSync(preloadPath, "utf8").replace("decision: 'BLOCKED'", "decision: 'CLEAR'")
  );
  fs.mkdirSync(path.join(sibling, "sub"));
  fs.writeFileSync(path.join(sibling, "sub", "first.md"), "first\n");
  identityGit(sibling, "add", ".");
  identityGit(sibling, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "first unpushed");
  fs.writeFileSync(path.join(sibling, "second.md"), "second\n");
  identityGit(sibling, "add", ".");
  identityGit(sibling, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "second unpushed");
  return { dir, sibling, preloadPath };
}

const PRE_PUSH_GUARD_ARGS = [
  "collab",
  "guard",
  "--profile",
  "pre-push",
  "--resource",
  "SURFACE:checkout-git-write",
  "--json",
];

test("pre-push guard reads every commit no remote has on the first push of a branch", (t) => {
  const { dir, sibling, preloadPath } = unpushedWorktree(t);
  const logPath = path.join(dir, "first-push.log");
  const result = runCli(PRE_PUSH_GUARD_ARGS, {
    cwd: sibling,
    env: hostedEnv({ SNIPARA_AGENT_ID: "", SNIPARA_TEST_COLLAB_LOG: logPath }),
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual([...guardRequest(logPath).files].sort(), ["second.md", "sub/first.md"]);
});

test("pre-push guard inside a linked worktree's hook keeps the checkout root and the worktree actor", (t) => {
  const { dir, sibling, preloadPath } = unpushedWorktree(t);
  const logPath = path.join(dir, "hook-push.log");
  // What `git push` gives the hook in a linked worktree, then `pnpm --filter … exec` moves cwd.
  const result = runCli(PRE_PUSH_GUARD_ARGS, {
    cwd: path.join(sibling, "sub"),
    env: hostedEnv({
      SNIPARA_AGENT_ID: "",
      SNIPARA_TEST_COLLAB_LOG: logPath,
      GIT_DIR: identityGit(sibling, "rev-parse", "--absolute-git-dir"),
      INIT_CWD: sibling,
      PWD: sibling,
    }),
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const body = guardRequest(logPath);
  assert.deepEqual([...body.files].sort(), ["second.md", "sub/first.md"]);
  assert.equal(
    body.actorId,
    buildCollaborationActor({}, { sessionId: "session_1" }, fs.realpathSync(sibling)).actorId
  );
  assert.equal(fs.existsSync(path.join(sibling, "sub", COLLABORATION_STATE_RELATIVE_PATH)), false);
});

test("a WATCH conflict does not defeat a review-only acknowledgement, a lease needing review does", () => {
  const conflict = (code, decision) => ({
    code,
    decision,
    severity: decision === "WATCH" ? "WATCH" : "WARNING",
    resource: { kind: "SURFACE", id: "deployment" },
    conflictingActor: { actorId: "other", actorType: "AGENT" },
    reason: "",
    recommendedAction: "",
  });
  const fails = (conflicts, decision = "REVIEW_REQUIRED") =>
    shouldFailCollaborationGuard({
      hostedStatus: "ok",
      evaluation: {
        decision,
        severity: "WARNING",
        evaluatedAt: "2026-12-04T00:00:00.000Z",
        resources: [],
        conflicts,
        recommendedActions: [],
      },
      enforce: true,
      ackReviewOnly: true,
    });
  const sibling = conflict("sibling_worktree_overlap", "REVIEW_REQUIRED");
  assert.equal(fails([sibling, conflict("advisory_lease", "WATCH")]), false);
  assert.equal(fails([sibling, conflict("watch_lease", "WATCH")]), false);
  assert.equal(fails([sibling, conflict("advisory_lease", "REVIEW_REQUIRED")]), true);
  assert.equal(fails([conflict("advisory_lease", "WATCH")]), true);
  assert.equal(fails([sibling, conflict("exclusive_lease", "BLOCKED")], "BLOCKED"), true);
  assert.equal(
    fails([sibling, conflict("requires_ack_lease", "REQUIRES_ACK")], "REQUIRES_ACK"),
    true
  );
});

test("pre-push guard counts a file only an unpushed merge commit changed (Codex P2 on #183)", (t) => {
  const { dir, sibling, preloadPath } = unpushedWorktree(t);
  const noHooks = ["-c", "core.hooksPath=/dev/null"];
  identityGit(sibling, "checkout", "-qb", "topic/side", "HEAD~2");
  fs.writeFileSync(path.join(sibling, "side.md"), "side\n");
  identityGit(sibling, "add", ".");
  identityGit(sibling, ...noHooks, "commit", "-qm", "side unpushed");
  identityGit(sibling, "checkout", "-q", "topic/sibling");
  identityGit(sibling, ...noHooks, "merge", "-q", "--no-ff", "--no-commit", "topic/side");
  fs.writeFileSync(path.join(sibling, "example.ts"), "export const MergeOnly = 1;\n");
  identityGit(sibling, "add", ".");
  identityGit(sibling, ...noHooks, "commit", "-qm", "merge with its own change");
  const logPath = path.join(dir, "merge-push.log");
  const result = runCli(PRE_PUSH_GUARD_ARGS, {
    cwd: sibling,
    env: hostedEnv({ SNIPARA_AGENT_ID: "", SNIPARA_TEST_COLLAB_LOG: logPath }),
    nodeArgs: ["-r", preloadPath],
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual([...guardRequest(logPath).files].sort(), [
    "example.ts",
    "second.md",
    "side.md",
    "sub/first.md",
  ]);
});

// Writes are refused as SNIPARA_TEST_WRITE_REFUSAL says ("status:code"). With
// SNIPARA_TEST_UNSTORED_GUARD set, the guard answers 200 with that decision and persisted:false.
function writeRefusingCollaborationPreload(dir) {
  const preloadPath = path.join(dir, "collaboration-refusing-preload.js");
  fs.writeFileSync(
    preloadPath,
    [
      "const fs = require('node:fs');",
      "globalThis.fetch = async (url, init = {}) => {",
      "  const path = new URL(String(url)).pathname;",
      "  const body = init.body ? JSON.parse(init.body) : {};",
      "  const logPath = process.env.SNIPARA_TEST_COLLAB_LOG;",
      "  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify({ path, method: init.method, body })}\\n`, 'utf8');",
      "  const decision = process.env.SNIPARA_TEST_UNSTORED_GUARD;",
      "  if (decision && path.endsWith('/collaboration/guard')) {",
      "    const resources = [...(body.resources || []), ...(body.files || []).map((file) => ({ kind: 'FILE', id: file, sourcePath: file }))];",
      "    const conflicts = decision === 'BLOCKED' ? [{ code: 'hard_block_lease_overlap', decision, severity: 'CRITICAL', resource: resources[0], reason: 'Teammate holds a hard block.', recommendedAction: 'Wait for release.' }] : [];",
      "    const evaluation = { decision, severity: decision === 'BLOCKED' ? 'CRITICAL' : 'INFO', evaluatedAt: '2026-06-09T12:02:00.000Z', resources, conflicts, recommendedActions: [] };",
      "    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, data: { resources, evaluation, guardEvent: null, persisted: false } }) };",
      "  }",
      "  const [status, code] = process.env.SNIPARA_TEST_WRITE_REFUSAL.split(':');",
      "  return { ok: false, status: Number(status), statusText: 'Refused', json: async () => ({ error: { code, message: 'Refused.' } }) };",
      "};",
      "",
    ].join("\n"),
    "utf8"
  );
  return preloadPath;
}

const READ_ONLY_REFUSAL = "403:PROJECT_WRITE_REQUIRED";

function runRefusedCli(
  t,
  args,
  { refusal = READ_ONLY_REFUSAL, unstoredGuard, json = true } = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-collaboration-read-only-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), "{}", "utf8");
  const preloadPath = writeRefusingCollaborationPreload(dir);
  const logPath = path.join(dir, "collab-log.jsonl");
  const cliArgs = ["collaboration", ...args, "--actor-id", "agent_1"];
  if (json) cliArgs.push("--json");
  const result = runCli(cliArgs, {
    cwd: dir,
    env: hostedEnv({
      SNIPARA_TEST_COLLAB_LOG: logPath,
      SNIPARA_TEST_WRITE_REFUSAL: refusal,
      ...(unstoredGuard ? { SNIPARA_TEST_UNSTORED_GUARD: unstoredGuard } : {}),
    }),
    nodeArgs: ["-r", preloadPath],
  });
  const requests = fs.existsSync(logPath)
    ? fs.readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse)
    : [];
  return { dir, result, requests };
}

const CLAIM_SKIPPED_LINE =
  /Snipara collaboration claim skipped: this key can read the project but cannot write to it\./;
const RELEASE_REFUSED_LINE =
  /Snipara collaboration release refused: this key can read the project but cannot write to it; the hosted lease stays until it expires or an admin overrides it\./;
const UNSTORED_GUARD_LINE =
  /Evaluated without storing a guard event: this key cannot write to the project\./;

test("claim with a read-only key is skipped with exit 0 and stores no lease", (t) => {
  const { dir, result } = runRefusedCli(t, ["claim", "--files", "src/index.ts"]);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stderr, CLAIM_SKIPPED_LINE);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hosted.status, "skipped");
  assert.equal(payload.hosted.reason, "read_only");
  assert.equal(payload.hosted.error, "HTTP 403: Refused");
  assert.deepEqual(loadCollaborationState(dir).leases, []);
});

for (const refusal of ["403:FORBIDDEN", "500:PROJECT_WRITE_REQUIRED"]) {
  test(`claim still exits 2 when refused with ${refusal}`, (t) => {
    const { result } = runRefusedCli(t, ["claim", "--files", "src/index.ts"], { refusal });

    assert.equal(result.status, 2, result.stderr || result.stdout);
    assert.doesNotMatch(result.stderr, CLAIM_SKIPPED_LINE);
    assert.equal(JSON.parse(result.stdout).hosted.status, "error");
  });
}

test("release with a read-only key is refused with exit 2", (t) => {
  const { result } = runRefusedCli(t, ["release", "--lease-id", "lease_1"]);

  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stderr, RELEASE_REFUSED_LINE);
  assert.equal(JSON.parse(result.stdout).hosted.reason, "read_only");
});

test("release still exits 2 on another hosted failure", (t) => {
  const { result } = runRefusedCli(t, ["release", "--lease-id", "lease_1"], {
    refusal: "403:FORBIDDEN",
  });

  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.doesNotMatch(result.stderr, RELEASE_REFUSED_LINE);
  assert.equal(JSON.parse(result.stdout).hosted.status, "error");
});

test("a guard refused as read-only is not retried and ends like any hosted error", (t) => {
  const { result, requests } = runRefusedCli(t, ["guard", "--files", "src/index.ts", "--enforce"]);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).hosted.status, "error");
  assert.equal(requests.length, 1);
});

test("a BLOCKED evaluation that was not stored still exits 2 and says so", (t) => {
  const { result } = runRefusedCli(t, ["guard", "--files", "src/index.ts", "--enforce"], {
    unstoredGuard: "BLOCKED",
    json: false,
  });

  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stdout, UNSTORED_GUARD_LINE);
});

test("a --no-persist guard does not report that nothing was stored", (t) => {
  const { result } = runRefusedCli(t, ["guard", "--files", "src/index.ts", "--no-persist"], {
    unstoredGuard: "CLEAR",
    json: false,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(result.stdout, UNSTORED_GUARD_LINE);
});

test("start with a read-only key reports a skip, not an error", (t) => {
  const { result } = runRefusedCli(t, ["start", "--files", "src/index.ts"]);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { hosted } = JSON.parse(result.stdout);
  assert.deepEqual(hosted, {
    status: "skipped",
    reason: "read_only",
    error: "HTTP 403: Refused",
  });
});
