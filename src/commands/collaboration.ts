/**
 * `collaboration` commands — Safe Parallel Coding.
 *
 * Tracks who is working on which resources (files, routes, symbols, schemas,
 * packages, deploys, surfaces) so humans and agents don't collide. Persists a
 * local session at `.snipara/collaboration/session.json` and, when configured,
 * calls the hosted API for cross-machine presence, advisory/exclusive leases,
 * and guard decisions (go / review / block). Local-only state is advisory —
 * only the hosted backend can prove what another machine is doing.
 */
import { boundJson, countBy } from "../runtime/bounded-output";
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { hookGitEnvironment, hookWorkTreeRoot, readStagedPaths } from "./hook-git";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildLocalCodeOverlay,
  type LocalCodeOverlayManifest,
  type LocalCodeOverlaySymbol,
} from "./code";
import {
  createClient,
  ProjectWriteRequiredError,
  type CollaborationActorPayload,
  type CollaborationActorType,
  type CollaborationConflict,
  type CollaborationConflictSeverity,
  type CollaborationGuardDecision,
  type CollaborationGuardEvaluation,
  type CollaborationGuardResponse,
  type CollaborationLeaseMode,
  type CollaborationLeaseResponse,
  type CollaborationLeaseStatus,
  type CollaborationLeaseSummary,
  type CollaborationResource,
  type CollaborationResourceKind,
  type CollaborationSessionResponse,
  type CollaborationStateResponse,
} from "../api/client";
import { loadConfig, type RLMConfig } from "../config/store";
import { withoutLocalStatePaths, LOCAL_STATE_STATUS_PATHSPEC } from "../runtime/local-state-path";

export const COLLABORATION_STATE_RELATIVE_PATH = path.join(
  ".snipara",
  "collaboration",
  "session.json"
);

const RESOURCE_KINDS = new Set<CollaborationResourceKind>([
  "FILE",
  "ROUTE",
  "SYMBOL",
  "SCHEMA",
  "PACKAGE",
  "DEPLOY",
  "SURFACE",
  "CUSTOM",
]);

const LEASE_MODES = new Set<CollaborationLeaseMode>([
  "WATCH",
  "ADVISORY",
  "REQUIRES_ACK",
  "EXCLUSIVE",
  "HARD_BLOCK",
]);

const DEFAULT_WATCH_INTERVAL_SECONDS = 15;
const DEFAULT_WATCH_HEARTBEAT_TTL_SECONDS = 300;
const DEFAULT_WORKFLOW_CLAIM_TTL_SECONDS = 4 * 60 * 60;
const DEFAULT_LOCAL_CODE_MAX_FILES = 2000;
const HOSTED_GUARD_MAX_FILES = 450;
const HOSTED_GUARD_MAX_RESOURCES = 850;
const HOSTED_GUARD_MAX_SYMBOL_RESOURCES = 160;
const REVIEW_ONLY_ACK_TTL_MS = 15 * 60 * 1000;
const MAX_LOCAL_INACTIVE_LEASES = 200;
type CollaborationGitHookName = "pre-commit" | "pre-push" | "post-commit";
const HOOK_BLOCK_PREFIX = "snipara:collaboration-guard";
const CHECKOUT_GIT_WRITE_RESOURCE: CollaborationResource = {
  kind: "SURFACE",
  id: "checkout-git-write",
  label: "Checkout git write access",
};

type CollaborationGuardProfile =
  | "edit"
  | "pre-commit"
  | "pre-push"
  | "pre-deploy"
  | "migration"
  | "schema"
  | "release-package";

export type CollaborationGuardActionKind =
  | "safe_to_ack"
  | "needs_handoff"
  | "needs_test"
  | "needs_package_review"
  | "blocking_conflict"
  | "guard_unavailable";

export interface CollaborationGuardActionCard {
  kind: CollaborationGuardActionKind;
  title: string;
  reason: string;
  severity: "info" | "watch" | "warning" | "critical";
  safeToAck: boolean;
  command?: string;
  conflictCode?: string;
  resource?: string;
}

interface CliCriticalSurface {
  id: string;
  label: string;
  patterns: RegExp[];
}

const CRITICAL_SURFACES: CliCriticalSurface[] = [
  {
    id: "auth",
    label: "Auth and access",
    patterns: [
      /(^|\/)(auth|oauth|sso|session|sessions|permission|permissions|middleware)(\/|\.|-|_)/i,
      /(^|\/)(login|security|tokens?)(\/|\.|-|_)/i,
    ],
  },
  {
    id: "billing",
    label: "Billing and plan limits",
    patterns: [
      /(^|\/)(billing|stripe|subscription|subscriptions|invoice|invoices)(\/|\.|-|_)/i,
      /(^|\/)(pricing|usage-limits?|plans?)(\/|\.|-|_)/i,
    ],
  },
  {
    id: "database",
    label: "Database and schema",
    patterns: [/(^|\/)(prisma|migrations?|schema|database|db)(\/|\.|-|_)/i, /schema\.prisma$/i],
  },
  {
    id: "deployment",
    label: "Deployment and infrastructure",
    patterns: [
      /(^|\/)(deploy|docker|traefik|infra|infrastructure|k8s|terraform)(\/|\.|-|_)/i,
      /(^|\/)\.github\/workflows\//i,
    ],
  },
  {
    id: "mcp",
    label: "MCP contract",
    patterns: [
      /(^|\/)(mcp|mcp-server|snipara-mcp)(\/|\.|-|_)/i,
      /(tool-contract|tool_contract|mcp-tools)/i,
    ],
  },
  {
    id: "memory",
    label: "Memory and context persistence",
    patterns: [
      /(^|\/)(memory|memories|recall|remember|context-persistence)(\/|\.|-|_)/i,
      /(^|\/|[-_])memory(\/|\.|-|_)/i,
      /(memory-v2|session-context|shared-context)/i,
    ],
  },
];

interface HostedAttempt<T> {
  status: "skipped" | "ok" | "error";
  data?: T;
  error?: string;
  /** Set when the hosted project refused a write because the key can only read it. */
  reason?: "read_only";
}

export interface WorkflowCollaborationStartOptions {
  rootDir?: string;
  workflowId: string;
  goal: string;
  files?: string[];
  mode: "standard" | "full" | "orchestrate";
}

export interface WorkflowCollaborationReleaseOptions {
  rootDir?: string;
  workflowId?: string;
  /** Session recorded at workflow start; survives a changed actor or session identity. */
  workSessionId?: string;
  reason?: string;
}

export interface WorkflowCollaborationReceipt {
  workSessionId?: string;
  hostedSessionStatus: HostedAttempt<CollaborationSessionResponse>["status"];
  hostedClaimStatus?: HostedAttempt<CollaborationLeaseResponse>["status"];
  hostedReleaseStatus?: HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>>["status"];
  hostedError?: string;
  files: string[];
  resourceCount: number;
  leaseCount: number;
  statePath: string;
  recordedAt: string;
}

interface CollaborationCommandOptions {
  /** With --json on status: print the full local state and hosted answer. */
  detail?: boolean;
  summary?: string;
  files?: string[];
  resources?: string[];
  actor?: string;
  actorId?: string;
  actorType?: string;
  sessionId?: string;
  workSessionId?: string;
  client?: string;
  repository?: string;
  branch?: string;
  worktree?: string;
  action?: string;
  profile?: string;
  mode?: string;
  reason?: string;
  ttlSeconds?: string;
  heartbeatTtlSeconds?: string;
  intervalSeconds?: string;
  maxFiles?: string;
  leaseId?: string;
  claimedFor?: string;
  all?: boolean;
  once?: boolean;
  autoClaim?: boolean;
  releaseStale?: boolean;
  persist?: boolean;
  enforce?: boolean;
  ackReviewOnly?: boolean;
  dir?: string;
  json?: boolean;
  verbose?: boolean;
}

interface CollaborationHooksInstallOptions {
  dir?: string;
  dryRun?: boolean;
  json?: boolean;
}

export interface CollaborationLocalLeaseRecord {
  id: string;
  mode: CollaborationLeaseMode;
  status: CollaborationLeaseStatus;
  resources: CollaborationResource[];
  reason?: string;
  claimedAt?: string;
  expiresAt?: string | null;
  workSessionId?: string;
  actorId?: string;
}

export interface CollaborationReviewOnlyAcknowledgement {
  profile: CollaborationGuardProfile;
  action: string;
  findingFingerprint: string;
  acknowledgedAt: string;
  expiresAt: string;
}

export interface CollaborationLocalState {
  workflowSessions?: Record<string, string>;
  schemaVersion: "snipara.collaboration.v1";
  updatedAt: string;
  workSessionId?: string;
  sessionId?: string;
  actorId?: string;
  actorType?: CollaborationActorType;
  actorLabel?: string;
  client?: string;
  repository?: string;
  branch?: string;
  worktree?: string;
  task?: string;
  files: string[];
  resources: CollaborationResource[];
  leases: CollaborationLocalLeaseRecord[];
  reviewOnlyAcknowledgements: CollaborationReviewOnlyAcknowledgement[];
  lastGuard?: {
    decision: CollaborationGuardDecision;
    severity: string;
    checkedAt: string;
    action: string;
    resources: CollaborationResource[];
    conflictCount: number;
    /** The first conflicts as found: the Git hooks discard the guard's output, so this is where they stay readable. */
    conflicts: CollaborationConflict[];
  };
}

interface ResolvedCollaborationContext {
  rootDir: string;
  config: RLMConfig;
  actor: Required<Pick<CollaborationActorPayload, "actorId" | "actorType" | "actorLabel">> & {
    sessionId?: string;
  };
  client: string;
  branch?: string;
  repository?: string;
  worktree?: string;
}

export function createEmptyCollaborationState(now = new Date()): CollaborationLocalState {
  return {
    schemaVersion: "snipara.collaboration.v1",
    updatedAt: now.toISOString(),
    files: [],
    resources: [],
    leases: [],
    reviewOnlyAcknowledgements: [],
  };
}

export function getCollaborationStatePath(rootDir = process.cwd()): string {
  return path.join(rootDir, COLLABORATION_STATE_RELATIVE_PATH);
}

export function loadCollaborationState(rootDir = process.cwd()): CollaborationLocalState {
  const statePath = getCollaborationStatePath(rootDir);
  if (!fs.existsSync(statePath)) {
    return createEmptyCollaborationState();
  }

  let parsed: Partial<CollaborationLocalState>;
  try {
    parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<CollaborationLocalState>;
  } catch {
    return createEmptyCollaborationState();
  }
  const state: CollaborationLocalState = {
    schemaVersion: "snipara.collaboration.v1",
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    workSessionId: normalizeOptionalString(parsed.workSessionId),
    workflowSessions: Object.fromEntries(
      Object.entries(parsed.workflowSessions ?? {}).filter(
        ([key, value]) =>
          /^[a-f0-9]{64}$/.test(key) && typeof value === "string" && value.length > 0
      )
    ),
    sessionId: normalizeOptionalString(parsed.sessionId),
    actorId: normalizeOptionalString(parsed.actorId),
    actorType: normalizeActorType(parsed.actorType),
    actorLabel: normalizeOptionalString(parsed.actorLabel),
    client: normalizeOptionalString(parsed.client),
    repository: normalizeOptionalString(parsed.repository),
    branch: normalizeOptionalString(parsed.branch),
    worktree: normalizeOptionalString(parsed.worktree),
    task: normalizeOptionalString(parsed.task),
    files: normalizeFiles(parsed.files),
    resources: normalizeResources(parsed.resources),
    leases: normalizeLocalLeases(parsed.leases),
    reviewOnlyAcknowledgements: normalizeReviewOnlyAcknowledgements(
      parsed.reviewOnlyAcknowledgements
    ),
    lastGuard: normalizeLastGuard(parsed.lastGuard),
  };
  expireLocalLeases(state);
  expireReviewOnlyAcknowledgements(state);
  return state;
}

export function saveCollaborationState(
  state: CollaborationLocalState,
  rootDir = process.cwd()
): void {
  expireLocalLeases(state);
  pruneInactiveLocalLeases(state);
  expireReviewOnlyAcknowledgements(state);
  const statePath = getCollaborationStatePath(rootDir);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    fs.renameSync(tempPath, statePath);
  } finally {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  }
}

export function buildCollaborationActor(
  options: Pick<
    CollaborationCommandOptions,
    "actor" | "actorId" | "actorType" | "sessionId" | "client"
  >,
  config: RLMConfig,
  rootDir = process.cwd()
): ResolvedCollaborationContext["actor"] {
  const username = safeUsername();
  const hostname = os.hostname();
  const sessionId =
    normalizeOptionalString(options.sessionId) ?? normalizeOptionalString(config.sessionId);
  const client = normalizeOptionalString(options.client) ?? normalizeOptionalString(config.client);
  const actorType = normalizeActorType(options.actorType) ?? "AGENT";
  const actorId =
    normalizeOptionalString(options.actorId) ??
    normalizeOptionalString(process.env.SNIPARA_AGENT_ID) ??
    normalizeOptionalString(options.sessionId) ??
    (sessionId
      ? `${sessionId}:wt-${createHash("sha256").update(resolveRepoRoot(rootDir)).digest("hex").slice(0, 12)}`
      : undefined) ??
    `${client ?? "snipara-companion"}:${username}@${hostname}`;
  const actorLabel =
    normalizeOptionalString(options.actor) ??
    normalizeOptionalString(process.env.SNIPARA_ACTOR_LABEL) ??
    `${client ?? "snipara-companion"} ${username}@${hostname}`;

  return {
    actorId,
    actorType,
    actorLabel,
    ...(sessionId ? { sessionId } : {}),
  };
}

export function normalizeCollaborationFiles(files: string[] | undefined): string[] {
  return normalizeFiles(files);
}

