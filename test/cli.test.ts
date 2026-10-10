import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

const cli = join(import.meta.dirname, "..", "src", "cli.ts");

function keydrop(args: string[]) {
  // An empty PATH means no bw and no clipboard tool can be found.
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    input: "",
    env: { PATH: "" },
  });
}

test("--help prints the usage and exits 0", () => {
  const result = keydrop(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^usage: keydrop put <NAME>/);
});

test("a usage error exits 2 with the message and the usage on stderr", () => {
  const result = keydrop(["put", "EXAMPLE_KEY", "--railway"]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^keydrop: .*--railway/);
  assert.match(result.stderr, /usage: keydrop put/);
});

test("--prompt without a terminal stops with exit 2 before anything else", () => {
  const result = keydrop(["put", "EXAMPLE_KEY", "--prompt"]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "keydrop: cannot read the key from the prompt: --prompt needs an interactive terminal on stdin\n",
  );
});
