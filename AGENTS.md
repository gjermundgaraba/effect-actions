<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs (`describe`, `it`/`test`, `expect`, `vi`, hooks) from `vite-plus/test`, not from `vitest` or `@jest/globals`. A single `vite-plus` install provides them; `vp test` resolves its bundled Vitest 5 even if `vitest` is not in `package.json`, so run `tsc` and `vp lint` to catch leftover `vitest` imports that npm hoisting masks.

- Keep test configuration in the `test` block of `vite.config.ts` and remove `vitest.config.*` — Vitest loads `vitest.config.*` before `vite.config.ts` and ignores `test` settings in `vite.config.ts` while it exists.
- Custom matchers (`expect.extend`): declare methods directly on `interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>` inside `declare module 'vite-plus/test'` with `import 'vite-plus/test'`. Keeping `declare module 'vitest'` requires a direct `vitest` dependency pinned to Vite+'s exact bundled version. Return `R` for synchronous matchers and `Promise<void>` for asynchronous matchers. Avoid legacy `Assertion<T>` declarations that return the received type, `unknown` or `any`. Keep generic defaults identical or `tsc` reports `TS2428`.
- Register jest-dom matchers with `import '@testing-library/jest-dom/vitest'` in a file listed in `test.setupFiles` or in each test file that uses them. The root entry targets Jest. For type checking, include the TypeScript setup file in `tsconfig.json` or add `@testing-library/jest-dom/vitest` to `compilerOptions.types`. The `types` entry loads declarations only. With jest-dom `<8` or `TS2428`/`TS2320` in `node_modules` `.d.ts` files, set `skipLibCheck: true` and verify matcher types in `.ts` files with `@ts-expect-error` probes. For global test types without a direct `vitest` dependency, use `"vite-plus/test/globals"` in `tsconfig.json` `types` instead of `"vitest/globals"`.
- Migrating from Jest? Follow `node_modules/vite-plus/docs/guide/migrate-jest.md`: `vp migrate` does not convert Jest tests or config. Move `jest.config.*` into `test` in `vite.config.ts` (merge `setupFiles` + `setupFilesAfterEnv` into `test.setupFiles`), convert `jest.*` to `vi` from `vite-plus/test`, rewrite `moduleNameMapper` aliases/extension regexes (anchor with `^.*` and absolute paths), remove `'jest'` from `tsconfig` `types`, and uninstall `jest`, `ts-jest`/`babel-jest`, `@types/jest`, and `jest-environment-*`.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

# effect-actions

You maintain this repository for the long term, and its design is up to you. Where these files say "the owner", they mean Gjermund Garaba, the person whose calls "Questions for the owner" lists.

`@gjermundgaraba/effect-actions` at the root, and `@gjermundgaraba/effect-actions-better-auth` in `packages/better-auth`, a pnpm workspace package under the same rules: it imports the core by its package name, its tests run as the root `vp test`'s second project, and its pages and example are its own, in `packages/better-auth/docs/` and `packages/better-auth/examples/`.

In docs, skills, this file and issue text, write only what the code can't show, such as a decision, a constraint or its reason: a copy drifts from the code and the next agent trusts the copy.

Code carries as few comments as possible. A reason goes into a name, a type or a lint rule first. A comment stays only for what none of those can hold: a quirk of a dependency, platform or protocol we can't change, a formatter ignore, a lint-disable comment the "Lint" section allows, a `@ts-expect-error` negative type pin with the description lint requires after it, a doc comment on the API a published package offers other projects, never on an `export` that only this repository's own code imports, a license header, the version tag after a pinned commit SHA, or a link to the issue or RFC behind a constraint. The `no-comments` skill applies this rule.

Add no test by default, including for a bug fix. Prove a change with a temporary test or probe, put the result in the PR and delete the test. For a bug fix, show that it fails without the fix. Keep a new test only if an ordinary later change could do one of these without anyone noticing before release:

