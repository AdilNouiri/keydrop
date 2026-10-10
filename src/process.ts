import { spawn } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Written to the child's stdin, the only way a secret reaches a child process. */
  input?: string;
  /** For a command that forks a background process holding its stdout and stderr open. */
  ignoreOutput?: boolean;
}

export type Runner = (
  command: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>;

export const runProcess: Runner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const output = options.ignoreOutput ? "ignore" : "pipe";
    const child = spawn(command, args, { stdio: ["pipe", output, output] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => reject(new Error(`cannot run ${command}: ${error.message}`)));
    child.on("close", (code) =>
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      }),
    );
    child.stdin?.on("error", (error) =>
      reject(new Error(`cannot write to ${command}: ${error.message}`)),
    );
    child.stdin?.end(options.input ?? "");
  });
