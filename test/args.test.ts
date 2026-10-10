import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeTarget,
  isDay,
  itemName,
  type PutOptions,
  parsePages,
  parsePutArgs,
  parseRailway,
  parseVercel,
  targetLabel,
  UsageError,
} from "../src/args.ts";

function put(...args: string[]): PutOptions {
  const options = parsePutArgs(["put", "EXAMPLE_KEY", ...args]);
  assert.notEqual(options, "help");
  return options as PutOptions;
}

test("a Railway target defaults to the production environment and a shared variable", () => {
  assert.deepEqual(parseRailway("example-project"), {
    platform: "railway",
    project: "example-project",
    environment: "production",
  });
  assert.deepEqual(parseRailway("example-project/api@staging"), {
    platform: "railway",
    project: "example-project",
    service: "api",
    environment: "staging",
  });
  assert.deepEqual(parseRailway("example-project@staging"), {
    platform: "railway",
    project: "example-project",
    environment: "staging",
  });
});

test("a malformed Railway target is a usage error", () => {
  for (const spec of ["", "/api", "example-project/", "example-project@", "a/b/c", "@staging"]) {
    assert.throws(() => parseRailway(spec), UsageError, spec);
  }
});

test("a Vercel target defaults to production and keeps its targets in a fixed order", () => {
  assert.deepEqual(parseVercel("example-project").targets, ["production"]);
  assert.deepEqual(parseVercel("example-project:development,production,preview").targets, [
    "production",
    "preview",
    "development",
  ]);
  assert.deepEqual(parseVercel("example-project:preview,preview").targets, ["preview"]);
  for (const spec of ["", ":production", "example-project:", "example-project:staging"]) {
    assert.throws(() => parseVercel(spec), UsageError, spec);
  }
});

test("a Cloudflare Pages target is production or preview", () => {
  assert.equal(parsePages("example-project").environment, "production");
  assert.equal(parsePages("example-project:preview").environment, "preview");
  for (const spec of ["", ":preview", "example-project:development", "example-project:"]) {
    assert.throws(() => parsePages(spec), UsageError, spec);
  }
});

test("targets are repeatable, mixed, and a repeated target counts once", () => {
  const options = put(
    "--railway",
    "example-project/api",
    "--railway",
    "example-project",
    "--vercel",
    "example-site:production,preview",
    "--cloudflare-pages",
    "example-pages:preview",
    "--railway",
    "example-project/api@production",
  );
  assert.deepEqual(options.targets.map(targetLabel), [
    "railway example-project/api@production",
    "railway example-project@production",
    "vercel example-site:production,preview",
    "cloudflare-pages example-pages:preview",
  ]);
});

test("zero targets means Bitwarden only, and the flags default to off", () => {
  assert.deepEqual(put(), {
    name: "EXAMPLE_KEY",
    targets: [],
    prompt: false,
    keepClipboard: false,
    dryRun: false,
  });
});

test("the options are read", () => {
  const options = put(
    "--expires",
    "2027-10-08",
    "--note",
    "renew at https://example.com/keys",
    "--prompt",
    "--keep-clipboard",
    "--dry-run",
  );
  assert.equal(options.expires, "2027-10-08");
  assert.equal(options.note, "renew at https://example.com/keys");
  assert.deepEqual([options.prompt, options.keepClipboard, options.dryRun], [true, true, true]);
});

test("usage errors: command, name, expiry date, unknown flag, missing flag value", () => {
  const cases: [string[], RegExp][] = [
    [[], /unknown command: \(none\)/],
    [["get", "EXAMPLE_KEY"], /unknown command: get/],
    [["put"], /exactly one NAME/],
    [["put", "A", "B"], /exactly one NAME/],
    [["put", "1KEY"], /NAME must be/],
    [["put", "EXAMPLE-KEY"], /NAME must be/],
    [["put", "EXAMPLE_KEY", "--expires", "2027-02-30"], /--expires must be a date/],
    [["put", "EXAMPLE_KEY", "--expires", "8 October 2027"], /--expires must be a date/],
    [["put", "EXAMPLE_KEY", "--value", "x"], /Unknown option '--value'/],
    [["put", "EXAMPLE_KEY", "--railway"], /--railway/],
  ];
  for (const [argv, message] of cases) {
    assert.throws(
      () => parsePutArgs(argv),
      (error: unknown) => {
        assert.ok(error instanceof UsageError, argv.join(" "));
        assert.match(error.message, message);
        return true;
      },
    );
  }
  assert.equal(parsePutArgs(["--help"]), "help");
});

test("isDay accepts only real dates written YYYY-MM-DD", () => {
  assert.equal(isDay("2028-02-29"), true);
  assert.equal(isDay("2027-02-29"), false);
  assert.equal(isDay("2027-10-8"), false);
});

test("the item name is NAME, then the sorted target labels with every default written out", () => {
  assert.equal(itemName("EXAMPLE_KEY", []), "EXAMPLE_KEY");
  const a = put("--vercel", "example-site", "--railway", "example-project/api");
  const b = put(
    "--railway",
    "example-project/api@production",
    "--vercel",
    "example-site:production",
  );
  const expected =
    "EXAMPLE_KEY (railway example-project/api@production; vercel example-site:production)";
  assert.equal(itemName("EXAMPLE_KEY", a.targets), expected);
  assert.equal(itemName("EXAMPLE_KEY", b.targets), expected);
});

test("each target is written out for the Bitwarden notes", () => {
  const options = put(
    "--railway",
    "example-project/api",
    "--railway",
    "example-project@staging",
    "--vercel",
    "example-site:production,preview",
    "--cloudflare-pages",
    "example-pages",
  );
  assert.deepEqual(
    options.targets.map((target) => describeTarget(target, "EXAMPLE_KEY")),
    [
      "Railway project example-project, service api, environment production: service variable EXAMPLE_KEY",
      "Railway project example-project, environment staging: shared variable EXAMPLE_KEY",
      "Vercel project example-site, production and preview: sensitive environment variable EXAMPLE_KEY",
      "Cloudflare Pages project example-pages, production: secret EXAMPLE_KEY",
    ],
  );
});
