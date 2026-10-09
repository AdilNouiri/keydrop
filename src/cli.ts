#!/usr/bin/env node
import { type PutOptions, parsePutArgs, USAGE, UsageError } from "./args.ts";
import { runProcess } from "./process.ts";
import { runPut } from "./put.ts";
import { promptHidden } from "./value.ts";

let options: PutOptions | "help";
try {
  options = parsePutArgs(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`keydrop: ${error.message}\n\n${USAGE}`);
  process.exit(2);
}

if (options === "help") {
  console.log(USAGE);
} else {
  process.exitCode = await runPut(options, {
    run: runProcess,
    fetch: globalThis.fetch,
    env: process.env,
    platform: process.platform,
    now: new Date(),
    prompt: (question) => promptHidden(question, process.stdin, process.stderr),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
}