- breach one of the "Rules the design relies on", however rare the case
- lose a caller's accepted work, such as a call or a published event, or handle it twice, in normal use or across a restart
- break a core documented use of a surface

Otherwise, a delay, a wrong error, or anything that needs an outage or unlucky timing isn't enough. Neither is that nothing else covers it or that it fails without the fix. A test that fails when upstream behaviour the code relies on moves stays (see [upstream behavior](.agents/upstream.md)), and so do type pins of the public API and tests of lint rules. Remove an existing test only when your change makes it obsolete or removing tests is the task. Test each behavior once, in the layer that owns it (see "Tests"), and never what a type, a schema or a dependency already guarantees, call order, mock interactions or incidental wording. Reviewers recommend removing any added test this rule doesn't keep. The `deslop` skill applies this rule to tests.

The owner's design preferences are in [`.agents/principles.md`](.agents/principles.md). Write every change to them and the `architecture` skill from the first line, with no slop and no comment the comment rule above doesn't keep: the reviews that follow check the change, they don't clean it up. What passes between agents is in [`.agents/handoff.md`](.agents/handoff.md).

## Verification

Vite+ (`vp`) selects the pinned Node and pnpm toolchain; `.agents/setup` installs it. Run `vp install` before starting and after pulling dependency changes.

- `vp check` runs formatting, lint and type checks.
- `vp test` runs the tests, and `vp run test:package` builds and packs every workspace package, installs them together in a fresh consumer with each peer at its range's lowest version, and type-checks and runs them there.
- `vp run ready` runs all three, as CI's `check` job does.

For code changes, check the affected surfaces by hand with the `verify-effect-actions` skill. effect-actions releases to npm on `v*` tags and has no deployed service to check after a merge. The `create-verification-skill` skill writes a verification skill when the project has none, and `maintain-verification-skill` keeps `verify-effect-actions` true to the library.

A PR's screenshots and recordings upload with the classic token in `$GH_ATTACH_TOKEN`, as `landing-a-change` says.

## Working safely and validating

These rules override the regenerated Vite+ block above; do not edit that block.

- Preserve other agents' work. Read-only reviewers leave the worktree untouched: installs, builds, tests that write and scratch work run in an isolated copy including relevant uncommitted changes. Clean up only your own artifacts. Never use bare `git stash` or `git stash pop`.
- Keep changes local unless the request, task brief or a standing rule authorizes more. Commit only when asked or as needed for an authorized push or PR. The staged hook runs `vp check --fix` and may rewrite files or encounter others' unfinished changes.
- “Ship” means open or update a PR. Leave it open unless you have explicit authority to merge. A passing review or green CI alone grants no such authority. Nothing reaches main except through a merged PR.
- Code/tooling changes, including executable examples: run focused checks, then `vp run ready`. Coordinate one final run after concurrent edits settle. Prose-only changes need relevant formatting, docs and skill-sync checks. Reviews run checks needed for their assessment, under the isolation rule.
- In an Amp orb, which sets `NO_COLOR=1`, `tests/cli/cli.test.ts`'s run under Effect's runner fails on Node's warning that `NO_COLOR` is ignored beside the `FORCE_COLOR` it sets; it is environmental, so run `vp test` and `vp run ready` with `NO_COLOR` unset (`env -u NO_COLOR vp run ready`).
- Rerun a load-related timeout alone with `vp test <file>` and report both results. State review scope, unrelated failures and checks not run; claim only completed work.

## Questions for the owner

Adding, removing or changing what the product does for the people who use it, including its limits and safeguards, beyond what the requester asked for, is Gjermund Garaba's call, even when you have a clear recommendation, and whether the idea came from you, your spec or a review finding. Leave it out and ask. What a simpler design does in an unlikely corner case is not such a call (principle 3 in `.agents/principles.md`).

Ask Gjermund Garaba as the `asking-the-owner` skill says.

## Reviewers

An agent asked for a read-only review of a spec or a change follows [`.agents/reviewers.md`](.agents/reviewers.md).