export function parseCollaborationResources(values: string[] | undefined): CollaborationResource[] {
  return normalizeResources(
    (values ?? []).map((value) => {
      const separatorIndex = value.indexOf(":");
      if (separatorIndex <= 0) {
        throw new Error(`Resource must use KIND:id format: ${value}`);
      }

      const kind = normalizeResourceKind(value.slice(0, separatorIndex));
      if (!kind) {
        throw new Error(
          `Unsupported collaboration resource kind: ${value.slice(0, separatorIndex)}`
        );
      }

      const id = value.slice(separatorIndex + 1).trim();
      if (!id) {
        throw new Error(`Resource id is required for ${kind}`);
      }

      return {
        kind,
        id,
      };
    })
  );
}

export function deriveLocalCollaborationResourcesFromFiles(
  files: string[] | undefined,
  rootDir = process.cwd(),
  maxFiles = DEFAULT_LOCAL_CODE_MAX_FILES
): CollaborationResource[] {
  const normalizedFiles = normalizeFiles(files);
  const resources: CollaborationResource[] = [];
  const selectedFiles = new Set(normalizedFiles);
  const changedRanges = readChangedLineRanges(rootDir, normalizedFiles);

  for (const file of normalizedFiles) {
    resources.push({ kind: "FILE", id: file, label: file, sourcePath: file });

    const route = deriveNextRouteResource(file);
    if (route) {
      resources.push(route);
    }

    const packageResource = derivePackageResource(file);
    if (packageResource) {
      resources.push(packageResource);
    }

    const testSurface = deriveTestSurfaceResource(file);
    if (testSurface) {
      resources.push(testSurface);
    }

    if (isPrismaSchemaPath(file)) {
      resources.push({
        kind: "SCHEMA",
        id: "prisma:tenant_snipara",
        label: "Prisma tenant_snipara schema",
        sourcePath: file,
      });
    }

    if (isDeploymentPath(file)) {
      resources.push({
        kind: "DEPLOY",
        id: "production-deployment",
        label: "Production deployment",
        sourcePath: file,
      });
    }

    for (const surface of classifyCriticalSurfaces(file)) {
      resources.push({
        kind: "SURFACE",
        id: surface.id,
        label: surface.label,
        sourcePath: file,
      });
    }
  }

  for (const symbol of readLocalOverlaySymbols(rootDir, maxFiles)) {
    if (!selectedFiles.has(normalizeRepoPath(symbol.filePath))) {
      continue;
    }
    const ranges = changedRanges.get(normalizeRepoPath(symbol.filePath));
    const endLine = symbol.endLine;
    if (!endLine || !ranges?.some(([start, end]) => symbol.line <= end && endLine >= start)) {
      continue;
    }
    resources.push({
      kind: "SYMBOL",
      id: `${symbol.kind}:${symbol.name}@${normalizeRepoPath(symbol.filePath)}:${symbol.line}`,
      label: `${symbol.name} (${normalizeRepoPath(symbol.filePath)}:${symbol.line})`,
      sourcePath: normalizeRepoPath(symbol.filePath),
    });
  }

  return normalizeResources(resources);
}

export async function collaborationStartCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  const state = loadCollaborationState(context.rootDir);
  await migrateSharedActorLeases(context, state);
  const files = resolveCommandFiles(context.rootDir, options, true);
  const resources = resolveCommandResources(context, files, options);
  const task = normalizeOptionalString(options.summary) ?? state.task;
  const heartbeatTtlSeconds = parsePositiveInteger(options.heartbeatTtlSeconds, "heartbeat ttl");
  const hosted = await maybeStartHostedSession(context, {
    workSessionId: options.workSessionId ?? ownedWorkSessionId(context, state),
    task,
    heartbeatTtlSeconds,
    files,
    resources,
  });
  const session = hosted.status === "ok" ? hosted.data?.session : undefined;
  const now = new Date().toISOString();

  Object.assign(state, {
    updatedAt: now,
    workSessionId:
      session?.id ??
      options.workSessionId ??
      ownedWorkSessionId(context, state) ??
      buildLocalSessionId(context, task, files),
    sessionId: context.actor.sessionId ?? state.sessionId,
    actorId: context.actor.actorId,
    actorType: context.actor.actorType,
    actorLabel: context.actor.actorLabel,
    client: context.client,
    repository: context.repository,
    branch: context.branch,
    worktree: context.worktree,
    task,
    files,
    resources: hosted.status === "ok" ? (hosted.data?.resources ?? resources) : resources,
  });
  saveCollaborationState(state, context.rootDir);

  printCollaborationResult(
    {
      action: "start",
      statePath: getCollaborationStatePath(context.rootDir),
      state,
      hosted,
    },
    options.json,
    options.verbose
  );
}

export async function collaborationClaimCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  const state = loadCollaborationState(context.rootDir);
  await migrateSharedActorLeases(context, state);
  const files = resolveCommandFiles(context.rootDir, options, false);
  const resources = resolveCommandResources(context, files, options);
  ensureFilesOrResources(files, resources, "claim");
  const mode = normalizeLeaseMode(options.mode) ?? "ADVISORY";
  const ttlSeconds =
    parsePositiveInteger(options.ttlSeconds, "ttl seconds") ?? DEFAULT_WORKFLOW_CLAIM_TTL_SECONDS;
  const workSessionId = await ensureWorkSession(context, state, options, files);
  const hosted = await maybeCreateHostedLeases(context, {
    workSessionId,
    files,
    resources,
    mode,
    reason: options.reason,
    ttlSeconds,
  });
  const now = new Date().toISOString();

  if (hosted.status === "ok") {
    mergeLocalLeaseState(state, hosted.data?.leases ?? [], hosted.data?.resources ?? resources);
  }
  state.updatedAt = now;
  state.files = mergeStrings(state.files, files);
  state.resources = mergeResources(
    state.resources,
    hosted.status === "ok" ? (hosted.data?.resources ?? resources) : resources
  );
  saveCollaborationState(state, context.rootDir);

  if (hosted.reason === "read_only") {
    // The pre-commit hook aborts the commit on a non-zero exit.
    console.error(
      "Snipara collaboration claim skipped: this key can read the project but cannot write to it."
    );
  } else if (hosted.status !== "ok") {
    process.exitCode = 2;
  }

  printCollaborationResult(
    {
      action: "claim",
      resourceBreakdown: {
        files: resources.filter((resource) => resource.kind === "FILE").length,
        symbols: resources.filter((resource) => resource.kind === "SYMBOL").length,
        surfaces: resources.filter((resource) => resource.kind === "SURFACE").length,
      },
      statePath: getCollaborationStatePath(context.rootDir),
      state,
      hosted,
    },
    options.json,
    options.verbose
  );
}

export async function workflowCollaborationStart(
  options: WorkflowCollaborationStartOptions
): Promise<WorkflowCollaborationReceipt> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const logicalSessionId = workflowWorkSessionId(options.workflowId);
  const context = resolveCollaborationContext({
    dir: rootDir,
    client: "snipara-companion:workflow",
  });
  const state = loadCollaborationState(rootDir);
  // Before this start saves the per-worktree actor, which would end the one-time migration.
  await migrateSharedActorLeases(context, state);
  const sessionKey = workflowSessionKey(context, options.workflowId);
  const persistedSessionId = state.workflowSessions?.[sessionKey];
  context.actor.sessionId = `${logicalSessionId}:${sessionKey}`;
  const files = normalizeCollaborationFiles(options.files);
  const resources = deriveLocalCollaborationResourcesFromFiles(files, rootDir);
  const hostedSession = await maybeStartHostedSession(context, {
    workSessionId: persistedSessionId,
    task: options.goal,
    files,
    resources,
  });
  const session = hostedSession.status === "ok" ? hostedSession.data?.session : undefined;
  const workSessionId = session?.id ?? persistedSessionId ?? logicalSessionId;
  if (session) {
    state.workflowSessions = {
      ...state.workflowSessions,
      [sessionKey]: session.id,
    };
  }
  const effectiveResources =
    hostedSession.status === "ok" ? (hostedSession.data?.resources ?? resources) : resources;
  let hostedClaim: HostedAttempt<CollaborationLeaseResponse> = {
    status: "skipped",
  };
  const shouldClaim = options.mode === "full" || options.mode === "orchestrate";

  if (
    hostedSession.status === "ok" &&
    shouldClaim &&
    (files.length > 0 || effectiveResources.length > 0)
  ) {
    hostedClaim = await maybeCreateHostedLeases(context, {
      workSessionId,
      files,
      resources: effectiveResources,
      mode: "ADVISORY",
      reason: `Workflow start: ${options.goal}`,
      ttlSeconds: DEFAULT_WORKFLOW_CLAIM_TTL_SECONDS,
    });
  }

  const now = new Date().toISOString();
  Object.assign(state, {
    updatedAt: now,
    workSessionId: session?.id ?? workSessionId,
    sessionId: context.actor.sessionId ?? state.sessionId,
    actorId: context.actor.actorId,
    actorType: context.actor.actorType,
    actorLabel: context.actor.actorLabel,
    client: context.client,
    repository: context.repository,
    branch: context.branch,
    worktree: context.worktree,
    task: options.goal,
    files: mergeStrings(state.files, files),
    resources: mergeResources(state.resources, effectiveResources),
  });

  if (hostedClaim.status === "ok") {
    mergeLocalLeaseState(state, hostedClaim.data?.leases ?? [], hostedClaim.data?.resources ?? []);
  } else if (shouldClaim && (files.length > 0 || effectiveResources.length > 0)) {
    mergeLocalFallbackLeaseState(state, {
      workSessionId,
      mode: "ADVISORY",
      reason: `Workflow start: ${options.goal}`,
      resources: effectiveResources,
      ttlSeconds: DEFAULT_WORKFLOW_CLAIM_TTL_SECONDS,
      now,
    });
  }
  saveCollaborationState(state, rootDir);

  return {
    workSessionId: state.workSessionId,
    hostedSessionStatus: hostedSession.status,
    hostedClaimStatus: hostedClaim.status,
    hostedError: hostedSession.error ?? hostedClaim.error,
    files,
    resourceCount: effectiveResources.length,
    leaseCount: state.leases.filter((lease) => lease.workSessionId === workSessionId).length,
    statePath: getCollaborationStatePath(rootDir),
    recordedAt: now,
  };
}

export async function workflowCollaborationRelease(
  options: WorkflowCollaborationReleaseOptions
): Promise<WorkflowCollaborationReceipt> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const context = resolveCollaborationContext({
    dir: rootDir,
    client: "snipara-companion:workflow",
  });
  const state = loadCollaborationState(rootDir);
  await migrateSharedActorLeases(context, state);
  const targetSessionId = options.workSessionId
    ? options.workSessionId
    : options.workflowId
      ? (state.workflowSessions?.[workflowSessionKey(context, options.workflowId)] ??
        workflowWorkSessionId(options.workflowId))
      : state.workSessionId;
  const activeLeases = state.leases.filter(
    (lease) =>
      lease.status === "ACTIVE" &&
      (lease.workSessionId === targetSessionId ||
        (!lease.workSessionId &&
          Boolean(targetSessionId) &&
          state.workSessionId === targetSessionId))
  );
  const leaseIds = activeLeases.map((lease) => lease.id);
  const hosted = await releaseHostedLeases(context, leaseIds, {
    reason: options.reason ?? "workflow coordination release",
  });
  const releasedIds =
    hosted.status === "ok"
      ? new Set((hosted.data ?? []).map((release) => release.lease.id))
      : new Set(leaseIds);
  const now = new Date().toISOString();

  for (const lease of state.leases) {
    if (releasedIds.has(lease.id)) {
      lease.status = "RELEASED";
    }
  }
  state.updatedAt = now;
  saveCollaborationState(state, rootDir);

  return {
    workSessionId: targetSessionId,
    hostedSessionStatus: "skipped",
    hostedReleaseStatus: hosted.status,
    hostedError: hosted.error,
    files: state.files,
    resourceCount: state.resources.length,
    leaseCount: leaseIds.length,
    statePath: getCollaborationStatePath(rootDir),
    recordedAt: now,
  };
}

