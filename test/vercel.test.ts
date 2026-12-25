import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVercel } from "../src/args.ts";
import { setVercelVariable } from "../src/vercel.ts";
import { fakeFetch, json } from "./fakes.ts";

const VALUE = "sk-example-new-0123456789abcdef";

test("one POST to /v10/projects/{idOrName}/env with upsert, a sensitive type and the targets", async () => {
  const { requests, doFetch } = fakeFetch(() =>
    json({ created: { key: "EXAMPLE_KEY", type: "sensitive", value: "" }, failed: [] }, 201),
  );
  await setVercelVariable(
    doFetch,
    { token: "vercel-token" },
    parseVercel("example-site:preview,production"),
    "EXAMPLE_KEY",
    VALUE,
  );
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "https://api.vercel.com/v10/projects/example-site/env?upsert=true",
      headers: { authorization: "Bearer vercel-token", "content-type": "application/json" },
      body: {
        key: "EXAMPLE_KEY",
        value: VALUE,
        type: "sensitive",
        target: ["production", "preview"],
      },
    },
  ]);
});

test("a team id is passed as the teamId query parameter", async () => {
  const { requests, doFetch } = fakeFetch(() => json({ created: {}, failed: [] }, 201));
  await setVercelVariable(
    doFetch,
    { token: "t", teamId: "team_example" },
    parseVercel("example-site"),
    "EXAMPLE_KEY",
    VALUE,
  );
  assert.equal(
    requests[0]?.url,
    "https://api.vercel.com/v10/projects/example-site/env?upsert=true&teamId=team_example",
  );
});

test("an HTTP error reports Vercel's error code and message", async () => {
  const { doFetch } = fakeFetch(() =>
    json({ error: { code: "forbidden", message: "Not authorized" } }, 403),
  );
  await assert.rejects(
    setVercelVariable(doFetch, { token: "t" }, parseVercel("example-site"), "K", VALUE),
    /^Error: Vercel: HTTP 403, forbidden: Not authorized$/,
  );
});

test("a success status that does not confirm the variable is a failure", async () => {
  for (const response of [() => json({}, 200), () => new Response("<html></html>")]) {
    const { doFetch } = fakeFetch(response);
    await assert.rejects(
      setVercelVariable(doFetch, { token: "t" }, parseVercel("example-site"), "K", VALUE),
      /^Error: Vercel: the response does not confirm the variable$/,
    );
  }
});

test("a 201 with failed entries is a failure", async () => {
  const { doFetch } = fakeFetch(() =>
    json(
      {
        failed: [{ error: { code: "ENV_CONFLICT", message: "A variable with this key exists" } }],
      },
      201,
    ),
  );
  await assert.rejects(
    setVercelVariable(doFetch, { token: "t" }, parseVercel("example-site"), "K", VALUE),
    /^Error: Vercel: ENV_CONFLICT: A variable with this key exists$/,
  );
});
