<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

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

Code carries as few comments as possible. A reason goes into a name, a type, a test or a lint rule first. A comment stays only for what none of those can hold: a quirk of a dependency, platform or protocol we can't change, a formatter ignore, a lint-disable comment the "Lint" section allows, a `@ts-expect-error` negative type pin with the description lint requires after it, a doc comment on the API a published package offers other projects, never on an `export` that only this repository's own code imports, a license header, the version tag after a pinned commit SHA, or a link to the issue or RFC behind a constraint. The `no-comments` skill applies this rule.

Tests are as few as possible too. A test stays only when it is the one check that fails on a regression a caller or user would notice and that types, lint rules and the other tests miss. Test each behavior once, in the layer that owns it (see "Tests"). Write no test for an unlikely corner case that breaches no hard boundary (see the `architecture` skill), for what a type, a schema or a dependency already guarantees, or for call order, mock interactions or incidental wording; a test that fails when upstream behaviour the code relies on moves stays (see "Upstream behavior the code depends on"). The `deslop` skill applies this rule to tests.

The owner's design preferences are in [`.agents/principles.md`](.agents/principles.md). Write every change to them and the `architecture` skill from the first line, with no slop and no comment the comment rule above doesn't keep: the reviews that follow check the change, they don't clean it up. What passes between agents is in [`.agents/handoff.md`](.agents/handoff.md).

## Verification

Vite+ (`vp`) selects the pinned Node and pnpm toolchain; `.agents/setup` installs it. Run `vp install` before starting and after pulling dependency changes.

- `vp check` runs formatting, lint and type checks.
- `vp test` runs the tests, and `vp run test:package` builds and packs every workspace package, installs them together in a fresh consumer with each peer at its range's lowest version, and type-checks and runs them there.
- `vp run ready` runs all three, as CI's `check` job does.

Run `vp run ready` before handing off changes. Check a change by hand with the `verify-effect-actions` skill. effect-actions has no deployed service (it releases on `v*` tags to npm), so there is no live-check skill and nothing to check after a merge. The `create-verification-skill` skill writes a verification skill when the project has none, and `maintain-verification-skill` keeps `verify-effect-actions` true to the library.

A PR's screenshots and recordings upload with the classic token in `$GH_ATTACH_TOKEN`, as `landing-a-change` says.

## Working safely and validating

These rules override the regenerated Vite+ block above; do not edit that block.

- Preserve other agents' work. Reviewers leave the worktree untouched: installs, builds, tests that write and scratch work run in an isolated copy including relevant uncommitted changes. Clean up only your own artifacts. Never use bare `git stash` or `git stash pop`.
- Commit only when asked. The staged hook runs `vp check --fix` and may rewrite files or encounter others' unfinished changes.
- Code/tooling changes, including executable examples: run focused checks, then `vp run ready`. Coordinate one final run after concurrent edits settle. Prose-only changes need relevant formatting, docs and skill-sync checks. Reviews run checks needed for their assessment, under the isolation rule.
- In an Amp orb, which sets `NO_COLOR=1`, `tests/cli/cli.test.ts`'s run under Effect's runner fails on Node's warning that `NO_COLOR` is ignored beside the `FORCE_COLOR` it sets; it is environmental, so run `vp test` and `vp run ready` with `NO_COLOR` unset (`env -u NO_COLOR vp run ready`).
- Rerun a load-related timeout alone with `vp test <file>` and report both results. State review scope, unrelated failures and checks not run; claim only completed work.

## Questions for the owner

Adding, removing or changing what the product does for the people who use it, including its limits and safeguards, beyond what the requester asked for, is Gjermund Garaba's call, even when you have a clear recommendation, and whether the idea came from you, your spec or a review finding. Leave it out and ask. What a simpler design does in an unlikely corner case is not such a call (principle 3 in `.agents/principles.md`).

Ask Gjermund Garaba as the `asking-the-owner` skill says.

## Reviewers

An agent started to review a spec or a change follows [`.agents/reviewers.md`](.agents/reviewers.md).

## Rules the design relies on

These are the project's own hard boundaries: reasons to keep handling for a corner case, and the critical parts where a change adds no complexity. Each rule says what it protects and why, in a sentence or two, and goes when it no longer holds.

- **Every surface runs the contract's own schemas, handler and authorization.** HTTP, MCP, RPC, entities, the Toolkit and the CLI serve one implementation; a surface that decodes, authenticates or authorizes on its own path serves a protected action to a caller the application refused, on that surface alone.
- **Internal failures are never sent.** A defect reaches the log and the call's `ErrorReporter`s, and a remote caller gets only the declared errors and the built-in ones; anything more leaks the application's internals to every caller.
- **Request identity comes from the request, never from server startup.** A caller provided at startup is every request's caller, so each call would run as that one identity.
- **A webhook never POSTs to an address that is not globally reachable unless `allowedCallbacks` trusts it.** A subscriber names the callback, so without that check any caller makes the server send requests into its own private network.