export async function collaborationGuardCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  const state = loadCollaborationState(context.rootDir);
  await migrateSharedActorLeases(context, state);
  const profile = normalizeGuardProfile(options.profile) ?? "edit";
  const action = normalizeOptionalString(options.action) ?? profile;
  const files = resolveGuardFiles(context, options, profile);
  const resources = resolveCommandResources(context, files, options, profile);
  ensureFilesOrResources(files, resources, "guard");
  const hostedPayload = buildHostedGuardPayload(files, resources);
  const hosted = await maybeEvaluateHostedGuard(context, {
    workSessionId: options.workSessionId ?? ownedWorkSessionId(context, state),
    action,
    files: hostedPayload.files,
    resources: hostedPayload.resources,
    persist: options.persist !== false,
  });
  const localConflicts = readSiblingWorktreeConflicts(
    context.rootDir,
    normalizeFiles([
      ...files,
      ...resources.filter((resource) => resource.kind === "FILE").map((resource) => resource.id),
    ])
  );
  let evaluation = hosted.status === "ok" ? hosted.data?.evaluation : undefined;
  if (localConflicts.length > 0) {
    // A sibling worktree editing the same files needs a look, not a hard stop: it fails the
    // guard only under --enforce, like any REVIEW_REQUIRED, and keeps a stronger hosted decision.
    const hostedDecision = evaluation?.decision;
    evaluation = {
      decision:
        hostedDecision === "BLOCKED" || hostedDecision === "REQUIRES_ACK"
          ? hostedDecision
          : "REVIEW_REQUIRED",
      severity: evaluation?.severity === "CRITICAL" ? "CRITICAL" : "WARNING",
      evaluatedAt: evaluation?.evaluatedAt ?? new Date().toISOString(),
      resources: evaluation?.resources ?? resources,
      conflicts: [...(evaluation?.conflicts ?? []), ...localConflicts],
      recommendedActions: [
        ...new Set([
          ...(evaluation?.recommendedActions ?? []),
          ...localConflicts.map((conflict) => conflict.recommendedAction),
        ]),
      ],
    };
    if (hosted.data) hosted.data.evaluation = evaluation;
  }

  if (evaluation) {
    state.updatedAt = evaluation.evaluatedAt;
    state.lastGuard = {
      decision: evaluation.decision,
      severity: evaluation.severity,
      checkedAt: evaluation.evaluatedAt,
      action,
      resources: evaluation.resources,
      conflictCount: evaluation.conflicts.length,
      conflicts: evaluation.conflicts.slice(0, LAST_GUARD_CONFLICT_LIMIT),
    };
    state.files = mergeStrings(state.files, files);
    state.resources = mergeResources(state.resources, evaluation.resources);
  }

  const explicitReviewOnlyAck =
    Boolean(options.enforce) &&
    Boolean(options.ackReviewOnly) &&
    isReviewOnlyGuardEvaluation(evaluation);
  const findingFingerprint =
    evaluation && isReviewOnlyGuardEvaluation(evaluation)
      ? fingerprintReviewOnlyGuardEvaluation(evaluation)
      : undefined;
  const persistedReviewOnlyAck =
    Boolean(options.enforce) &&
    !options.ackReviewOnly &&
    Boolean(
      findingFingerprint &&
      consumeReviewOnlyAcknowledgement(state, profile, action, findingFingerprint)
    );
  if (explicitReviewOnlyAck && findingFingerprint) {
    persistReviewOnlyAcknowledgement(state, profile, action, findingFingerprint);
  } else if (evaluation && !persistedReviewOnlyAck) {
    invalidateReviewOnlyAcknowledgements(state, profile, action);
  }
  const reviewOnlyAcknowledged = explicitReviewOnlyAck || persistedReviewOnlyAck;
  const ackSource = explicitReviewOnlyAck
    ? "explicit"
    : persistedReviewOnlyAck
      ? "persisted"
      : "none";
  if (evaluation) {
    saveCollaborationState(state, context.rootDir);
  }
  const actionCards = buildCollaborationGuardActionCards(evaluation, {
    profile,
    enforced: Boolean(options.enforce),
    ackReviewOnly: reviewOnlyAcknowledged,
    reviewOnlyAcknowledged,
  });
  const guardFailed = shouldFailCollaborationGuard({
    // Local sibling conflicts are evaluated even when the hosted guard is unreachable.
    hostedStatus: localConflicts.length > 0 ? "ok" : hosted.status,
    evaluation,
    enforce: Boolean(options.enforce),
    ackReviewOnly: reviewOnlyAcknowledged,
  });

  if (guardFailed) {
    console.error(
      `Collaboration guard failed (${profile}): ${evaluation?.decision ?? hosted.status}${hosted.error ? `: ${hosted.error}` : ""}; ${actionCards.map((card) => card.title).join("; ") || "hosted guard did not authorize this action"}`
    );
    for (const line of formatGuardFailureDetails(evaluation, profile)) {
      console.error(line);
    }
    process.exitCode = 2;
  }

  printCollaborationResult(
    {
      action: "guard",
      statePath: getCollaborationStatePath(context.rootDir),
      state,
      hosted,
      actionCards,
      localConflicts,
      evaluation,
      enforcement: {
        enforced: Boolean(options.enforce),
        ackReviewOnly: Boolean(options.ackReviewOnly),
        reviewOnlyAcknowledged,
        ackSource,
        failed: guardFailed,
      },
    },
    options.json,
    options.verbose
  );
  // Printed here, not with the result, so the quiet "go" output carries it too.
  if (
    !options.json &&
    options.persist !== false &&
    hosted.status === "ok" &&
    hosted.data?.persisted === false
  ) {
    console.log("Evaluated without storing a guard event: this key cannot write to the project.");
  }
}

export function buildCollaborationHooksInstallPlan(
  options: CollaborationHooksInstallOptions = {}
): Record<string, unknown> {
  const repoRoot = resolveRepoRoot(options.dir ?? process.cwd());
  const hooks = [
    installManagedCollaborationGitHook(repoRoot, "pre-commit", options),
    installManagedCollaborationGitHook(repoRoot, "pre-push", options),
    installManagedCollaborationGitHook(repoRoot, "post-commit", options),
  ];
  return {
    repoRoot,
    hooks: hooks.map((hook) => ({
      hook: hook.hook,
      path: hook.path,
      action: hook.action,
    })),
    dryRun: Boolean(options.dryRun),
    mode: "blocking",
  };
}

export async function collaborationHooksInstallCommand(
  options: CollaborationHooksInstallOptions
): Promise<void> {
  const result = buildCollaborationHooksInstallPlan(options);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log("Collaboration Guard Git Hooks");
  for (const hook of result.hooks as Array<{
    hook: string;
    path: string;
    action: string;
  }>) {
    console.log(`${hook.hook}: ${hook.action} (${hook.path})`);
  }
  console.log("Mode: blocking");
}

export async function collaborationWatchCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  let state = loadCollaborationState(context.rootDir);
  await migrateSharedActorLeases(context, state);
  const intervalSeconds =
    parsePositiveInteger(options.intervalSeconds, "interval seconds") ??
    DEFAULT_WATCH_INTERVAL_SECONDS;
  const heartbeatTtlSeconds =
    parsePositiveInteger(options.heartbeatTtlSeconds, "heartbeat ttl") ??
    DEFAULT_WATCH_HEARTBEAT_TTL_SECONDS;
  const ttlSeconds = parsePositiveInteger(options.ttlSeconds, "ttl seconds") ?? heartbeatTtlSeconds;
  const mode = normalizeLeaseMode(options.mode) ?? "WATCH";
  const autoClaim = options.autoClaim !== false;
  const releaseStale = options.releaseStale !== false;
  let stopping = false;

  const stop = () => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  do {
    const result = await runCollaborationWatchTick(context, state, {
      ...options,
      heartbeatTtlSeconds: String(heartbeatTtlSeconds),
      ttlSeconds: String(ttlSeconds),
      mode,
      autoClaim,
      releaseStale,
    });
    state = result.state;
    printCollaborationResult(
      {
        action: "watch",
        statePath: getCollaborationStatePath(context.rootDir),
        state,
        hosted: result.sessionHosted,
        watch: {
          files: result.files,
          resources: result.resources,
          autoClaim,
          releaseStale,
          claimHosted: result.claimHosted,
          heartbeatHosted: result.heartbeatHosted,
          releaseHosted: result.releaseHosted,
        },
      },
      options.json
    );

    if (options.once || stopping) {
      break;
    }
    await sleep(intervalSeconds * 1000);
  } while (!stopping);
}

export async function collaborationReleaseCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  const state = loadCollaborationState(context.rootDir);
  const requestedLeaseIds = resolveReleaseLeaseIds(state, options);
  await migrateSharedActorLeases(context, state);
  const leaseIds = requestedLeaseIds.filter(
    (id) => !state.leases.some((lease) => lease.id === id && lease.status === "RELEASED")
  );
  const hosted = await releaseHostedLeases(context, leaseIds, {
    reason: options.reason,
  });
  const released = hosted.status === "ok" ? (hosted.data ?? []) : [];
  const releasedIds = new Set(released.map((lease) => lease.lease.id));
  const now = new Date().toISOString();

  for (const lease of state.leases) {
    if (releasedIds.has(lease.id) || (hosted.status !== "ok" && leaseIds.includes(lease.id))) {
      lease.status = "RELEASED";
    }
  }
  state.updatedAt = now;
  saveCollaborationState(state, context.rootDir);

  if (hosted.reason === "read_only") {
    console.error(
      "Snipara collaboration release refused: this key can read the project but cannot write to it; the hosted lease stays until it expires or an admin overrides it."
    );
  }
  if (hosted.status !== "ok") {
    process.exitCode = 2;
  }

  printCollaborationResult(
    {
      action: "release",
      statePath: getCollaborationStatePath(context.rootDir),
      state,
      hosted,
    },
    options.json
  );
}

export async function collaborationStatusCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  const state = loadCollaborationState(context.rootDir);
  const hosted = await maybeGetHostedState(context);

  printCollaborationResult(
    {
      action: "status",
      statePath: getCollaborationStatePath(context.rootDir),
      state: options.json && !options.detail ? compactCollaborationState(state) : state,
      hosted: options.json && !options.detail ? boundJson(hosted, { maxItems: 10 }) : hosted,
    },
    options.json
  );
}

/** The local state without its accumulated resource list: counts, the first files, active leases. */
function compactCollaborationState(state: CollaborationLocalState): Record<string, unknown> {
  const { resources, files, leases, ...rest } = state;
  const active = leases.filter((lease) => lease.status === "ACTIVE");
  return {
    ...(boundJson(rest, { maxItems: 10 }) as Record<string, unknown>),
    files: boundJson(files, { maxItems: 20 }),
    resources: { count: resources.length, byKind: countBy(resources, "kind") },
    leases: {
      count: leases.length,
      active: active.length,
      activeLeases: boundJson(active, { maxItems: 20 }),
    },
    detail: "--detail prints the full local state",
  };
}

export async function collaborationIdeStatusCommand(
  options: CollaborationCommandOptions
): Promise<void> {
  const context = resolveCollaborationContext(options);
  const state = loadCollaborationState(context.rootDir);
  const hosted = await maybeGetHostedState(context);
  const hostedData = hosted.status === "ok" ? hosted.data : undefined;
  const payload = {
    version: "snipara.collaboration.ide-status.v1",
    generatedAt: new Date().toISOString(),
    repository: context.repository ?? state.repository ?? null,
    branch: context.branch ?? state.branch ?? null,
    local: {
      workSessionId: state.workSessionId ?? null,
      actorId: state.actorId ?? null,
      actorType: state.actorType ?? null,
      actorLabel: state.actorLabel ?? null,
      files: state.files,
      resources: state.resources,
      activeLeases: state.leases.filter((lease) => lease.status === "ACTIVE"),
      lastGuard: state.lastGuard ?? null,
    },
    hosted: {
      status: hosted.status,
      error: hosted.error,
      activeSessions: hostedData?.sessions ?? [],
      activeLeases: hostedData?.leases ?? [],
      recentEvents: hostedData?.events ?? [],
    },
  };

  if (options.json !== false) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log("Collaboration IDE status");
  console.log(`Repository: ${payload.repository ?? "unknown"}`);
  console.log(`Branch: ${payload.branch ?? "unknown"}`);
  console.log(`Hosted: ${hosted.status}`);
  console.log(`Active sessions: ${payload.hosted.activeSessions.length}`);
  console.log(`Active leases: ${payload.hosted.activeLeases.length}`);
}

function resolveCollaborationContext(
  options: CollaborationCommandOptions
): ResolvedCollaborationContext {
  const requestedDir =
    normalizeOptionalString(options.dir) ??
    normalizeOptionalString(process.env.SNIPARA_WORKSPACE_DIR) ??
    process.cwd();
  const rootDir = resolveRepoRoot(requestedDir);
  const config = loadConfig({ cwd: rootDir });
  const actor = buildCollaborationActor(options, config, rootDir);
  return {
    rootDir,
    config,
    actor,
    client:
      normalizeOptionalString(options.client) ??
      normalizeOptionalString(config.client) ??
      "snipara-companion",
    branch:
      normalizeOptionalString(options.branch) ??
      readGitValue(rootDir, ["branch", "--show-current"]),
    repository: normalizeOptionalString(options.repository) ?? readRepositoryId(rootDir),
    worktree: normalizeOptionalString(options.worktree) ?? rootDir,
  };
}

function ownedWorkSessionId(
  context: ResolvedCollaborationContext,
  state: CollaborationLocalState
): string | undefined {
  return !state.actorId || state.actorId === context.actor.actorId
    ? state.workSessionId
    : undefined;
}

async function ensureWorkSession(
  context: ResolvedCollaborationContext,
  state: CollaborationLocalState,
  options: CollaborationCommandOptions,
  files: string[]
): Promise<string> {
  const hosted = await maybeStartHostedSession(context, {
    workSessionId: options.workSessionId ?? ownedWorkSessionId(context, state),
    task:
      normalizeOptionalString(options.summary) ??
      normalizeOptionalString(options.reason) ??
      state.task ??
      "Collaboration claim",
    files,
  });

  const workSessionId =
    hosted.status === "ok"
      ? hosted.data?.session.id
      : (options.workSessionId ??
        ownedWorkSessionId(context, state) ??
        buildLocalSessionId(context, normalizeOptionalString(options.reason), files));
  const now = new Date().toISOString();
  Object.assign(state, {
    updatedAt: now,
    workSessionId,
    sessionId: context.actor.sessionId ?? state.sessionId,
    actorId: context.actor.actorId,
    actorType: context.actor.actorType,
    actorLabel: context.actor.actorLabel,
    client: context.client,
    repository: context.repository,
    branch: context.branch,
    worktree: context.worktree,
  });
  saveCollaborationState(state, context.rootDir);

  return workSessionId ?? "";
}

function createHostedClient(context: ResolvedCollaborationContext) {
  if (!context.config.apiKey) {
    return null;
  }
  return createClient(15000, { cwd: context.rootDir });
}

function failedHostedWrite<T>(error: unknown): HostedAttempt<T> {
  return error instanceof ProjectWriteRequiredError
    ? { status: "skipped", reason: "read_only", error: formatError(error) }
    : { status: "error", error: formatError(error) };
}

