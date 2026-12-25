# keydrop

Puts a new API key everywhere it belongs with one command. keydrop stores the key in
Bitwarden first, then sets it as a variable or secret on Railway, Vercel or Cloudflare Pages.
The key comes from the clipboard, or from a hidden prompt, and keydrop never prints it, never
puts it in a command line and never writes it to a file.

No runtime dependency: Node.js 24 or later runs the TypeScript files directly. TypeScript and
Biome are only development dependencies.

**Status**: early version. Used for real on macOS with a Bitwarden vault and Railway service
variables. Vercel, Cloudflare Pages, Railway shared variables and the Linux clipboard tools are
only checked against the official documentation and by tests with fakes: read
[Unverified](docs/reference.md#unverified) and start with `--dry-run`.

## Install

Prerequisites:

- Node.js 24 or later.
- The Bitwarden CLI, `bw`, logged in to the vault.
- A clipboard tool, unless you always use `--prompt`: `pbpaste` and `pbcopy` on macOS;
  on Linux, `wl-paste` and `wl-copy` (wl-clipboard) under Wayland, otherwise `xclip`.

```sh
git clone https://github.com/AdilNouiri/keydrop.git
cd keydrop
npm link
```

`npm link` puts a `keydrop` command on the `PATH` that runs `src/cli.ts` from this checkout,
so a `git pull` updates it.

## Usage

```
keydrop put <NAME> [targets...] [--expires YYYY-MM-DD] [--note "text"]
                   [--prompt] [--keep-clipboard] [--dry-run]
```

`NAME` is the variable name on every target and the username of the Bitwarden item: letters,
digits and `_`, not starting with a digit. With no target, the key goes to Bitwarden only.

| target | sets | default |
|---|---|---|
| `--railway <project>` | the project's shared variable `NAME` | environment `production` |
| `--railway <project>/<service>` | the service variable `NAME` | environment `production` |
| `--railway <project>[/<service>]@<environment>` | the same, in that environment | |
| `--vercel <project>[:<target>[,<target>]]` | a sensitive environment variable; targets among `production`, `preview`, `development` | `production` |
| `--cloudflare-pages <project>[:production\|:preview]` | an encrypted variable (secret) of one Pages environment | `production` |

Every target flag can be repeated, and the platforms can be mixed in one run. The same target
given twice counts once.

| option | effect |
|---|---|
| `--expires YYYY-MM-DD` | writes the expiry date in the Bitwarden notes and prints an [expiry-watch entry](#the-expiry-watch-entry) |
| `--note "text"` | adds the text to the Bitwarden notes and to the expiry-watch entry |
| `--prompt` | reads the key from a hidden terminal prompt instead of the clipboard |
| `--keep-clipboard` | does not clear the clipboard after a successful run |
| `--dry-run` | prints the plan: the item, each target, the key's source and length; no `bw` command and no request |

Examples:

```sh
# Bitwarden only
keydrop put EXAMPLE_KEY

# A service variable in production, and the shared variable of another project in staging
keydrop put EXAMPLE_KEY --railway example-project/api --railway other-project@staging

# Vercel production and preview, and the preview environment of a Pages project
keydrop put EXAMPLE_KEY --vercel example-project:production,preview \
  --cloudflare-pages example-site:preview --expires 2027-10-01 --note "Read-only key"

# Check the plan first: nothing is written and no request is sent
keydrop put EXAMPLE_KEY --railway example-project/api --dry-run
```

## What a run does

1. Reads the key from the clipboard, or from the prompt with `--prompt`. One trailing newline
   is removed; an empty key stops the run.
2. With `--dry-run`, prints the plan and stops.
3. Checks that `bw status` reports `unlocked`, then runs `bw sync`.
4. Reads the credentials of the platforms that the targets use, and of no other platform.
5. Stores the key in Bitwarden. If that fails, no target is set.
6. Sets the key on each target, one after the other. A failing target does not stop the next
   ones.
7. With `--expires`, prints the expiry-watch entry.
8. If every destination succeeded, clears the clipboard, unless `--keep-clipboard` is given.
   After a failure, the key stays in the clipboard, so the remaining targets can be set by
   hand.

## Output and exit codes

One line per destination on stdout, `ok` or the error, never the key:

```
bitwarden: ok, created "EXAMPLE_KEY (railway example-project/api@production; vercel example-project:production)" in the folder "API keys"
railway example-project/api@production: error: Railway: no service named "api" in project "example-project" (found: web, worker)
vercel example-project:production: ok
```

After a failure, stderr says which destinations already have the new value:

```
1 of 3 destinations failed.
Already set to the new value: bitwarden, vercel example-project:production.
Still to set by hand: railway example-project/api@production.
The key is still in the clipboard.
```

| exit code | meaning |
|---|---|
| 0 | every destination has the new value |
| 1 | a command or a request failed; the lines above say which destinations have the new value |
| 2 | a usage error, or keydrop stopped before writing anything: no key, a vault that is not unlocked, a missing platform credential |

## Keeping the key secret

- keydrop never prints the key. A dry run shows its length only. Every line of a run
  goes through one function that replaces the key and the platform tokens with `[redacted]`,
  in case a platform's error message quotes the request.
- The key never appears in a command line, where other users of the machine could read it in
  the process list. `bw` and the clipboard tools receive it on stdin; `bw` gets the item as
  base64 JSON, the form `bw encode` produces. The platforms receive it in the body of an HTTPS
  request.
- keydrop writes no file.
- An error about output that is not JSON never quotes that output: `bw list items` prints the
  passwords of other items, and a platform's response could quote the request.

The tests check these rules: they capture every printed line and the arguments of every
process started, and search them for the key, as typed and as base64. Another test makes the
platforms answer with errors that quote the key and a token, and checks that both are printed
as `[redacted]`.

keydrop cannot keep the key out of a clipboard history, such as Maccy on macOS. The history
records the key when you copy it, before keydrop starts, and keydrop clearing the clipboard
does not remove it from there. With Maccy, Option+Shift-click its menu bar icon just before
you copy the key: Maccy then ignores that one copy. Option-click pauses it until the next
Option-click. A key that Maccy already recorded is removed by selecting it in the history and
pressing Option+Delete.

## The expiry-watch entry

With `--expires`, keydrop prints a JSON entry you can add to a reminder job of your own, so that
you replace the key before it expires. It has three fields: `name`, `expires` and `where`, the
last one saying where the key is set, which item holds it and the command that replaces it.

```json
{
  "name": "EXAMPLE_KEY (railway example-project/api@production; vercel example-project:production)",
  "expires": "2027-10-01",
  "where": "Set by keydrop on 2026-10-09 in: Railway project example-project, service api, environment production: service variable EXAMPLE_KEY; Vercel project example-project, production: sensitive environment variable EXAMPLE_KEY. Bitwarden item \"EXAMPLE_KEY (railway example-project/api@production; vercel example-project:production)\" in the folder \"API keys\". Read-only key. To replace it, copy the new key and run: keydrop put EXAMPLE_KEY --railway example-project/api@production --vercel example-project:production --expires <new date>"
}
```

## Bitwarden and the platforms

[docs/reference.md](docs/reference.md) covers unlocking the vault, the item keydrop writes, the
credentials each platform needs, what is sent to Railway, Vercel and Cloudflare Pages, and the
documentation pages it is based on.

## First use

1. Install keydrop (see [Install](#install)) and unlock the vault:
   `bw unlock`, then the `export BW_SESSION=...` line it prints.
2. For each platform you will use, create the token described in
   [Platform credentials](docs/reference.md#platform-credentials). Store it as the password of a login item with
   the exact name from the table, and add the id items it needs (Railway workspace id with a
   workspace token, Vercel team id with a Full Account token and a team's project, Cloudflare
   account id). Then run `bw sync`.
3. Copy the new key, without letting a clipboard history record it (see
   [Keeping the key secret](#keeping-the-key-secret)), and check the plan:
   `keydrop put EXAMPLE_KEY --railway example-project/api --dry-run`. Read the item name, the
   resolved targets and the key's length.
4. Run the same command without `--dry-run`. Every line must say `ok`; the clipboard is then
   cleared.
5. Redeploy the Vercel and Cloudflare Pages projects that should use the key; Railway redeploys
   by itself.
6. With `--expires`, add the printed entry to your reminder job.

## Development

```sh
npm ci
npm run check         # typecheck, lint, format check and tests; the only gate
npm run format        # rewrites the files in Biome's format
npm test              # the tests alone
```

```
src/cli.ts           entry point: parses the arguments and runs put with the real processes,
                     fetch and terminal
src/args.ts          command line, target syntax, labels and the Bitwarden item name
src/put.ts           the steps of a run, the output, the redaction and the exit code
src/value.ts         clipboard commands and the hidden prompt
src/bitwarden.ts     bw status, sync, get password, and creating or editing the item
src/credentials.ts   the Bitwarden items and environment variables of the platform credentials
src/railway.ts       Railway GraphQL calls
src/vercel.ts        Vercel REST call
src/cloudflare.ts    Cloudflare Pages REST calls
src/process.ts       runs a child process with its input on stdin
src/http.ts          the request timeout and JSON reading shared by the platform clients
test/fakes.ts        fake bw, clipboard tools and fetch used by the tests
```

The tests use `node:test` with fakes for the clipboard, `bw` and `fetch`; they need neither `bw`
nor the network. `.github/workflows/ci.yml` runs `npm run check` on pull requests, on a
draft only with the label `ci`; documentation-only changes are skipped.

## License

[MIT](LICENSE)
