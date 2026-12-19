/** Independent scope binding for the public snipara.validation.scope.v2/v3 contracts. */
import { openSync, readSync, closeSync, fstatSync, constants, realpathSync } from "node:fs";
import { isAbsolute, resolve, posix } from "node:path";
import { createHash } from "node:crypto";

/** Only normalize the same system aliases as Sandbox. */
export function sandboxPath(file: string): string {
  if (!file || file.split("/").includes("..")) throw new Error("Invalid Sandbox path");
  const absolute = resolve(file);
  for (const prefix of ["/tmp", "/var"])
    if (absolute === prefix || absolute.startsWith(prefix + "/"))
      return realpathSync(prefix) + absolute.slice(prefix.length);
  return absolute;
}

export function expectedSandboxScope(requestFile: string, scope: string): string {
  return sandboxScopeIdentity(requestFile, scope).sha256;
}

/** Match Python's Unicode code point count in Sandbox v1. Never echo argv. */
export function sandboxArgvError(argv: unknown): string | undefined {
  if (!Array.isArray(argv) || !argv.length) return "Expected a nonempty argv array.";
  if (argv.length > 128) return `argv has ${argv.length} arguments (limit 128).`;
  const hint = "Move inline code to a reviewed script file in the snapshot.";
  let total = 0;
  for (const [index, arg] of argv.entries()) {
    if (typeof arg !== "string") return `argv[${index}] must be a string.`;
    if (!arg) return `argv[${index}] is empty.`;
    if (arg.includes("\0")) return `argv[${index}] contains NUL.`;
    const length = Array.from(arg).length;
    if (length > 4096) return `argv[${index}] has ${length} Unicode code points (limit 4096). ${hint}`;
    total += length;
  }
  if (total > 16384) return `argv has ${total} Unicode code points (limit 16384). ${hint}`;
}

function readSandboxRequest(requestFile: string) {
  const fd = openSync(
    requestFile,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  let text: string;
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Request must be a regular file");
    const buffer = Buffer.alloc(65537);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    if (bytes > 65536) throw new Error("Request exceeds input budget");
    text = buffer.subarray(0, bytes).toString("utf8");
  } finally {
    closeSync(fd);
  }
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid request");
  return raw as Record<string, unknown>;
}

/** Refine only a Sandbox argv rejection. Other errors retain their own diagnostics. */
export function rejectedArgvError(requestFile: string | undefined, reason: unknown) {
  if (!requestFile || typeof reason !== "string" ||
      !reason.startsWith("Invalid validation request ") || !reason.includes("argv:")) return;
  try {
    return sandboxArgvError(readSandboxRequest(requestFile).argv);
  } catch {
    return undefined;
  }
}

export function sandboxScopeIdentity(requestFile: string, scope: string) {
  if (!scope || Array.from(scope).length > 256) throw new Error("Explicit bounded scope required");
  const r = readSandboxRequest(requestFile);
  const known = new Set([
    "schema_version",
    "workspace",
    "argv",
    "image",
    "profile",
    "cwd",
    "timeout_seconds",
    "cpus",
    "memory_mb",
    "pids",
    "disk_mb",
    "artifacts",
    "requirements",
    "exclude",
  ]);
  if (Object.keys(r).some((key) => !known.has(key))) throw new Error("Unknown request fields");
  // Snapshot exclusions (Sandbox after 3.6.0) are part of the request hash, not of the scope identity.
  if (
    r.exclude !== undefined &&
    (!Array.isArray(r.exclude) ||
      r.exclude.length > 64 ||
      r.exclude.some(
        (item) =>
          typeof item !== "string" ||
          !item ||
          item === "." ||
          posix.isAbsolute(item) ||
          /[\\:\0]/.test(item) ||
          item.split("/").includes("..")
      ))
  )
    throw new Error("Invalid exclude list");
  const schema =
    r.schema_version === undefined ? "snipara.sandbox.validation.v1" : r.schema_version;
  if (
    schema !== "snipara.sandbox.validation.v1" ||
    typeof r.workspace !== "string" ||
    !isAbsolute(r.workspace) ||
    r.workspace.split("/").includes("..") ||
    typeof r.image !== "string" ||
    !r.image ||
    r.image.startsWith("-") ||
    /\s/.test(r.image)
  )
    throw new Error("Unsupported request identity");
  const workspace = sandboxPath(r.workspace);
  const profile = r.profile === undefined ? "python" : r.profile;
  const cwd = r.cwd === undefined ? "." : r.cwd;
  if (
    !["python", "node", "mixed"].includes(String(profile)) ||
    typeof profile !== "string" ||
    typeof cwd !== "string" ||
    !cwd ||
    posix.isAbsolute(cwd) ||
    /[\\:\0]/.test(cwd) ||
    cwd.split("/").includes("..")
  )
    throw new Error("Unsupported profile or cwd");
  function integer(name: string, fallback: number, min: number, max: number): number {
    const value = r[name] === undefined ? fallback : r[name];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new Error("Invalid resource limit");
    return value;
  }
  const cpus = r.cpus === undefined ? 2 : r.cpus;
  if (typeof cpus !== "number" || !Number.isFinite(cpus) || cpus < 0.01 || cpus > 8)
    throw new Error("Invalid CPU limit");
  const parts = [
    "snipara.validation.scope.v2",
    scope,
    schema,
    workspace,
    profile,
    r.image,
    posix.normalize(cwd).replace(/\/+$/, "") || ".",
    String(integer("timeout_seconds", 120, 1, 900)),
    String(Math.trunc(cpus * 1_000_000_000)),
    String(integer("memory_mb", 2048, 64, 8192)),
    String(integer("pids", 128, 16, 512)),
    String(integer("disk_mb", 2048, 16, 4096)),
  ];
  const rawRequirements = r.requirements === undefined ? {} : r.requirements;
  if (!rawRequirements || typeof rawRequirements !== "object" || Array.isArray(rawRequirements))
    throw new Error("Invalid requirements");
  const requirements = rawRequirements as Record<string, unknown>;
  const patterns = {
    python_modules: /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/,
    node_modules: /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/,
    commands: /^[A-Za-z0-9][A-Za-z0-9._+-]*$/,
  };
  if (Object.keys(requirements).some((name) => !Object.hasOwn(patterns, name)))
    throw new Error("Unknown requirements fields");
  const names = (["python_modules", "node_modules", "commands"] as const).map((name) => {
    const values = requirements[name] === undefined ? [] : requirements[name];
    if (
      !Array.isArray(values) ||
      values.length > 32 ||
      values.some(
        (value) =>
          typeof value !== "string" ||
          value.length > 128 ||
          patterns[name].exec(value)?.[0] !== value
      )
    )
      throw new Error("Invalid requirement names");
    return [...new Set(values as string[])];
  });
  if (names.some((values) => values.length > 0)) {
    parts[0] = "snipara.validation.scope.v3";
    parts.push(...names.map((values) => JSON.stringify(values)));
  }
  if (parts.some((value) => Buffer.from(value, "utf8").toString("utf8") !== value))
    throw new Error("Invalid Unicode identity");
  return { workspace, sha256: createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex") };
}
