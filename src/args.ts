import { parseArgs } from "node:util";

export const USAGE = `usage: keydrop put <NAME> [targets...] [--expires YYYY-MM-DD] [--note "text"]
                   [--prompt] [--keep-clipboard] [--dry-run]

Stores the key in Bitwarden, then sets it as NAME on every target. The key comes from the
clipboard, or from a hidden prompt with --prompt. With no target, it goes to Bitwarden only.

Targets, each repeatable:
  --railway <project>[/<service>][@<environment>]      default environment: production;
                                                       no service: a project shared variable
  --vercel <project>[:<target>[,<target>]]             targets: production, preview, development;
                                                       default: production
  --cloudflare-pages <project>[:production|:preview]   default: production

Options:
  --expires YYYY-MM-DD   expiry date, written in the Bitwarden notes; prints an expiry-watch entry
  --note "text"          added to the Bitwarden notes
  --prompt               read the key from a hidden prompt instead of the clipboard
  --keep-clipboard       do not clear the clipboard after success
  --dry-run              print the plan; no network call, no Bitwarden write`;

export type VercelTarget = "production" | "preview" | "development";
export type PagesEnvironment = "production" | "preview";

export interface RailwayTarget {
  platform: "railway";
  project: string;
  /** Absent for a project shared variable. */
  service?: string;
  environment: string;
}

export interface VercelProjectTarget {
  platform: "vercel";
  project: string;
  targets: VercelTarget[];
}

export interface PagesTarget {
  platform: "cloudflare-pages";
  project: string;
  environment: PagesEnvironment;
}

export type Target = RailwayTarget | VercelProjectTarget | PagesTarget;

export interface PutOptions {
  name: string;
  targets: Target[];
  expires?: string;
  note?: string;
  prompt: boolean;
  keepClipboard: boolean;
  dryRun: boolean;
}

/** A command-line mistake; the CLI prints it with the usage and exits with 2. */
export class UsageError extends Error {}

const VERCEL_TARGETS: readonly VercelTarget[] = ["production", "preview", "development"];
const PAGES_ENVIRONMENTS: readonly PagesEnvironment[] = ["production", "preview"];

export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls 2027-02-30 over to March; the round trip catches it.
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function parseRailway(spec: string): RailwayTarget {
  const at = spec.lastIndexOf("@");
  const path = at === -1 ? spec : spec.slice(0, at);
  const environment = at === -1 ? "production" : spec.slice(at + 1);
  const [project = "", service, ...rest] = path.split("/");
  if (project === "" || service === "" || rest.length > 0 || environment === "") {
    throw new UsageError(`--railway ${spec}: expected <project>[/<service>][@<environment>]`);
  }
  return {
    platform: "railway",
    project,
    ...(service === undefined ? {} : { service }),
    environment,
  };
}

export function parseVercel(spec: string): VercelProjectTarget {
  const colon = spec.indexOf(":");
  const project = colon === -1 ? spec : spec.slice(0, colon);
  const names = colon === -1 ? ["production"] : spec.slice(colon + 1).split(",");
  const unknown = names.filter((name) => !VERCEL_TARGETS.includes(name as VercelTarget));
  if (project === "" || unknown.length > 0) {
    throw new UsageError(
      `--vercel ${spec}: expected <project>[:<target>[,<target>]] with targets among ${VERCEL_TARGETS.join(", ")}`,
    );
  }
  return {
    platform: "vercel",
    project,
    targets: VERCEL_TARGETS.filter((target) => names.includes(target)),
  };
}

export function parsePages(spec: string): PagesTarget {
  const colon = spec.indexOf(":");
  const project = colon === -1 ? spec : spec.slice(0, colon);
  const environment = colon === -1 ? "production" : spec.slice(colon + 1);
  if (project === "" || !PAGES_ENVIRONMENTS.includes(environment as PagesEnvironment)) {
    throw new UsageError(
      `--cloudflare-pages ${spec}: expected <project>[:production] or <project>:preview`,
    );
  }
  return { platform: "cloudflare-pages", project, environment: environment as PagesEnvironment };
}

/** The flag value that selects this target, with every default written out. */
export function targetSpec(target: Target): string {
  switch (target.platform) {
    case "railway":
      return `${target.project}${target.service === undefined ? "" : `/${target.service}`}@${target.environment}`;
    case "vercel":
      return `${target.project}:${target.targets.join(",")}`;
    case "cloudflare-pages":
      return `${target.project}:${target.environment}`;
  }
}

/** Short name of a target in the results, the item name and the expiry entry. */
export function targetLabel(target: Target): string {
  return `${target.platform} ${targetSpec(target)}`;
}

/** The target written out for a reader, as it appears in the Bitwarden notes. */
export function describeTarget(target: Target, name: string): string {
  switch (target.platform) {
    case "railway":
      return target.service === undefined
        ? `Railway project ${target.project}, environment ${target.environment}: shared variable ${name}`
        : `Railway project ${target.project}, service ${target.service}, environment ${target.environment}: service variable ${name}`;
    case "vercel":
      return `Vercel project ${target.project}, ${target.targets.join(" and ")}: sensitive environment variable ${name}`;
    case "cloudflare-pages":
      return `Cloudflare Pages project ${target.project}, ${target.environment}: secret ${name}`;
  }
}

/**
 * NAME alone without targets; otherwise NAME followed by the target labels, sorted, so the
 * same name and targets always give the same item whatever the order of the flags.
 */
export function itemName(name: string, targets: readonly Target[]): string {
  if (targets.length === 0) return name;
  return `${name} (${targets.map(targetLabel).sort().join("; ")})`;
}

export function parsePutArgs(argv: string[]): PutOptions | "help" {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) return "help";
  const [command, name, ...extra] = positionals;
  if (command !== "put") throw new UsageError(`unknown command: ${command ?? "(none)"}`);
  if (name === undefined || extra.length > 0) throw new UsageError("put takes exactly one NAME");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new UsageError(
      `NAME must be letters, digits and _, not starting with a digit: ${JSON.stringify(name)}`,
    );
  }
  if (values.expires !== undefined && !isDay(values.expires)) {
    throw new UsageError(`--expires must be a date written YYYY-MM-DD: ${values.expires}`);
  }
  const targets = new Map<string, Target>();
  for (const target of [
    ...(values.railway ?? []).map(parseRailway),
    ...(values.vercel ?? []).map(parseVercel),
    ...(values["cloudflare-pages"] ?? []).map(parsePages),
  ]) {
    targets.set(targetLabel(target), target);
  }
  return {
    name,
    targets: [...targets.values()],
    ...(values.expires === undefined ? {} : { expires: values.expires }),
    ...(values.note === undefined ? {} : { note: values.note }),
    prompt: values.prompt,
    keepClipboard: values["keep-clipboard"],
    dryRun: values["dry-run"],
  };
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      railway: { type: "string", multiple: true },
      vercel: { type: "string", multiple: true },
      "cloudflare-pages": { type: "string", multiple: true },
      expires: { type: "string" },
      note: { type: "string" },
      prompt: { type: "boolean", default: false },
      "keep-clipboard": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
}