## Standing rules

Go-aheads and limits people set for agents in this project, such as a release that needs no go-ahead or who reviews what. Each is in the words of the person who set it, with who and when, and wins over the skills. When a person sets one, add it here in a PR.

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
- For consumer-visible changes, update the guiding docs and `CHANGELOG.md`'s `Unreleased`; explain breaking-change migration. Update examples when application usage changes. For opt-in options, an example is required only when application structure or deployment changes; otherwise a focused test and concise documentation suffice. Name and explain reversals of recorded design constraints or consumer guarantees in the changelog; routine implementation refactors need no reversal record. For untested documented guarantees, test intended behavior and correct unsupported promises instead of building machinery to preserve them.

## Documentation

The readers are coding agents, and they read two ways. Each fact has one home, chosen by how it is reached.

- **Learning, read whole in order**: `docs/README.md`, the nearest example, `docs/Action.md`, then one page per surface. A page is the concept, the one way to do each task, whole example files as its snippets, and links to the example files that show the rest; it names the symbol whose JSDoc holds the rules instead of restating them, and keeps only the traps no declaration and no example can hold, such as a choice between modules or a deployment. A trap a learner must see lives in the code and names of the example file that shows it, since examples are copied whole, product decisions and defects included: an example reuses a contract's schemas (`Schema.Array(CreateNote.input)`), and a change to one is reviewed as "what happens when this is copied verbatim?". Keep each page under 16,000 bytes, checked by `tests/docs.test.ts`: a longer page read through a tool loses its middle to the output cap, unnoticed, so split by topic when needed. Every `ts` fence in `docs/` is `example=<path>`, equal to a whole file under `examples/`, which compiles and is tested: add a small file to the nearest example rather than write a fragment.
- **Looking up, by grepping one symbol or one message**: a rule about an option lives in that option's JSDoc; a wire fact in the JSDoc of the declaration that produces it, and in an example test that asserts it as sent; the fix for a failure the library throws in its message, one fix per check, chosen by the check and not by which claimant collided. A declaration's JSDoc is one paragraph saying what it is, then optional `**Gotchas**`: one line per trap, symptom and consequence on that line, since a grep returns one line. `<Module>-failures.md` holds only what is found by a fragment of a message the library does not own, a compiler diagnostic or Effect's own error, one line per entry; its reader arrives by the message, so an entry may repeat a gotcha's sentence.
- `README.md` is the human pitch and quickstart, not a reference: its fences are plain snippets showing the shape of the code, no imports, exports or comments, and the whole files are the examples it links. Route readers through `docs/README.md`. Define a term where it is first used, and prefer Effect's and TypeScript's words to new ones.
- Examples are independent, complete applications following `examples/README.md`, importing the package by name and no other example. Their domains declare services; a Layer reaching a technology (a file, a database, an upstream API) is an adapter in `src/platform/`, which no domain imports. Name each deployment shortcut for what it is (`demoMembers`, `layerMemory`, `layerDemo`).
- Edit `docs/`, never generated `skills/effect-actions/`; run `vp run docs:sync` after docs changes.

## Tests

- Mirror domains under `tests/`; shared guarantees go in `tests/guarantees/`, helpers in `tests/support/`, shared application in `tests/support/app/`, repository checks at the root. Type pins use `*.test-d.ts`, `expectTypeOf` and negative expressions under `@ts-expect-error`; check each surface's requirements separately, never a union that can hide an omission.
- Test shared runtime behavior at its owning layer. Use integration tests to cover surface wiring and differences; repeating every shared outcome on every surface is unnecessary.
- Extend an existing case, or add a row to its table, before adding a new case; a new row must reach a branch no other row reaches. A bug fix comes with a regression test that fails without the fix: run it on the unfixed source and record that it failed in the commit message.
- Import Vitest through `@effect/vitest`. Default Effect tests to `it.effect` with scoped `Testing.layer(routes)`; use `it.live` for real time. Keep promise tests for raw web handlers, absent-layer/per-request-context behavior, downstream promise harnesses and runPromise-level missing-requirement assertions. Give each test the layers whose state/builds it observes.
- Use schema-derived properties for input rules and behavioral laws, and models for stateful sequences. Derive expected values from inputs or an independent model, never by copying implementation logic. Comparing observations, including repeated calls or different surfaces, is valid when their relationship is the contract; include an independent outcome or state assertion. Prove new properties with a planted violation and record it in the commit message, or report if no commit is requested. Keep case tests for component interfaces, tautological property oracles and readable examples.
- Match upstream errors by stable fragments unless docs quote them; test upstream behavior only to uphold documented promises. One test pins a library message whole; every other site matches a fragment. To count reports, use `tests/support/reporter.ts`'s `recorder`: `ErrorReporter.make` deduplicates them.