// Hosted older servers lowercase SYMBOL ids. Keep the requested spelling locally.
function restoreRequestedSymbolIds(
  data: CollaborationSessionResponse | CollaborationLeaseResponse,
  requested: CollaborationResource[]
): void {
  const symbols = requested.filter((resource) => resource.kind === "SYMBOL");
  const originalId = (id: string, label?: string | null): string => {
    const candidates = symbols.filter((resource) => resource.id.toLowerCase() === id.toLowerCase());
    return (
      candidates.find((resource) => resource.label === label)?.id ??
      (candidates.length === 1 ? candidates[0].id : id)
    );
  };
  data.resources = normalizeResources(
    data.resources.map((resource) =>
      resource.kind === "SYMBOL"
        ? { ...resource, id: originalId(resource.id, resource.label) }
        : resource
    )
  );
  if ("leases" in data) {
    for (const lease of data.leases) {
      if (lease.resourceKind === "SYMBOL")
        lease.resourceId = originalId(lease.resourceId, lease.resourceLabel);
    }
  }
}

async function maybeStartHostedSession(
  context: ResolvedCollaborationContext,
  input: {
    workSessionId?: string;
    task?: string;
    heartbeatTtlSeconds?: number;
    files?: string[];
    resources?: CollaborationResource[];
  }
): Promise<HostedAttempt<CollaborationSessionResponse>> {
  const client = createHostedClient(context);
  if (!client) {
    return { status: "skipped" };
  }

  try {
    const data = await client.startCollaborationSession({
      ...context.actor,
      workSessionId: input.workSessionId,
      client: context.client,
      repository: context.repository,
      branch: context.branch,
      worktree: context.worktree,
      task: input.task,
      heartbeatTtlSeconds: input.heartbeatTtlSeconds,
      files: input.files,
      resources: input.resources,
      metadata: input.resources?.length ? { resources: input.resources } : undefined,
    });
    restoreRequestedSymbolIds(data, input.resources ?? []);
    return { status: "ok", data };
  } catch (error) {
    return failedHostedWrite(error);
  }
}

async function maybeCreateHostedLeases(
  context: ResolvedCollaborationContext,
  input: {
    workSessionId?: string;
    mode: CollaborationLeaseMode;
    reason?: string;
    ttlSeconds?: number;
    files: string[];
    resources: CollaborationResource[];
  }
): Promise<HostedAttempt<CollaborationLeaseResponse>> {
  const client = createHostedClient(context);
  if (!client) {
    return { status: "skipped" };
  }

  try {
    const data = await client.createCollaborationLeases({
      ...context.actor,
      workSessionId: input.workSessionId,
      mode: input.mode,
      reason: input.reason,
      ttlSeconds: input.ttlSeconds,
      files: input.files,
      resources: input.resources,
    });
    restoreRequestedSymbolIds(data, input.resources ?? []);
    return { status: "ok", data };
  } catch (error) {
    return failedHostedWrite(error);
  }
}

async function maybeEvaluateHostedGuard(
  context: ResolvedCollaborationContext,
  input: {
    workSessionId?: string;
    action: string;
    persist: boolean;
    files: string[];
    resources: CollaborationResource[];
  }
): Promise<HostedAttempt<CollaborationGuardResponse>> {
  const client = createHostedClient(context);
  if (!client) {
    return { status: "skipped" };
  }

  try {
    return {
      status: "ok",
      data: await client.evaluateCollaborationGuard({
        ...context.actor,
        workSessionId: input.workSessionId,
        action: input.action,
        files: input.files,
        resources: input.resources,
        persist: input.persist,
      }),
    };
  } catch (error) {
    return { status: "error", error: formatError(error) };
  }
}

async function maybeGetHostedState(
  context: ResolvedCollaborationContext
): Promise<HostedAttempt<CollaborationStateResponse>> {
  const client = createHostedClient(context);
  if (!client) {
    return { status: "skipped" };
  }

  try {
    return {
      status: "ok",
      data: await client.getCollaborationState(),
    };
  } catch (error) {
    return { status: "error", error: formatError(error) };
  }
}

// Only leases recorded in this worktree without an actor predate per-worktree ownership.
function leaseUpdateActor(context: ResolvedCollaborationContext) {
  const state = loadCollaborationState(context.rootDir);
  const legacyOwner = context.config.sessionId;
  return (leaseId: string): ResolvedCollaborationContext["actor"] => {
    const lease = state.leases.find((item) => item.id === leaseId);
    return lease &&
      !lease.actorId &&
      legacyOwner &&
      context.actor.actorId.startsWith(`${legacyOwner}:wt-`)
      ? { ...context.actor, actorId: legacyOwner }
      : context.actor;
  };
}

async function migrateSharedActorLeases(
  context: ResolvedCollaborationContext,
  state: CollaborationLocalState
): Promise<void> {
  const legacyOwner = context.config.sessionId;
  if (
    !legacyOwner ||
    state.actorId !== legacyOwner ||
    !context.actor.actorId.startsWith(`${legacyOwner}:wt-`)
  ) {
    return;
  }
  const client = createHostedClient(context);
  if (!client) return;
  // Hosted leases recorded under the shared actor carry no actorId. Local fallback leases never
  // reached the server and stay as they are.
  const leases = state.leases.filter(
    (lease) => lease.status === "ACTIVE" && !lease.actorId && !lease.id.startsWith("local:")
  );
  const failed: string[] = [];
  let refused = 0;
  for (const lease of leases) {
    try {
      await client.updateCollaborationLease(lease.id, {
        ...context.actor,
        actorId: legacyOwner,
        action: "release",
      });
      lease.status = "RELEASED";
    } catch (error) {
      if (error instanceof ProjectWriteRequiredError) {
        // Releasing it by hand would be refused too, so it is not listed with the failures.
        refused += 1;
        console.error(
          `Shared actor lease release refused (${lease.id}): this key is read-only on this project; the shared-actor lease stays until it expires or an admin overrides it.`
        );
      } else {
        failed.push(lease.id);
        console.error(`Shared actor lease release failed (${lease.id}): ${formatError(error)}`);
      }
    }
  }
  state.actorId = context.actor.actorId;
  state.workSessionId = undefined;
  saveCollaborationState(state, context.rootDir);
  if (leases.length)
    console.error(
      `Released ${leases.length - failed.length - refused} of ${leases.length} leases recorded under the shared actor before per-worktree identities${failed.length ? `; release the rest with: snipara-companion collab release ${failed.map((id) => `--lease-id ${id}`).join(" ")}` : ""}`
    );
}

async function heartbeatHostedLeases(
  context: ResolvedCollaborationContext,
  leaseIds: string[]
): Promise<HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>>> {
  const client = createHostedClient(context);
  if (!client) {
    return { status: "skipped" };
  }

  try {
    const actorForLease = leaseUpdateActor(context);
    const data = await Promise.all(
      leaseIds.map((leaseId) =>
        client.updateCollaborationLease(leaseId, {
          ...actorForLease(leaseId),
          action: "heartbeat",
        })
      )
    );
    return { status: "ok", data };
  } catch (error) {
    return failedHostedWrite(error);
  }
}

async function releaseHostedLeases(
  context: ResolvedCollaborationContext,
  leaseIds: string[],
  input: { reason?: string }
): Promise<HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>>> {
  const client = createHostedClient(context);
  if (!client) {
    return { status: "skipped" };
  }

  try {
    const actorForLease = leaseUpdateActor(context);
    const data = await Promise.all(
      leaseIds.map((leaseId) =>
        client.updateCollaborationLease(leaseId, {
          ...actorForLease(leaseId),
          action: "release",
          reason: input.reason,
        })
      )
    );
    return { status: "ok", data };
  } catch (error) {
    return failedHostedWrite(error);
  }
}

async function runCollaborationWatchTick(
  context: ResolvedCollaborationContext,
  state: CollaborationLocalState,
  options: CollaborationCommandOptions
): Promise<{
  state: CollaborationLocalState;
  files: string[];
  resources: CollaborationResource[];
  sessionHosted: HostedAttempt<CollaborationSessionResponse>;
  claimHosted: HostedAttempt<CollaborationLeaseResponse>;
  heartbeatHosted: HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>>;
  releaseHosted: HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>>;
}> {
  const files = resolveCommandFiles(context.rootDir, options, true);
  const resources = resolveCommandResources(context, files, options);
  const task = normalizeOptionalString(options.summary) ?? state.task ?? "Collaboration watch";
  const heartbeatTtlSeconds =
    parsePositiveInteger(options.heartbeatTtlSeconds, "heartbeat ttl") ??
    DEFAULT_WATCH_HEARTBEAT_TTL_SECONDS;
  const ttlSeconds = parsePositiveInteger(options.ttlSeconds, "ttl seconds") ?? heartbeatTtlSeconds;
  const mode = normalizeLeaseMode(options.mode) ?? "WATCH";
  const sessionHosted = await maybeStartHostedSession(context, {
    workSessionId: options.workSessionId ?? ownedWorkSessionId(context, state),
    task,
    heartbeatTtlSeconds,
    files,
    resources,
  });
  const session = sessionHosted.status === "ok" ? sessionHosted.data?.session : undefined;
  const now = new Date().toISOString();
  const workSessionId =
    session?.id ??
    options.workSessionId ??
    ownedWorkSessionId(context, state) ??
    buildLocalSessionId(context, task, files);

  Object.assign(state, {
    updatedAt: now,
    workSessionId,
    sessionId: context.actor.sessionId ?? state.sessionId,
    actorId: context.actor.actorId,
    actorType: context.actor.actorType,
    actorLabel: context.actor.actorLabel,
    client: context.client,
    repository: context.repository,
    branch: context.branch,
    worktree: context.worktree,
    task,
    files,
    resources:
      sessionHosted.status === "ok" ? (sessionHosted.data?.resources ?? resources) : resources,
  });

  let heartbeatHosted: HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>> = {
    status: "skipped",
  };
  let claimHosted: HostedAttempt<CollaborationLeaseResponse> = {
    status: "skipped",
  };
  let releaseHosted: HostedAttempt<Array<{ lease: CollaborationLeaseSummary }>> = {
    status: "skipped",
  };

  if (options.autoClaim !== false && resources.length > 0) {
    const targetKeys = new Set(resources.map(localResourceKey));
    const activeLeases = state.leases.filter((lease) => lease.status === "ACTIVE");
    const matchingActiveLeases = activeLeases.filter((lease) =>
      lease.resources.some((resource) => targetKeys.has(localResourceKey(resource)))
    );
    const staleActiveLeases = activeLeases.filter(
      (lease) => !lease.resources.some((resource) => targetKeys.has(localResourceKey(resource)))
    );
    const claimedKeys = new Set(
      matchingActiveLeases.flatMap((lease) => lease.resources.map(localResourceKey))
    );
    const missingResources = resources.filter(
      (resource) => !claimedKeys.has(localResourceKey(resource))
    );

    if (matchingActiveLeases.length > 0) {
      heartbeatHosted = await heartbeatHostedLeases(
        context,
        matchingActiveLeases.map((lease) => lease.id)
      );
    }

    if (missingResources.length > 0) {
      claimHosted = await maybeCreateHostedLeases(context, {
        workSessionId,
        files: [],
        resources: missingResources,
        mode,
        reason: options.reason ?? `auto-claim ${task}`,
        ttlSeconds,
      });
      if (claimHosted.status === "ok") {
        mergeLocalLeaseState(
          state,
          claimHosted.data?.leases ?? [],
          claimHosted.data?.resources ?? missingResources
        );
      }
    }

    if (options.releaseStale !== false && staleActiveLeases.length > 0) {
      releaseHosted = await releaseHostedLeases(
        context,
        staleActiveLeases.map((lease) => lease.id),
        {
          reason: "Released by collaboration watch because the resource is no longer active.",
        }
      );
      const releasedIds = new Set(
        releaseHosted.status === "ok"
          ? (releaseHosted.data ?? []).map((item) => item.lease.id)
          : staleActiveLeases.map((lease) => lease.id)
      );
      for (const lease of state.leases) {
        if (releasedIds.has(lease.id)) {
          lease.status = "RELEASED";
        }
      }
    }
  }

  state.updatedAt = new Date().toISOString();
  saveCollaborationState(state, context.rootDir);
  return {
    state,
    files,
    resources,
    sessionHosted,
    claimHosted,
    heartbeatHosted,
    releaseHosted,
  };
}

function resolveCommandFiles(
  rootDir: string,
  options: CollaborationCommandOptions,
  includeDirtyDefault: boolean
): string[] {
  const explicit = normalizeFiles(options.files);
  if (explicit.length > 0) {
    return explicit;
  }
  return includeDirtyDefault ? readGitDirtyFiles(rootDir) : [];
}

function resolveCommandResources(
  context: ResolvedCollaborationContext,
  files: string[],
  options: Pick<CollaborationCommandOptions, "resources" | "maxFiles">,
  profile: CollaborationGuardProfile = "edit"
): CollaborationResource[] {
  const explicit = parseCollaborationResources(options.resources);
  const maxFiles =
    parsePositiveInteger(options.maxFiles, "max files") ?? DEFAULT_LOCAL_CODE_MAX_FILES;
  return normalizeResources([
    ...explicit,
    ...deriveLocalCollaborationResourcesFromFiles(files, context.rootDir, maxFiles),
    ...deriveContextResources(context),
    ...deriveGuardProfileResources(profile, files),
  ]);
}

