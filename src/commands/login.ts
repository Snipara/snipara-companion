/**
 * `login` command — device-code OAuth authentication.
 *
 * Runs the OAuth device-code flow (grant type
 * urn:ietf:params:oauth:grant-type:device_code): prints a verification URL and
 * user code, polls for up to MAX_POLL_DURATION_MS (15 min) at the
 * server-provided interval, then stores the resulting project (or legacy user)
 * key. Project selection is delegated to project-auth; `--user-key` selects the
 * project-agnostic flow, which requires explicit all-project consent and returns
 * a personal key that expires after 30 days.
 */
import { saveConfig, loadConfig, getConfigPath } from "../config/store";
import { deviceAuthBaseUrl } from "../config/endpoints";
import { spawn } from "child_process";
import { randomBytes } from "node:crypto";
import {
  addExplicitProjectHint,
  collectLocalProjectHints,
  runProjectDeviceAuthorization,
  writeProjectBinding,
} from "./project-auth";

const USER_KEY_CLIENT_ID = "snipara-cli";
const CLIENT_VERSION = "1.1.20";
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const DEFAULT_POLL_INTERVAL_SECONDS = 5;
const MAX_POLL_DURATION_MS = 15 * 60 * 1000; // 15 min

interface LoginCommandOptions {
  apiUrl?: string;
  client?: string;
  project?: string;
  dir?: string;
  userKey?: boolean;
}

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval?: number;
}

interface TokenResponse {
  access_token: string;
  token_type: string;
  key_type?: "user" | "team";
  expires_in?: number;
  expires_at?: string;
  user?: { id: string; email: string; name: string | null };
  team?: { id: string; slug: string; name: string };
  server_url?: string;
}

/**
 * Best-effort browser open. Silent if unavailable — we also print the URL.
 * The URL comes from the server's device response, so it never goes through a shell: only http(s) URLs are opened,
 * and the browser launcher receives the URL as one argument.
 */
export function browserCommand(
  url: string,
  platform: typeof process.platform = process.platform
): [string, string[]] | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const href = parsed.href;
  if (platform === "darwin") return ["open", [href]];
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", href]];
  return ["xdg-open", [href]];
}

function openBrowser(url: string): void {
  const command = browserCommand(url);
  if (!command) return;
  try {
    const child = spawn(command[0], command[1], { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => {
      // User will open the URL manually from the printed output
    });
    child.unref();
  } catch {
    // User will open the URL manually from the printed output
  }
}

async function startDeviceFlow(apiUrl: string): Promise<DeviceCodeResponse> {
  const res = await fetch(`${apiUrl}/api/oauth/device/code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: USER_KEY_CLIENT_ID, auto_provision: true }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`device/code failed (${res.status}): ${body}`);
  }
  return (await res.json()) as DeviceCodeResponse;
}

async function pollForToken(
  apiUrl: string,
  deviceCode: string,
  intervalSeconds: number
): Promise<TokenResponse> {
  const deadline = Date.now() + MAX_POLL_DURATION_MS;
  let interval = intervalSeconds * 1000;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));

    const res = await fetch(`${apiUrl}/api/oauth/device/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: GRANT_TYPE,
        device_code: deviceCode,
        client_id: USER_KEY_CLIENT_ID,
        client_version: CLIENT_VERSION,
      }),
    });

    if (res.ok) {
      return (await res.json()) as TokenResponse;
    }

    const body = (await res.json().catch(() => ({}))) as { error?: string };
    switch (body.error) {
      case "authorization_pending":
        // Keep polling at the same cadence
        continue;
      case "slow_down":
        interval += 5000;
        continue;
      case "access_denied":
        throw new Error("Authorization denied by user");
      case "expired_token":
        throw new Error("Code expired. Run `snipara-companion login --user-key` again.");
      default:
        throw new Error(`Unexpected error: ${body.error ?? res.statusText}`);
    }
  }

  throw new Error("Login timed out (15 min). Run `snipara-companion login --user-key` again.");
}

function createSessionId(): string {
  return `sess_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * `snipara-companion login` — project-scoped browser device-code flow that
 * writes auth and project selection to the active companion config.
 */
export async function loginCommand(options: LoginCommandOptions = {}): Promise<void> {
  const projectDir = options.dir || process.cwd();
  const config = loadConfig({ cwd: projectDir });
  const apiUrl = options.apiUrl ?? config.apiUrl;

  if (options.userKey) {
    await userKeyLoginCommand(apiUrl);
    return;
  }

  console.log("\nSnipara project login\n");

  const localProjectHints = addExplicitProjectHint(
    collectLocalProjectHints(projectDir),
    options.project ?? config.projectId
  );
  const authorization = await runProjectDeviceAuthorization({
    apiUrl,
    client: options.client ?? config.client,
    localProjectHints,
  });

  saveConfig(
    {
      apiKey: authorization.apiKey,
      apiUrl: authorization.serverUrl,
      projectId: authorization.projectId,
      sessionId: createSessionId(),
      ...(options.client ? { client: options.client } : {}),
    },
    { cwd: projectDir, scope: "auto" }
  );
  writeProjectBinding(projectDir, authorization.projectSlug);

  console.log(`✓ API key and project saved to ${getConfigPath({ cwd: projectDir })}`);
  console.log(`✓ Workspace project binding: ${authorization.projectSlug}`);
  console.log(
    "\nYou can now run `npx -y snipara-companion@latest init --with-hooks` for this workspace.\n"
  );
}

async function userKeyLoginCommand(apiUrl: string): Promise<void> {
  console.log("\nSnipara user-key login\n");

  const authUrl = deviceAuthBaseUrl(apiUrl);
  const device = await startDeviceFlow(authUrl);

  console.log("Opening browser to authorize this device...");
  console.log(`\n  Verification URL: ${device.verification_uri}`);
  console.log(`  Enter this code in the browser: ${device.user_code}\n`);

  openBrowser(device.verification_uri);

  console.log("Waiting for authorization...");
  const token = await pollForToken(
    authUrl,
    device.device_code,
    device.interval ?? DEFAULT_POLL_INTERVAL_SECONDS
  );

  if (token.key_type !== "user" && token.key_type !== "team") {
    throw new Error("Server returned an unexpected token shape. Expected a user API key.");
  }

  // Write to the active companion config so auth and project selection do not
  // split across multiple local files.
  saveConfig(
    {
      apiKey: token.access_token,
      sessionId: createSessionId(),
    },
    { scope: "auto" }
  );

  if (token.key_type === "team" && token.team) {
    console.log(`\n✓ Logged in with legacy team key "${token.team.name}" (${token.team.slug})`);
  } else if (token.user) {
    console.log(`\n✓ Logged in as ${token.user.email}`);
  } else {
    console.log("\n✓ Logged in");
  }
  console.log(`✓ API key saved to ${getConfigPath()}`);
  if (token.expires_at) {
    console.log(`This personal user key expires on ${token.expires_at}.`);
  }
  console.log("This legacy user key is not project-bound and a new login rotates it.");
  console.log("For agent setup, prefer `npx -y snipara-companion@latest init` or project login.\n");
}
