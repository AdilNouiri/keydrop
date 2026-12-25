import {
  describeTarget,
  itemName,
  type PutOptions,
  type Target,
  targetLabel,
  targetSpec,
} from "./args.ts";
import { createBitwarden, FOLDER } from "./bitwarden.ts";
import { setPagesSecret } from "./cloudflare.ts";
import { type Credentials, loadCredentials, MissingCredential } from "./credentials.ts";
import type { Runner } from "./process.ts";
import { setRailwayVariable } from "./railway.ts";
import { clearClipboard, clipboardCommands, readClipboard, stripOneNewline } from "./value.ts";
import { setVercelVariable } from "./vercel.ts";

export interface PutDeps {
  run: Runner;
  fetch: typeof fetch;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  now: Date;
  /** Reads the key from a prompt that does not echo it. */
  prompt: (question: string) => Promise<string>;
  out: (text: string) => void;
  err: (text: string) => void;
}

/** The entry a reminder job can read: what expires, when, and where to act. */
export interface ExpiryEntry {
  name: string;
  expires: string;
  where: string;
}

const NOTHING_WRITTEN = "Nothing was written: no destination has the new value.";

function day(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const date = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${date}`;
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}

function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

function flag(target: Target): string {
  return `--${target.platform} ${shellWord(targetSpec(target))}`;
}

export function bitwardenNotes(options: PutOptions, now: Date): string {
  const lines = [`Stored by keydrop on ${day(now)}.`];
  if (options.targets.length === 0) lines.push("Set nowhere else: Bitwarden only.");
  else lines.push("Set in:", ...options.targets.map((t) => `- ${describeTarget(t, options.name)}`));
  if (options.expires !== undefined) lines.push(`Expires on ${options.expires}.`);
  if (options.note !== undefined) lines.push(`Note: ${options.note}`);
  return lines.join("\n");
}

export function expiryEntry(options: PutOptions & { expires: string }, now: Date): ExpiryEntry {
  const name = itemName(options.name, options.targets);
  const rerun = ["keydrop put", options.name, ...options.targets.map(flag), "--expires <new date>"];
  const where = [
    options.targets.length === 0
      ? `Stored by keydrop on ${day(now)} in Bitwarden only.`
      : `Set by keydrop on ${day(now)} in: ${options.targets.map((t) => describeTarget(t, options.name)).join("; ")}.`,
    `Bitwarden item "${name}" in the folder "${FOLDER}".`,
    ...(options.note === undefined
      ? []
      : [/[.!?]$/.test(options.note) ? options.note : `${options.note}.`]),
    `To replace it, copy the new key and run: ${rerun.join(" ")}`,
  ];
  return { name, expires: options.expires, where: where.join(" ") };
}

function lockedMessage(status: string): string {
  const command = status === "unauthenticated" ? "login" : "unlock";
  return [
    `bitwarden: the vault is not unlocked (bw status: ${status}). ${NOTHING_WRITTEN}`,
    "Run these in this shell, then run keydrop again:",
    `  bw ${command}`,
    `  export BW_SESSION="..."   (the export line that bw ${command} prints, with its session key)`,
  ].join("\n");
}

function loaded<T>(credentials: T | undefined, platform: string): T {
  if (credentials === undefined) throw new Error(`no ${platform} credentials were loaded`);
  return credentials;
}

function setTarget(
  target: Target,
  credentials: Credentials,
  doFetch: typeof fetch,
  name: string,
  value: string,
): Promise<void> {
  switch (target.platform) {
    case "railway":
      return setRailwayVariable(
        doFetch,
        loaded(credentials.railway, "Railway"),
        target,
        name,
        value,
      );
    case "vercel":
      return setVercelVariable(doFetch, loaded(credentials.vercel, "Vercel"), target, name, value);
    case "cloudflare-pages":
      return setPagesSecret(
        doFetch,
        loaded(credentials.cloudflare, "Cloudflare"),
        target,
        name,
        value,
      );
  }
}

/**
 * Runs `keydrop put` and returns the exit code: 0 when every destination has the new value;
 * 1 when a command or a request failed; 2 when keydrop stopped before writing anything because
 * something must be set up first (no key, a locked vault, a missing credential).
 */
export async function runPut(options: PutOptions, deps: PutDeps): Promise<number> {
  const secrets: string[] = [];
  // Longest first: a shorter secret replaced inside a longer one would leave the rest printed.
  const redact = (text: string) =>
    [...secrets]
      .sort((a, b) => b.length - a.length)
      .reduce((result, secret) => result.replaceAll(secret, "[redacted]"), text);
  const out = (text: string) => deps.out(redact(text));
  const err = (text: string) => deps.err(redact(text));
  try {
    return await put(options, deps, secrets, out, err);
  } catch (error) {
    err(`keydrop: ${messageOf(error)}`);
    return 1;
  }
}

async function put(
  options: PutOptions,
  deps: PutDeps,
  secrets: string[],
  out: (text: string) => void,
  err: (text: string) => void,
): Promise<number> {
  const clipboard = options.prompt ? undefined : clipboardCommands(deps.platform, deps.env);
  if (!options.prompt && clipboard === undefined) {
    err(`keydrop: no clipboard command is known on ${deps.platform}; use --prompt`);
    return 2;
  }
  const source = clipboard === undefined ? "the prompt" : "the clipboard";
  let value: string;
  try {
    value = stripOneNewline(
      clipboard === undefined
        ? await deps.prompt(`Value of ${options.name}: `)
        : await readClipboard(deps.run, clipboard),
    );
  } catch (error) {
    err(`keydrop: cannot read the key from ${source}: ${messageOf(error)}`);
    return 2;
  }
  if (value === "") {
    err(`keydrop: ${source} gave an empty key; copy the key first`);
    return 2;
  }
  secrets.push(value);

  const item = itemName(options.name, options.targets);
  if (options.dryRun) {
    out(`dry run: nothing is written and no request is sent`);
    out(`value: from ${source}, ${value.length} characters`);
    out(`bitwarden: item "${item}" in the folder "${FOLDER}"`);
    for (const target of options.targets) {
      out(`${targetLabel(target)}: ${describeTarget(target, options.name)}`);
    }
    if (options.expires !== undefined) {
      const entry = expiryEntry({ ...options, expires: options.expires }, deps.now);
      out(`expiry-watch entry:\n${JSON.stringify(entry, null, 2)}`);
    }
    return 0;
  }

  const bitwarden = createBitwarden(deps.run);
  let credentials: Credentials;
  try {
    const status = await bitwarden.status();
    if (status !== "unlocked") {
      err(lockedMessage(status));
      return 2;
    }
    await bitwarden.sync();
    credentials = await loadCredentials(options.targets, deps.env, bitwarden);
  } catch (error) {
    err(`keydrop: ${messageOf(error)}`);
    err(NOTHING_WRITTEN);
    return error instanceof MissingCredential ? 2 : 1;
  }
  for (const platform of Object.values(credentials)) if (platform) secrets.push(platform.token);

  try {
    const result = await bitwarden.store(
      {
        itemName: item,
        username: options.name,
        password: value,
        notes: bitwardenNotes(options, deps.now),
      },
      deps.now,
    );
    out(`bitwarden: ok, ${result} "${item}" in the folder "${FOLDER}"`);
  } catch (error) {
    out(`bitwarden: error: ${messageOf(error)}`);
    err(
      `Bitwarden failed, so no target was set. Check "${item}" in Bitwarden: it may already hold the new value.`,
    );
    return 1;
  }

  const done = ["bitwarden"];
  const failed: string[] = [];
  for (const target of options.targets) {
    const label = targetLabel(target);
    try {
      await setTarget(target, credentials, deps.fetch, options.name, value);
      out(`${label}: ok`);
      done.push(label);
    } catch (error) {
      out(`${label}: error: ${messageOf(error)}`);
      failed.push(label);
    }
  }

  if (options.expires !== undefined) {
    const entry = expiryEntry({ ...options, expires: options.expires }, deps.now);
    out(`expiry-watch entry, for a reminder job of your own:`);
    out(JSON.stringify(entry, null, 2));
  }

  if (failed.length > 0) {
    err(`${failed.length} of ${done.length + failed.length} destinations failed.`);
    err(`Already set to the new value: ${done.join(", ")}.`);
    err(`Still to set by hand: ${failed.join(", ")}.`);
    if (clipboard !== undefined) err("The key is still in the clipboard.");
    return 1;
  }
  if (clipboard !== undefined && !options.keepClipboard) {
    try {
      await clearClipboard(deps.run, clipboard);
      out("clipboard: cleared");
    } catch (error) {
      err(`clipboard: error: ${messageOf(error)}; the key is still in the clipboard`);
      return 1;
    }
  }
  return 0;
}
