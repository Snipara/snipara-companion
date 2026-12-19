import { TextDecoder } from "node:util";
import { readWorkflowContinuityFile } from "./workflow-continuity";

type Identity = { file: string; fullName: string };
type Expected = Identity & { waiver?: string; passes: number };

function readJson(path: string): unknown {
  try {
    const bytes = readWorkflowContinuityFile({
      cwd: process.cwd(),
      path,
      maxBytes: 16 * 1024 * 1024,
    });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function key(file: string, fullName: string): string {
  return JSON.stringify([file, fullName]);
}

// Only the reviewed inventory can grant a waiver. Reports contribute individual passes.
export function validationCases(options: { inventory: string; reports: string[] }) {
  const inventory = readJson(options.inventory);
  const expected = new Map<string, Expected>();
  const invalid = (reason: string) => ({ status: "invalid_input", reason });
  if (!Array.isArray(inventory) || !inventory.length)
    return invalid("Expected a nonempty inventory.");
  for (const item of inventory) {
    if (
      !record(item) ||
      !text(item.file) ||
      !text(item.fullName) ||
      (item.waiver !== undefined && !text(item.waiver))
    ) {
      return invalid("Each case needs a file, fullName and, if waived, a nonempty waiver reason.");
    }
    const id = key(item.file, item.fullName);
    if (expected.has(id)) {
      return {
        ...invalid("Duplicate case in inventory."),
        duplicate: { file: item.file, fullName: item.fullName },
      };
    }
    expected.set(id, { file: item.file, fullName: item.fullName, waiver: item.waiver, passes: 0 });
  }

  for (const [index, path] of options.reports.entries()) {
    const report = readJson(path);
    const reason = `Report ${index + 1} must be a successful Jest JSON report with case results.`;
    if (!record(report) || report.success !== true || !Array.isArray(report.testResults))
      return invalid(reason);
    for (const suite of report.testResults) {
      if (
        !record(suite) ||
        !text(suite.name) ||
        suite.status === "failed" ||
        !Array.isArray(suite.assertionResults)
      ) {
        return invalid(reason);
      }
      for (const assertion of suite.assertionResults) {
        if (!record(assertion) || !text(assertion.fullName) || !text(assertion.status))
          return invalid(reason);
        if (["pending", "skipped", "todo", "disabled"].includes(assertion.status)) continue;
        if (assertion.status !== "passed") return invalid(reason);
        const item = expected.get(key(suite.name, assertion.fullName));
        if (item) item.passes++;
      }
    }
  }

  let passed = 0;
  const missing: Identity[] = [];
  const duplicates: (Identity & { passes: number })[] = [];
  const waivers: (Identity & { reason: string; applied: boolean })[] = [];
  for (const { file, fullName, passes, waiver } of expected.values()) {
    if (passes) passed++;
    else if (!waiver) missing.push({ file, fullName });
    if (passes > 1) duplicates.push({ file, fullName, passes });
    if (waiver) waivers.push({ file, fullName, reason: waiver, applied: !passes });
  }
  const status = missing.length
    ? "incomplete"
    : passed < expected.size
      ? "complete_with_waivers"
      : "complete";
  return { status, expected: expected.size, passed, missing, duplicates, waivers };
}
