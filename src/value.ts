import type { Runner } from "./process.ts";

export interface Command {
  command: string;
  args: string[];
}

export interface ClipboardCommands {
  paste: Command;
  clear: Command;
}

export function clipboardCommands(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ClipboardCommands | undefined {
  if (platform === "darwin") {
    return { paste: { command: "pbpaste", args: [] }, clear: { command: "pbcopy", args: [] } };
  }
  if (platform !== "linux") return undefined;
  if (env.WAYLAND_DISPLAY) {
    return {
      paste: { command: "wl-paste", args: ["--no-newline"] },
      clear: { command: "wl-copy", args: ["--clear"] },
    };
  }
  return {
    paste: { command: "xclip", args: ["-selection", "clipboard", "-o"] },
    clear: { command: "xclip", args: ["-selection", "clipboard", "-i"] },
  };
}

export async function readClipboard(run: Runner, commands: ClipboardCommands): Promise<string> {
  const { command, args } = commands.paste;
  const result = await run(command, args);
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    throw new Error(`${command} exited with ${result.code}${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}

/** Replaces the clipboard with an empty text, or clears it where the tool can. */
export async function clearClipboard(run: Runner, commands: ClipboardCommands): Promise<void> {
  const { command, args } = commands.clear;
  // xclip forks a process that keeps serving the selection, holding any output pipe open.
  const result = await run(command, args, { input: "", ignoreOutput: true });
  if (result.code !== 0) throw new Error(`${command} exited with ${result.code}`);
}

export function stripOneNewline(text: string): string {
  if (text.endsWith("\r\n")) return text.slice(0, -2);
  if (text.endsWith("\n")) return text.slice(0, -1);
  return text;
}

/** The part of a terminal's stdin that the hidden prompt uses. */
export interface PromptInput {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  removeListener(event: "data", listener: (chunk: string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

/**
 * Reads one line from the terminal in raw mode, so nothing typed or pasted is echoed.
 * Enter ends the line, Backspace removes the last character, Ctrl-C cancels.
 * A paste of several lines is refused: keeping its first line only would store a truncated key.
 */
export function promptHidden(
  question: string,
  input: PromptInput,
  output: { write(text: string): unknown },
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || input.setRawMode === undefined) {
      reject(new Error("--prompt needs an interactive terminal on stdin"));
      return;
    }
    let value = "";
    const finish = () => {
      input.removeListener("data", onData);
      input.setRawMode?.(false);
      input.pause();
      output.write("\n");
    };
    const onData = (chunk: string) => {
      const chars = Array.from(chunk);
      for (const [index, char] of chars.entries()) {
        if (char === "\r" || char === "\n") {
          finish();
          if (chars.slice(index).join("").trim() === "") resolve(value);
          else reject(new Error("--prompt takes one line; copy a key of several lines instead"));
          return;
        }
        if (char === "\u0003") {
          finish();
          reject(new Error("cancelled at the prompt"));
          return;
        }
        if (char === "\u007f" || char === "\b") value = Array.from(value).slice(0, -1).join("");
        else value += char;
      }
    };
    output.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  });
}
