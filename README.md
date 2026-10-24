# keydrop

Puts a new API key everywhere it belongs with one command. keydrop stores the key in
Bitwarden first, then sets it as a variable or secret on Railway, Vercel or Cloudflare Pages.
The key comes from the clipboard, or from a hidden prompt, and keydrop never prints it, never
puts it in a command line and never writes it to a file.

No runtime dependency: Node.js 24 or later runs the TypeScript files directly. TypeScript and
Biome are only development dependencies.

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

- keydrop never prints the key. A dry run shows its length only. Every line keydrop prints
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

## Bitwarden

### Unlocking the vault

keydrop never asks for the master password. It needs a vault that is unlocked in the current
shell, through `BW_SESSION`. An account on Bitwarden's European server also needs
`bw config server` before the first `bw login`
([Bitwarden CLI](https://bitwarden.com/help/cli/)):

```sh
bw config server https://vault.bitwarden.eu   # once, only for an account on the European server
bw login                  # once on a machine
bw unlock                 # asks for the master password and prints an export line
export BW_SESSION="..."   # the line that bw unlock printed
```

When `bw status` reports anything other than `unlocked`, keydrop prints these commands and
stops before writing anything, with exit code 2. Every `bw` command runs with
`--nointeraction`, so `bw` never waits for a password either.

### The item

| field | value |
|---|---|
| folder | `API keys`, created when it does not exist |
| type | login |
| name | see below |
| username | `NAME` |
| password | the key |
| notes | where the key is set, the storage date in the local time zone, the expiry date and the note |

The item name is `NAME` alone when there is no target. Otherwise it is `NAME` followed, in
parentheses, by the labels of the targets, sorted and separated by `; `. A label writes every
default out: `railway <project>[/<service>]@<environment>`,
`vercel <project>:<targets>` with the targets in the order production, preview, development,
and `cloudflare-pages <project>:<environment>`. The same name and targets therefore give the
same item, whatever the order of the flags and whether the defaults were typed. For example,
`keydrop put EXAMPLE_KEY --vercel example-project --railway example-project/api` uses the item
`EXAMPLE_KEY (railway example-project/api@production; vercel example-project:production)`,
with these notes:

```
Stored by keydrop on 2026-10-09.
Set in:
- Railway project example-project, service api, environment production: service variable EXAMPLE_KEY
- Vercel project example-project, production: sensitive environment variable EXAMPLE_KEY
Expires on 2027-10-01.
Note: Read-only key
```

After `bw sync`, keydrop looks for an item of that exact name in the folder:

- none: `bw create item` creates it;
- one: `bw edit item <id>` sets the new password and notes on it, and the old password goes
  into the item's password history. `bw edit item` replaces the whole item, and depending on
  the CLI's code path it either rebuilds the history from the stored item or keeps the history
  it is given, so keydrop adds the old password to the history it sends;
- two or more: keydrop stops without changing anything.

An item of the same name in another folder is left alone.

### Platform credentials

keydrop reads the credentials of the platforms in use with `bw get password <item>`, so each
one is the password of a login item with exactly the name below. An environment variable, when
set, takes the place of the item.

| credential | Bitwarden item | environment variable | needed |
|---|---|---|---|
| Railway token | `keydrop: Railway API token` | `KEYDROP_RAILWAY_TOKEN` | for `--railway` |
| Railway workspace id | `keydrop: Railway workspace id` | `KEYDROP_RAILWAY_WORKSPACE_ID` | with a workspace token |
| Vercel token | `keydrop: Vercel API token` | `KEYDROP_VERCEL_TOKEN` | for `--vercel` |
| Vercel team id | `keydrop: Vercel team id` | `KEYDROP_VERCEL_TEAM_ID` | with a Full Account token and a team's project |
| Cloudflare token | `keydrop: Cloudflare API token` | `KEYDROP_CLOUDFLARE_TOKEN` | for `--cloudflare-pages` |
| Cloudflare account id | `keydrop: Cloudflare account id` | `KEYDROP_CLOUDFLARE_ACCOUNT_ID` | for `--cloudflare-pages` |

A missing token or Cloudflare account id stops the run before anything is written, with exit
code 2. A missing workspace id or team id is not an error.

The narrowest token each platform offers for this job:

- **Railway**: a workspace token, created on the tokens page of the account settings
  (https://railway.com/account/tokens) with the workspace selected. It reaches every resource of
  that one workspace and nothing else. Store the workspace id beside it. The Railway docs show
  the id only through the query `query { me { workspaces { id name } } }`, in the OAuth guide;
  `me` needs an account or OAuth token, not a workspace token. For projects in the personal
  account, which no workspace token reaches, use an account token ("No workspace") and no
  workspace id; it can do anything the account can. Project tokens do not work with keydrop:
  each one covers a single environment of a single project and is sent in a
  `Project-Access-Token` header, which keydrop does not use.
- **Vercel**: a token whose scope is the team that owns the projects, with All Projects,
  created at https://vercel.com/account/tokens. It needs no team id. When keydrop only ever
  writes to one project, a token scoped to that project is narrower. For projects in the
  personal account, use a Full Account token; the same token reaches a team's projects only
  with the team id. One run uses one Vercel token, so every `--vercel` target of a run must be
  in its scope.
- **Cloudflare**: a custom user API token (My Profile > API Tokens > Create Token) with the
  single permission Account > Cloudflare Pages > Edit, and the account resources limited to the
  account that holds the projects. The API reference lists `Pages Write` for the call keydrop
  makes; the permissions page describes `Cloudflare Pages Edit` and `Pages Write` with the same
  words. `Edit` includes reading, which the first request needs. The account id is in the
  dashboard: search for "Copy account ID", or open Workers & Pages and copy it from Account
  Details.

## The platforms

### Railway

- One endpoint, `https://backboard.railway.com/graphql/v2`, with
  `Authorization: Bearer <token>`.
- keydrop finds the ids by name: the project in `projects(workspaceId)`, every page of it, then
  the environment and the service in `project(id)`. A name that matches nothing fails this
  target and lists the names found; a name that matches twice fails it too.
- It then sends
  `variableUpsert(input: { projectId, environmentId, serviceId, name, value })`. Without a
  service in the target, `serviceId` is left out and the variable is a shared variable of the
  project in that environment. A service sees a shared variable only through a reference such
  as `${{shared.NAME}}` in its own variables; keydrop changes the shared value and adds no
  reference.
- Railway reports some errors as HTTP 200 with an `errors` array; keydrop treats any entry
  there as a failure.
- Redeploys: `variableUpsert` takes `skipDeploys`, "Don't trigger a redeploy after change",
  which defaults to false. keydrop does not send it, so Railway redeploys after the change and
  the new value is live once the deployment finishes. To change a key without a redeploy, set
  it by hand.
- The variable is not sealed.

### Vercel

- `POST https://api.vercel.com/v10/projects/<project>/env?upsert=true`, with `&teamId=<id>`
  when a team id is set, and `Authorization: Bearer <token>`.
- Body: `{ "key": NAME, "value": key, "type": "sensitive", "target": [targets] }`. A
  sensitive variable is what the dashboard now calls a Secret: its value cannot be read back
  after saving. The docs say Secrets are allowed in Development too.
- `upsert=true` means "Allow override of environment variable if it already exists".
- An HTTP error, or a success whose `failed` array is not empty, fails this target.
- A change applies only to new deployments. keydrop does not redeploy: redeploy the project to
  use the new key.
- Branch-specific preview variables and custom environments are not supported.

### Cloudflare Pages

- `GET`, then `PATCH`, `https://api.cloudflare.com/client/v4/accounts/<account id>/pages/projects/<project>`,
  with `Authorization: Bearer <token>`.
- The `PATCH` names only this variable:
  `{ "deployment_configs": { "<environment>": { "env_vars": { "NAME": { "type": "secret_text", "value": key } }, "wrangler_config_hash": "<current hash>" } } }`.
  It is the request that `wrangler pages secret put` sends, including the environment's current
  `wrangler_config_hash`, which keydrop reads with the `GET`.
- The other variables of the project stay as they are: the API reference deletes a variable
  only when its key is set to `null`.
- A response whose `success` is not `true` fails this target.
- The Pages docs say to set a secret before the deployment that uses it. keydrop does not
  deploy: redeploy the project to use the new key.

## The expiry-watch entry

With `--expires`, keydrop prints an entry for the `items` list of
`jobs/expiry-watch/config.json` in the cron-jobs repository, which sends a reminder before the
date. It has the fields that job reads: `name`, `expires` and `where`, the last one saying where
the key is set, which item holds it and the command that replaces it. keydrop does not edit
cron-jobs; add the entry there by hand.

```json
{
  "name": "EXAMPLE_KEY (railway example-project/api@production; vercel example-project:production)",
  "expires": "2027-10-01",
  "where": "Set by keydrop on 2026-10-09 in: Railway project example-project, service api, environment production: service variable EXAMPLE_KEY; Vercel project example-project, production: sensitive environment variable EXAMPLE_KEY. Bitwarden item \"EXAMPLE_KEY (railway example-project/api@production; vercel example-project:production)\" in the folder \"API keys\". Read-only key. To replace it, copy the new key and run: keydrop put EXAMPLE_KEY --railway example-project/api@production --vercel example-project:production --expires <new date>"
}
```

## First use

1. Install keydrop (see [Install](#install)) and unlock the vault:
   `bw unlock`, then the `export BW_SESSION=...` line it prints.
2. For each platform you will use, create the token described in
   [Platform credentials](#platform-credentials). Store it as the password of a login item with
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
6. With `--expires`, add the printed entry to the expiry-watch configuration.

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
nor the network. `.github/workflows/ci.yml` runs `npm run check` once per pull request that
is ready for review (drafts run nothing, and documentation-only changes are skipped), through the shared `node-check.yml` workflow of the
`AdilNouiri/.github` repository.

## Sources (read on 2026-10-09)

- Bitwarden CLI: `bw status`, `bw unlock` and `BW_SESSION`, `bw sync`, `bw list`, `bw get`,
  `bw create` and `bw edit` with `bw encode`, `--nointeraction`:
  https://bitwarden.com/help/cli/ . That `create` and `edit` read the encoded JSON from stdin,
  that `get` answers `Not found.`, and how `edit` treats the password history come from the
  CLI's source, https://github.com/bitwarden/clients (`apps/cli/src/vault.program.ts`,
  `apps/cli/src/vault/create.command.ts`, `apps/cli/src/commands/edit.command.ts`,
  `apps/cli/src/commands/get.command.ts`, `libs/common/src/vault/services/cipher.service.ts`)
  and https://github.com/bitwarden/sdk-internal
  (`crates/bitwarden-vault/src/cipher/cipher_client/edit.rs`).
- Railway public API (endpoint, account, workspace and project tokens, the
  `Project-Access-Token` header): https://docs.railway.com/integrations/api ; listing projects
  with and without `workspaceId`: https://docs.railway.com/integrations/api/manage-projects ;
  `variableUpsert`, shared variables without `serviceId`, `skipDeploys`:
  https://docs.railway.com/integrations/api/manage-variables ; shared variables and
  `${{shared.NAME}}`: https://docs.railway.com/variables ; `me { workspaces }`:
  https://docs.railway.com/integrations/oauth/fetching-workspaces-or-projects . Read from their
  sources in https://github.com/railwayapp/docs (`content/docs/`).
- Vercel environment variables API (path, `upsert`, `teamId`, `type`, `target`, the `failed`
  array): https://vercel.com/docs/rest-api/reference/endpoints/projects/create-one-or-more-environment-variables
  and its OpenAPI description, https://openapi.vercel.sh/ ; Secret and sensitive variables,
  allowed in Development: https://vercel.com/docs/environment-variables/sensitive-environment-variables
  and https://vercel.com/changelog/environment-variables-now-use-config-and-secret-types ;
  changes apply to new deployments only: https://vercel.com/docs/environment-variables ; token
  scopes and `teamId`: https://vercel.com/docs/accounts/access-tokens .
- Cloudflare Pages project update (`PATCH`, `Pages Write`, `secret_text`, a key set to `null`
  is deleted): https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/edit/ ;
  the request `wrangler pages secret put` sends:
  https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/src/pages/secret/index.ts ;
  permission names: https://developers.cloudflare.com/fundamentals/api/reference/permissions/ ;
  creating a token: https://developers.cloudflare.com/fundamentals/api/get-started/create-token/ ;
  the account id: https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/ ;
  secrets set before a deployment: https://developers.cloudflare.com/pages/functions/bindings/ .
- The expiry-watch format: `jobs/expiry-watch/README.md` and `jobs/expiry-watch/config.json` of
  the cron-jobs repository.
- Maccy, read on 2026-10-15: Option+Shift-click ignores the next copy only, Option-click
  ignores every copy until the next Option-click, Option+Delete removes a history item:
  https://github.com/p0deje/Maccy (README, "Usage" and "Ignore Copied Items"); a copy made
  while Maccy ignores copies is never recorded later: `Maccy/Clipboard.swift` in the same
  repository.

## Unverified

None of these is confirmed by the documentation. Each is also marked `UNVERIFIED` in the code
where it matters.

- **Railway**: the docs list a workspace's projects with `workspaceId`, and the personal
  account's without it, but do not say which form a workspace token needs; keydrop sends the
  workspace id when one is set.
- **Railway**: whether `me { workspaces { id name } }` works with an account token; the docs
  show it with an OAuth token.
- **Railway**: whether changing a shared variable redeploys the services that reference it.
- **Vercel**: how `upsert=true` treats an existing variable with the same key but other targets
  or another type, for instance a Config variable on production and preview when keydrop
  writes production only.
- **Vercel**: the guide's example also sends `"visibility": "secret"`, which the OpenAPI request
  schema does not list. keydrop sends `type: "sensitive"` without it.
- **Cloudflare**: the API reference does not say that the variables left out of `env_vars` are
  kept. Its rule that a key set to `null` is deleted implies a merge by key, and
  `wrangler pages secret put` relies on it.
- **Bitwarden**: whether the old password appears once or twice in the history after
  `bw edit item`, on the CLI's code path that rebuilds the history itself.
- **Clipboard**: `pbpaste`, `pbcopy`, `wl-paste`, `wl-copy` and `xclip` are only run through
  fakes in the tests; the flags come from their help text.
- **Platforms**: no request was sent to Railway, Vercel or Cloudflare, and no real vault was
  used. The request shapes are checked against the documentation only.
