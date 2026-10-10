import type { RunOptions, RunResult, Runner } from "../src/process.ts";

export interface Call {
  command: string;
  args: string[];
  input: string;
}

export interface VaultItem {
  id: string;
  name: string;
  folderId: string | null;
  notes?: string | null;
  login?: { username?: string | null; password?: string | null; [key: string]: unknown } | null;
  passwordHistory?: { lastUsedDate: string; password: string }[] | null;
  [key: string]: unknown;
}

function ok(stdout: string): RunResult {
  return { code: 0, stdout, stderr: "" };
}

function fail(stderr: string): RunResult {
  return { code: 1, stdout: "", stderr };
}

function decode(input: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(input, "base64").toString("utf8")) as Record<string, unknown>;
}

/**
 * Plays bw and the clipboard tools. bw keeps a vault in memory, refuses every call without
 * --nointeraction, and answers "Vault is locked." while the status is not unlocked.
 */
export class FakeSystem {
  status = "unlocked";
  folders: { id: string; name: string }[] = [];
  items: VaultItem[] = [];
  clipboard = "";
  /** `bw <verb> <object>` keys, such as "create item", that fail with the given stderr. */
  failures = new Map<string, string>();
  calls: Call[] = [];
  private nextId = 1;

  run: Runner = async (command: string, args: readonly string[], options: RunOptions = {}) => {
    const input = options.input ?? "";
    this.calls.push({ command, args: [...args], input });
    switch (command) {
      case "pbpaste":
      case "wl-paste":
        return ok(this.clipboard);
      case "xclip":
        if (args.includes("-o")) return ok(this.clipboard);
        this.clipboard = input;
        return ok("");
      case "pbcopy":
        this.clipboard = input;
        return ok("");
      case "wl-copy":
        this.clipboard = "";
        return ok("");
      case "bw":
        return this.bw(args, input);
      default:
        return fail(`unexpected command ${command}`);
    }
  };

  bwCalls(): Call[] {
    return this.calls.filter((call) => call.command === "bw");
  }

  private bw(all: readonly string[], input: string): RunResult {
    if (all.at(-1) !== "--nointeraction") return fail("bw was called without --nointeraction");
    const args = all.slice(0, -1);
    const key = args.slice(0, 2).join(" ");
    const failure = this.failures.get(key);
    if (failure !== undefined) return fail(failure);
    if (key === "status") return ok(JSON.stringify({ status: this.status }));
    if (this.status !== "unlocked") return fail("Vault is locked.");
    switch (key) {
      case "sync":
        return ok("Syncing complete.");
      case "list folders":
        return ok(JSON.stringify([...this.folders, { id: null, name: "No Folder" }]));
      case "create folder": {
        const folder = { id: `folder-${this.nextId++}`, name: String(decode(input).name) };
        this.folders.push(folder);
        return ok(JSON.stringify(folder));
      }
      case "list items": {
        const folderId = args[args.indexOf("--folderid") + 1];
        return ok(JSON.stringify(this.items.filter((item) => item.folderId === folderId)));
      }
      case "create item": {
        const item = { ...decode(input), id: `item-${this.nextId++}` } as VaultItem;
        this.items.push(item);
        return ok(JSON.stringify(item));
      }
      case "edit item": {
        const index = this.items.findIndex((item) => item.id === args[2]);
        if (index === -1) return fail("Not found.");
        const item = { ...decode(input), id: args[2] } as VaultItem;
        this.items[index] = item;
        return ok(JSON.stringify(item));
      }
      case "get password": {
        const search = String(args[2]).toLowerCase();
        const found = this.items.filter((item) => item.name.toLowerCase().includes(search));
        if (found.length === 0) return fail("Not found.");
        if (found.length > 1) return fail("More than one result was found.");
        return ok(`${found[0]?.login?.password ?? ""}\n`);
      }
      default:
        return fail(`unexpected bw call: ${args.join(" ")}`);
    }
  }
}

export interface Request {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Route = (request: Request) => Response | Promise<Response>;

/** A fetch that records every request and answers through the route. */
export function fakeFetch(route: Route): { requests: Request[]; doFetch: typeof fetch } {
  const requests: Request[] = [];
  const doFetch: typeof fetch = async (input, init) => {
    const text = typeof init?.body === "string" ? init.body : undefined;
    const request: Request = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: text === undefined ? undefined : JSON.parse(text),
    };
    requests.push(request);
    return route(request);
  };
  return { requests, doFetch };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