## Rules the design relies on

These are the project's own hard boundaries: reasons to keep handling for a corner case, and the critical parts where a change adds no complexity. Each rule says what it protects and why, in a sentence or two, and goes when it no longer holds.

- **Every surface runs the contract's own schemas, handler and authorization.** HTTP, MCP, RPC, entities, the Toolkit and the CLI serve one implementation; a surface that decodes, authenticates or authorizes on its own path serves a protected action to a caller the application refused, on that surface alone.
- **Internal failures are never sent.** A defect reaches the log and the call's `ErrorReporter`s, and a remote caller gets only the declared errors and the built-in ones; anything more leaks the application's internals to every caller.
- **Request identity comes from the request, never from server startup.** A caller provided at startup is every request's caller, so each call would run as that one identity.
- **A webhook never POSTs to an address that is not globally reachable unless `allowedCallbacks` trusts it.** A subscriber names the callback, so without that check any caller makes the server send requests into its own private network.

## Standing rules

Go-aheads and limits people set for agents in this project, such as a release that needs no go-ahead or who reviews what. Each is in the words of the person who set it, with who and when, and wins over the skills. When a person sets one, add it here and update any affected skills in `.agents/skills/` in the same PR.

## Enforced rules

Each rule below came from review findings that repeated across PRs. Add a row when a correction repeats, following the `correct` skill, enforce it with a type, a lint rule or a test where one can, and drop the row once the mistake can't happen. An exception lives where the "Lint" section says, with its reason, and a temporary one also names its expiry date. The PR that adds an exception asks a maintainer to approve it.

| Rule | Enforced by |
| --- | --- |

## Design

- Keep flat `src/<domain>/` folders: PascalCase public modules beside lowercase private files. Shared behavior belongs in `contract`, the shared kernel, which imports no other domain; name each of its private files for the one concept it holds (`caller`, `declared`, `status`), never a catch-all such as `rules` or `utils`. Each surface owns its projection and validates only names it serves. Public modules expose consumer types as `Options`, `<Function>Options` and `Any`, or a named options interface two functions share, or a named type a consumer writes, such as a method's parameter. Reach another domain through its public module; `oxlint.config.ts` names the few shared private files, and domains import without cycles.
- Use native Effect servers, clients and composition; add no protocol runtime. Consult pinned `node_modules/effect` before inventing helpers or assuming APIs. Remove restrictions that obstruct useful native composition. Support the pinned TypeScript, without older-compiler workarounds.
- Applications own verification, login, consent and authorization policy; the library enforces it. Operational limits belong in handlers with declared errors, record checks in data access. Separate startup dependencies from request requirements; never provide request identity at server startup.
- An expected failure is a tagged error whose fields say what failed. Several failures of one operation are one error with a tagged `reason`, as Effect's `HttpClientError`, never one message standing for them all; a `message` is a declared field built in one place from the others.
- Minimize the complete consumer workflow: one obvious path, useful defaults, library-owned wiring and optional advanced composition through the same model. Do not simplify internals by making consumers rebuild the wiring. Breaking changes are welcome; no compatibility shims, deprecations or migration aliases.
- Justify new public concepts against existing ones. API/workflow proposals show before/after consumer code and concepts added or removed, for the common case and any affected advanced case.
- For consumer-visible changes, update the guiding docs and `CHANGELOG.md`'s `Unreleased`; explain breaking-change migration. Update examples when application usage changes. For opt-in options, an example is required only when application structure or deployment changes; otherwise concise documentation suffices. Name and explain reversals of recorded design constraints or consumer guarantees in the changelog; routine implementation refactors need no reversal record. For untested documented guarantees, check intended behavior and correct unsupported promises instead of building machinery to preserve them.

## Documentation

The readers are coding agents, and they read two ways. Each fact has one home, chosen by how it is reached.