## Lint

- `vp check` formats, lints and type checks the package; `vp check --fix` applies the fixes. Lint comes from `@clanker-stuff/oxlint-config` through `config()` in `oxlint.config.ts`, with this repository's overrides there; formatting from `oxfmt.config.ts`, which leaves AGENTS.md to `vp config`, since it rewrites its Vite+ block on every install. `vp install` patches Vite+'s Oxlint for the Effect rules through the root `prepare` script.
- Every exception to the preset lives in `oxlint.config.ts`, scoped to the files it names. Fix the code rather than add a lint exception. The only inline suppressions are the `oxlint-disable-next-line typescript/no-unsafe-type-assertion` directives on casts at erased generic boundaries; add no others.
- `oxlint.config.ts` also holds the import fences: a relative import in `src/` is a sibling, another domain's public module, the contract's or a shared private file, and `src/contract` imports nothing outside itself. `tools/oxlint/tests/configuration.test.ts` pins them.
- Fix the owning cause, not the diagnostic's spelling. Do not hide findings through renaming, inference to `any`, casts, one-use helpers or excluded files. Preserve external-input and third-party boundary safety.
- In `src/`, put consumer JSDoc on the declaration that ships, including private-module types, not its re-export.

## Release

- To release: bump the version of every package of the workspace, which release in step, commit, tag `v<version>` and push the tag. `vp run ready`, and so CI's `check` job on the release commit, fails when a public package's version differs from the root's; `.github/workflows/npm.yml` checks that the tag names the root's version and publishes each package, skipping a version npm already has. Dispatching it skips the tag check and the publish, and builds and runs `vp pm publish -r --dry-run` instead. npm trusts the workflow only for a package that exists: a new package's first version is published by hand, and its trusted publisher configured on npmjs.com, before CI can publish it.
- `@gjermundgaraba/effect-actions-cloudflare` left this repository after 0.38.0; its code, tests and the Cloudflare and workerd facts it relied on are at tag `v0.38.0` (`packages/cloudflare`, and this file's "Cloudflare and workerd" and "Vitest and `@cloudflare/vitest-plugin`" sections). durable-clanker's `apps/agent/src/runtime` carries its socket host on, and is what uses `Stored.ChangeListener`, `Stored.changeSignal` and `ActionRpc`'s poll exports.
- After adding, renaming or removing public modules, run `vp run -r build` and include each package's generated `package.json` exports in the change. The build keeps each module its own file (`unbundle`): bundled declarations emit a dangling `__exportAll` export.
- `package.json`'s `engines` is the floor stated to consumers. CI builds and tests on `.node-version`, inside that range; raising the floor is a breaking change.
- Upgrade Effect development packages together, in the catalog of `pnpm-workspace.yaml`, and rerun full validation. `pnpm-workspace.yaml` exempts the Effect, Vite+ toolchain and our own scopes' package families from the package manager's release-age check so their releases land the day they publish; respect the check for every other package. Raise the `~` peer's floor only when the library needs a later patch's API or fix, and record that raise as breaking.

## Effect

Before writing or reviewing Effect code, read `node_modules/effect/AGENTS.md` in the package you are changing and the examples it links under `ai-docs/`. They ship with the installed `effect`, so they match the APIs the code compiles against. For exact signatures, read that package's installed source and types in `node_modules/effect` and `node_modules/@effect/*`. For what npm does not ship, such as `MIGRATION.md`, the guides under `packages/effect/` and the tests, read `.agents/repos/effect`, a shallow clone of `Effect-TS/effect` at the installed version's tag. If it is missing, or `git -C .agents/repos/effect tag --points-at HEAD --list 'effect@*'` names another version, delete it and clone again with `git clone --depth 1 --branch effect@<version> https://github.com/Effect-TS/effect .agents/repos/effect`. Do not write Effect APIs from memory or from examples for another version.

## Upstream behavior the code depends on

Recheck these on an upgrade of the dependency named.

- Effect, HTTP:
  - `HttpApiBuilder.group` lays the context it is built in over each request's, so `ActionHttp.layer` builds its groups in an empty context.
  - A body with no `Content-Type` is read as JSON, which a page on another site sends without a CORS preflight, so `ActionHttp` refuses one.
  - `HttpApi` query parameters take only fields that encode to strings, so every route is a POST.
  - `HttpApiSecurity` types an `Http` scheme's name as `string`, so `assertPublishableResource` tells Bearer apart at runtime.
  - Native security middleware hands its scheme's function the handler with every failure wrapped in a private `HandlerError`, so it can never answer a refusal the handler fails with, and `ActionHttp.layer` answers refusals with the provider's `route` as plain endpoint middleware.
  - `OpenApi.fromApi` merges equal security schemes of one key silently, so an authentication name that is no OpenAPI component key throws.
  - A raw client fails a status with `StatusCodeError`, a native `HttpApiClient` an undeclared one with `DecodeError`; `status.ts` lists the statuses of `HttpClient.isTransientResponse`, which takes a response where `mcp/watch.ts` and `idempotency.ts` hold a number.
  - The native SSE decoder and `Sse.decode` stop at a `retry:` field, so `mcp/reply.ts` feeds the parser by hand. Since 4.1.5 `Sse.decode`, and so `ActionHttp.client`'s streams, emits the events parsed before an event-size `SseError`, then fails.
  - `NodeHttpServer` (4.1.5) answers a request it gets while no other `request` listener is attached, as before `HttpRouter.serve` attaches the routes, with a text 503, `Retry-After: 1` and `Cache-Control: no-store`, where 4.1.4 left it unanswered; it is no `Action.Unavailable`, so `ActionHttp.client` fails with it as an undeclared answer. A host's own fallback `request` listener that answers only while it is the sole one now never answers, as both defer to each other. A stop answers a call in flight as before: once it finishes, or with an empty 503 once `gracefulShutdownTimeout` cuts it. `tests/http/drain.test.ts` fails if either moves.
  - `HttpServerResponse.raw` takes its status from its options, not from the web `Response`.
  - `HttpEffect.appendPreResponseHandler` writes to the request state a request root provides under the `@internal` key `effect/http/HttpEffect/CurrentRequestState` (`http/internal/requestState.ts`), and does nothing where it is absent; Effect has no public way to start a request frame, so `authentication/provider.ts`' `requesting` omits that key under the synthetic request it builds for each rpc message and for `Authentication.admit`, and `tests/authentication/authentication.test.ts`'s cookie test fails if an rpc batch's answer carries a verifier's cookie.
  - `HttpApiSchema.StreamSse` encodes `data` through `Schema.toCodecJson` since 4.1.1, so `http/events.ts` passes the schema as is.
  - `HttpApiSchema.StreamSse`'s `keepAlive`, since 4.1.3, writes `: keepalive` on a fixed tick from the response's start until the events end, not after a silence, so `http/streamed.ts` sets it on an action's streams, which start with their first event; an event's stream already sends a `Checked` every 30 seconds.
  - A server or client span records a request's query in `url.full` and `url.query`, and its headers only where `TracerHeaderFilter` admits them, redacting only `CurrentRedactedNames`; `HttpApi.RedactedNames` (4.1.4, unstable) adds names for an `HttpApi`'s endpoints alone, so `credentialNames` in `http/ActionHttp.ts` names an API key's query parameter or header there, leaving a cookie key and `Authorization` to `CurrentRedactedNames`' defaults, as `tests/http/redaction.test.ts` fails if they move, and `ActionMcp` and `protect`ed routes, not `HttpApi` endpoints, get no such names. Since 4.1.6 an endpoint also redacts, unlisted, the params, query and header fields whose schema holds a `Redacted` (`http-api/internal/redactedKeys.ts`); an `HttpApiSecurity` credential is in no endpoint schema, so `credentialNames` still names it.
  - `HttpApiSchema` reads `httpApiStatus` from the checks, last to first and into groups, then the schema's annotations, then its key's, an explicit `undefined` clearing it; that reader is private, so `contract/status.ts` mirrors it.
- Effect, RPC:
  - `reconnectUntil` copies `defaultRetryPolicy` from effect 4.2.1 `src/rpc/RpcClient.ts`, which Effect does not export.
  - `Testing.layer`'s `isClientError` copies the private `isClientError` of effect 4.2.1 `src/http/HttpEffect.ts`, which skips reporting the 400 and 404 client errors.
  - The HTTP protocol fails a call whose response is cut with an `RpcClientDefect` worded `HTTP response ended before RPC request completed` or `Received empty HTTP response from RPC server` (`RpcClient.ts`), and no tag of its own, so `rpc/watch.ts` matches those messages to retry it.
  - Only the HTTP protocol lacks chunk acknowledgement (`supportsAck: false`), so only it gets a watch's silence rule.
  - The HTTP protocol reads any status's body as frames, and the server answers an unserved tag with `Unknown request tag: <tag>`; `tests/rpc/rpc.test.ts` pins that message, `tests/rpc/events.test.ts` what the client does with both, and `ActionRpc.client`'s watch with no `mode` polls where its stream rpc is answered with it, as `tests/rpc/poll.test.ts` fails if it does not.
- Effect, MCP (4.2.1):
  - `registerToolkit` sends a success as `structuredContent` plus one JSON text block, as its tool's `toModelOutput` beside the whole `structuredContent`, or, by its `content` option (4.1.5), as mapped content with no `structuredContent` or output schema; none sends a structured rest beside field-tagged media blocks, so `ActionMcp` registers tools through `addTool`; a success without a value is sent with no content and no `structuredContent`, where `ActionMcp` sends `null`. Since 4.2.0 it sends a string success as raw text alone with no output schema, as `ActionMcp` does, and classifies an error result in `_meta["website.effect/toolError"]` (`McpSchema.ToolErrorInfo`), but not a result an `addTool` handler marks `isError` itself, so `ActionMcp` builds the classification of its declared errors and defects, mirroring the private `failureResult` of `McpServer.ts`; it sends a declared error as its JSON text, where `ActionMcp` sends its `message` as text with its JSON in `_meta`. `tests/mcp/media.test.ts` compares the two besides those departures, and fails if either moves.
  - The 2025-11-25 and 2025-06-18 adapters (`internal/mcpProtocol/v2025_11_25.ts`, `v2025_06_18.ts`) pass a tool result through `unwrapStringStructuredContent` (`internal/mcpProtocol.ts`), which unquotes a lone text block equal to `JSON.stringify` of a string `structuredContent`, then drop any `structuredContent` that is not an object, and a non-object output schema; the 2026-07-28 adapter passes both as given. `ActionMcp` sends a string success with neither, so no revision rewrites it; `tests/mcp/stdio.test.ts` pins what each revision receives.
  - `addTool` reads the `McpServer.middleware` stacks, `visibility` included, from its `services`, and lays the rest under each request's context, less the request's own keys, so `ActionMcp` passes its build context there.
  - The registry is one layer per layer graph, so each endpoint is `Layer.fresh`.
  - A registration layer needs `McpServer`, and `registrations` build before the server reads a request, so `ActionMcp` registers its features and tools there.
  - A handler's services are `McpRequest<"Requires", X>`, which `Layer.provide` does not satisfy; `layerHttp` turns them into `Request<"Requires", X>`, and `ActionMcp.runStdio` into `X`.
  - A transport's layer outputs `McpServer`, and `toWebHandler` lays a layer's output over each request's context, so `ActionMcp` provides the transport to `Layer.empty` and outputs nothing: two endpoints in one graph would each read the other's registry.
  - The runtime decodes `Mcp-Name` as sent or between `=?base64?` and `?=`, checks routing headers against the body only for stateless requests and core methods, and never for `initialize`. `McpServer.decodeNameHeader` exports that decoding, which `ActionMcp`'s authentication gate and `bridge.ts` call.
  - An unreadable body is answered `-32700` in a 200, and a body past `MaxBodySize` is a 413.
  - The notification sender exists only where subscriptions are allowed.
  - Since 4.1.5 the stdio transport answers a non-JSON line `-32700` with `id: null` and decodes the rest of that read, where 4.1.4 failed and its retry dropped the rest; since 4.2.0 it answers a line of JSON that is no JSON-RPC message `-32600` and skips a line of only spaces or tabs; `tests/mcp/stdio.test.ts` pins both answers. The transport ends by interrupting the fiber that built it.
  - The server is forked with `forkScoped`, so a defect while installing handlers ends only that fiber.
  - `bridge.ts` reaches an adapter's groups and `handlerRpcs`, off the public interface; `tests/mcp/bridge.test.ts` and `events.test.ts` fail if they move. `toolJsonSchema`, which keeps a root used once inline through `toJsonSchemaDocument`'s `referencePolicy` and follows a top-level `$ref` left through a definition that is itself a `$ref`, as an identified alias of an identified schema writes one, is private, so `mcp/protocol.ts` does the same; it finds the root as the last `to` of `Schema.toCodecJson(schema).ast`'s `encoding`, relying on the policy's `ast`, the context owner `getCandidate` in `internal/schema/toRepresentation.ts` passes, being that same object, which holds unless the root carries a key context, such as `withConstructorDefault` or `mutableKey` adds; where it differs the root's definition stays, unreferenced, as `tests/mcp/media.test.ts`' comparisons with `registerToolkit` fail if it does.
- MCP hosts (Claude Code 2.1.330):
  - Claude Code gives a model serialized `structuredContent` in place of every text block of a result that has it, keeping only its other blocks, except an `isError` result with non-empty text, whose text it gives (`hn` in its bundle). A string success sent as `structuredContent` reaches a model JSON-escaped, so `ActionMcp` sends it as text alone; recheck on a Claude Code release that changes how MCP results reach the model.
- Effect, SQL:
  - A SQLite client shares one connection through a semaphore, which `withTransaction` holds until it ends and each statement outside one takes, so a log's `transaction` in `log.ts` takes the connection before the log's own lock: taken the other way, a publish in a handler's transaction deadlocks with a read or publish outside it.
  - `@effect/sql-sqlite-do` 4.1.6's client runs `withTransaction` through `storage.transaction()`, which closes the object's input gate, only when built with `storage`, and fails it when given `db` alone, so `Stored.layerEvents`, whose every log append and read is a transaction, needs `storage`.
- Effect, Cluster (4.1.6):
  - An entity's handler defect restarts it and replays the message unless `toLayer` sets `disableFatalDefects`, so `ActionEntity.layer`, whose concealed defects would replay forever, always sets it.
  - `toLayer`'s build takes no typed error, and Effect's own runners retry a build that fails on their default schedule (`defaultRetryPolicy` in `cluster/internal/entityManager.ts`), so a builder's failure is a defect of the activation; `@effect/platform-cloudflare` 4.1.6's runtime instead fails the calls waiting on that build and builds again on the next call (`getHandlers` in `internal/entityRuntime.ts`).
  - A handler receives an `Entity.Request`, which carries its envelope's `headers` and `requestId`, as `Entity.HandlersFrom` types it; Effect's runners and `Entity.makeTestClient` also pass the rpc server's options second, untyped, which since 4.1.5 carry a `remoteParentSpan` that `callOf` sets `undefined`, and `@effect/platform-cloudflare` 4.1.6's runtime passes nothing more, so `ActionEntity.layer` builds an action handler's options from the request alone, the same on every runtime, and authenticates from its `headers`, and passes the request to a native handler as it came; `tests/entity/headers.test.ts` fails if the headers a handler reads differ from those its client sent.
  - Both runtimes honour a handler's `Rpc.fork` (Effect's server skips the entity's concurrency for it, and `@effect/platform-cloudflare`'s `entityRuntime.ts` its permit), so `ActionEntity.layer` maps a native answer through `Rpc.wrapMap` to provide `services`' output, keeping its wrapper; `tests/entity/natives.test.ts` fails if a forked native waits behind another call.
  - `Entity.client`'s client is a Proxy keyed by tag, and `RpcGroup.Rpcs` drops string tags from its type, so `ActionEntity.client` calls it by tag through `erasedCallOf`.
  - `@effect/platform-cloudflare` 4.1.6's runtime runs a call that died again in place under the registration's `defectRetryPolicy` (`runWithDefectRetry` in `internal/entityRuntime.ts`), and builds the entity's handlers again after any call that died (`rebuildAfterDefect`), whatever `disableFatalDefects` says; an action's concealed defect is a die, so `ActionEntity.LayerOptions` leaves `defectRetryPolicy` out, which would run a post that died after its write again.
  - An rpc is volatile unless annotated `ClusterSchema.Persisted`, and an entity's concurrency defaults to 1, so a stream rpc holds its one slot until it ends on Effect's runners; `@effect/platform-cloudflare` 4.1.6 frees the slot while a frame waits for its client's acknowledgement (`pause` in `internal/entityRuntime.ts`).
  - `Sharding` retries a volatile request's `EntityNotAssignedToRunner` every `sendRetryInterval` (100 ms by default) without limit, failing it only while the runner shuts down or the entity's manager is not alive, so `ActionEntity.client`, `nativeClient` and `reaching` answer such a call `Action.Unavailable` at their `timeout`, which a watch retries.
  - `Entity.makeTestClient` joins `RpcClient.makeNoSerialization` to `RpcServer.makeNoSerialization`, with no runner, mailbox or encoding.
  - `Entity.makeTestClient`'s `Sharding` has no `makeClient`, so `ActionEntity.layer` builds the client sending an entity's wakes to itself when it sends the first; `tests/entity/natives.test.ts` fails if it is built with the entity.
  - The `EntityReaper` (`internal/entityReaper.ts`) stops an entity idle for `entityMaxIdleTime`, 1 minute by default, unless it has an rpc request in flight or `keepAlive` on; a timer or a forked fiber of its own does not count, so `ActionEntity.layer` gives its `services` the `Host` of `entity/host.ts`, whose webhook `waitUntil` makes every `Webhook.layer` retry wait a persisted wake, which builds a stopped entity again, and `entity/webhooks.ts` refuses an entity's webhook subscription to a check source not `notified`, whose reads are on a timer; `tests/entity/wakes.test.ts` fails if a retry wait the reaper cut, a short one or each of several growing ones, is not delivered. A subscription's record keeps its retry time, its `Failing` health's `retryAt` (`webhook/health.ts`), which a restored one waits for, so a restart another call starts posts nothing early, as `tests/entity/wakes.test.ts` fails if it does; and that `Host` refuses an `emit` stream, whose fiber the reaper would cut, so `contract/feed.ts` kills the activation of an entity whose log source has one, as `tests/entity/entity.test.ts` fails if it builds.
  - `SqlMessageStorage` hands an entity only messages whose `deliver_at` has passed, read each `entityMessagePollInterval`, 10 seconds by default, so on Effect's SQL runners a webhook retry wait ends up to that long after it is due, and `tests/entity/wakes.test.ts` sets 250 milliseconds.
  - Both storages keep a persisted message's `PrimaryKey` against its processed row too: `SqlMessageStorage` inserts with `ON CONFLICT (message_id) DO NOTHING`, and `@effect/platform-cloudflare` 4.1.6's `persistRequest` (`internal/entityMailbox.ts`) answers `Duplicate` for any row of that `message_id`, so a key processed early, as a test's moved `deliver_at` processes one, is never delivered again: `wakes.ts` gives a wake no `PrimaryKey`, and a wake ends every wait due by its time.
  - `@effect/platform-cloudflare` 4.1.6's `persistRequest` (`internal/entityMailbox.ts`) refuses a persisted message with `MailboxFull` once an object holds 4,096 rows with `processed = 0`, a `DeliverAt` row not yet due among them, so `wakes.ts` waits on a timer where its wake's send fails; a failing subscription holds one wake pending, a refresh's restarted worker waiting on the same time and `wakes.ts` sending no second wake for a time it has one pending within an activation, a send and its record one uninterruptible step; a restart before the retry is due sends one more for that time, as each activation's record of its sent wakes starts empty; `tests/entity/wakes.test.ts` fails if a delivering subscription's refreshes or expiry write one, or a failing one's refreshes leave more than one pending.
  - `CloudflareCluster.layer`'s entity clients encode a call's `Headers` with `JSON.stringify` (`internal/entityWire.ts`) in a send fiber that `RpcClient` forks with the caller's context, so the caller's `Headers.CurrentRedactedNames` redacts them, as `ActionEntity.make`'s gotcha on a persisted envelope says.
  - A pending timer keeps a Durable Object from hibernating, as the `RcMap` idle fiber's sleep does while it holds a subscription hook until its `lease` ends (`RcMap.ts`, effect 4.1.6), so the `Host` of `entity/host.ts` sets no webhook expiry timer, a subscription ending at its first delivery past its expiry or as the reaper stops its idle entity; an expiry by wake would instead leave a persisted row per grant toward `MailboxFull`'s 4,096, each refresh's old one firing an activation for nothing; no test covers the timer.
