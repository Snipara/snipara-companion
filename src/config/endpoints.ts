/**
 * Snipara has two public origins: the MCP API (`api.snipara.com`, the
 * companion's `apiUrl`) and the web app (`www.snipara.com`), which serves the
 * OAuth device flow. These helpers map one to the other and keep a private
 * server address out of the saved config.
 */

const HOSTED_API_URL = "https://api.snipara.com";
const HOSTED_WEB_URL = "https://www.snipara.com";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

/** The web origin that serves `/api/oauth/device/*` for this API URL. */
export function deviceAuthBaseUrl(
  apiUrl: string,
  env: Record<string, string | undefined> = process.env
): string {
  const explicit = env.SNIPARA_DASHBOARD_URL || env.SNIPARA_WEB_URL;
  if (explicit) {
    return trimTrailingSlashes(explicit);
  }

  try {
    const url = new URL(apiUrl);
    if (url.hostname === "api.snipara.com") {
      return HOSTED_WEB_URL;
    }
    if (url.hostname.startsWith("api.")) {
      url.hostname = url.hostname.replace(/^api\./, "www.");
      return trimTrailingSlashes(url.origin);
    }
  } catch {
    // Not a URL: let the request fail with the address the user gave.
  }
  return trimTrailingSlashes(apiUrl);
}

/** True for an address a client outside Snipara's network can reach. */
export function isPublicServerUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (LOOPBACK_HOSTS.has(url.hostname)) {
      return url.protocol === "http:" || url.protocol === "https:";
    }
    // A bare Docker service name such as `snipara-mcp` has no dot.
    return url.protocol === "https:" && url.hostname.includes(".");
  } catch {
    return false;
  }
}

/**
 * The MCP API URL to save after login: the server's `server_url` when it is a
 * public address, otherwise the API origin that matches the URL login used.
 */
export function publicMcpServerUrl(serverUrl: string | undefined, loginUrl: string): string {
  if (isPublicServerUrl(serverUrl)) {
    return trimTrailingSlashes(serverUrl);
  }

  try {
    const url = new URL(loginUrl);
    if (url.hostname === "www.snipara.com" || url.hostname === "snipara.com") {
      return HOSTED_API_URL;
    }
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.replace(/^www\./, "api.");
      return trimTrailingSlashes(url.origin);
    }
  } catch {
    return HOSTED_API_URL;
  }
  return trimTrailingSlashes(loginUrl);
}