- **Learning, read whole in order**: `docs/README.md`, the nearest example, `docs/Action.md`, then one page per surface. A page is the concept, the one way to do each task, whole example files as its snippets, and links to the example files that show the rest; it names the symbol whose JSDoc holds the rules instead of restating them, and keeps only the traps no declaration and no example can hold, such as a choice between modules or a deployment. A trap a learner must see lives in the code and names of the example file that shows it, since examples are copied whole, product decisions and defects included: an example reuses a contract's schemas (`Schema.Array(CreateNote.input)`), and a change to one is reviewed as "what happens when this is copied verbatim?". Keep each page under 16,000 bytes, checked by `tests/docs.test.ts`: a longer page read through a tool loses its middle to the output cap, unnoticed, so split by topic when needed. Every `ts` fence in `docs/` is `example=<path>`, equal to a whole file under `examples/`, which compiles and is tested: add a small file to the nearest example rather than write a fragment.
- **Looking up, by grepping one symbol or one message**: a rule about an option lives in that option's JSDoc; a wire fact in the JSDoc of the declaration that produces it, and in an example test only where the test rule keeps one; the fix for a failure the library throws in its message, one fix per check, chosen by the check and not by which claimant collided. A declaration's JSDoc is one paragraph saying what it is, then optional `**Gotchas**`: one line per trap, symptom and consequence on that line, since a grep returns one line. `<Module>-failures.md` holds only what is found by a fragment of a message the library does not own, a compiler diagnostic or Effect's own error, one line per entry; its reader arrives by the message, so an entry may repeat a gotcha's sentence.
- `README.md` is the human pitch and quickstart, not a reference: its fences are plain snippets showing the shape of the code, no imports, exports or comments, and the whole files are the examples it links. Route readers through `docs/README.md`. Define a term where it is first used, and prefer Effect's and TypeScript's words to new ones.
- Examples are independent, complete applications following `examples/README.md`, importing the package by name and no other example. Their domains declare services; a Layer reaching a technology (a file, a database, an upstream API) is an adapter in `src/platform/`, which no domain imports. Name each deployment shortcut for what it is (`demoMembers`, `layerMemory`, `layerDemo`).
- Edit `docs/`, never generated `skills/effect-actions/`; run `vp run docs:sync` after docs changes.

## Tests

- Mirror domains under `tests/`; shared guarantees go in `tests/guarantees/`, helpers in `tests/support/`, shared application in `tests/support/app/`, repository checks at the root. Type pins use `*.test-d.ts`, `expectTypeOf` and negative expressions under `@ts-expect-error`; check each surface's requirements separately, never a union that can hide an omission.
- Test shared runtime behavior at its owning layer. Use integration tests to cover surface wiring and differences; repeating every shared outcome on every surface is unnecessary.
- Extend an existing case, or add a row to its table, before adding a new case; a new row must reach a branch no other row reaches.
- Import Vitest through `@effect/vitest`. Default Effect tests to `it.effect` with scoped `Testing.layer(routes)`; use `it.live` for real time. Keep promise tests for raw web handlers, absent-layer/per-request-context behavior, downstream promise harnesses and runPromise-level missing-requirement assertions. Give each test the layers whose state/builds it observes.
- Use schema-derived properties for input rules and behavioral laws, and models for stateful sequences. Derive expected values from inputs or an independent model, never by copying implementation logic. Comparing observations, including repeated calls or different surfaces, is valid when their relationship is the contract; include an independent outcome or state assertion. Prove new properties with a planted violation and record it in the commit message, or report if no commit is requested. Keep case tests for component interfaces, tautological property oracles and readable examples.
- Match upstream errors by stable fragments unless docs quote them; test upstream behavior only to uphold documented promises. One test pins a library message whole; every other site matches a fragment. To count reports, use `tests/support/reporter.ts`'s `recorder`: `ErrorReporter.make` deduplicates them.

## Lint

