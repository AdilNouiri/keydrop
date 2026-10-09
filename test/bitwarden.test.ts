import assert from "node:assert/strict";
import { test } from "node:test";
import { createBitwarden, FOLDER, type StoredKey } from "../src/bitwarden.ts";
import { FakeSystem } from "./fakes.ts";

const VALUE = "sk-example-new-0123456789abcdef";
const NOW = new Date("2026-10-09T08:00:00Z");

function key(overrides: Partial<StoredKey> = {}): StoredKey {
  return {
    itemName: "EXAMPLE_KEY (railway example-project@production)",
    username: "EXAMPLE_KEY",
    password: VALUE,
    notes: "Stored by keydrop on 2026-10-09.",
    ...overrides,
  };
}

function decoded(input: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(input, "base64").toString("utf8")) as Record<string, unknown>;
}

function assertValueOnlyOnStdin(system: FakeSystem) {
  for (const call of system.calls) {
    assert.ok(!call.args.some((arg) => arg.includes(VALUE)), `value in argv: ${call.args}`);
  }
}

test("the first store creates the folder, then a login item in it", async () => {
  const system = new FakeSystem();
  assert.equal(await createBitwarden(system.run).store(key(), NOW), "created");

  assert.deepEqual(system.folders, [{ id: "folder-1", name: FOLDER }]);
  assert.deepEqual(system.items, [
    {
      id: "item-2",
      type: 1,
      folderId: "folder-1",
      name: "EXAMPLE_KEY (railway example-project@production)",
      notes: "Stored by keydrop on 2026-10-09.",
      favorite: false,
      fields: [],
      reprompt: 0,
      login: { uris: [], username: "EXAMPLE_KEY", password: VALUE, totp: null },
    },
  ]);
  assert.deepEqual(
    system.bwCalls().map((call) => call.args),
    [
      ["list", "folders", "--nointeraction"],
      ["create", "folder", "--nointeraction"],
      ["list", "items", "--folderid", "folder-1", "--nointeraction"],
      ["create", "item", "--nointeraction"],
    ],
  );
  const create = system.bwCalls().at(-1);
  assert.equal((decoded(create?.input ?? "").login as { password: string }).password, VALUE);
  assertValueOnlyOnStdin(system);
});

test("a second store edits the item and keeps the old value in the password history", async () => {
  const system = new FakeSystem();
  system.folders.push({ id: "folder-a", name: FOLDER });
  const older = { lastUsedDate: "2026-01-01T00:00:00.000Z", password: "sk-oldest" };
  system.items.push({
    id: "item-a",
    folderId: "folder-a",
    name: key().itemName,
    notes: "old notes",
    favorite: true,
    fields: [{ name: "kept", value: "yes", type: 0 }],
    login: { uris: [{ uri: "https://example.com" }], username: "EXAMPLE_KEY", password: "sk-old" },
    passwordHistory: [older],
  });

  assert.equal(
    await createBitwarden(system.run).store(key({ notes: "new notes" }), NOW),
    "updated",
  );

  assert.deepEqual(
    system.bwCalls().map((call) => call.args.slice(0, 3)),
    [
      ["list", "folders", "--nointeraction"],
      ["list", "items", "--folderid"],
      ["edit", "item", "item-a"],
    ],
  );
  assert.deepEqual(system.items, [
    {
      id: "item-a",
      folderId: "folder-a",
      name: key().itemName,
      notes: "new notes",
      favorite: true,
      fields: [{ name: "kept", value: "yes", type: 0 }],
      login: { uris: [{ uri: "https://example.com" }], username: "EXAMPLE_KEY", password: VALUE },
      passwordHistory: [{ lastUsedDate: "2026-10-09T08:00:00.000Z", password: "sk-old" }, older],
    },
  ]);
  assertValueOnlyOnStdin(system);
});

test("storing the same value again adds nothing to the history", async () => {
  const system = new FakeSystem();
  system.folders.push({ id: "folder-a", name: FOLDER });
  system.items.push({
    id: "item-a",
    folderId: "folder-a",
    name: key().itemName,
    login: { username: "EXAMPLE_KEY", password: VALUE },
    passwordHistory: null,
  });
  assert.equal(await createBitwarden(system.run).store(key(), NOW), "updated");
  assert.deepEqual(system.items[0]?.passwordHistory, []);
});

test("an item of the same name in another folder is left alone", async () => {
  const system = new FakeSystem();
  system.folders.push({ id: "folder-a", name: FOLDER }, { id: "folder-b", name: "Other" });
  system.items.push({
    id: "item-b",
    folderId: "folder-b",
    name: key().itemName,
    login: { password: "sk-other" },
  });
  assert.equal(await createBitwarden(system.run).store(key(), NOW), "created");
  assert.equal(system.items.length, 2);
  assert.equal(system.items[0]?.login?.password, "sk-other");
});

test("two items of the same name in the folder stop the store before any write", async () => {
  const system = new FakeSystem();
  system.folders.push({ id: "folder-a", name: FOLDER });
  for (const id of ["item-a", "item-b"]) {
    system.items.push({ id, folderId: "folder-a", name: key().itemName, login: {} });
  }
  await assert.rejects(
    createBitwarden(system.run).store(key(), NOW),
    /several items are named "EXAMPLE_KEY \(railway example-project@production\)"/,
  );
  assert.ok(!system.bwCalls().some((call) => ["create", "edit"].includes(call.args[0] ?? "")));
});

test("a failed bw command is an error with its message", async () => {
  const system = new FakeSystem();
  system.failures.set("create item", "\u001b[91mThe request failed.\u001b[39m\n");
  await assert.rejects(
    createBitwarden(system.run).store(key(), NOW),
    /^Error: bw create item: The request failed\.$/,
  );
});

test("output that is not JSON is reported without quoting it", async () => {
  const run = async () => ({ code: 0, stdout: `[{"password":"${VALUE}"`, stderr: "" });
  await assert.rejects(createBitwarden(run).store(key(), NOW), (error: Error) => {
    assert.equal(error.message, "bw list folders: the output is not JSON");
    return true;
  });
});

test("status and sync", async () => {
  const system = new FakeSystem();
  system.status = "locked";
  const bitwarden = createBitwarden(system.run);
  assert.equal(await bitwarden.status(), "locked");
  await assert.rejects(bitwarden.sync(), /^Error: bw sync: Vault is locked\.$/);
});

test("readPassword returns the password, undefined when no item matches, and fails otherwise", async () => {
  const system = new FakeSystem();
  system.items.push(
    { id: "a", folderId: null, name: "keydrop: Example API token", login: { password: "tok" } },
    { id: "b", folderId: null, name: "keydrop: Twin", login: { password: "x" } },
    { id: "c", folderId: null, name: "keydrop: Twin copy", login: { password: "y" } },
    { id: "d", folderId: null, name: "keydrop: Empty", login: { password: "" } },
  );
  const bitwarden = createBitwarden(system.run);
  assert.equal(await bitwarden.readPassword("keydrop: Example API token"), "tok");
  assert.equal(await bitwarden.readPassword("keydrop: Missing"), undefined);
  await assert.rejects(bitwarden.readPassword("keydrop: Twin"), /More than one result/);
  await assert.rejects(bitwarden.readPassword("keydrop: Empty"), /has an empty password/);
  assert.deepEqual(system.bwCalls()[0]?.args, [
    "get",
    "password",
    "keydrop: Example API token",
    "--nointeraction",
  ]);
});
