/** Public Sandbox CLI adapter. No account, provider credentials or local fallback. */
import { execFileSync, spawn } from "node:child_process";
import { gitState, CHECK_RECEIPT_SCHEMA } from "../commands/review";
import { expectedSandboxScope, sandboxPath, sandboxScopeIdentity } from "./sandbox-identity";
import { managedValidationScope } from "../contracts/project-intelligence";
import {
  resolveManagedToolchain,
  managedToolchainEnvironment,
  checkCoordinationDirectory,
  managedCoordinationRoot,
  assertManagedToolchainCompatibility,
  ManagedToolchainError,
  type ResolvedManagedToolchain,
} from "./managed-toolchain";
import * as fs from "node:fs";
import * as path from "node:path";

const DEFAULT_PROBE_TIMEOUT_SECONDS = 30;
const MAX_PROBE_TIMEOUT_SECONDS = 60;
const DIAGNOSTIC_CONTROL_GRACE_SECONDS = 30;
const ADAPTER_STARTUP_ALLOWANCE_SECONDS = 10;

function redactDiagnostic(value: string): string {
  return value
    .replace(/(authorization\s*:\s*bearer\s+)[^\s]+/gi, "$1[REDACTED]")
    .replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]")
    .replace(/\b(?:sk|rk|snipara)[-_][A-Za-z0-9_-]{16,}\b/g, "[REDACTED]")
    .replaceAll("\0", "")
    .slice(0, 2000);
}

function sanitizeDiagnostics(value: Record<string, unknown>): Record<string, unknown> {
  const result = { ...value };
  for (const key of ["reason", "error", "stderr"]) {
    if (typeof result[key] === "string") result[key] = redactDiagnostic(result[key]);
  }
  if (
    result.readiness &&
    typeof result.readiness === "object" &&
    !Array.isArray(result.readiness)
  ) {
    const readiness = { ...(result.readiness as Record<string, unknown>) };
    for (const key of ["reason", "error", "stderr"]) {
      if (typeof readiness[key] === "string")
        readiness[key] = redactDiagnostic(readiness[key] as string);
    }
    result.readiness = readiness;
  }
  return result;
}

export const sandboxUnavailable = {
  status: "needs_user_choice",
  prompt:
    "Snipara Sandbox n'est pas disponible pour ces tests. Souhaitez-vous utiliser un autre environnement, installer/configurer Sandbox, ou continuer sans Sandbox ?",
  choices: ["alternative", "install", "continue_without_sandbox"],
  execution_authorized_by_gate: false,
};

function validChoice(value: unknown, scope: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.schema_version === "snipara.validation.choice.v1" &&
    typeof v.scope_sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(v.scope_sha256) &&
    v.scope_sha256 === scope &&
    v.authority === "operator_asserted" &&
    typeof v.choice === "string" &&
    ["alternative", "install", "local", "skip"].includes(v.choice) &&
    typeof v.environment === "string" &&
    v.environment.length <= 256 &&
    (v.choice !== "alternative" || v.environment.trim().length > 0) &&
    typeof v.created_at === "number" &&
    Number.isFinite(v.created_at) &&
    typeof v.expires_at === "number" &&
    Number.isFinite(v.expires_at) &&
    v.expires_at > Date.now() / 1000 &&
    v.created_at <= Date.now() / 1000 + 60 &&
    v.created_at < v.expires_at &&
    v.expires_at - v.created_at <= 86401
  );
}

