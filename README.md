# template-node

A starting point for a TypeScript project on Node.js 24 with npm: strict type checking with
`tsc`, lint and format with Biome, tests with `node:test` run directly on the `.ts` files
(no build step), and CI from the account's shared workflow.

## Create a repository from it

```sh
gh repo create <name> --private --template AdilNouiri/template-node --clone
```

Then, in the new repository:

1. Rename the package: `"name"` in `package.json`.
2. Replace the title and this section of `README.md` with the project's own description.
3. Replace `src/index.ts` and `test/index.test.ts` with the project's code and tests.
4. Rewrite `tool.json` for the new project, or delete it: it is this template's card on
   tools.nouiri.pro, and a project with the `platform` topic would otherwise show it.

## Commands

```sh
npm ci
npm run check         # typecheck, lint, format check and tests; the only gate
npm run format        # rewrites the files in Biome's format
npm test              # the tests alone
```

## CI

`.github/workflows/ci.yml` runs `npm run check` on every push to `main` and on every pull
request. It only calls the reusable workflow `node-check.yml` of the `AdilNouiri/.github`
repository, which owns the runner setup; pass `macos: true` under `with:` to also run on
macOS.
