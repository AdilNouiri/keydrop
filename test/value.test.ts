import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { type RunOptions, runProcess } from "../src/process.ts";
import {
  clearClipboard,
  clipboardCommands,
  type PromptInput,
  promptHidden,
  readClipboard,
  stripOneNewline,
} from "../src/value.ts";

test("the clipboard is read with pbpaste, wl-paste under Wayland, xclip otherwise", () => {
  assert.deepEqual(clipboardCommands("darwin", {})?.paste, { command: "pbpaste", args: [] });
  assert.deepEqual(clipboardCommands("linux", { WAYLAND_DISPLAY: "wayland-0" })?.paste, {
    command: "wl-paste",
    args: ["--no-newline"],
  });
  assert.deepEqual(clipboardCommands("linux", { DISPLAY: ":0" })?.paste, {
    command: "xclip",
    args: ["-selection", "clipboard", "-o"],
  });
  assert.equal(clipboardCommands("win32", {}), undefined);
});

test("clearing writes an empty text with pbcopy or xclip, and uses wl-copy --clear", async () => {
  const calls: { command: string; args: readonly string[]; options?: RunOptions }[] = [];
  const run = async (command: string, args: readonly string[], options?: RunOptions) => {
    calls.push({ command, args, ...(options ? { options } : {}) });
    return { code: 0, stdout: "", stderr: "" };
  };
  for (const [platform, env] of [
    ["darwin", {}],
    ["linux", { WAYLAND_DISPLAY: "wayland-0" }],
    ["linux", {}],
  ] as const) {
    const commands = clipboardCommands(platform, env);
    assert.ok(commands);
    await clearClipboard(run, commands);
  }
  assert.deepEqual(calls, [
    { command: "pbcopy", args: [], options: { input: "", ignoreOutput: true } },
    { command: "wl-copy", args: ["--clear"], options: { input: "", ignoreOutput: true } },
    {
      command: "xclip",
      args: ["-selection", "clipboard", "-i"],
      options: { input: "", ignoreOutput: true },
    },
  ]);
});

test("a failing clipboard tool is an error with its message", async () => {
  const commands = clipboardCommands("linux", { WAYLAND_DISPLAY: "wayland-0" });
  assert.ok(commands);
  const run = async () => ({ code: 1, stdout: "", stderr: "Nothing is copied\n" });
  await assert.rejects(
    readClipboard(run, commands),
    /^Error: wl-paste exited with 1: Nothing is copied$/,
  );
  await assert.rejects(clearClipboard(run, commands), /^Error: wl-copy exited with 1$/);
});

test("only one trailing newline is stripped", () => {
  assert.equal(stripOneNewline("abc\n"), "abc");
  assert.equal(stripOneNewline("abc\r\n"), "abc");
  assert.equal(stripOneNewline("abc\n\n"), "abc\n");
  assert.equal(stripOneNewline(" abc "), " abc ");
  assert.equal(stripOneNewline("\n"), "");
});

class FakeTerminal extends EventEmitter implements PromptInput {
  isTTY = true;
  rawModes: boolean[] = [];
  paused = false;
  setRawMode = (mode: boolean) => {
    this.rawModes.push(mode);
    return this;
  };
  setEncoding() {
    return this;
  }
  resume() {
    this.paused = false;
    return this;
  }
  pause() {
    this.paused = true;
    return this;
  }
}

function capture() {
  const written: string[] = [];
  return { written, output: { write: (text: string) => written.push(text) } };
}

test("the hidden prompt reads in raw mode, echoes nothing and handles Backspace", async () => {
  const terminal = new FakeTerminal();
  const { written, output } = capture();
  const answer = promptHidden("Value of EXAMPLE_KEY: ", terminal, output);
  terminal.emit("data", "sk-exampXX");
  terminal.emit("data", "\u007f\u007fle-value\r");
  assert.equal(await answer, "sk-example-value");
  assert.deepEqual(written, ["Value of EXAMPLE_KEY: ", "\n"]);
  assert.deepEqual(terminal.rawModes, [true, false]);
  assert.equal(terminal.paused, true);
  assert.equal(terminal.listenerCount("data"), 0);
});

test("the prompt refuses a paste of several lines and accepts a trailing newline", async () => {
  const several = new FakeTerminal();
  const refused = promptHidden("? ", several, capture().output);
  several.emit("data", "first line\nsecond line\n");
  await assert.rejects(refused, /takes one line/);
  assert.deepEqual(several.rawModes, [true, false]);

  const one = new FakeTerminal();
  const accepted = promptHidden("? ", one, capture().output);
  one.emit("data", "only line\r\n");
  assert.equal(await accepted, "only line");
});

test("Ctrl-C cancels the prompt and restores the terminal", async () => {
  const terminal = new FakeTerminal();
  const answer = promptHidden("? ", terminal, capture().output);
  terminal.emit("data", "abc\u0003");
  await assert.rejects(answer, /cancelled at the prompt/);
  assert.deepEqual(terminal.rawModes, [true, false]);
});

test("the prompt refuses a stdin that is not a terminal", async () => {
  const terminal = new FakeTerminal();
  terminal.isTTY = false;
  await assert.rejects(
    promptHidden("? ", terminal, capture().output),
    /needs an interactive terminal/,
  );
  assert.deepEqual(terminal.rawModes, []);
});

test("a child process receives its input on stdin and reports its exit code", async () => {
  const script =
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(s.toUpperCase());process.stderr.write('done');process.exit(3)})";
  const result = await runProcess(process.execPath, ["-e", script], { input: "from stdin" });
  assert.deepEqual(result, { code: 3, stdout: "FROM STDIN", stderr: "done" });
});

test("a missing command is an error naming it", async () => {
  await assert.rejects(
    runProcess("keydrop-no-such-command", []),
    /^Error: cannot run keydrop-no-such-command: /,
  );
});