- `vp check` formats, lints and type checks the package; `vp check --fix` applies the fixes. Lint comes from `oxlint.config.ts`; formatting from `oxfmt.config.ts`, which leaves AGENTS.md to `vp config`, since it rewrites its Vite+ block on every install. `vp install` patches Vite+'s Oxlint for the Effect rules through the root `prepare` script.
- Every lint exception lives in `oxlint.config.ts`, scoped to the files it names. Fix the code rather than add a lint exception. The only inline suppressions are the `oxlint-disable-next-line typescript/no-unsafe-type-assertion` directives on casts at erased generic boundaries; add no others.
- `oxlint.config.ts` also holds the import fences: a relative import in `src/` is a sibling, another domain's public module, the contract's or a shared private file, and `src/contract` imports nothing outside itself. `tools/oxlint/tests/configuration.test.ts` pins them.
- Fix the owning cause, not the diagnostic's spelling. Do not hide findings through renaming, inference to `any`, casts, one-use helpers or excluded files. Preserve external-input and third-party boundary safety.
- In `src/`, put consumer JSDoc on the declaration that ships, including private-module types, not its re-export.

## Release

- To release: bump the version of every package of the workspace, which release in step, commit, tag `v<version>` and push the tag. `vp run ready`, and so CI's `check` job on the release commit, fails when a public package's version differs from the root's; `.github/workflows/npm.yml` checks that the tag names the root's version and publishes each package, skipping a version npm already has. For a dry run, dispatch it on a branch. The workflow runs `vp pm publish -r --dry-run --no-git-checks` on non-release refs. Dispatching it on a `v*` tag runs the tag check and publishes. npm trusts the workflow only for a package that exists: a new package's first version is published by hand, and its trusted publisher configured on npmjs.com, before CI can publish it.
- `@gjermundgaraba/effect-actions-cloudflare` left this repository after 0.38.0; its code, tests and the Cloudflare and workerd facts it relied on are at tag `v0.38.0` (`packages/cloudflare`, and this file's "Cloudflare and workerd" and "Vitest and `@cloudflare/vitest-plugin`" sections). durable-clanker's `apps/agent/src/runtime` carries its socket host on, and is what uses `Stored.ChangeListener`, `Stored.changeSignal` and `ActionRpc`'s poll exports.
- After adding, renaming or removing public modules, run `vp run -r build` and include each package's generated `package.json` exports in the change. The build keeps each module its own file (`unbundle`): bundled declarations emit a dangling `__exportAll` export.
- `package.json`'s `engines` is the floor stated to consumers. CI builds and tests on `.node-version`, inside that range; raising the floor is a breaking change.
- Upgrade Effect development packages together, in the catalog of `pnpm-workspace.yaml`, and rerun full validation. `pnpm-workspace.yaml` exempts the Effect, Vite+ toolchain and our own scopes' package families from the package manager's release-age check so their releases land the day they publish; respect the check for every other package. Raise the `~` peer's floor only when the library needs a later patch's API or fix, and record that raise as breaking.

## Effect

Before writing or reviewing Effect code, read `node_modules/effect/AGENTS.md` in the package you are changing and the examples it links under `ai-docs/`. They ship with the installed `effect`, so they match the APIs the code compiles against. For exact signatures, read that package's installed source and types in `node_modules/effect` and `node_modules/@effect/*`. For what npm does not ship, such as `MIGRATION.md`, the guides under `packages/effect/` and the tests, read `.agents/repos/effect`, a shallow clone of `Effect-TS/effect` at the installed version's tag. If it is missing, or `git -C .agents/repos/effect tag --points-at HEAD --list 'effect@*'` names another version, delete it and clone again with `git clone --depth 1 --branch effect@<version> https://github.com/Effect-TS/effect .agents/repos/effect`. Do not write Effect APIs from memory or from examples for another version.

## Upstream behavior the code depends on

Read the relevant [dependency notes](.agents/upstream.md) when changing or reviewing code that relies on upstream behavior. On an upgrade, recheck the entries for that dependency.