function resolveGuardFiles(
  context: ResolvedCollaborationContext,
  options: CollaborationCommandOptions,
  profile: CollaborationGuardProfile
): string[] {
  const explicit = normalizeFiles(options.files);
  if (explicit.length > 0) {
    return explicit;
  }
  if (profile === "pre-commit") return readStagedPaths(context.rootDir);
  const dirtyFiles = readGitDirtyFiles(context.rootDir);
  if (dirtyFiles.length > 0) {
    return dirtyFiles;
  }
  if (profile === "pre-push") {
    return readGitPrePushFiles(context.rootDir);
  }
  if (profile === "pre-deploy") {
    return ["deploy/infomaniak/deploy-zero-downtime.sh"];
  }
  if (profile === "migration" || profile === "schema") {
    return ["packages/database/prisma/schema.prisma", "apps/mcp-server/prisma/schema.prisma"];
  }
  if (profile === "release-package") {
    return readGitChangedFiles(context.rootDir, ["diff", "--name-only", "HEAD~1..HEAD"]).filter(
      (file) => file.endsWith("package.json") || file.includes("/package.json")
    );
  }
  return [];
}

function readRemoteDefaultBranch(rootDir: string): string | undefined {
  return (
    readGitValue(rootDir, ["symbolic-ref", "refs/remotes/origin/HEAD"]) ??
    ["refs/remotes/origin/main", "refs/remotes/origin/master"].find((ref) =>
      Boolean(readGitValue(rootDir, ["rev-parse", "--verify", ref]))
    )
  );
}

function readChangedLineRanges(
  rootDir: string,
  files: string[]
): Map<string, Array<[number, number]>> {
  const ranges = new Map<string, Array<[number, number]>>();
  if (files.length === 0) return ranges;
  const defaultBranch = readRemoteDefaultBranch(rootDir);
  const base =
    (defaultBranch && readGitValue(rootDir, ["merge-base", defaultBranch, "HEAD"])) || "HEAD";
  // Outside a Git checkout nothing is known to be changed: no symbol leases.
  if (readGitValue(rootDir, ["rev-parse", "--is-inside-work-tree"]) !== "true") return ranges;
  const tracked = new Set(
    (readGitRawValue(rootDir, ["ls-files", "-z", "--", ...files]) ?? "").split("\0")
  );
  for (const file of files) {
    if (!tracked.has(file) && fs.existsSync(path.join(rootDir, file))) {
      ranges.set(file, [[1, Number.MAX_SAFE_INTEGER]]);
    }
  }
  const diff = readGitRawValue(rootDir, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--unified=0",
    base,
    "--",
    ...files,
  ]);
  let hunks: Array<[number, number]> | undefined;
  for (const line of (diff ?? "").split("\n")) {
    if (line.startsWith("diff --git ")) hunks = undefined;
    if (line.startsWith("+++ b/")) {
      const file = line.slice(6).replace(/\t$/, "");
      hunks = [];
      ranges.set(file, hunks);
    }
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match && hunks) {
      const start = Math.max(1, Number(match[1]));
      hunks.push([start, start + Math.max(1, Number(match[2] ?? 1)) - 1]);
    }
  }
  return ranges;
}

function readSiblingWorktreeConflicts(rootDir: string, files: string[]): CollaborationConflict[] {
  if (files.length === 0) return [];
  const defaultBranch = readRemoteDefaultBranch(rootDir);
  const listing = readGitRawValue(rootDir, [
    "-c",
    "core.quotePath=false",
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]);
  const conflicts: CollaborationConflict[] = [];
  const deadline = Date.now() + 5000;
  for (const record of (listing ?? "").split("\0\0")) {
    if (Date.now() >= deadline) break;
    const fields = record.split("\0");
    const worktree = fields.find((field) => field.startsWith("worktree "))?.slice(9);
    const head = fields.find((field) => field.startsWith("HEAD "))?.slice(5);
    const branch = fields.find((field) => field.startsWith("branch "))?.slice(7) ?? "detached HEAD";
    if (
      fields.some(
        (field) => field === "bare" || field === "prunable" || field.startsWith("prunable ")
      )
    )
      continue;
    if (!worktree || realWorktreePath(worktree) === realWorktreePath(rootDir)) continue;
    const changed = new Set(readGitDirtyFiles(worktree, true));
    if (defaultBranch && head && siblingBranchIsActive(rootDir, head, branch, defaultBranch)) {
      const base = readGitValue(rootDir, ["merge-base", defaultBranch, head]);
      if (base)
        for (const file of normalizeFiles(
          (
            readGitRawValue(rootDir, ["diff", "--name-only", "-z", `${base}...${head}`]) ?? ""
          ).split("\0")
        ))
          changed.add(file);
    }
    for (const file of files.filter((file) => changed.has(file))) {
      conflicts.push({
        code: "sibling_worktree_overlap",
        decision: "REVIEW_REQUIRED",
        severity: "WARNING",
        resource: { kind: "FILE", id: file, sourcePath: file },
        conflictingActor: { actorId: worktree, actorType: "AGENT", actorLabel: branch },
        reason: `${file} overlaps worktree ${worktree} (${branch})`,
        recommendedAction: `Coordinate with worktree ${worktree} (${branch}) before continuing.`,
      });
    }
  }
  return conflicts;
}

function realWorktreePath(worktree: string): string {
  try {
    return fs.realpathSync(worktree);
  } catch {
    return path.resolve(worktree);
  }
}

const SIBLING_BRANCH_ACTIVE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * A sibling's committed changes count only while its branch is live: not already in the
 * default branch, upstream not deleted (a squash-merged PR), and a commit in the last 3 days.
 * Its uncommitted files always count.
 */
function siblingBranchIsActive(
  rootDir: string,
  head: string,
  branch: string,
  defaultBranch: string
): boolean {
  if (readGitValue(rootDir, ["merge-base", head, defaultBranch]) === head) return false;
  if (branch.startsWith("refs/heads/")) {
    const upstream = readGitValue(rootDir, ["for-each-ref", "--format=%(upstream)", branch]);
    if (upstream && !readGitValue(rootDir, ["rev-parse", "--verify", "--quiet", upstream]))
      return false;
  }
  const committedAt = Number(readGitValue(rootDir, ["log", "-1", "--format=%ct", head]));
  return Number.isFinite(committedAt) && Date.now() - committedAt * 1000 < SIBLING_BRANCH_ACTIVE_MS;
}

function readGitPrePushFiles(rootDir: string): string[] {
  const upstream = readGitValue(rootDir, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{u}",
  ]);
  if (upstream) {
    const upstreamFiles = readGitChangedFiles(rootDir, [
      "diff",
      "--name-only",
      `${upstream}...HEAD`,
    ]);
    if (upstreamFiles.length > 0) {
      return upstreamFiles;
    }
  }
  // No upstream yet (first push of a branch): the commits no remote has, not only the last one.
  if (!upstream && readGitValue(rootDir, ["for-each-ref", "--count=1", "refs/remotes"])) {
    const unpushed = readGitValue(rootDir, [
      "rev-list",
      "--max-count=1",
      "HEAD",
      "--not",
      "--remotes",
    ]);
    if (!unpushed) return [];
    const unpushedFiles = readGitChangedFiles(rootDir, [
      "log",
      // A merge commit shows no files by default: --cc adds those it changed itself.
      "--cc",
      "--name-only",
      "--format=",
      "HEAD",
      "--not",
      "--remotes",
    ]);
    if (unpushedFiles.length > 0) return unpushedFiles;
  }
  const headFiles = readGitChangedFiles(rootDir, ["diff", "--name-only", "HEAD~1..HEAD"]);
  return headFiles.length > 0
    ? headFiles
    : readGitChangedFiles(rootDir, ["show", "--name-only", "--format=", "HEAD"]);
}

function readGitChangedFiles(rootDir: string, args: string[]): string[] {
  const output = readGitValue(rootDir, args);
  return output ? normalizeFiles(output.split(/\r?\n/)) : [];
}

function resolveRepoRoot(cwd: string): string {
  const resolved = path.resolve(cwd);
  const gitRoot =
    hookWorkTreeRoot(resolved) ?? readGitValue(resolved, ["rev-parse", "--show-toplevel"]);
  return gitRoot ? path.resolve(gitRoot) : resolved;
}

function deriveGuardProfileResources(
  profile: CollaborationGuardProfile,
  files: string[]
): CollaborationResource[] {
  const resources: CollaborationResource[] = [];
  if (profile === "pre-commit" || profile === "pre-push") {
    resources.push(CHECKOUT_GIT_WRITE_RESOURCE);
  }
  if (profile === "pre-deploy") {
    resources.push(
      {
        kind: "DEPLOY",
        id: "production-deployment",
        label: "Production deployment",
      },
      {
        kind: "SURFACE",
        id: "deployment",
        label: "Deployment and infrastructure",
      }
    );
  }
  if (profile === "migration" || profile === "schema") {
    resources.push(
      {
        kind: "SCHEMA",
        id: "prisma:tenant_snipara",
        label: "Prisma tenant_snipara schema",
      },
      { kind: "SURFACE", id: "database", label: "Database and schema" }
    );
  }
  if (profile === "release-package") {
    resources.push({
      kind: "SURFACE",
      id: "release-package",
      label: "Package release surface",
    });
  }
  if (profile === "pre-commit" || profile === "pre-push") {
    if (files.some(isPrismaSchemaPath)) {
      resources.push(
        {
          kind: "SCHEMA",
          id: "prisma:tenant_snipara",
          label: "Prisma tenant_snipara schema",
        },
        { kind: "SURFACE", id: "database", label: "Database and schema" }
      );
    }
    if (files.some(isDeploymentPath)) {
      resources.push(
        {
          kind: "DEPLOY",
          id: "production-deployment",
          label: "Production deployment",
        },
        {
          kind: "SURFACE",
          id: "deployment",
          label: "Deployment and infrastructure",
        }
      );
    }
    if (files.some((file) => file.endsWith("package.json") || file.includes("/package.json"))) {
      resources.push({
        kind: "SURFACE",
        id: "release-package",
        label: "Package release surface",
      });
    }
  }
  return resources;
}

function deriveContextResources(context: ResolvedCollaborationContext): CollaborationResource[] {
  const resources: CollaborationResource[] = [];
  if (context.repository && context.branch) {
    resources.push({
      kind: "SURFACE",
      id: `branch:${context.repository}:${context.branch}`,
      label: `Branch ${context.repository}:${context.branch}`,
    });
  } else if (context.branch) {
    resources.push({
      kind: "SURFACE",
      id: `branch:${context.branch}`,
      label: `Branch ${context.branch}`,
    });
  }
  const pullRequestId = normalizeOptionalString(process.env.GITHUB_REF_NAME)?.match(
    /^(\d+)\/merge$/
  )
    ? normalizeOptionalString(process.env.GITHUB_REF_NAME)
    : (normalizeOptionalString(process.env.GITHUB_PR_NUMBER) ??
      normalizeOptionalString(process.env.PR_NUMBER));
  if (context.repository && pullRequestId) {
    resources.push({
      kind: "SURFACE",
      id: `pr:${context.repository}:${pullRequestId}`,
      label: `PR ${context.repository}#${pullRequestId}`,
    });
  }
  return resources;
}

function readGitDirtyFiles(rootDir: string, sibling = false): string[] {
  const status = readGitRawValue(
    rootDir,
    ["status", "--porcelain=v1", "-z", ...LOCAL_STATE_STATUS_PATHSPEC],
    sibling
  );
  if (!status) {
    return [];
  }

  return normalizeFiles(withoutLocalStatePaths(parseGitPorcelainZ(status)));
}

function parseGitPorcelainZ(output: string): string[] {
  const entries = output.split("\0").filter(Boolean);
  const files: string[] = [];

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.length < 4) {
      continue;
    }

    const status = entry.slice(0, 2);
    files.push(entry.slice(3));
    if (status.includes("R") || status.includes("C")) {
      index += 1;
    }
  }

  return files;
}

function deriveNextRouteResource(filePath: string): CollaborationResource | null {
  const appRouterMatch = filePath.match(
    /^apps\/web\/src\/app\/(.+)\/(route|page|layout)\.(ts|tsx)$/
  );
  if (!appRouterMatch) {
    return null;
  }

  const route = appRouterMatch[1]
    .split("/")
    .filter((segment) => segment && !segment.startsWith("(") && !segment.startsWith("@"))
    .map(normalizeRouteSegment)
    .join("/");
  const routePath = `/${route}`.replace(/\/+/g, "/");
  return {
    kind: "ROUTE",
    id: routePath === "/" ? "/" : routePath.replace(/\/$/, ""),
    label: routePath,
    sourcePath: filePath,
  };
}

function normalizeRouteSegment(segment: string): string {
  const optionalCatchAll = segment.match(/^\[\[\.\.\.(.+)\]\]$/);
  if (optionalCatchAll) {
    return `:${optionalCatchAll[1]}*`;
  }
  const catchAll = segment.match(/^\[\.\.\.(.+)\]$/);
  if (catchAll) {
    return `:${catchAll[1]}*`;
  }
  const dynamic = segment.match(/^\[(.+)\]$/);
  if (dynamic) {
    return `:${dynamic[1]}`;
  }
  return segment;
}

function derivePackageResource(filePath: string): CollaborationResource | null {
  const packageId = filePath.startsWith("packages/cli/")
    ? "snipara-companion"
    : filePath.startsWith("packages/create-snipara/")
      ? "create-snipara"
      : filePath.startsWith("packages/database/")
        ? "snipara-database"
        : filePath.startsWith("packages/snipara-openclaw-install/")
          ? "snipara-openclaw-install"
          : filePath.startsWith("packages/snipara-openclaw-hooks/")
            ? "snipara-openclaw-hooks"
            : filePath.startsWith("apps/mcp-server/snipara-mcp/")
              ? "snipara-mcp"
              : filePath.startsWith("apps/mcp-server/") || filePath.startsWith("snipara-fastapi/")
                ? "snipara-mcp-server"
                : filePath.startsWith("apps/web/")
                  ? "snipara-web"
                  : null;
  return packageId
    ? {
        kind: "PACKAGE",
        id: packageId,
        label: packageId,
        sourcePath: filePath,
      }
    : null;
}

