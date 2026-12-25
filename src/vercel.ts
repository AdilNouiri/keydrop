import type { VercelProjectTarget } from "./args.ts";
import { REQUEST_TIMEOUT_MS, readJson } from "./http.ts";

const VERCEL_API = "https://api.vercel.com";

export interface VercelCredentials {
  token: string;
  /** Needed only by a full-account token reaching a team's project. */
  teamId?: string;
}

interface VercelError {
  code?: string;
  message?: string;
}

function describe(error: VercelError | undefined): string {
  return [error?.code, error?.message].filter(Boolean).join(": ") || "no error message";
}

/** Creates the environment variable, or updates its value when it already exists. */
export async function setVercelVariable(
  doFetch: typeof fetch,
  credentials: VercelCredentials,
  target: VercelProjectTarget,
  name: string,
  value: string,
): Promise<void> {
  const url = new URL(`/v10/projects/${encodeURIComponent(target.project)}/env`, VERCEL_API);
  // UNVERIFIED: how upsert matches an existing variable whose targets or type differ.
  url.searchParams.set("upsert", "true");
  if (credentials.teamId) url.searchParams.set("teamId", credentials.teamId);
  const response = await doFetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
    // UNVERIFIED: the guide's example also sends `visibility: "secret"`, a field that the
    // OpenAPI request schema does not list; keydrop sends the schema's fields only.
    body: JSON.stringify({ key: name, value, type: "sensitive", target: target.targets }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await readJson(response)) as
    | { created?: unknown; error?: VercelError; failed?: { error?: VercelError }[] }
    | undefined;
  if (!response.ok) throw new Error(`Vercel: HTTP ${response.status}, ${describe(body?.error)}`);
  const failed = body?.failed ?? [];
  if (failed.length > 0) {
    throw new Error(`Vercel: ${failed.map((entry) => describe(entry.error)).join("; ")}`);
  }
  if (!body?.created) throw new Error("Vercel: the response does not confirm the variable");
}
