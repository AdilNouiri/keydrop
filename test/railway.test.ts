import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRailway } from "../src/args.ts";
import { setRailwayVariable } from "../src/railway.ts";
import { fakeFetch, json, type Request } from "./fakes.ts";

const VALUE = "sk-example-new-0123456789abcdef";

interface Node {
  id: string;
  name: string;
}

function edges(nodes: Node[]) {
  return { edges: nodes.map((node) => ({ node })) };
}

function railway(
  options: { pages?: Node[][]; upsert?: () => Response; environments?: Node[] } = {},
) {
  const pages = options.pages ?? [[{ id: "prj-1", name: "example-project" }]];
  return fakeFetch((request: Request) => {
    const { query, variables } = request.body as {
      query: string;
      variables: Record<string, unknown>;
    };
    if (query.includes("projects(")) {
      const index = variables.after === undefined ? 0 : Number(variables.after);
      const more = index + 1 < pages.length;
      return json({
        data: {
          projects: {
            ...edges(pages[index] ?? []),
            pageInfo: { hasNextPage: more, endCursor: more ? String(index + 1) : null },
          },
        },
      });
    }
    if (query.includes("project(id: $id)")) {
      return json({
        data: {
          project: {
            environments: edges(
              options.environments ?? [
                { id: "env-prod", name: "production" },
                { id: "env-stg", name: "staging" },
              ],
            ),
            services: edges([
              { id: "svc-api", name: "api" },
              { id: "svc-web", name: "web" },
            ]),
          },
        },
      });
    }
    if (query.includes("variableUpsert(input: $input)")) {
      return options.upsert?.() ?? json({ data: { variableUpsert: true } });
    }
    return json({ errors: [{ message: "unexpected query" }] }, 400);
  });
}

function bodies(requests: Request[]) {
  return requests.map((request) => request.body as { query: string; variables: unknown });
}

test("a service variable: resolve the ids by name, then upsert with serviceId", async () => {
  const { requests, doFetch } = railway();
  await setRailwayVariable(
    doFetch,
    { token: "railway-token", workspaceId: "ws-1" },
    parseRailway("example-project/api@staging"),
    "EXAMPLE_KEY",
    VALUE,
  );
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://backboard.railway.com/graphql/v2");
    assert.equal(request.headers.authorization, "Bearer railway-token");
    assert.equal(request.headers["content-type"], "application/json");
  }
  const [projects, project, upsert] = bodies(requests);
  assert.match(projects?.query ?? "", /projects\(workspaceId: \$workspaceId, after: \$after\)/);
  assert.deepEqual(projects?.variables, { workspaceId: "ws-1" });
  assert.deepEqual(project?.variables, { id: "prj-1" });
  assert.match(upsert?.query ?? "", /^mutation \w+\(\$input: VariableUpsertInput!\)/);
  assert.deepEqual(upsert?.variables, {
    input: {
      projectId: "prj-1",
      environmentId: "env-stg",
      serviceId: "svc-api",
      name: "EXAMPLE_KEY",
      value: VALUE,
    },
  });
});

test("a project shared variable is the same upsert without serviceId", async () => {
  const { requests, doFetch } = railway();
  await setRailwayVariable(
    doFetch,
    { token: "railway-token" },
    parseRailway("example-project"),
    "EXAMPLE_KEY",
    VALUE,
  );
  const [projects, , upsert] = bodies(requests);
  assert.deepEqual(projects?.variables, {});
  assert.deepEqual(upsert?.variables, {
    input: { projectId: "prj-1", environmentId: "env-prod", name: "EXAMPLE_KEY", value: VALUE },
  });
});

test("every page of projects is read", async () => {
  const { requests, doFetch } = railway({
    pages: [[{ id: "prj-1", name: "other" }], [{ id: "prj-2", name: "example-project" }]],
  });
  await setRailwayVariable(
    doFetch,
    { token: "t" },
    parseRailway("example-project"),
    "EXAMPLE_KEY",
    VALUE,
  );
  const [first, second, project] = bodies(requests);
  assert.deepEqual(first?.variables, {});
  assert.deepEqual(second?.variables, { after: "1" });
  assert.deepEqual(project?.variables, { id: "prj-2" });
});

test("an unknown project, environment or service fails before the upsert", async () => {
  for (const spec of ["missing", "example-project@preview", "example-project/worker"]) {
    const { requests, doFetch } = railway();
    await assert.rejects(
      setRailwayVariable(doFetch, { token: "t" }, parseRailway(spec), "EXAMPLE_KEY", VALUE),
      /^Error: Railway: no (project|environment|service) named "(missing|preview|worker)"/,
    );
    assert.ok(!bodies(requests).some((body) => body.query.includes("variableUpsert")));
  }
});

test("two environments with the same name are refused", async () => {
  const { doFetch } = railway({
    environments: [
      { id: "a", name: "production" },
      { id: "b", name: "production" },
    ],
  });
  await assert.rejects(
    setRailwayVariable(doFetch, { token: "t" }, parseRailway("example-project"), "K", VALUE),
    /^Error: Railway: 2 environments named "production" in project "example-project"$/,
  );
});

test("GraphQL errors fail the request even with HTTP 200", async () => {
  const { doFetch } = railway({
    upsert: () => json({ data: null, errors: [{ message: "Not Authorized" }] }),
  });
  await assert.rejects(
    setRailwayVariable(doFetch, { token: "t" }, parseRailway("example-project"), "K", VALUE),
    /^Error: Railway: HTTP 200, Not Authorized$/,
  );
});

test("an HTTP error without a JSON body names the status", async () => {
  const { doFetch } = fakeFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));
  await assert.rejects(
    setRailwayVariable(doFetch, { token: "t" }, parseRailway("example-project"), "K", VALUE),
    /^Error: Railway: HTTP 502$/,
  );
});