export async function invokeSandboxValidation(
  action: string,
  options: {
    request?: string;
    scope?: string;
    runId?: string;
    store?: string;
    choice?: string;
    environment?: string;
    acknowledgeUserChoice?: boolean;
    sandboxCommand?: string;
    probeTimeoutSeconds?: number;
    noReuse?: boolean;
    coordinationRoot?: string;
    toolchainManifest?: string;
  }
): Promise<{ exitCode: number; result: Record<string, unknown> }> {
  if (!["gate", "choose", "diagnose", "run", "verify", "status", "cancel"].includes(action)) {
    throw new Error("Unsupported Sandbox validation action");
  }
  let managed: ResolvedManagedToolchain | null;
  try {
    managed = resolveManagedToolchain({ manifestPath: options.toolchainManifest });
    if (managed) {
      assertManagedToolchainCompatibility(managed);
      if (
        options.sandboxCommand !== undefined &&
        fs.realpathSync(options.sandboxCommand) !== managed.components.sandbox.command
      ) {
        throw new ManagedToolchainError(
          "toolchain_override_conflict",
          "Explicit commands conflict with the selected managed toolchain"
        );
      }
      options = { ...options, sandboxCommand: managed.components.sandbox.command };
      if (options.request) {
        const inspected = await executeBounded(
          managed.components.sandbox.command,
          ["validation", "inspect", "--request", options.request],
          managedToolchainEnvironment(managed),
          15_000
        );
        const value: unknown = JSON.parse(inspected.stdout);
        if (inspected.status !== 0 || !value || typeof value !== "object" || Array.isArray(value))
          throw new Error("Invalid canonical inspection");
        const inspection = value as Record<string, unknown>;
        const canonical = inspection.canonical_request;
        if (
          inspection.schema_version !== "snipara.validation.inspection.v1" ||
          inspection.execution_authorized !== false ||
          inspection.requirements_qualified !== false ||
          typeof inspection.request_sha256 !== "string" ||
          !canonical ||
          typeof canonical !== "object" ||
          Array.isArray(canonical) ||
          typeof (canonical as Record<string, unknown>).workspace !== "string"
        )
          throw new Error("Unsupported canonical inspection");
        const root = managedCoordinationRoot(
          (canonical as Record<string, string>).workspace,
          options.coordinationRoot
        );
        options = {
          ...options,
          scope: options.scope ?? managedValidationScope(inspection.request_sha256),
          store: options.store ?? path.join(root, ".snipara", "validation"),
          coordinationRoot: ["run", "gate"].includes(action) ? root : undefined,
        };
      } else if (["status", "cancel"].includes(action)) {
        const root = managedCoordinationRoot(
          fs.realpathSync(process.cwd()),
          options.coordinationRoot
        );
        options = { ...options, store: options.store ?? path.join(root, ".snipara", "validation") };
      }
    }
  } catch (error) {
    return {
      exitCode: 2,
      result: {
        status: "managed_toolchain_needs_attention",
        stage: "managed_resolution",
        reason_code:
          error instanceof ManagedToolchainError ? error.code : "managed_request_invalid",
        reason: redactDiagnostic((error as Error).message),
        execution_authorized_by_gate: false,
        next_action: "create-snipara repair --profile local-work",
      },
    };
  }
  const diagnostic = ["gate", "diagnose"].includes(action);
  if (
    options.probeTimeoutSeconds !== undefined &&
    (!diagnostic ||
      !Number.isInteger(options.probeTimeoutSeconds) ||
      options.probeTimeoutSeconds < 1 ||
      options.probeTimeoutSeconds > MAX_PROBE_TIMEOUT_SECONDS)
  ) {
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        stage: "adapter_input",
        reason_code: "invalid_probe_timeout",
        reason:
          "probeTimeoutSeconds is an integer from 1 to 60, supported only for diagnose and gate.",
      },
    };
  }
  if (
    (options.noReuse && (action !== "run" || !options.scope?.trim())) ||
    (options.coordinationRoot !== undefined &&
      (!["run", "gate"].includes(action) || !options.scope?.trim())) ||
    (action === "run" && options.scope !== undefined && !options.scope.trim())
  ) {
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        stage: "adapter_input",
        reason_code: "explicit_scope_required",
        reason:
          "Use --coordination-root on gate or run and --no-reuse only on run with an explicit scope.",
      },
    };
  }
  if (process.platform === "win32")
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        reason: "Repository validation currently qualifies macOS/Linux Docker only.",
      },
    };
  const requiresRequest = ["gate", "choose", "diagnose", "run", "verify"].includes(action);
  const requiresRun = ["verify", "status", "cancel"].includes(action);
  // Sandbox accepts a run identity only on these actions; forwarding it elsewhere is a usage error.
  if (options.runId !== undefined && !requiresRun)
    return {
      exitCode: 2,
      result: {
        status: "invalid_request",
        stage: "adapter_input",
        reason_code: "run_id_not_supported",
        reason: `--run-id applies only to validation verify, status and cancel; remove it from validation ${action}.`,
        execution_authorized_by_gate: false,
      },
    };
  if (
    (requiresRequest && (!options.request || options.request.includes("\0"))) ||
    (requiresRun && !/^[a-f0-9]{32}$/.test(options.runId || "")) ||
    (["gate", "choose"].includes(action) && !options.scope)
  ) {
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        reason:
          "Explicit request, workflow scope and valid run identity are required for the selected action.",
      },
    };
  }
  if (
    action === "choose" &&
    (!options.acknowledgeUserChoice ||
      !["alternative", "install", "local", "skip"].includes(options.choice || "") ||
      (options.choice === "alternative" && !options.environment))
  )
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        reason: "An explicit acknowledged user choice is required.",
      },
    };
  // A scoped run is coordinated by Sandbox itself (3.2 or newer): lock, reuse index and receipt.
  const scoped = action === "run" && !!options.scope;
  const args = ["validation", action];
  const parameters = scoped
    ? {
        request: options.request,
        scope: options.scope,
        store: options.store,
        "coordination-root": options.coordinationRoot,
      }
    : {
        request: options.request,
        scope: ["gate", "choose"].includes(action) ? options.scope : undefined,
        "run-id": options.runId,
        store: ["run", "verify", "status", "cancel"].includes(action) ? options.store : undefined,
        choice: options.choice,
        environment: options.environment,
      };
  for (const [flag, value] of Object.entries(parameters)) {
    if (value !== undefined) args.push(`--${flag}`, value);
  }
  if (scoped && options.noReuse) args.push("--no-reuse");
  if (!scoped && options.acknowledgeUserChoice) args.push("--acknowledge-user-choice");
  // Omit the new option by default so older published Sandbox CLIs remain compatible.
  if (options.probeTimeoutSeconds !== undefined)
    args.push("--probe-timeout-seconds", String(options.probeTimeoutSeconds));
  const env: Record<string, string | undefined> = managed
    ? managedToolchainEnvironment(managed)
    : {};
  for (const name of [
    "PATH",
    "HOME",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const command = options.sandboxCommand || "snipara-sandbox";
  if (scoped) {
    try {
      const capability = await executeBounded(
        command,
        ["validation", "run", "--help"],
        env,
        10_000
      );
      if (
        capability.status !== 0 ||
        !["--scope", "--no-reuse"].every((flag) =>
          new RegExp(`(?:^|\\s)${flag}(?:\\s|,|$)`, "m").test(capability.stdout)
        )
      )
        throw new Error(
          "The Sandbox validation run command does not expose --scope and --no-reuse."
        );
    } catch (error) {
      return {
        exitCode: 2,
        result: {
          status: "sandbox_update_required",
          stage: "adapter_capability",
          reason_code: "sandbox_update_required",
          reason: `Scoped validation requires Snipara Sandbox 3.2 or newer. ${redactDiagnostic((error as Error).message)}`,
          execution_authorized_by_gate: false,
        },
      };
    }
  }
  // Capture before launch, never bind historical/reused unbound output to today's HEAD.
  let candidate: ReturnType<typeof gitState> | undefined;
  let workspace: string | undefined;
  let profile: string | undefined;
  let requestText: string | undefined;
  if (action === "run" && options.request) {
    try {
      requestText = fs.readFileSync(options.request, "utf8");
      const request = JSON.parse(requestText);
      workspace = fs.realpathSync(request.workspace);
      profile = typeof request.profile === "string" ? request.profile : "python";
      candidate = gitState(workspace, { untracked: true });
    } catch {
      /* A non-Git workspace cannot supply a commit check. */
    }
  }
  let child: { stdout: string; stderr: string; status: number | null };
  const timeoutMs = diagnostic
    ? ((options.probeTimeoutSeconds ?? DEFAULT_PROBE_TIMEOUT_SECONDS) +
        DIAGNOSTIC_CONTROL_GRACE_SECONDS +
        ADAPTER_STARTUP_ALLOWANCE_SECONDS) *
      1000
    : action === "run"
      ? 960_000
      : 30_000;
  try {
    child = await executeBounded(command, args, env, timeoutMs);
  } catch (error) {
    const failure = error as Error & { code?: string };
    if (scoped)
      return {
        exitCode: 2,
        result: {
          status: "validation_reuse_needs_review",
          work_reuse: { state: "needs_review" },
          stage: "adapter_process",
          reason_code:
            failure.code === "ETIMEDOUT"
              ? "sandbox_process_timeout"
              : failure.code === "EOUTPUT"
                ? "sandbox_output_limit"
                : "sandbox_process_failed",
          reason: redactDiagnostic(failure.message || "Sandbox process failed."),
          adapter_timeout_seconds: timeoutMs / 1000,
          execution_authorized_by_gate: false,
        },
      };
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        stage: "adapter_process",
        reason_code:
          failure.code === "ETIMEDOUT"
            ? "sandbox_process_timeout"
            : failure.code === "EOUTPUT"
              ? "sandbox_output_limit"
              : "sandbox_process_failed",
        reason: redactDiagnostic(failure.message || "Sandbox process failed to start."),
        adapter_timeout_seconds: timeoutMs / 1000,
      },
    };
  }
  try {
    const value: unknown = JSON.parse(child.stdout);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid Sandbox response");
    const result = value as Record<string, unknown>;
    const workReuse =
      result.work_reuse &&
      typeof result.work_reuse === "object" &&
      !Array.isArray(result.work_reuse)
        ? (result.work_reuse as Record<string, unknown>)
        : undefined;
    if (
      scoped &&
      workReuse?.state === "needs_review" &&
      (result.status === "needs_user_choice" || result.status === "user_choice_recorded")
    ) {
      if (
        result.run_id !== undefined ||
        result.execution_authorized_by_gate !== false ||
        (result.sandbox_used !== undefined && result.sandbox_used !== false) ||
        Array.from(options.scope!).length > 256
      )
        throw new Error("Invalid nonexecution gate response");
      const scope =
        result.scope_sha256 === undefined
          ? undefined
          : expectedSandboxScope(options.request!, options.scope!);
      if (result.scope_sha256 !== scope) throw new Error("Invalid gate scope binding");
      if (result.status === "needs_user_choice") {
        const allowed = ["alternative", "install", "continue_without_sandbox", "local", "skip"];
        const choices = Array.isArray(result.choices)
          ? result.choices.map((value) =>
              typeof value === "string"
                ? value
                : value &&
                    typeof value === "object" &&
                    !Array.isArray(value) &&
                    typeof value.label === "string" &&
                    value.label.length <= 256
                  ? value.id
                  : undefined
            )
          : [];
        if (
          typeof result.prompt !== "string" ||
          !result.prompt.trim() ||
          result.prompt.length > 2000 ||
          choices.length < 1 ||
          choices.length > allowed.length ||
          new Set(choices).size !== choices.length ||
          !choices.every((value) => typeof value === "string" && allowed.includes(value))
        )
          throw new Error("Invalid unavailable gate choices");
        return {
          exitCode: 2,
          result: sanitizeDiagnostics({ ...result, prompt: redactDiagnostic(result.prompt) }),
        };
      }
      const choice = result.choice as Record<string, unknown> | undefined;
      if (
        !scope ||
        result.sandbox_used !== false ||
        result.proof_requirement_waived !== false ||
        !validChoice(choice, scope) ||
        choice?.choice === "install"
      )
        throw new Error("Invalid recorded gate choice");
      return { exitCode: 2, result: sanitizeDiagnostics(result) };
    }
    if (
      scoped &&
      result.run_id === undefined &&
      ((result.status === "validation_in_progress" && workReuse?.state === "in_progress") ||
        (result.status === "validation_reuse_needs_review" && workReuse?.state === "needs_review"))
    ) {
      return { exitCode: 2, result: sanitizeDiagnostics(result) };
    }
    if (
      scoped &&
      (!workReuse ||
        typeof workReuse.state !== "string" ||
        !["executed", "reused", "needs_review"].includes(workReuse.state))
    )
      throw new Error("Invalid validation reuse metadata");
    const schema = result.schema_version === "snipara.sandbox.validation.v1";
    const binding = ["gate", "choose"].includes(action)
      ? sandboxScopeIdentity(options.request!, options.scope!)
      : undefined;
    const identity = binding && result.scope_sha256 === binding.sha256;
    const ready = result.readiness as Record<string, unknown> | undefined;
    const choice = result.choice as Record<string, unknown> | undefined;
    const valid =
      action === "gate"
        ? identity &&
          result.sandbox_used === false &&
          result.execution_authorized_by_gate === false &&
          ((result.status === "sandbox_ready" &&
            ready?.schema_version === "snipara.sandbox.validation.v1" &&
            ready.ready === true &&
            ready.backend === "docker" &&
            typeof ready.image_id === "string" &&
            !!ready.image_id) ||
            (result.status === "needs_user_choice" &&
              result.execution_authorized_by_gate === false &&
              Array.isArray(result.choices) &&
              result.choices.length > 0) ||
            (result.status === "user_choice_recorded" &&
              result.proof_requirement_waived === false &&
              validChoice(choice, result.scope_sha256) &&
              choice?.choice !== "install"))
        : action === "choose"
          ? identity &&
            validChoice(result, result.scope_sha256) &&
            result.choice === options.choice &&
            result.environment === (options.environment || "")
          : action === "diagnose"
            ? typeof result.ready === "boolean" && schema && result.backend === "docker"
            : action === "cancel"
              ? result.cancel_requested === true && result.run_id === options.runId
              : action === "verify"
                ? schema &&
                  typeof result.valid === "boolean" &&
                  result.run_id === options.runId &&
                  Array.isArray(result.reasons) &&
                  (result.valid === false ||
                    (result.reasons.length === 0 &&
                      validVerifiedReceipt(result.receipt, options.runId!)))
                : schema &&
                  typeof result.run_id === "string" &&
                  /^[a-f0-9]{32}$/.test(result.run_id) &&
                  (!options.runId || result.run_id === options.runId) &&
                  typeof result.status === "string" &&
                  [
                    "preparing",
                    "running",
                    "passed",
                    "failed",
                    "timeout",
                    "cancelled",
                    "environment_incompatible",
                    "artifact_error",
                    "collection_error",
                    "cleanup_failed",
                    "error",
                    "interrupted",
                  ].includes(String(result.status)) &&
                  typeof result.cleanup_complete === "boolean";
    if (!valid) throw new Error("Unsupported Sandbox response schema");
    if (action === "gate" && binding && result.status === "sandbox_ready") {
      try {
        const root =
          options.coordinationRoot === undefined ? undefined : sandboxPath(options.coordinationRoot);
        const store = sandboxPath(options.store ?? ".snipara/validation");
        if (
          root &&
          (!sandboxPath(options.request!).startsWith(root + path.sep) || !store.startsWith(root + path.sep))
        )
          throw new Error("Request or store outside coordination root");
        // Sandbox creates missing directories but refuses links at any depth.
        let parent = path.parse(store).root;
        for (const part of store.slice(parent.length).split(path.sep)) {
          const child = path.join(parent, part);
          const entry = fs.lstatSync(child, { throwIfNoEntry: false });
          if (!entry) break;
          if (!entry.isDirectory()) throw new Error("Invalid evidence directory");
          parent = child;
        }
        fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
        checkCoordinationDirectory(binding.workspace, root);
      } catch {
        return {
          exitCode: 2,
          result: {
            status: "validation_reuse_needs_review",
            stage: "coordination_preflight",
            reason_code: "coordination_unavailable",
            reason: "Select a writable --coordination-root containing the request, workspace and --store with private, owned reuse state.",
            scope_sha256: binding.sha256,
            execution_authorized_by_gate: false,
            sandbox_used: false,
          },
        };
      }
    }
    const failed =
      result.status === "needs_user_choice" ||
      (action === "verify" && result.valid !== true) ||
      (action === "diagnose" && result.ready !== true) ||
      (action === "run" && !validVerifiedReceipt(result, String(result.run_id))) ||
      (scoped && workReuse?.state === "needs_review");
    if (
      action === "run" &&
      !failed &&
      child.status === 0 &&
      candidate &&
      workspace &&
      !candidate.dirty &&
      workReuse?.state !== "reused"
    ) {
      try {
        const after = gitState(workspace, { untracked: true });
        if (
          !after.dirty &&
          after.tree === candidate.tree &&
          after.commit === candidate.commit &&
          (result.workspace === undefined ||
            (typeof result.workspace === "string" &&
              fs.realpathSync(result.workspace) === workspace)) &&
          fs.readFileSync(options.request!, "utf8") === requestText
        ) {
          const binding = {
            schema: CHECK_RECEIPT_SCHEMA,
            name: profile!,
            ok: true,
            tree: candidate.tree,
            commit: candidate.commit,
            dirty: false,
            at: new Date().toISOString(),
            runId: result.run_id,
          };
          const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: workspace,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          }).trim();
          const directory = path.join(root, ".snipara", "validation", "companion-checks");
          fs.mkdirSync(directory, { recursive: true });
          const runName = String(result.run_id ?? candidate.tree.slice(0, 12))
            .replace(/[^A-Za-z0-9._-]/g, "_")
            .slice(0, 80);
          fs.writeFileSync(
            path.join(directory, `${runName}.json`),
            `${JSON.stringify(binding, null, 2)}\n`
          );
          result.git_tree = candidate.tree;
          result.git_commit = candidate.commit;
          result.git_dirty = false;
        }
      } catch {
        /* The run remains valid, but without a binding it is not a commit check. */
      }
    }
    return { exitCode: failed ? 2 : (child.status ?? 2), result: sanitizeDiagnostics(result) };
  } catch {
    if (scoped)
      return {
        exitCode: 2,
        result: {
          status: "validation_reuse_needs_review",
          work_reuse: { state: "needs_review" },
          stage: "adapter_response",
          reason_code: "sandbox_response_invalid",
          reason: child.stderr
            ? redactDiagnostic(child.stderr)
            : "Sandbox returned an unsupported or malformed response after execution was attempted; inspect its evidence before retrying.",
          execution_authorized_by_gate: false,
        },
      };
    // Sandbox ran and answered with an error: that is not an absent Sandbox.
    const stderr = child.stderr ? redactDiagnostic(child.stderr) : "";
    if (child.status !== 0 && stderr) {
      const optionRejected =
        /\b(?:no such option|unsupported option|unrecognized arguments?|unknown option)\b/i.test(
          child.stderr
        );
      return {
        exitCode: 2,
        result: optionRejected
          ? {
              status: "sandbox_incompatible",
              prompt:
                "Snipara Sandbox est installé mais refuse une option transmise par Companion : les versions de Companion et de Sandbox sont incompatibles. Mettez l'un des deux à jour.",
              stage: "adapter_response",
              reason_code: "sandbox_option_rejected",
              reason: stderr,
              execution_authorized_by_gate: false,
            }
          : {
              status: "sandbox_command_failed",
              prompt:
                "Snipara Sandbox est installé mais la commande a échoué. Lisez le motif (requête invalide ou erreur interne) avant de choisir un autre environnement.",
              stage: "adapter_response",
              reason_code: "sandbox_response_invalid",
              reason: stderr,
              execution_authorized_by_gate: false,
            },
      };
    }
    return {
      exitCode: 2,
      result: {
        ...sandboxUnavailable,
        stage: "adapter_response",
        reason_code: "sandbox_response_invalid",
        reason: child.stderr
          ? redactDiagnostic(child.stderr)
          : "Sandbox returned an unsupported or malformed response; update/configure it or select an alternative.",
      },
    };
  }
}

