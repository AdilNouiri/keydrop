import type { Target } from "./args.ts";
import type { Bitwarden } from "./bitwarden.ts";
import type { CloudflareCredentials } from "./cloudflare.ts";
import type { RailwayCredentials } from "./railway.ts";
import type { VercelCredentials } from "./vercel.ts";

export interface Credential {
  /** Name of the Bitwarden login item whose password holds the value. */
  item: string;
  /** Environment variable that overrides the item. */
  env: string;
}

export const CREDENTIALS = {
  railwayToken: { item: "keydrop: Railway API token", env: "KEYDROP_RAILWAY_TOKEN" },
  railwayWorkspaceId: {
    item: "keydrop: Railway workspace id",
    env: "KEYDROP_RAILWAY_WORKSPACE_ID",
  },
  vercelToken: { item: "keydrop: Vercel API token", env: "KEYDROP_VERCEL_TOKEN" },
  vercelTeamId: { item: "keydrop: Vercel team id", env: "KEYDROP_VERCEL_TEAM_ID" },
  cloudflareToken: { item: "keydrop: Cloudflare API token", env: "KEYDROP_CLOUDFLARE_TOKEN" },
  cloudflareAccountId: {
    item: "keydrop: Cloudflare account id",
    env: "KEYDROP_CLOUDFLARE_ACCOUNT_ID",
  },
} as const satisfies Record<string, Credential>;

export interface Credentials {
  railway?: RailwayCredentials;
  vercel?: VercelCredentials;
  cloudflare?: CloudflareCredentials;
}

/** A credential the owner has to add; keydrop stops before writing anything. */
export class MissingCredential extends Error {}

/** Reads the credentials of the platforms that the targets use, and of no other. */
export async function loadCredentials(
  targets: readonly Target[],
  env: NodeJS.ProcessEnv,
  bitwarden: Bitwarden,
): Promise<Credentials> {
  const platforms = new Set(targets.map((target) => target.platform));
  const optional = async (credential: Credential) =>
    env[credential.env] || (await bitwarden.readPassword(credential.item));
  const required = async (credential: Credential) => {
    const value = await optional(credential);
    if (value === undefined) {
      throw new MissingCredential(
        `no Bitwarden item "${credential.item}", and ${credential.env} is not set`,
      );
    }
    return value;
  };

  const credentials: Credentials = {};
  if (platforms.has("railway")) {
    const token = await required(CREDENTIALS.railwayToken);
    const workspaceId = await optional(CREDENTIALS.railwayWorkspaceId);
    credentials.railway = { token, ...(workspaceId ? { workspaceId } : {}) };
  }
  if (platforms.has("vercel")) {
    const token = await required(CREDENTIALS.vercelToken);
    const teamId = await optional(CREDENTIALS.vercelTeamId);
    credentials.vercel = { token, ...(teamId ? { teamId } : {}) };
  }
  if (platforms.has("cloudflare-pages")) {
    credentials.cloudflare = {
      token: await required(CREDENTIALS.cloudflareToken),
      accountId: await required(CREDENTIALS.cloudflareAccountId),
    };
  }
  return credentials;
}