function deriveTestSurfaceResource(filePath: string): CollaborationResource | null {
  if (!isSupportedCodePath(filePath)) {
    return null;
  }
  const normalized = filePath
    .replace(/(^|\/)__tests__\//g, "$1")
    .replace(/\.(test|spec)\.(ts|tsx|py|go)$/i, ".$2")
    .replace(/\.(ts|tsx|mts|cts|py|pyi|go)$/i, "");
  return {
    kind: "SURFACE",
    id: `tests:${normalized}`,
    label: `Tests for ${normalized}`,
    sourcePath: filePath,
  };
}

function isSupportedCodePath(filePath: string): boolean {
  return /\.(ts|tsx|mts|cts|py|pyi|go)$/i.test(filePath);
}

function isPrismaSchemaPath(filePath: string): boolean {
  return filePath.endsWith("/prisma/schema.prisma") || filePath.includes("/prisma/migrations/");
}

function isDeploymentPath(filePath: string): boolean {
  return (
    filePath.startsWith("deploy/") ||
    filePath.includes("/deploy/") ||
    filePath.endsWith("docker-compose.yml") ||
    filePath.endsWith("Dockerfile")
  );
}

function classifyCriticalSurfaces(filePath: string): CliCriticalSurface[] {
  return CRITICAL_SURFACES.filter((surface) =>
    surface.patterns.some((pattern) => pattern.test(filePath))
  );
}

function readLocalOverlaySymbols(
  rootDir: string,
  maxFiles: number
): Array<Pick<LocalCodeOverlaySymbol, "filePath" | "kind" | "line" | "endLine" | "name">> {
  try {
    const overlay: LocalCodeOverlayManifest = buildLocalCodeOverlay({
      cwd: rootDir,
      mode: "working_tree",
      maxFiles,
    });
    return overlay.symbols;
  } catch {
    return [];
  }
}

export function readRepositoryId(rootDir: string): string | undefined {
  const remote = readGitValue(rootDir, ["config", "--get", "remote.origin.url"]);
  if (!remote) {
    return undefined;
  }

  const githubMatch = remote.match(/github\.com[:/](.+?)(?:\.git)?$/);
  if (githubMatch) {
    return githubMatch[1].replace(/\.git$/, "");
  }
  return remote;
}

function readGitValue(rootDir: string, args: string[]): string | undefined {
  const output = readGitRawValue(rootDir, args);
  return output?.trim() || undefined;
}

function readGitRawValue(rootDir: string, args: string[], sibling = false): string | undefined {
  try {
    const env = hookGitEnvironment(rootDir);
    if (sibling) {
      for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"])
        delete env[key];
    }
    const execOptions: ExecFileSyncOptionsWithStringEncoding = {
      cwd: rootDir,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1000,
    };
    const output = execFileSync("git", args, execOptions);
    return output || undefined;
  } catch {
    return undefined;
  }
}

function collaborationHookBlockMarker(hookName: string, type: "start" | "end"): string {
  return `# ${HOOK_BLOCK_PREFIX} ${hookName}:${type}`;
}

const COMPANION_HOOK_FUNCTION_LINES = [
  "  snipara_companion_hook() {",
  '    if [ -f "packages/cli/src/index.ts" ] && command -v pnpm >/dev/null 2>&1; then',
  '      pnpm --filter snipara-companion exec tsx src/index.ts "$@"',
  "    elif command -v snipara-companion >/dev/null 2>&1; then",
  '      snipara-companion "$@"',
  "    else",
  '      echo "snipara-companion is required for the Snipara collaboration guard. Install it or set SNIPARA_COLLABORATION_GUARD=0 for an explicit emergency bypass." >&2',
  "      return 127",
  "    fi",
  "  }",
];

/** Releases the leases that `profile`'s claim took, by their claim reason. */
function collaborationHookReleaseCommand(profile: "pre-commit" | "pre-push"): string {
  return `snipara_companion_hook collaboration release --claimed-for "${profile} git write" --reason "${profile} finished" --json >/dev/null 2>&1 || true`;
}

function buildCollaborationGitHookBlock(hookName: "pre-commit" | "pre-push"): string {
  const profile = hookName === "pre-push" ? "pre-push" : "pre-commit";
  return [
    collaborationHookBlockMarker(hookName, "start"),
    profile === "pre-commit"
      ? "# Request a cooperative checkout lease before changing the index."
      : "# Atomically claim checkout git writes, then block unsafe parallel edits.",
    'if [ "${SNIPARA_COLLABORATION_GUARD:-1}" = "0" ]; then',
    '  echo "Snipara collaboration guard bypassed by SNIPARA_COLLABORATION_GUARD=0" >&2',
    "else",
    '  export SNIPARA_WORKSPACE_DIR="${SNIPARA_WORKSPACE_DIR:-$PWD}"',
    ...COMPANION_HOOK_FUNCTION_LINES,
    `  snipara_companion_hook collaboration claim --resource SURFACE:checkout-git-write --mode EXCLUSIVE --ttl-seconds 300 --reason "${profile} git write" --json >/dev/null || { snipara_claim_status=$?; echo "Snipara ${profile} failed: collaboration claim (exit $snipara_claim_status)." >&2; ${profile === "pre-commit" ? 'exit "$snipara_claim_status"' : "true"}; }`,
    profile === "pre-commit"
      ? "  # The post-commit hook releases the lease; a commit that fails releases it here, not at its expiry."
      : "  # Git sends the push once this hook exits: release the lease then.",
    profile === "pre-commit"
      ? `  trap 'snipara_hook_status=$?; [ "$snipara_hook_status" -eq 0 ] || ${collaborationHookReleaseCommand(profile)}; exit "$snipara_hook_status"' EXIT`
      : `  trap 'snipara_hook_status=$?; ${collaborationHookReleaseCommand(profile)}; exit "$snipara_hook_status"' EXIT`,
    "  snipara_companion_guard() {",
    `    snipara_companion_hook collaboration guard --profile ${profile} --action ${profile} --resource SURFACE:checkout-git-write --enforce "$@" --json >/dev/null`,
    "  }",
    '  if [ "${SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY:-0}" = "1" ]; then',
    "    snipara_companion_guard --ack-review-only",
    "    snipara_guard_status=$?",
    '    if [ "$snipara_guard_status" -eq 0 ]; then',
    "      snipara_companion_guard",
    "      snipara_guard_status=$?",
    "    fi",
    '    if [ "$snipara_guard_status" -ne 0 ]; then',
    '      echo "Snipara collaboration guard failed (exit $snipara_guard_status)." >&2',
    '      exit "$snipara_guard_status"',
    "    fi",
    "  else",
    `    snipara_companion_guard || { snipara_guard_status=$?; echo "Snipara ${profile} failed: collaboration guard (exit $snipara_guard_status)." >&2; exit "$snipara_guard_status"; }`,
    "  fi",
    profile === "pre-commit" ? "fi || exit $?" : "fi",
    collaborationHookBlockMarker(hookName, "end"),
  ].join("\n");
}

function buildCollaborationPostCommitHookBlock(): string {
  return [
    collaborationHookBlockMarker("post-commit", "start"),
    "# Release the checkout lease the pre-commit hook claimed, so other sessions do not wait for its expiry.",
    'if [ "${SNIPARA_COLLABORATION_GUARD:-1}" != "0" ]; then',
    '  export SNIPARA_WORKSPACE_DIR="${SNIPARA_WORKSPACE_DIR:-$PWD}"',
    ...COMPANION_HOOK_FUNCTION_LINES,
    `  ${collaborationHookReleaseCommand("pre-commit")}`,
    "fi",
    collaborationHookBlockMarker("post-commit", "end"),
  ].join("\n");
}

function mergeManagedCollaborationHookBlock(
  hookName: CollaborationGitHookName,
  currentContent: string | null,
  block: string
): string {
  const startMarker = collaborationHookBlockMarker(hookName, "start");
  const endMarker = collaborationHookBlockMarker(hookName, "end");
  const managedBlockPattern = new RegExp(
    `${escapeRegExp(startMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}\\n?`,
    "m"
  );
  const base = currentContent && currentContent.trim() ? currentContent : "#!/usr/bin/env sh\n";
  const withShebang = base.startsWith("#!") ? base : `#!/usr/bin/env sh\n${base}`;
  const nextBlock = `${block}\n`;

  if (hookName === "pre-commit") {
    const newline = withShebang.indexOf("\n");
    const shebang = newline < 0 ? withShebang : withShebang.slice(0, newline);
    const body = newline < 0 ? "" : withShebang.slice(newline + 1);
    return ensureTrailingNewline(
      `${shebang}\n${nextBlock}${body.replace(managedBlockPattern, "")}`
    );
  }

  if (managedBlockPattern.test(withShebang)) {
    return ensureTrailingNewline(withShebang.replace(managedBlockPattern, nextBlock));
  }
  return ensureTrailingNewline(`${withShebang.trimEnd()}\n\n${nextBlock}`);
}

function resolveGitHooksDir(repoRoot: string): string {
  const gitHooksPath = readGitValue(repoRoot, ["rev-parse", "--git-path", "hooks"]);
  const hooksDir = path.resolve(repoRoot, gitHooksPath ?? path.join(".git", "hooks"));
  const huskyUserHooksDir = path.dirname(hooksDir);
  if (
    path.basename(hooksDir) === "_" &&
    path.basename(huskyUserHooksDir) === ".husky" &&
    fs.existsSync(path.join(hooksDir, "h"))
  ) {
    return huskyUserHooksDir;
  }
  return hooksDir;
}

function installManagedCollaborationGitHook(
  repoRoot: string,
  hookName: CollaborationGitHookName,
  options: CollaborationHooksInstallOptions
): {
  hook: string;
  path: string;
  action: "created" | "updated" | "unchanged";
  content: string;
} {
  const hooksDir = resolveGitHooksDir(repoRoot);
  const hookPath = path.join(hooksDir, hookName);
  const currentContent = fs.existsSync(hookPath) ? fs.readFileSync(hookPath, "utf8") : null;
  const block =
    hookName === "post-commit"
      ? buildCollaborationPostCommitHookBlock()
      : buildCollaborationGitHookBlock(hookName);
  const nextContent = mergeManagedCollaborationHookBlock(hookName, currentContent, block);
  const action =
    currentContent === null ? "created" : currentContent === nextContent ? "unchanged" : "updated";

  if (!options.dryRun && action !== "unchanged") {
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.writeFileSync(hookPath, nextContent, "utf8");
    fs.chmodSync(hookPath, 0o755);
  } else if (!options.dryRun && fs.existsSync(hookPath)) {
    fs.chmodSync(hookPath, fs.statSync(hookPath).mode | 0o755);
  }

  return { hook: hookName, path: hookPath, action, content: nextContent };
}

function mergeLocalLeaseState(
  state: CollaborationLocalState,
  leases: CollaborationLeaseSummary[],
  resources: CollaborationResource[]
): void {
  const byId = new Map(state.leases.map((lease) => [lease.id, lease]));
  for (const lease of leases) {
    byId.set(lease.id, {
      id: lease.id,
      mode: lease.mode,
      status: lease.status,
      resources: resources.filter(
        (resource) => resource.kind === lease.resourceKind && resource.id === lease.resourceId
      ),
      reason: lease.reason ?? undefined,
      actorId: lease.claimedByActorId,
      claimedAt: lease.claimedAt,
      expiresAt: lease.expiresAt,
      workSessionId: lease.workSessionId ?? state.workSessionId,
    });
  }
  state.leases = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function mergeLocalFallbackLeaseState(
  state: CollaborationLocalState,
  input: {
    workSessionId: string;
    mode: CollaborationLeaseMode;
    reason?: string;
    resources: CollaborationResource[];
    ttlSeconds: number;
    now: string;
  }
): void {
  const expiresAt = new Date(new Date(input.now).getTime() + input.ttlSeconds * 1000).toISOString();
  const leases = input.resources.map<CollaborationLocalLeaseRecord>((resource) => ({
    id: `local:${input.workSessionId}:${localResourceKey(resource)}`,
    mode: input.mode,
    status: "ACTIVE",
    resources: [resource],
    reason: input.reason,
    claimedAt: input.now,
    expiresAt,
    workSessionId: input.workSessionId,
  }));
  const byId = new Map(state.leases.map((lease) => [lease.id, lease]));
  for (const lease of leases) {
    byId.set(lease.id, lease);
  }
  state.leases = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function expireLocalLeases(state: CollaborationLocalState, now = new Date()): void {
  let changed = false;
  for (const lease of state.leases) {
    if (lease.status !== "ACTIVE" || !lease.expiresAt) {
      continue;
    }
    const expiresAt = new Date(lease.expiresAt).getTime();
    if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) {
      lease.status = "EXPIRED";
      changed = true;
    }
  }
  if (changed) {
    state.updatedAt = now.toISOString();
  }
}

/** Every commit and push claims new leases: keep the active ones and only the newest released or expired. */
function pruneInactiveLocalLeases(state: CollaborationLocalState): void {
  const inactive = state.leases.filter((lease) => lease.status !== "ACTIVE");
  if (inactive.length <= MAX_LOCAL_INACTIVE_LEASES) {
    return;
  }
  const kept = new Set(
    inactive
      .sort((a, b) => (b.claimedAt ?? "").localeCompare(a.claimedAt ?? ""))
      .slice(0, MAX_LOCAL_INACTIVE_LEASES)
  );
  state.leases = state.leases.filter((lease) => lease.status === "ACTIVE" || kept.has(lease));
}

function workflowSessionKey(context: ResolvedCollaborationContext, workflowId: string): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        context.config.apiUrl,
        context.config.projectId,
        context.actor.actorType,
        context.actor.actorId,
        context.worktree,
        workflowId,
      ])
    )
    .digest("hex");
}

function workflowWorkSessionId(workflowId: string): string {
  return `workflow:${workflowId}`;
}