/** Drain bounded output and terminate the whole owned process group on failure. */
export function executeBounded(
  command: string,
  args: string[],
  env: Record<string, string | undefined>,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    const chunks: Buffer[] = [];
    const errorChunks: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const kill = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* The owned process group has already exited. */
        }
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
      process.removeListener("exit", kill);
    };
    const fail = (error: Error) => {
      failure = error;
      kill();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      cleanup();
      reject(error);
    };
    const interrupt = () => fail(new Error("Sandbox parent interrupted"));
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    process.once("exit", kill);
    timer = setTimeout(
      () =>
        fail(
          Object.assign(new Error("Sandbox process exceeded its adapter deadline."), {
            code: "ETIMEDOUT",
          })
        ),
      timeoutMs
    );
    child.on("error", (error) => {
      cleanup();
      kill();
      reject(error);
    });
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024)
        fail(Object.assign(new Error("Sandbox output budget exceeded"), { code: "EOUTPUT" }));
      else chunks.push(chunk);
    };
    child.stdout.on("data", collect(chunks));
    child.stderr.on("data", collect(errorChunks));
    child.on("close", (status) => {
      cleanup();
      kill();
      if (failure) {
        kill();
        reject(failure);
      } else
        resolve({
          stdout: Buffer.concat(chunks).toString("utf8"),
          stderr: Buffer.concat(errorChunks).toString("utf8"),
          status,
        });
    });
  });
}

function validVerifiedReceipt(value: unknown, runId: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    r.schema_version === "snipara.sandbox.validation.v1" &&
    r.run_id === runId &&
    r.status === "passed" &&
    r.cleanup_complete === true &&
    r.exit_code === 0 &&
    r.backend === "docker"
  );
}
