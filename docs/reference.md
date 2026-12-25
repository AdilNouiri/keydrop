# keydrop reference

How keydrop uses Bitwarden and each platform, with the sources. The commands are in the
[README](../README.md).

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
  https://docs.railway.com/integrations/oauth/fetching-workspaces-or-projects .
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
- Maccy, read on 2026-10-15: Option+Shift-click ignores the next copy only, Option-click
  ignores every copy until the next Option-click, Option+Delete removes a history item:
  https://github.com/p0deje/Maccy (README, "Usage" and "Ignore Copied Items"); a copy made
  while Maccy ignores copies is never recorded later: `Maccy/Clipboard.swift` in the same
  repository.

## Unverified

None of these is confirmed by the documentation. Some are also marked `UNVERIFIED` in the
code, where they matter.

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
- **Clipboard**: `wl-paste`, `wl-copy` and `xclip` are only run through fakes in the tests; the
  flags come from their help text. `pbpaste` and `pbcopy` are used for real.
- **Platforms**: no request was sent to Vercel or Cloudflare, nor to Railway for a shared
  variable. Those request shapes are checked against the documentation only. A Bitwarden vault
  and Railway service variables are used for real.
