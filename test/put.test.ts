import assert from "node:assert/strict";
import { test } from "node:test";
import { isDay, type PutOptions, parsePutArgs } from "../src/args.ts";
import type { RunOptions } from "../src/process.ts";
import { bitwardenNotes, expiryEntry, type PutDeps, runPut } from "../src/put.ts";
import { FakeSystem, fakeFetch, json, type Request, type Route } from "./fakes.ts";

const VALUE = "sk-example-new-0123456789abcdef";
const NOW = new Date("2026-10-09T08:00:00Z");
const TOKENS = {
  railway: "railway-token-0123456789",
  vercel: "vercel-token-0123456789",
  cloudflare: "cloudflare-token-0123456789",
};

function options(...args: string[]): PutOptions {
  const parsed = parsePutArgs(["put", "EXAMPLE_KEY", ...args]);
  assert.notEqual(parsed, "help");
  return parsed as PutOptions;
}

function systemWithCredentials(): FakeSystem {
  const system = new FakeSystem();
  system.clipboard = `${VALUE}\n`;
  const credential = (id: string, name: string, password: string) =>
    system.items.push({ id, folderId: null, name, login: { password } });
  credential("c1", "keydrop: Railway API token", TOKENS.railway);
  credential("c2", "keydrop: Vercel API token", TOKENS.vercel);
  credential("c3", "keydrop: Cloudflare API token", TOKENS.cloudflare);
  credential("c4", "keydrop: Cloudflare account id", "account-123");
  return system;
}