function localResourceKey(resource: CollaborationResource): string {
  return `${resource.kind}:${normalizeResourceId(resource.kind, resource.id)}`;
}

function resolveReleaseLeaseIds(
  state: CollaborationLocalState,
  options: CollaborationCommandOptions
): string[] {
  const explicit = normalizeOptionalString(options.leaseId);
  if (explicit) {
    return [explicit];
  }
  const claimedFor = normalizeOptionalString(options.claimedFor);
  if (claimedFor) {
    return state.leases
      .filter((lease) => lease.status === "ACTIVE" && lease.reason === claimedFor)
      .map((lease) => lease.id);
  }
  if (options.all) {
    return state.leases.filter((lease) => lease.status === "ACTIVE").map((lease) => lease.id);
  }
  const latestActive = [...state.leases].reverse().find((lease) => lease.status === "ACTIVE");
  if (latestActive) {
    return [latestActive.id];
  }
  throw new Error("No collaboration lease id provided and no active local lease was found");
}

function printCollaborationResult(
  payload: Record<string, unknown>,
  json?: boolean,
  verbose?: boolean
): void {
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const action = String(payload.action ?? "status");
  const state = payload.state as CollaborationLocalState;
  const hosted = payload.hosted as
    | HostedAttempt<
        | CollaborationSessionResponse
        | CollaborationLeaseResponse
        | CollaborationGuardResponse
        | CollaborationStateResponse
        | Array<{ lease: CollaborationLeaseSummary }>
      >
    | undefined;

  if (!verbose && action === "guard" && isQuietCollaborationGuardSuccess(payload, hosted)) {
    console.log("Collaboration guard: go");
    return;
  }

  console.log(getCollaborationHeading(action));
  if (payload.resourceBreakdown) {
    const counts = payload.resourceBreakdown as Record<string, number>;
    console.log(
      `Claim resources: ${counts.files} files, ${counts.symbols} symbols, ${counts.surfaces} surfaces`
    );
  }
  console.log(`State: ${payload.statePath}`);
  console.log(`Work session: ${state.workSessionId ?? "none"}`);
  console.log(`Actor: ${state.actorLabel ?? state.actorId ?? "unknown"}`);
  if (state.branch) {
    console.log(`Branch: ${state.branch}`);
  }
  if (state.files.length > 0) {
    console.log(`Files: ${formatList(state.files, 8)}`);
  }
  if (state.leases.length > 0) {
    console.log(
      `Local leases: ${state.leases.filter((lease) => lease.status === "ACTIVE").length} active`
    );
  }

  if (hosted?.status === "skipped") {
    console.log(
      hosted.reason === "read_only"
        ? "Hosted collaboration: skipped (this key can read the project but cannot write to it)"
        : "Hosted collaboration: skipped (no API key configured)"
    );
  } else if (hosted?.status === "error") {
    console.log(`Hosted collaboration unavailable: ${hosted.error}`);
  } else if (hosted?.status === "ok") {
    printHostedCollaboration(action, hosted.data);
  }
  if (action === "guard") {
    printGuardEnforcementSummary(payload);
    printGuardActionCards(payload.actionCards as CollaborationGuardActionCard[] | undefined);
  }
}

function isQuietCollaborationGuardSuccess(
  payload: Record<string, unknown>,
  hosted:
    | HostedAttempt<
        | CollaborationSessionResponse
        | CollaborationLeaseResponse
        | CollaborationGuardResponse
        | CollaborationStateResponse
        | Array<{ lease: CollaborationLeaseSummary }>
      >
    | undefined
): boolean {
  const guard = hosted?.status === "ok" ? (hosted.data as CollaborationGuardResponse) : undefined;
  if (!guard || guard.evaluation.decision !== "CLEAR") {
    return false;
  }
  if (guard.evaluation.conflicts.length > 0 || guard.evaluation.recommendedActions.length > 0) {
    return false;
  }
  const actionCards = payload.actionCards as CollaborationGuardActionCard[] | undefined;
  return !actionCards || actionCards.length === 0;
}

function printHostedCollaboration(
  action: string,
  data:
    | CollaborationSessionResponse
    | CollaborationLeaseResponse
    | CollaborationGuardResponse
    | CollaborationStateResponse
    | Array<{ lease: CollaborationLeaseSummary }>
    | undefined
): void {
  if (!data) {
    return;
  }

  if (action === "guard") {
    const result = data as CollaborationGuardResponse;
    console.log(`Guard: ${result.evaluation.decision} (${result.evaluation.severity})`);
    if (result.evaluation.conflicts.length > 0) {
      console.log(
        `Conflicts: ${formatList(
          result.evaluation.conflicts.map((conflict) => conflict.reason),
          4
        )}`
      );
    }
    if (result.evaluation.recommendedActions.length > 0) {
      console.log(`Recommended actions: ${formatList(result.evaluation.recommendedActions, 4)}`);
    }
    return;
  }

  if (action === "status") {
    const result = data as CollaborationStateResponse;
    console.log(`Hosted active sessions: ${result.sessions.length}`);
    console.log(`Hosted active leases: ${result.leases.length}`);
    return;
  }

  if (action === "claim") {
    const result = data as CollaborationLeaseResponse;
    console.log(`Hosted leases claimed: ${result.leases.length}`);
    console.log(`Resources: ${formatList(result.resources.map(formatResource), 8)}`);
    return;
  }

  if (action === "release" && Array.isArray(data)) {
    console.log(`Hosted leases released: ${data.length}`);
    return;
  }

  if (action === "start") {
    const result = data as CollaborationSessionResponse;
    console.log(`Hosted session: ${result.session.id}`);
    console.log(`Resources: ${formatList(result.resources.map(formatResource), 8)}`);
  }
}

function getCollaborationHeading(action: string): string {
  if (action === "guard") {
    return "Collaboration guard";
  }
  if (action === "status") {
    return "Collaboration status";
  }
  if (action === "watch") {
    return "Collaboration watch";
  }
  return `Collaboration ${action}`;
}

const GUARD_FAILURE_DETAIL_LIMIT = 5;

/** What a blocked hook must show: each finding, then how to acknowledge when it is review-only. */
export function formatGuardFailureDetails(
  evaluation: CollaborationGuardEvaluation | undefined,
  profile: string
): string[] {
  if (!evaluation) {
    return [];
  }
  const shown = evaluation.conflicts.slice(0, GUARD_FAILURE_DETAIL_LIMIT);
  const lines = shown.map((conflict) => {
    const reason = conflict.reason.replace(/[\s\p{Cc}]+/gu, " ").trim();
    return `- ${conflict.decision} ${conflict.code} on ${formatResource(conflict.resource)}: ${reason}`;
  });
  if (evaluation.conflicts.length > shown.length) {
    lines.push(`- ${evaluation.conflicts.length - shown.length} more finding(s)`);
  }
  if (lines.length > 0 && isReviewOnlyGuardEvaluation(evaluation)) {
    const gitCommand =
      profile === "pre-commit" ? "git commit" : profile === "pre-push" ? "git push" : undefined;
    lines.push(
      gitCommand
        ? `Review-only: after reading the above, rerun with SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY=1 ${gitCommand} ...`
        : `Review-only: after reading the above, rerun snipara-companion collaboration guard --profile ${profile} --enforce --ack-review-only`
    );
  }
  return lines;
}

export function buildCollaborationGuardActionCards(
  evaluation: CollaborationGuardEvaluation | undefined,
  context: {
    profile?: string;
    enforced?: boolean;
    ackReviewOnly?: boolean;
    reviewOnlyAcknowledged?: boolean;
  } = {}
): CollaborationGuardActionCard[] {
  if (!evaluation) {
    return [
      {
        kind: "guard_unavailable",
        title: "Re-run collaboration guard",
        reason: "No hosted collaboration guard evaluation was available.",
        severity: "warning",
        safeToAck: false,
        command: "snipara-companion collaboration guard --profile pre-deploy --enforce",
      },
    ];
  }

  const cards: CollaborationGuardActionCard[] = [];
  for (const conflict of evaluation.conflicts) {
    const resource = formatResource(conflict.resource);
    if (conflict.decision === "BLOCKED") {
      cards.push({
        kind: "blocking_conflict",
        title: "Resolve blocking collaboration conflict",
        reason: conflict.reason,
        severity: "critical",
        safeToAck: false,
        command: conflict.leaseId
          ? `snipara-companion collaboration release --lease-id ${conflict.leaseId} --reason '<resolution>'`
          : "snipara-companion collaboration status",
        conflictCode: conflict.code,
        resource,
      });
      continue;
    }

    if (conflict.code.includes("package") || resource.includes("PACKAGE:")) {
      cards.push({
        kind: "needs_package_review",
        title: "Review package release surface",
        reason: conflict.recommendedAction || conflict.reason,
        severity: normalizeActionSeverity(conflict.severity),
        safeToAck: false,
        command: "snipara-companion collaboration guard --profile release-package --enforce",
        conflictCode: conflict.code,
        resource,
      });
      continue;
    }

    if (conflict.code.includes("test") || conflict.code.includes("proof")) {
      cards.push({
        kind: "needs_test",
        title: "Run proof or test check",
        reason: conflict.recommendedAction || conflict.reason,
        severity: normalizeActionSeverity(conflict.severity),
        safeToAck: false,
        command: "snipara-companion verify --changed-files <files...>",
        conflictCode: conflict.code,
        resource,
      });
      continue;
    }

    if (conflict.code.includes("stale") || conflict.code.includes("overlap")) {
      cards.push({
        kind: "needs_handoff",
        title: "Refresh handoff or collaboration state",
        reason: conflict.recommendedAction || conflict.reason,
        severity: normalizeActionSeverity(conflict.severity),
        safeToAck: isReviewOnlyGuardEvaluation(evaluation),
        command: "snipara-companion team-sync what-changed",
        conflictCode: conflict.code,
        resource,
      });
      continue;
    }

    cards.push({
      kind: isReviewOnlyGuardEvaluation(evaluation) ? "safe_to_ack" : "needs_handoff",
      title: isReviewOnlyGuardEvaluation(evaluation)
        ? "Review-only guard finding can be acknowledged"
        : "Review guard finding",
      reason: conflict.recommendedAction || conflict.reason,
      severity: normalizeActionSeverity(conflict.severity),
      safeToAck: isReviewOnlyGuardEvaluation(evaluation),
      command: isReviewOnlyGuardEvaluation(evaluation)
        ? `snipara-companion collaboration guard --profile ${
            context.profile ?? "pre-deploy"
          } --enforce --ack-review-only`
        : "snipara-companion collaboration status",
      conflictCode: conflict.code,
      resource,
    });
  }

  if (cards.length === 0 && evaluation.decision === "WATCH") {
    cards.push({
      kind: "safe_to_ack",
      title: "Watch-only collaboration signal",
      reason: "No blocking or review-required conflicts were returned.",
      severity: "watch",
      safeToAck: true,
    });
  }

  if (isReviewOnlyGuardEvaluation(evaluation)) {
    cards.push({
      kind: "safe_to_ack",
      title: context.reviewOnlyAcknowledged
        ? "Review-only guard acknowledged"
        : "Acknowledge review-only guard findings",
      reason:
        "All guard conflicts are review-only decision/stale-state signals; acknowledge after inspection.",
      severity: "warning",
      safeToAck: true,
      command: `snipara-companion collaboration guard --profile ${
        context.profile ?? "pre-deploy"
      } --enforce --ack-review-only`,
    });
  }

  return dedupeGuardActionCards(cards);
}

function normalizeActionSeverity(
  severity: CollaborationConflictSeverity
): CollaborationGuardActionCard["severity"] {
  const severityMap: Record<
    CollaborationConflictSeverity,
    CollaborationGuardActionCard["severity"]
  > = {
    INFO: "info",
    WATCH: "watch",
    WARNING: "warning",
    CRITICAL: "critical",
  };
  return severityMap[severity];
}