- Effect, reactivity (4.2.1, unstable):
  - `SqlClient.withTransaction` defers `invalidate` to the outermost commit, dropping it on rollback, only for the `Reactivity` in its caller's context, which it replaces with a spread copy keeping `registerUnsafe`, so `hub.ts` invalidates through the context's copy where its `registerUnsafe` is the build's own and through the build's otherwise; `tests/contract/sql-store.test.ts`'s "in a handler's transaction" rows fail if a wake or `ChangeListener` comes before the commit or on a rollback.
- Effect, persistence (4.1.6, unstable):
  - `Persistence.layerBackingSql` forks a loop deleting expired rows every 5 minutes for as long as its layer lives, a pending timer that keeps a Durable Object from hibernating, so `Stored.layerIdempotency` builds on `layerBackingSqlMultiTable`, which deletes them once as each store is made and filters them out of every read.
- Effect, elsewhere:
  - `Layer.build` forks the memo map around its caller, so `serving.ts`' `builtWith` builds into the map itself.
  - `Stream.retry` restarts its schedule at the first element after a failure.
  - `Effect.provideContext` merges, so a webhook worker forked from the subscribe request replaces its context instead.
  - A request's `Scope` closes with its response, so a webhook delivery runs in the subscribe request's context but not the request itself.
  - `Webhook.layer`'s store lists its records once as it builds, with `KeyValueStore.keys` under a prefix; `keys` scans the whole backing store, `SELECT id FROM` the table on SQL and a directory read on the file store, whose `keys` lists `.DS_Store` and subdirectories but fails on a file name that is not percent-encoding, such as `100%.txt`.
  - `effect/crypto`'s `Mac` and `Digest` are services no runtime bundle provides, so webhook signing and `contract/digest.ts` call WebCrypto, which adds no requirement to any surface; `Mac.timingSafeEqual` is a pure function, which `webhook/signing.ts` compares signatures with.
  - A `Clock` keeps its methods on a class or in a closure, so a spread drops them.
  - The CLI's `withSubcommands` replaces earlier subcommands, and a schema's description is read from its last check.
  - The AI toolkit finds a handler by the tool's `id`, and its default on a failed approval policy runs the call.