const railwayRoute: Route = (request) => {
  const { query } = request.body as { query: string };
  if (query.includes("projects(")) {
    return json({
      data: {
        projects: {
          edges: [{ node: { id: "prj-1", name: "example-project" } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
  }
  if (query.includes("project(id: $id)")) {
    return json({
      data: {
        project: {
          environments: { edges: [{ node: { id: "env-1", name: "production" } }] },
          services: { edges: [{ node: { id: "svc-1", name: "api" } }] },
        },
      },
    });
  }
  return json({ data: { variableUpsert: true } });
};

/** Railway, Vercel and Cloudflare all succeed unless a route for their host is given. */
function platforms(overrides: Record<string, Route> = {}) {
  return fakeFetch((request: Request) => {
    const host = new URL(request.url).host;
    const override = overrides[host];
    if (override) return override(request);
    if (host === "backboard.railway.com") return railwayRoute(request);
    if (host === "api.vercel.com") return json({ created: {}, failed: [] }, 201);
    if (host === "api.cloudflare.com") return json({ success: true, errors: [], result: {} });
    return json({ error: "unexpected host" }, 500);
  });
}

function harness(
  system: FakeSystem,
  doFetch: typeof fetch,
  overrides: Partial<PutDeps> = {},
): { deps: PutDeps; out: string[]; err: string[]; timeline: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const timeline: string[] = [];
  const deps: PutDeps = {
    run: (command: string, args: readonly string[], runOptions?: RunOptions) => {
      timeline.push(`${command} ${args.slice(0, 2).join(" ")}`);
      return system.run(command, args, runOptions);
    },
    fetch: (input, init) => {
      timeline.push(`${init?.method ?? "GET"} ${new URL(String(input)).host}`);
      return doFetch(input, init);
    },
    env: { WAYLAND_DISPLAY: "wayland-0" },
    platform: "linux",
    now: NOW,
    prompt: async () => {
      throw new Error("no prompt expected");
    },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...overrides,
  };
  return { deps, out, err, timeline };
}

function assertNoLeak(system: FakeSystem, ...outputs: string[][]) {
  const encoded = Buffer.from(VALUE).toString("base64");
  for (const text of outputs.flat()) {
    assert.ok(!text.includes(VALUE), `the key is in the output: ${text}`);
    assert.ok(!text.includes(encoded), `the encoded key is in the output: ${text}`);
  }
  for (const call of system.calls) {
    for (const arg of call.args) {
      assert.ok(!arg.includes(VALUE), `the key is in the argv of ${call.command}`);
      // bw also takes the encoded item as an argument, where the key is inside base64 JSON.
      const decoded = Buffer.from(arg, "base64").toString("utf8");
      assert.ok(!decoded.includes(VALUE), `the encoded key is in the argv of ${call.command}`);
    }
  }
}

test("the key reaches every destination, Bitwarden first, and is never printed or in argv", async () => {
  const system = systemWithCredentials();
  const { requests, doFetch } = platforms();
  const { deps, out, err, timeline } = harness(system, doFetch);
  const code = await runPut(
    options(
      "--railway",
      "example-project/api",
      "--vercel",
      "example-site:production,preview",
      "--cloudflare-pages",
      "example-pages",
      "--expires",
      "2027-10-08",
      "--note",
      "Renew at https://example.com/keys.",
    ),
    deps,
  );

  assert.equal(code, 0, err.join("\n"));
  const item =
    "EXAMPLE_KEY (cloudflare-pages example-pages:production; railway example-project/api@production; vercel example-site:production,preview)";
  assert.deepEqual(out.slice(0, 4), [
    `bitwarden: ok, created "${item}" in the folder "API keys"`,
    "railway example-project/api@production: ok",
    "vercel example-site:production,preview: ok",
    "cloudflare-pages example-pages:production: ok",
  ]);
  assert.equal(out.at(-1), "clipboard: cleared");
  assert.deepEqual(err, []);
  assert.equal(system.clipboard, "");

  const firstRequest = timeline.findIndex(
    (event) => !event.startsWith("wl-") && !event.startsWith("bw"),
  );
  assert.ok(timeline.indexOf("bw create item") < firstRequest, timeline.join("\n"));

  assertNoLeak(system, out, err);
  // The key did travel: on bw's stdin, and in one request body per target.
  const stored = system.items.find((candidate) => candidate.name === item);
  assert.equal(stored?.login?.password, VALUE);
  const carriers = requests.filter((request) =>
    JSON.stringify(request.body ?? null).includes(VALUE),
  );
  assert.deepEqual(
    carriers.map((request) => `${request.method} ${new URL(request.url).host}`),
    ["POST backboard.railway.com", "POST api.vercel.com", "PATCH api.cloudflare.com"],
  );
});

test("error text that echoes the key or a token is redacted", async () => {
  const system = systemWithCredentials();
  const { doFetch } = platforms({
    "api.vercel.com": () =>
      json({ error: { code: "bad_request", message: `value ${VALUE} is invalid` } }, 400),
    "api.cloudflare.com": () =>
      json({ success: false, errors: [{ code: 1, message: `token ${TOKENS.cloudflare}` }] }, 403),
  });
  const { deps, out, err } = harness(system, doFetch);
  const code = await runPut(
    options("--vercel", "example-site", "--cloudflare-pages", "example-pages"),
    deps,
  );
  assert.equal(code, 1);
  assert.deepEqual(out.slice(1), [
    "vercel example-site:production: error: Vercel: HTTP 400, bad_request: value [redacted] is invalid",
    "cloudflare-pages example-pages:production: error: Cloudflare GET: HTTP 403, 1: token [redacted]",
  ]);
  assertNoLeak(system, out, err);
});

test("a token that contains the key is redacted whole", async () => {
  const system = systemWithCredentials();
  system.clipboard = `${TOKENS.cloudflare.slice(-10)}\n`;
  const { doFetch } = platforms({
    "api.cloudflare.com": () =>
      json({ success: false, errors: [{ code: 1, message: `token ${TOKENS.cloudflare}` }] }, 403),
  });
  const { deps, out } = harness(system, doFetch);
  assert.equal(await runPut(options("--cloudflare-pages", "example-pages"), deps), 1);
  assert.equal(
    out.at(-1),
    "cloudflare-pages example-pages:production: error: Cloudflare GET: HTTP 403, 1: token [redacted]",
  );
});

test("an error on stderr that echoes the key is redacted too", async () => {
  const system = systemWithCredentials();
  system.failures.set("sync", `cannot sync: ${VALUE}`);
  const { deps, out, err } = harness(system, platforms().doFetch);
  assert.equal(await runPut(options("--railway", "example-project"), deps), 1);
  assert.deepEqual(err, [
    "keydrop: bw sync: cannot sync: [redacted]",
    "Nothing was written: no destination has the new value.",
  ]);
  assertNoLeak(system, out, err);
});

test("a locked vault stops before any write and says what to run", async () => {
  for (const [status, command] of [
    ["locked", "bw unlock"],
    ["unauthenticated", "bw login"],
  ] as const) {
    const system = systemWithCredentials();
    system.status = status;
    const { requests, doFetch } = platforms();
    const { deps, out, err } = harness(system, doFetch);
    assert.equal(await runPut(options("--railway", "example-project"), deps), 2);
    assert.deepEqual(
      system.bwCalls().map((call) => call.args[0]),
      ["status"],
    );
    assert.equal(requests.length, 0);
    assert.deepEqual(out, []);
    const message = err.join("\n");
    assert.match(message, new RegExp(`bw status: ${status}`));
    assert.match(message, new RegExp(`^  ${command}$`, "m"));
    assert.match(message, /^ {2}export BW_SESSION=/m);
    assert.match(message, /Nothing was written/);
    assert.equal(system.clipboard, `${VALUE}\n`);
  }
});

test("the command to run again quotes a name the shell would expand", () => {
  const entry = expiryEntry(
    { ...options("--railway", "a$(id)'b/api@production"), expires: "2027-01-01" },
    NOW,
  );
  assert.ok(
    JSON.stringify(entry).includes(JSON.stringify("'a$(id)'\\''b/api@production'").slice(1, -1)),
  );
});

test("a Bitwarden failure sets no target", async () => {
  for (const failing of ["sync", "create item"]) {
    const system = systemWithCredentials();
    system.failures.set(failing, "Request failed.");
    const { requests, doFetch } = platforms();
    const { deps, out, err } = harness(system, doFetch);
    const code = await runPut(
      options("--railway", "example-project", "--vercel", "example-site"),
      deps,
    );
    assert.equal(code, 1, failing);
    assert.equal(requests.length, 0, failing);
    assert.ok(
      [...out, ...err].some((line) => line.includes(`bw ${failing}: Request failed.`)),
      failing,
    );
    assert.match(
      err.join("\n"),
      failing === "sync" ? /Nothing was written/ : /it may already hold the new value/,
      failing,
    );
    assert.equal(system.clipboard, `${VALUE}\n`, "the key stays in the clipboard");
    assertNoLeak(system, out, err);
  }
});

test("one target failing: the others still get the key, exit 1, and the report says what is left", async () => {
  const system = systemWithCredentials();
  const { requests, doFetch } = platforms({
    "api.vercel.com": () => json({ error: { code: "forbidden", message: "Not authorized" } }, 403),
  });
  const { deps, out, err } = harness(system, doFetch);
  const code = await runPut(
    options(
      "--railway",
      "example-project",
      "--vercel",
      "example-site",
      "--cloudflare-pages",
      "example-pages:preview",
    ),
    deps,
  );
  assert.equal(code, 1);
  assert.deepEqual(out.slice(1), [
    "railway example-project@production: ok",
    "vercel example-site:production: error: Vercel: HTTP 403, forbidden: Not authorized",
    "cloudflare-pages example-pages:preview: ok",
  ]);
  assert.deepEqual(err, [
    "1 of 4 destinations failed.",
    "Already set to the new value: bitwarden, railway example-project@production, cloudflare-pages example-pages:preview.",
    "Still to set by hand: vercel example-site:production.",
    "The key is still in the clipboard.",
  ]);
  assert.ok(requests.some((request) => request.method === "PATCH"));
  assert.equal(system.clipboard, `${VALUE}\n`);
});

test("a second run edits the item and keeps the first value in its history", async () => {
  const system = systemWithCredentials();
  const { doFetch } = platforms();
  system.clipboard = "sk-example-first-value\n";
  assert.equal(
    await runPut(options("--railway", "example-project"), harness(system, doFetch).deps),
    0,
  );
  system.clipboard = `${VALUE}\n`;
  const { deps, out } = harness(system, doFetch);
  assert.equal(await runPut(options("--railway", "example-project@production"), deps), 0);
  assert.match(
    out[0] ?? "",
    /^bitwarden: ok, updated "EXAMPLE_KEY \(railway example-project@production\)"/,
  );
  const stored = system.items.filter((item) => item.name.startsWith("EXAMPLE_KEY"));
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.login?.password, VALUE);
  assert.equal(stored[0]?.passwordHistory?.[0]?.password, "sk-example-first-value");
});

test("only the credentials of the targets in use are read, and the environment overrides them", async () => {
  const system = systemWithCredentials();
  const { requests, doFetch } = platforms();
  const run = harness(system, doFetch);
  assert.equal(await runPut(options("--vercel", "example-site"), run.deps), 0);
  assert.deepEqual(
    system
      .bwCalls()
      .filter((call) => call.args[0] === "get")
      .map((call) => call.args[2]),
    ["keydrop: Vercel API token", "keydrop: Vercel team id"],
  );
  assert.equal(requests[0]?.headers.authorization, `Bearer ${TOKENS.vercel}`);

  const second = systemWithCredentials();
  const fetched = platforms();
  const { deps } = harness(second, fetched.doFetch, {
    env: {
      WAYLAND_DISPLAY: "wayland-0",
      KEYDROP_VERCEL_TOKEN: "vercel-token-from-env",
      KEYDROP_VERCEL_TEAM_ID: "team_example",
    },
  });
  assert.equal(await runPut(options("--vercel", "example-site"), deps), 0);
  assert.ok(!second.bwCalls().some((call) => call.args[0] === "get"));
  assert.equal(fetched.requests[0]?.headers.authorization, "Bearer vercel-token-from-env");
  assert.match(fetched.requests[0]?.url ?? "", /teamId=team_example/);
});

test("a missing platform credential stops before any write", async () => {
  const system = systemWithCredentials();
  system.items = system.items.filter((item) => item.name !== "keydrop: Railway API token");
  const { requests, doFetch } = platforms();
  const { deps, out, err } = harness(system, doFetch);
  assert.equal(await runPut(options("--railway", "example-project"), deps), 2);
  assert.deepEqual(out, []);
  assert.deepEqual(err, [
    'keydrop: no Bitwarden item "keydrop: Railway API token", and KEYDROP_RAILWAY_TOKEN is not set',
    "Nothing was written: no destination has the new value.",
  ]);
  assert.ok(!system.bwCalls().some((call) => ["create", "edit"].includes(call.args[0] ?? "")));
  assert.equal(requests.length, 0);
});

test("dry run prints the plan, calls no bw and sends no request", async () => {
  const system = systemWithCredentials();
  const { requests, doFetch } = platforms();
  const { deps, out, err } = harness(system, doFetch);
  const code = await runPut(
    options("--dry-run", "--railway", "example-project/api", "--vercel", "example-site"),
    deps,
  );
  assert.equal(code, 0);
  assert.deepEqual(out, [
    "dry run: nothing is written and no request is sent",
    `value: from the clipboard, ${VALUE.length} characters`,
    'bitwarden: item "EXAMPLE_KEY (railway example-project/api@production; vercel example-site:production)" in the folder "API keys"',
    "railway example-project/api@production: Railway project example-project, service api, environment production: service variable EXAMPLE_KEY",
    "vercel example-site:production: Vercel project example-site, production: sensitive environment variable EXAMPLE_KEY",
  ]);
  assert.deepEqual(
    system.calls.map((call) => call.command),
    ["wl-paste"],
  );
  assert.equal(requests.length, 0);
  assert.equal(system.clipboard, `${VALUE}\n`);
  assertNoLeak(system, out, err);
});

test("--prompt reads the key from the prompt and leaves the clipboard alone", async () => {
  const system = systemWithCredentials();
  system.clipboard = "something else";
  const { doFetch } = platforms();
  const questions: string[] = [];
  const { deps, out, err } = harness(system, doFetch, {
    prompt: async (question) => {
      questions.push(question);
      return VALUE;
    },
  });
  assert.equal(await runPut(options("--prompt"), deps), 0);
  assert.deepEqual(questions, ["Value of EXAMPLE_KEY: "]);
  assert.deepEqual(out, ['bitwarden: ok, created "EXAMPLE_KEY" in the folder "API keys"']);
  assert.ok(!system.calls.some((call) => call.command !== "bw"));
  assert.equal(system.clipboard, "something else");
  assertNoLeak(system, out, err);
});

test("an empty key is refused before anything else", async () => {
  const system = systemWithCredentials();
  system.clipboard = "\n";
  const { deps, err } = harness(system, platforms().doFetch);
  assert.equal(await runPut(options(), deps), 2);
  assert.deepEqual(err, ["keydrop: the clipboard gave an empty key; copy the key first"]);
  assert.deepEqual(system.bwCalls(), []);
});

test("--keep-clipboard leaves the key in the clipboard", async () => {
  const system = systemWithCredentials();
  const { deps, out } = harness(system, platforms().doFetch);
  assert.equal(await runPut(options("--keep-clipboard"), deps), 0);
  assert.equal(system.clipboard, `${VALUE}\n`);
  assert.ok(!out.includes("clipboard: cleared"));
});

test("a failed clipboard clear exits 1 and says the key is still in the clipboard", async () => {
  const system = systemWithCredentials();
  const { deps, out, err } = harness(system, platforms().doFetch, {
    run: async (command, args, runOptions) =>
      command === "wl-copy"
        ? { code: 1, stdout: "", stderr: "" }
        : system.run(command, args, runOptions),
  });
  assert.equal(await runPut(options(), deps), 1);
  assert.deepEqual(out, ['bitwarden: ok, created "EXAMPLE_KEY" in the folder "API keys"']);
  assert.deepEqual(err, [
    "clipboard: error: wl-copy exited with 1; the key is still in the clipboard",
  ]);
  assert.equal(system.clipboard, `${VALUE}\n`);
});

test("a platform without a known clipboard tool stops with exit 2 before anything runs", async () => {
  const system = systemWithCredentials();
  const { deps, out, err } = harness(system, platforms().doFetch, { platform: "win32" });
  assert.equal(await runPut(options(), deps), 2);
  assert.deepEqual(out, []);
  assert.deepEqual(err, ["keydrop: no clipboard command is known on win32; use --prompt"]);
  assert.deepEqual(system.calls, []);
});

test("the Bitwarden notes say where the key is set, when it was stored and when it expires", async () => {
  assert.equal(
    bitwardenNotes(
      options(
        "--railway",
        "example-project",
        "--cloudflare-pages",
        "example-pages:preview",
        "--expires",
        "2027-10-08",
        "--note",
        "Renew at https://example.com/keys.",
      ),
      NOW,
    ),
    [
      "Stored by keydrop on 2026-10-09.",
      "Set in:",
      "- Railway project example-project, environment production: shared variable EXAMPLE_KEY",
      "- Cloudflare Pages project example-pages, preview: secret EXAMPLE_KEY",
      "Expires on 2027-10-08.",
      "Note: Renew at https://example.com/keys.",
    ].join("\n"),
  );
  assert.equal(
    bitwardenNotes(options(), NOW),
    "Stored by keydrop on 2026-10-09.\nSet nowhere else: Bitwarden only.",
  );
});

test("--expires prints an entry in the expiry-watch format", async () => {
  const system = systemWithCredentials();
  const { deps, out } = harness(system, platforms().doFetch);
  const code = await runPut(
    options(
      "--railway",
      "example-project/api",
      "--expires",
      "2027-10-08",
      "--note",
      "Renew at https://example.com/keys.",
    ),
    deps,
  );
  assert.equal(code, 0);
  const header = out.findIndex((line) => line.startsWith("expiry-watch entry"));
  const entry = JSON.parse(out[header + 1] ?? "") as Record<string, string>;
  assert.deepEqual(Object.keys(entry), ["name", "expires", "where"]);
  assert.equal(entry.name, "EXAMPLE_KEY (railway example-project/api@production)");
  assert.equal(entry.expires, "2027-10-08");
  assert.ok(isDay(entry.expires ?? ""));
  assert.equal(
    entry.where,
    'Set by keydrop on 2026-10-09 in: Railway project example-project, service api, environment production: service variable EXAMPLE_KEY. Bitwarden item "EXAMPLE_KEY (railway example-project/api@production)" in the folder "API keys". Renew at https://example.com/keys. To replace it, copy the new key and run: keydrop put EXAMPLE_KEY --railway example-project/api@production --expires <new date>',
  );
});

test("the notes and the expiry-watch entry give the day in the local time zone", () => {
  const cases = [
    // 01:30 on 2 November in Bangkok (UTC+7), while it is still 1 November in UTC.
    { zone: "Asia/Bangkok", now: new Date("2026-11-01T18:30:00Z"), day: "2026-11-02" },
    // 23:30 on 1 November in Los Angeles (UTC-8), while it is already 2 November in UTC.
    { zone: "America/Los_Angeles", now: new Date("2026-11-02T07:30:00Z"), day: "2026-11-01" },
  ];
  const previous = process.env.TZ;
  try {
    for (const { zone, now, day } of cases) {
      process.env.TZ = zone;
      assert.equal(
        bitwardenNotes(options(), now),
        `Stored by keydrop on ${day}.\nSet nowhere else: Bitwarden only.`,
        zone,
      );
      assert.match(
        expiryEntry({ ...options(), expires: "2027-11-01" }, now).where,
        new RegExp(`^Stored by keydrop on ${day} in Bitwarden only\\.`),
        zone,
      );
    }
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, "TZ");
    else process.env.TZ = previous;
  }
});

test("the expiry-watch entry ends a note without a period with one", () => {
  const entry = expiryEntry({ ...options("--note", "Read-only key"), expires: "2027-10-08" }, NOW);
  assert.equal(
    entry.where,
    'Stored by keydrop on 2026-10-09 in Bitwarden only. Bitwarden item "EXAMPLE_KEY" in the folder "API keys". Read-only key. To replace it, copy the new key and run: keydrop put EXAMPLE_KEY --expires <new date>',
  );
});
