import { stripVTControlCharacters } from "node:util";
import type { RunResult, Runner } from "./process.ts";
import { stripOneNewline } from "./value.ts";

export const FOLDER = "API keys";

export interface StoredKey {
  itemName: string;
  username: string;
  password: string;
  notes: string;
}

export interface Bitwarden {
  /** `unlocked`, `locked` or `unauthenticated`, as `bw status` reports it. */
  status(): Promise<string>;
  sync(): Promise<void>;
  /** The password of the one item matching this name, or undefined when none matches. */
  readPassword(itemName: string): Promise<string | undefined>;
  /** Creates the login item in the folder, or edits the item of the same name there. */
  store(key: StoredKey, now: Date): Promise<"created" | "updated">;
}

interface Folder {
  id: string | null;
  name: string;
}

interface PasswordHistoryEntry {
  lastUsedDate: string;
  password: string;
}

interface Item {
  id: string;
  name: string;
  login?: Record<string, unknown> | null;
  passwordHistory?: PasswordHistoryEntry[] | null;
}

/** The form `bw encode` produces: the JSON text in UTF-8, as base64. */
export function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

function detail(result: RunResult): string {
  return stripVTControlCharacters(result.stderr).trim() || `exit code ${result.code}`;
}

function parseOutput<T>(text: string, command: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    // The parser's message quotes the output, which can hold passwords of other items.
    throw new Error(`bw ${command}: the output is not JSON`);
  }
}

export function createBitwarden(run: Runner): Bitwarden {
  // Without --nointeraction, a locked vault makes bw ask for the master password.
  const exec = (args: string[], input?: string) =>
    run("bw", [...args, "--nointeraction"], input === undefined ? {} : { input });

  async function bw(args: string[], input?: string): Promise<string> {
    const result = await exec(args, input);
    if (result.code !== 0) throw new Error(`bw ${args.slice(0, 2).join(" ")}: ${detail(result)}`);
    return result.stdout;
  }

  async function folderId(): Promise<string> {
    const folders = parseOutput<Folder[]>(await bw(["list", "folders"]), "list folders").filter(
      (folder) => folder.name === FOLDER,
    );
    if (folders.length > 1) throw new Error(`several Bitwarden folders are named "${FOLDER}"`);
    const existing = folders[0]?.id;
    if (existing) return existing;
    const created = parseOutput<Folder>(
      await bw(["create", "folder"], encode({ name: FOLDER })),
      "create folder",
    );
    if (!created.id) throw new Error("bw create folder: no id in the output");
    return created.id;
  }

  return {
    async status() {
      return String(parseOutput<{ status?: unknown }>(await bw(["status"]), "status").status);
    },

    async sync() {
      await bw(["sync"]);
    },

    async readPassword(itemName) {
      const result = await exec(["get", "password", itemName]);
      if (result.code !== 0) {
        if (detail(result) === "Not found.") return undefined;
        throw new Error(`bw get password "${itemName}": ${detail(result)}`);
      }
      const password = stripOneNewline(result.stdout);
      if (password === "") throw new Error(`Bitwarden item "${itemName}" has an empty password`);
      return password;
    },

    async store(key, now) {
      const folder = await folderId();
      const items = parseOutput<Item[]>(
        await bw(["list", "items", "--folderid", folder]),
        "list items",
      ).filter((item) => item.name === key.itemName);
      if (items.length > 1) {
        throw new Error(`several items are named "${key.itemName}" in the folder "${FOLDER}"`);
      }
      const existing = items[0];
      if (existing === undefined) {
        const item = {
          type: 1,
          folderId: folder,
          name: key.itemName,
          notes: key.notes,
          favorite: false,
          fields: [],
          reprompt: 0,
          login: { uris: [], username: key.username, password: key.password, totp: null },
        };
        await bw(["create", "item"], encode(item));
        return "created";
      }
      const previous = existing.login?.password;
      const history = existing.passwordHistory ?? [];
      const edited = {
        ...existing,
        notes: key.notes,
        login: { ...existing.login, username: key.username, password: key.password },
        // bw edit replaces the item. Depending on the client's code path it either rebuilds the
        // history from the stored item or keeps the history sent here, so the old value goes in.
        passwordHistory:
          typeof previous === "string" && previous !== "" && previous !== key.password
            ? [{ lastUsedDate: now.toISOString(), password: previous }, ...history]
            : history,
      };
      await bw(["edit", "item", existing.id], encode(edited));
      return "updated";
    },
  };
}
