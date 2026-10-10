import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePages } from "../src/args.ts";
import { setPagesSecret } from "../src/cloudflare.ts";
import { fakeFetch, json, type Request } from "./fakes.ts";

const VALUE = "sk-example-new-0123456789abcdef";
const PROJECT_URL =
  "https://api.cloudflare.com/client/v4/accounts/account-123/pages/projects/example-pages";
const CREDENTIALS = { token: "cloudflare-token", accountId: "account-123" };

function pages(project: unknown = { name: "example-pages", deployment_configs: {} }) {
  return fakeFetch((request: Request) =>
    request.method === "GET"
      ? json({ success: true, errors: [], messages: [], result: project })
      : json({ success: true, errors: [], messages: [], result: {} }),
  );
}

test("a GET of the project, then a PATCH that names only this secret_text variable", async () => {
  const { requests, doFetch } = pages();
  await setPagesSecret(doFetch, CREDENTIALS, parsePages("example-pages"), "EXAMPLE_KEY", VALUE);
  const headers = { authorization: "Bearer cloudflare-token", "content-type": "application/json" };
  assert.deepEqual(requests, [
    { method: "GET", url: PROJECT_URL, headers, body: undefined },
    {
      method: "PATCH",
      url: PROJECT_URL,
      headers,
      body: {
        deployment_configs: {
          production: { env_vars: { EXAMPLE_KEY: { type: "secret_text", value: VALUE } } },
        },
      },
    },
  ]);
});

test("the preview environment, with its Wrangler config hash sent back unchanged", async () => {
  const { requests, doFetch } = pages({
    deployment_configs: {
      production: { wrangler_config_hash: "hash-production" },
      preview: { wrangler_config_hash: "hash-preview" },
    },
  });
  await setPagesSecret(
    doFetch,
    CREDENTIALS,
    parsePages("example-pages:preview"),
    "EXAMPLE_KEY",
    VALUE,
  );
  assert.deepEqual(requests[1]?.body, {
    deployment_configs: {
      preview: {
        env_vars: { EXAMPLE_KEY: { type: "secret_text", value: VALUE } },
        wrangler_config_hash: "hash-preview",
      },
    },
  });
});

test("a failed GET stops before the PATCH and reports Cloudflare's errors", async () => {
  const { requests, doFetch } = fakeFetch(() =>
    json(
      { success: false, errors: [{ code: 8000007, message: "Project not found" }], result: null },
      404,
    ),
  );
  await assert.rejects(
    setPagesSecret(doFetch, CREDENTIALS, parsePages("example-pages"), "EXAMPLE_KEY", VALUE),
    /^Error: Cloudflare GET: HTTP 404, 8000007: Project not found$/,
  );
  assert.equal(requests.length, 1);
});

test("success false is a failure even with HTTP 200", async () => {
  const { doFetch } = fakeFetch((request) =>
    request.method === "GET"
      ? json({ success: true, errors: [], result: {} })
      : json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }),
  );
  await assert.rejects(
    setPagesSecret(doFetch, CREDENTIALS, parsePages("example-pages"), "EXAMPLE_KEY", VALUE),
    /^Error: Cloudflare PATCH: HTTP 200, 10000: Authentication error$/,
  );
});