function dedupeGuardActionCards(
  cards: CollaborationGuardActionCard[]
): CollaborationGuardActionCard[] {
  const seen = new Set<string>();
  return cards.filter((card) => {
    const key = `${card.kind}:${card.conflictCode ?? ""}:${card.command ?? card.title}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export interface HostedGuardPayload {
  files: string[];
  resources: CollaborationResource[];
  fileCount: number;
  resourceCount: number;
  filesTruncated: boolean;
  resourcesTruncated: boolean;
}

export function buildHostedGuardPayload(
  files: string[],
  resources: CollaborationResource[]
): HostedGuardPayload {
  const hostedFiles = files.slice(0, HOSTED_GUARD_MAX_FILES);
  const hostedResources = compactHostedGuardResources(resources);
  return {
    files: hostedFiles,
    resources: hostedResources,
    fileCount: files.length,
    resourceCount: resources.length,
    filesTruncated: hostedFiles.length < files.length,
    resourcesTruncated: hostedResources.length < normalizeResources(resources).length,
  };
}

export function compactHostedGuardResources(
  resources: CollaborationResource[]
): CollaborationResource[] {
  const normalized = normalizeResources(resources);
  if (normalized.length <= HOSTED_GUARD_MAX_RESOURCES) {
    return normalized;
  }

  const reservedSlots = HOSTED_GUARD_MAX_RESOURCES - 1;
  const nonSymbolResources = normalized.filter((resource) => resource.kind !== "SYMBOL");
  const symbolResources = normalized.filter((resource) => resource.kind === "SYMBOL");
  const selected = nonSymbolResources.slice(0, reservedSlots);
  const symbolSlots = Math.min(
    HOSTED_GUARD_MAX_SYMBOL_RESOURCES,
    Math.max(0, reservedSlots - selected.length)
  );
  selected.push(...symbolResources.slice(0, symbolSlots));

  const omittedCount = normalized.length - selected.length;
  selected.push({
    kind: "CUSTOM",
    id: "hosted-guard-resource-summary",
    label: `${omittedCount} guard resources omitted from hosted request`,
  });
  return normalizeResources(selected);
}

function ensureFilesOrResources(
  files: string[],
  resources: CollaborationResource[],
  command: string
): void {
  if (files.length === 0 && resources.length === 0) {
    throw new Error(`collaboration ${command} requires --files, --resource, or dirty git files`);
  }
}

export function shouldFailCollaborationGuard(input: {
  hostedStatus: HostedAttempt<unknown>["status"];
  evaluation: CollaborationGuardEvaluation | undefined;
  enforce: boolean;
  ackReviewOnly: boolean;
}): boolean {
  if (input.hostedStatus !== "ok") {
    return false;
  }

  return shouldFailGuard(input.evaluation, input.enforce, input.ackReviewOnly);
}

function shouldFailGuard(
  evaluation: CollaborationGuardEvaluation | undefined,
  enforce: boolean,
  ackReviewOnly: boolean
): boolean {
  if (!evaluation) {
    return true;
  }
  const decision = evaluation.decision;
  if (decision === "BLOCKED") {
    return true;
  }
  if (decision === "REQUIRES_ACK") {
    return enforce;
  }
  if (decision === "REVIEW_REQUIRED" && enforce) {
    return !(ackReviewOnly && isReviewOnlyGuardEvaluation(evaluation));
  }
  return false;
}

const REVIEW_ONLY_ACK_CONFLICT_CODES = new Set([
  "sibling_worktree_overlap",
  "decision_consistency_review",
  "stale_session_overlap",
  "stale_lease_overlap",
]);

function isReviewOnlyGuardEvaluation(
  evaluation: CollaborationGuardEvaluation | undefined
): boolean {
  if (!evaluation || evaluation.decision !== "REVIEW_REQUIRED") {
    return false;
  }
  if (evaluation.conflicts.length === 0) {
    return false;
  }
  // A WATCH (or CLEAR) conflict asks for nothing, whatever its code: it cannot make the evaluation
  // non-acknowledgeable. Every conflict that asks for a review must be a review-only code, and
  // there must be one, so that a lease someone else holds still needs a handoff.
  const needingReview = evaluation.conflicts.filter(
    (conflict) => conflict.decision !== "WATCH" && conflict.decision !== "CLEAR"
  );
  return (
    needingReview.length > 0 &&
    needingReview.every(
      (conflict) =>
        conflict.decision === "REVIEW_REQUIRED" && REVIEW_ONLY_ACK_CONFLICT_CODES.has(conflict.code)
    )
  );
}

interface CollaborationGuardEnforcementSummary {
  enforced?: boolean;
  ackReviewOnly?: boolean;
  reviewOnlyAcknowledged?: boolean;
  failed?: boolean;
}

function formatReviewOnlyAckMessage(): string {
  return [
    "Review-only guard acknowledged:",
    "stale collaboration state and approved-decision review warnings remain visible;",
    "blocking leases, active-session conflicts, required acknowledgements and hard blocks still fail.",
  ].join(" ");
}

function isGuardEnforcementSummary(value: unknown): value is CollaborationGuardEnforcementSummary {
  if (!value || typeof value !== "object") {
    return false;
  }
  return true;
}

function printGuardEnforcementSummary(payload: Record<string, unknown>): void {
  const enforcement = payload.enforcement;
  if (!isGuardEnforcementSummary(enforcement) || !enforcement.reviewOnlyAcknowledged) {
    return;
  }
  console.log(formatReviewOnlyAckMessage());
}

function printGuardActionCards(cards: CollaborationGuardActionCard[] | undefined): void {
  if (!cards || cards.length === 0) {
    return;
  }
  console.log("Guard action cards:");
  for (const card of cards.slice(0, 6)) {
    const ack = card.safeToAck ? " safe-to-ack" : "";
    const command = card.command ? ` -> ${card.command}` : "";
    console.log(`- [${card.severity}] ${card.kind}${ack}: ${card.title}${command}`);
  }
}

function buildLocalSessionId(
  context: ResolvedCollaborationContext,
  task: string | undefined,
  files: string[]
): string {
  const hash = createHash("sha1")
    .update([context.actor.actorId, context.branch ?? "", task ?? "", files.join(",")].join("\n"))
    .digest("hex")
    .slice(0, 12);
  return `local_${hash}`;
}

function normalizeFiles(files: string[] | undefined): string[] {
  return Array.from(
    new Set(
      (files ?? [])
        .map((file) => file.trim())
        .filter(Boolean)
        .map(normalizeRepoPath)
    )
  ).sort();
}

function normalizeResources(resources: unknown): CollaborationResource[] {
  if (!Array.isArray(resources)) {
    return [];
  }

  const byKey = new Map<string, CollaborationResource>();
  for (const item of resources) {
    const record = item as Partial<CollaborationResource>;
    const kind = normalizeResourceKind(record.kind);
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!kind || !id) {
      continue;
    }
    const resource: CollaborationResource = {
      kind,
      id: normalizeResourceId(kind, id),
      ...(typeof record.label === "string" && record.label.trim()
        ? { label: record.label.trim() }
        : {}),
      ...(typeof record.sourcePath === "string" && record.sourcePath.trim()
        ? { sourcePath: normalizeRepoPath(record.sourcePath) }
        : {}),
    };
    byKey.set(`${resource.kind}:${resource.id}`, resource);
  }

  return Array.from(byKey.values()).sort((a, b) =>
    `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`)
  );
}

function mergeResources(
  current: CollaborationResource[],
  next: CollaborationResource[]
): CollaborationResource[] {
  return normalizeResources([...current, ...next]);
}

function normalizeLocalLeases(value: unknown): CollaborationLocalLeaseRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map<CollaborationLocalLeaseRecord | null>((item) => {
      const parsed = item as Partial<CollaborationLocalLeaseRecord>;
      const id = normalizeOptionalString(parsed.id);
      const mode = normalizeLeaseMode(parsed.mode);
      const status = normalizeLeaseStatus(parsed.status);
      if (!id || !mode || !status) {
        return null;
      }
      const lease: CollaborationLocalLeaseRecord = {
        id,
        mode,
        status,
        resources: normalizeResources(parsed.resources),
        expiresAt: parsed.expiresAt ?? null,
        actorId: normalizeOptionalString(parsed.actorId),
      };
      const reason = normalizeOptionalString(parsed.reason);
      const claimedAt = normalizeOptionalString(parsed.claimedAt);
      const workSessionId = normalizeOptionalString(parsed.workSessionId);
      if (reason) {
        lease.reason = reason;
      }
      if (claimedAt) {
        lease.claimedAt = claimedAt;
      }
      if (workSessionId) {
        lease.workSessionId = workSessionId;
      }
      return lease;
    })
    .filter((item): item is CollaborationLocalLeaseRecord => Boolean(item));
}

function normalizeReviewOnlyAcknowledgements(
  value: unknown,
  now = new Date()
): CollaborationReviewOnlyAcknowledgement[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const nowMs = now.getTime();
  return value
    .map<CollaborationReviewOnlyAcknowledgement | null>((item) => {
      const parsed = item as Partial<CollaborationReviewOnlyAcknowledgement>;
      const profile = normalizeGuardProfile(parsed.profile);
      const action = normalizeOptionalString(parsed.action);
      const findingFingerprint = normalizeOptionalString(parsed.findingFingerprint);
      const acknowledgedAt = normalizeOptionalString(parsed.acknowledgedAt);
      const expiresAt = normalizeOptionalString(parsed.expiresAt);
      if (
        !profile ||
        !action ||
        !findingFingerprint ||
        !acknowledgedAt ||
        !expiresAt ||
        !Number.isFinite(Date.parse(expiresAt)) ||
        Date.parse(expiresAt) <= nowMs
      ) {
        return null;
      }
      return { profile, action, findingFingerprint, acknowledgedAt, expiresAt };
    })
    .filter((item): item is CollaborationReviewOnlyAcknowledgement => Boolean(item));
}

function expireReviewOnlyAcknowledgements(state: CollaborationLocalState, now = new Date()): void {
  state.reviewOnlyAcknowledgements = normalizeReviewOnlyAcknowledgements(
    state.reviewOnlyAcknowledgements,
    now
  );
}

function fingerprintReviewOnlyGuardEvaluation(evaluation: CollaborationGuardEvaluation): string {
  const findings = evaluation.conflicts
    .map((conflict) => ({
      code: conflict.code,
      decision: conflict.decision,
      severity: conflict.severity,
      resource: `${conflict.resource.kind}:${conflict.resource.id}`,
      actor: conflict.conflictingActor
        ? `${conflict.conflictingActor.actorType}:${conflict.conflictingActor.actorId}`
        : null,
      workSessionId: conflict.workSessionId ?? null,
      reason: conflict.reason,
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash("sha256").update(JSON.stringify(findings)).digest("hex");
}

function persistReviewOnlyAcknowledgement(
  state: CollaborationLocalState,
  profile: CollaborationGuardProfile,
  action: string,
  findingFingerprint: string,
  now = new Date()
): void {
  invalidateReviewOnlyAcknowledgements(state, profile, action);
  state.reviewOnlyAcknowledgements.push({
    profile,
    action,
    findingFingerprint,
    acknowledgedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + REVIEW_ONLY_ACK_TTL_MS).toISOString(),
  });
}

function consumeReviewOnlyAcknowledgement(
  state: CollaborationLocalState,
  profile: CollaborationGuardProfile,
  action: string,
  findingFingerprint: string
): boolean {
  expireReviewOnlyAcknowledgements(state);
  const index = state.reviewOnlyAcknowledgements.findIndex(
    (ack) =>
      ack.profile === profile &&
      ack.action === action &&
      ack.findingFingerprint === findingFingerprint
  );
  if (index < 0) {
    return false;
  }
  state.reviewOnlyAcknowledgements.splice(index, 1);
  return true;
}

function invalidateReviewOnlyAcknowledgements(
  state: CollaborationLocalState,
  profile: CollaborationGuardProfile,
  action: string
): void {
  state.reviewOnlyAcknowledgements = state.reviewOnlyAcknowledgements.filter(
    (ack) => ack.profile !== profile || ack.action !== action
  );
}

/** A state file is read on every hook: keep the stored findings bounded, `conflictCount` has the total. */
const LAST_GUARD_CONFLICT_LIMIT = 20;

function normalizeLastGuard(value: unknown): CollaborationLocalState["lastGuard"] | undefined {
  const parsed = value as CollaborationLocalState["lastGuard"] | undefined;
  if (!parsed || !parsed.decision || !parsed.checkedAt) {
    return undefined;
  }
  return {
    decision: parsed.decision,
    severity: parsed.severity,
    checkedAt: parsed.checkedAt,
    action: parsed.action,
    resources: normalizeResources(parsed.resources),
    conflictCount: Number.isFinite(parsed.conflictCount) ? parsed.conflictCount : 0,
    conflicts: (Array.isArray(parsed.conflicts) ? parsed.conflicts : [])
      .filter((conflict) => conflict && typeof conflict.reason === "string" && conflict.resource)
      .slice(0, LAST_GUARD_CONFLICT_LIMIT),
  };
}

function normalizeResourceKind(value: unknown): CollaborationResourceKind | undefined {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/-/g, "_");
  return RESOURCE_KINDS.has(normalized as CollaborationResourceKind)
    ? (normalized as CollaborationResourceKind)
    : undefined;
}

function normalizeLeaseMode(value: unknown): CollaborationLeaseMode | undefined {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/-/g, "_");
  return LEASE_MODES.has(normalized as CollaborationLeaseMode)
    ? (normalized as CollaborationLeaseMode)
    : undefined;
}

function normalizeGuardProfile(value: unknown): CollaborationGuardProfile | undefined {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (
    normalized === "edit" ||
    normalized === "pre-commit" ||
    normalized === "pre-push" ||
    normalized === "pre-deploy" ||
    normalized === "migration" ||
    normalized === "schema" ||
    normalized === "release-package"
  ) {
    return normalized;
  }
  return undefined;
}

function normalizeLeaseStatus(value: unknown): CollaborationLeaseStatus | undefined {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/-/g, "_");
  if (
    normalized === "ACTIVE" ||
    normalized === "RELEASED" ||
    normalized === "EXPIRED" ||
    normalized === "OVERRIDDEN"
  ) {
    return normalized;
  }
  return undefined;
}

function normalizeActorType(value: unknown): CollaborationActorType | undefined {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase();
  if (normalized === "HUMAN" || normalized === "AGENT" || normalized === "SYSTEM") {
    return normalized;
  }
  return undefined;
}

function normalizeResourceId(kind: CollaborationResourceKind, id: string): string {
  const normalized = id.trim();
  if (kind === "FILE") {
    return normalizeRepoPath(normalized);
  }
  return normalized;
}

function normalizeRepoPath(value: string): string {
  return value
    .trim()
    .split(path.sep)
    .join("/")
    .replace(/^\.?\//, "");
}

function normalizeOptionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

function parsePositiveInteger(value: string | undefined, label: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--${label.replace(/\s+/g, "-")} must be a positive integer`);
  }
  return parsed;
}

function mergeStrings(current: string[], next: string[]): string[] {
  return Array.from(new Set([...current, ...next])).sort();
}

function formatList(values: string[], limit: number): string {
  const items = values.filter(Boolean);
  if (items.length <= limit) {
    return items.join(", ");
  }
  return `${items.slice(0, limit).join(", ")}, +${items.length - limit} more`;
}

function formatResource(resource: CollaborationResource): string {
  return `${resource.kind}:${resource.id}`;
}

function safeUsername(): string {
  try {
    return os.userInfo().username || "user";
  } catch {
    return "user";
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith("\n") ? value : `${value}\n`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
