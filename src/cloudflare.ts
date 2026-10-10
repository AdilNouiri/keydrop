import type { PagesTarget } from "./args.ts";
import { REQUEST_TIMEOUT_MS, readJson } from "./http.ts";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

export interface CloudflareCredentials {
  token: string;
  accountId: string;
}

interface Envelope {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: {
    deployment_configs?: Record<string, { wrangler_config_hash?: string } | undefined>;
  };
}

async function call(
  doFetch: typeof fetch,
  url: string,
  token: string,
  init: { method: string; body?: string },
): Promise<Envelope> {
  const response = await doFetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await readJson(response)) as Envelope | undefined;
  if (!response.ok || body?.success !== true) {
    const errors = (body?.errors ?? []).map((error) => `${error.code}: ${error.message}`);
    throw new Error(
      `Cloudflare ${init.method}: HTTP ${response.status}${errors.map((e) => `, ${e}`).join("")}`,
    );
  }
  return body;
}

/**
 * Sets NAME as an encrypted variable of one Pages environment with a PATCH that names only
 * this variable, the request `wrangler pages secret put` sends.
 */
export async function setPagesSecret(
  doFetch: typeof fetch,
  credentials: CloudflareCredentials,
  target: PagesTarget,
  name: string,
  value: string,
): Promise<void> {
  const url = `${CLOUDFLARE_API}/accounts/${encodeURIComponent(credentials.accountId)}/pages/projects/${encodeURIComponent(target.project)}`;
  const project = await call(doFetch, url, credentials.token, { method: "GET" });
  // Wrangler sends the environment's current hash back with each secret; keydrop does the same
  // rather than let the PATCH change it.
  const hash = project.result?.deployment_configs?.[target.environment]?.wrangler_config_hash;
  // UNVERIFIED: the API reference does not say that variables left out of env_vars are kept;
  // its rule that a key set to null is deleted implies a merge by key.
  const body = {
    deployment_configs: {
      [target.environment]: {
        env_vars: { [name]: { type: "secret_text", value } },
        ...(hash ? { wrangler_config_hash: hash } : {}),
      },
    },
  };
  await call(doFetch, url, credentials.token, { method: "PATCH", body: JSON.stringify(body) });
}
