import type { RailwayTarget } from "./args.ts";
import { REQUEST_TIMEOUT_MS, readJson } from "./http.ts";

const RAILWAY_API = "https://backboard.railway.com/graphql/v2";

export interface RailwayCredentials {
  token: string;
  workspaceId?: string;
}

interface Node {
  id: string;
  name: string;
}

interface Connection {
  edges: { node: Node }[];
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
}

const PROJECTS = `query keydropProjects($workspaceId: String, $after: String) {
  projects(workspaceId: $workspaceId, after: $after) {
    edges { node { id name } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const PROJECT = `query keydropProject($id: String!) {
  project(id: $id) {
    environments { edges { node { id name } } }
    services { edges { node { id name } } }
  }
}`;

const VARIABLE_UPSERT = `mutation keydropVariableUpsert($input: VariableUpsertInput!) {
  variableUpsert(input: $input)
}`;

async function graphql<T>(
  doFetch: typeof fetch,
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await doFetch(RAILWAY_API, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await readJson(response)) as
    | { data?: T | null; errors?: { message?: string }[] }
    | undefined;
  // A denied request comes back as HTTP 200 with an errors array.
  const errors = (body?.errors ?? []).map((error) => error.message ?? "unknown error");
  if (!response.ok || errors.length > 0 || body?.data == null) {
    throw new Error(`Railway: HTTP ${response.status}${errors.map((e) => `, ${e}`).join("")}`);
  }
  return body.data;
}

function pick(nodes: Node[], name: string, kind: string, where: string): string {
  const matches = nodes.filter((node) => node.name === name);
  if (matches.length > 1) {
    throw new Error(`Railway: ${matches.length} ${kind}s named "${name}" ${where}`);
  }
  const match = matches[0];
  if (match === undefined) {
    const known = nodes.map((node) => node.name).join(", ") || "none";
    throw new Error(`Railway: no ${kind} named "${name}" ${where} (found: ${known})`);
  }
  return match.id;
}

async function listProjects(doFetch: typeof fetch, credentials: RailwayCredentials) {
  const projects: Node[] = [];
  let after: string | undefined;
  do {
    // UNVERIFIED: the docs list a workspace's projects with workspaceId and the personal
    // account's without it, but do not say which form a workspace token needs.
    const data = await graphql<{ projects: Connection }>(doFetch, credentials.token, PROJECTS, {
      workspaceId: credentials.workspaceId,
      after,
    });
    projects.push(...data.projects.edges.map((edge) => edge.node));
    const page = data.projects.pageInfo;
    after = page?.hasNextPage ? (page.endCursor ?? undefined) : undefined;
  } while (after !== undefined);
  return projects;
}

/**
 * Upserts NAME in one environment: as a service variable when the target names a service,
 * otherwise as a project shared variable. Railway then redeploys the affected services.
 */
export async function setRailwayVariable(
  doFetch: typeof fetch,
  credentials: RailwayCredentials,
  target: RailwayTarget,
  name: string,
  value: string,
): Promise<void> {
  const projectId = pick(
    await listProjects(doFetch, credentials),
    target.project,
    "project",
    "visible to the token",
  );
  const { project } = await graphql<{
    project: { environments: Connection; services: Connection };
  }>(doFetch, credentials.token, PROJECT, { id: projectId });
  const where = `in project "${target.project}"`;
  const nodes = (connection: Connection) => connection.edges.map((edge) => edge.node);
  const environmentId = pick(nodes(project.environments), target.environment, "environment", where);
  const serviceId =
    target.service === undefined
      ? undefined
      : pick(nodes(project.services), target.service, "service", where);
  const data = await graphql<{ variableUpsert: boolean }>(
    doFetch,
    credentials.token,
    VARIABLE_UPSERT,
    { input: { projectId, environmentId, serviceId, name, value } },
  );
  if (data.variableUpsert !== true) throw new Error("Railway: variableUpsert did not return true");
}