- Better Auth (1.7.30):
  - `runWithTransaction` (`@better-auth/core`'s `context/transaction.mjs`) runs its work as given, opening no transaction, when its adapter store holds `isTransactionActive`, and `queueAfterTransactionHook` pushes to that store's `pendingHooks`, functions or `{ run, handled }` by the copy of core that queued them; `getCurrentDBAdapterAsyncLocalStorage` exposes the store for internal use only, so `BetterAuth.ts` runs each call the package makes inside the caller's transaction in a store of its own and hands the hooks to `sql.afterCommit`. `tests/better-auth/database.test.ts`'s after-hook test fails if this moves.
  - Better Auth's HTTP handler (`auth/base.mjs`) calls `runWithAdapter`, which replaces the outer hook queue and resets `isTransactionActive`. Keep HTTP outside the client's transaction until the handler preserves its hook queue. A direct endpoint with `asResponse: true` resolves an API error as a Response (`api/dispatch.mjs`), so the savepoint must roll back before returning it.
  - An endpoint joins the request state it is called in (`hasRequestState() ? run() : runWithRequestState(new WeakMap(), run)` in `api/to-auth-endpoints.mjs`), and `@better-auth/core`'s copies share that state through a global, so `BetterAuth.ts` runs each call the package makes inside one holding the caller's Effect context, which `callback` reads; `tests/better-auth/callback.test.ts` fails if a hook stops seeing the request.
  - A direct `auth.api` call resolves a dynamic `baseURL: { allowedHosts }` only from a `request` or a `host` or `x-forwarded-host` header (`pickSource` in `context/helpers.mjs`), and answers a call given a `request` as a `Response` unless `asResponse` is `false` (`api/to-auth-endpoints.mjs`), so `BetterAuth.layer`'s default lookup passes its narrowed request and `asResponse: false`; `tests/better-auth/layer.test.ts`'s dynamic `baseURL` row fails if the first moves, and its every lookup if the second does.
  - `@better-auth/api-key`'s before hook, under `enableSessionForAPIKeys`, makes a key a session on every endpoint whose request carries it, reading it through `customAPIKeyGetter` in place of `apiKeyHeaders`, and a call's hooks get the very `request` object it was given (`toAuthEndpoints` spreads the call into `dispatchAuthEndpoint`), so `apiKeyGetter` reads a key only from the request `withChosenAlone` builds; `tests/better-auth/layer.test.ts`'s API key test fails if a key stops resolving or mints a key on `/api-key/create`.
  - `testUtils().init` (`better-auth/plugins`' `test-utils`) only reads the context it is given and returns its helpers under `context.test`, and an instance need not run the plugin, so `Testing.signedIn` calls it on the service's `context`; `tests/better-auth/layer.test.ts` fails if this moves.
  - `@better-auth/oauth-provider`'s resource client derives the issuer from `jwt()`'s options or `baseURL`, and reads the JWKS in process, so `OAuth.accessToken` passes only the audience and `typ`, and reads the issuer it publishes from its `getProtectedResourceMetadata`; a client is linked only to the resources it registered with or `clientRegistrationDefaultResources` names, which better-auth-notes sets.
  - `oauthProvider()`'s `onRequest` hands `auth.handler` a request for `/.well-known/oauth-authorization-server` followed by the issuer's path, outside `basePath`, answering it with the issuer's metadata, and an instance without the plugin answers it 404, so `Service.routes` routes that path to the handler; better-auth-notes' `test/mcp.test.ts` fails if it moves.
  - `getMigrations`' `compileMigrations` (`db/get-migration.mjs`) joins its statements with `;\n\n` and appends `;`, so an empty plan compiles to `";"`, which `pending` answers `None`; `tests/better-auth/database.test.ts`'s "creates Better Auth's tables on a fresh database" test fails if it moves.
  - `@better-auth/core`'s `init-options.d.mts` imports `bun:sqlite` without depending on Bun's types, so `packages/better-auth/scripts/package-consumer/bun-sqlite.d.ts` declares that module for `vp run test:package`'s consumer, whose type check fails without it.
- MCP and SEP-3415:
  - SEP-3415's error codes are provisional, pinned to its PR head `2ec39b9c49c583411b73cb460dea5f52b5c541a6`; it names the category `reason`, which `Event.CallbackFailed` calls `category`.
  - SEP-3415 keys a webhook subscription by its subscriber's principal, has a 410 abandon one delivery alone, an absent cursor be `null`, and a stream silent for twice its 30-second heartbeat be dead.
  - SEP-3415 asks a server to refuse callbacks to the IANA special-purpose IPv4 and IPv6 ranges that are not globally reachable; `address.ts` refuses NAT64's `64:ff9b::/96` too.
  - MCP keeps event names starting with `mcp.` for itself, and requires a tool schema with an object root.
  - Every 2026-07-28 result names the server in its `_meta`.
  - Python SDK releases before python-sdk#3345 read a `null` `structuredContent` as missing.
- Web platform:
  - fetch follows redirects unless told not to, so a webhook POST runs with `redirect: "manual"`.
  - `EventSource` sends no body or headers, so a browser watches with `fetchClient`.
  - The URL parser copies `.well-known` as it is and strips tabs and newlines, which `Authentication`'s discovery prefilter admits.
  - Two installed copies of a module each have their own state, so implementation keys are random, not counted.
  - Close codes 4000 to 4999 are private use (RFC 6455 §7.4.2 reserves 1000 to 3999), so a refusal closes with one, and 1012 is "service restart", which `ActionRpc.reconnectUntil` connects again after.
