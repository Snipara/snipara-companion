import { createHash } from "node:crypto";
import { isDeepStrictEqual, TextDecoder } from "node:util";
import { projectSandboxEvidenceCard, safeRelative, sandboxReceiptIdentity } from "./sandbox-evidence-card";
import { readWorkflowContinuityFile } from "./workflow-continuity";

type Data = Record<string, unknown>;
function record(value: unknown): asserts value is Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object");
}

function caseDelta(value: Data) {
  const { expected, passed, missing, duplicates, waivers } = value;
  if (
    typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 1 ||
    typeof passed !== "number" || !Number.isSafeInteger(passed) || passed < 0 ||
    !Array.isArray(missing) || !Array.isArray(duplicates) || !Array.isArray(waivers) ||
    duplicates.length > passed || waivers.length > expected
  ) throw new Error("Invalid case summary");
  let waived = 0;
  for (const waiver of waivers) {
    record(waiver);
    if (typeof waiver.applied !== "boolean") throw new Error("Invalid waiver");
    if (waiver.applied) waived++;
  }
  const status = missing.length ? "incomplete" : waived ? "complete_with_waivers" : "complete";
  if (expected !== passed + missing.length + waived || value.status !== status)
    throw new Error("Inconsistent case summary");
  return { expected, passed, missing: missing.length, duplicates: duplicates.length, waived };
}

/** Project local observations only. Sandbox still owns verification, locking and reuse. */
export function validationManifest(batchPath: string) {
  let remaining = 512 * 1024 * 1024;
  function read(path: unknown, limit: number) {
    if (!safeRelative(path)) throw new Error("Unsafe evidence reference");
    const bytes = readWorkflowContinuityFile({
      cwd: process.cwd(), path, maxBytes: Math.min(remaining, limit),
    });
    remaining -= bytes.length;
    const ref = { path, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
    return { bytes, ref };
  }
  function json(path: unknown, limit = 16 * 1024 * 1024) {
    const { bytes, ref } = read(path, limit);
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    record(data);
    return { data, ref };
  }
  const { data: batch } = json(batchPath, 1024 * 1024);
  if (!Array.isArray(batch.runs) || !batch.runs.length || batch.runs.length > 512)
    throw new Error("Expected 1 to 512 runs");
  const seen = new Set<string>();
  const runs = batch.runs.map((entry: unknown) => {
    record(entry);
    const { data: run, ref } = json(entry.run);
    const id = run.run_id;
    if (run.schema_version !== "snipara.sandbox.validation.v1" || typeof id !== "string" ||
        !/^[a-f0-9]{32}$/.test(id) || seen.has(id) || !safeRelative(entry.store))
      throw new Error("Invalid run");
    seen.add(id);
    const dir = `${entry.store}/${id}`;
    const saved = json(dir + "/receipt.json");
    const receipt = saved.data;
    const verification = entry.verify === undefined ? undefined : json(entry.verify);
    const evidence = [ref, saved.ref];
    if (verification) evidence.push(verification.ref);
    const current = entry.current ?? {};
    record(current);
    const card = projectSandboxEvidenceCard(verification?.data, { expectedRunId: id, current });
    // The preview compares inputs only. Missing verify command hints are unrelated to identity.
    const reasons = new Set(card.reuse.denialReasons.filter((reason) =>
      !["fresh_verification_required", "request_reference_required"].includes(reason) &&
      !card.verifierReasons.includes(reason)
    ));
    if (card.verifierReasons.length) reasons.add("saved_verifier_reported_issues");
    if (receipt.run_id !== id || !Object.entries(receipt).every(([key, value]) => isDeepStrictEqual(run[key], value)) ||
        (verification && !isDeepStrictEqual(verification.data.receipt, receipt)))
      reasons.add("receipt_mismatch");
    const scope = run.scope_sha256;
    if (run.reason_code === "scope_unbound" || run.reason_code === "scope_mismatch")
      reasons.add(run.reason_code);
    if (scope !== undefined || verification?.data.scope_sha256 !== undefined) {
      if (typeof scope !== "string" || !/^[a-f0-9]{64}$/.test(scope) ||
          verification?.data.scope_sha256 !== scope) reasons.add("scope_mismatch");
    }
    const reuse = run.work_reuse;
    const { state, key } = reuse && typeof reuse === "object" ? reuse as Data : {};
    if (state !== "executed" && state !== "reused") reasons.add("coordination_unconfirmed");
    const workKey = typeof key === "string" && /^[a-f0-9]{64}$/.test(key) ? key : undefined;
    if (!workKey || !current.workKey) reasons.add("work_key_not_observed");
    else if (workKey !== current.workKey) reasons.add("work_key_changed");
    const hashes = sandboxReceiptIdentity(receipt);
    if (!hashes.commandSha256 || !current.commandSha256) reasons.add("command_not_observed");
    else if (hashes.commandSha256 !== current.commandSha256) reasons.add("command_changed");

    function check(name: string, expected: unknown, reason: string, limit: number) {
      const { ref } = read(dir + "/" + name, limit);
      evidence.push(ref);
      if (ref.sha256 !== expected) reasons.add(reason);
    }
    if (receipt.log_sha256) check("output.log", receipt.log_sha256, "log_changed", 65536);
    else reasons.add("log_not_observed");
    if (!Array.isArray(receipt.artifacts) || receipt.artifacts.length > 32)
      reasons.add("artifacts_not_observed");
    else for (const artifact of receipt.artifacts) {
      record(artifact);
      if (typeof artifact.name !== "string" || !/^artifact-\d+-\d+$/.test(artifact.name))
        throw new Error("Invalid artifact name");
      check(artifact.name, artifact.sha256, "artifact_changed", 8 * 1024 * 1024);
    }
    return {
      runId: id, identity: { ...hashes, workKey }, evidence,
      source: state === "executed" || state === "reused" ? state : "unknown",
      savedVerifierClaim: card.savedVerifierClaim,
      preview: { exactMatch: reasons.size === 0, eligible: false, reasons: [...reasons] },
    };
  });
  const cases = batch.cases === undefined ? undefined : json(batch.cases);
  return {
    schemaVersion: "snipara.validation.manifest.v1",
    executionAuthorized: false, verificationFresh: false, runs,
    cases: cases && { evidence: cases.ref, delta: caseDelta(cases.data) },
  };
}
