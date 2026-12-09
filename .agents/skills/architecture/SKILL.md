---
name: architecture
description: "Principles for modular, acyclic architecture, code-vs-prompt boundaries, structural smells, and how to fix and build a change. Use when designing a feature or refactor, fixing a bug, deciding where code or state belongs, wiring modules or layers, or reviewing a change's structure. Not for language- or framework-specific idioms."
metadata:
  upstream-principles-source: "https://github.com/cursor/plugins"
  upstream-principles-path: "pstack/skills/"
  upstream-principles-revision: "2dd5c0ccc5b207dc23a69759871a35954082cbf7"
  upstream-principles-relationship: "adapted"
  upstream-principles-license: "MIT"
  upstream-principles-license-file: "LICENSE"
  upstream-principles-baseline-kind: "recorded"
---

# Architecture

Keep the system made of small, general, acyclic modules that compose cleanly. Inspect the codebase for its current folders and boundaries rather than assuming a fixed layout. Repository-specific invariants and deliberate exceptions in `AGENTS.md` take precedence.

## Acyclic layers and dependency direction

Separate concerns into clear layers from low-level I/O and isolated primitives up through standalone capabilities, session or domain orchestration, and thin external surfaces (UI, HTTP, chat, webhooks).

- **Dependencies point strictly downward:** Lower layers know nothing about higher layers or specific product flows. Never import upward, never introduce a cycle between modules, and never paper over a cycle with a mutable late-bound link box or service locator.
- **Thin surfaces:** Route handlers, event listeners, and UI adapters map external inputs and outputs onto domain handlers. Keep domain rules below the surface layer.
- **Orchestration sits on top:** Multi-step workflows or product-specific coordination compose lower primitives from above—never underneath shared capabilities.

## Code vs agent instructions

Put **hard boundaries** in code: what keeps a secret from leaking, a permission from being bypassed, and data the system has accepted from being lost or corrupted. Accepted means the system has told its sender it has the data and will act on it, whether or not it is stored yet, such as a saved record, an acknowledged event or a queued post.

Put **judgement, guidance, and multi-step phases** in the product agent's own instructions and skills instead of encoding narrow process rules as rigid state machines. Do not hardcode phases, prompt gates, or fallback branches in code just to make an agent's behavior strictly deterministic or exhaustively testable—a workflow should guide an agent through simple composable phases, not lock it into a bespoke engine.

## General primitives over narrow rules

Build core modules around general, composable primitives rather than baking narrow use-case rules, fallbacks, or hardcoded conventions into lower layers.

- **Extend the existing path for a second variant:** When a change adds another instance of something the system already has, such as the same kind of credential, setting or record for another owner, scope or provider, route it through the existing path with a parameter for what differs instead of building a parallel one beside it. Two paths that differ only in whose data they read are one path with an owner argument.
- **One capability per module:** Reject god modules and grab-bag dependency objects that bundle unrelated concerns together. When a module or function pulls in many unrelated dependencies, split its responsibilities or move the wiring to the composition root.
- **No special handling for unlikely corner cases:** When a clean, simple design has a harmless outcome on a rare race or edge case, accept that outcome, and don't frame it as a feature or a decision to preserve. Do not add branches, extra state, fallbacks, comments, or tests to guard against it unless the failure breaches a hard boundary named in "Code vs agent instructions" above or a rule in AGENTS.md's "Rules the design relies on".
- **Delete instead of wrapping:** When a new way replaces an old one, change every caller and delete the old way, and the tests that only protected it, in the same change. Keep no compatibility shims, dead hooks left "for later", or fallback branches "just in case". Collapse layers that only forward, such as a wrapper with one caller. Every wrapper around a third-party library or SDK must earn its indirection over calling it directly.

## Structural standards

- **Model the domain:** Encode the domain in types and data structures, not scattered conditionals: discriminated/tagged unions over empty-string sentinels, ambiguous nullable combinations, or parallel booleans that must stay in sync; an exhaustive switch that fails to compile on a new variant; a distinct type for each primitive with a different meaning; types derived from the schema that owns the shape. Keep boring code where the shape is clear and local.
- **Validate at the boundary:** Parse data where it enters the system (input, config, network, external APIs) into typed values, and trust those types inside.
- **Separate typed storage for distinct domain entities:** Keep distinct domain concepts in their own typed schemas or tables so storage enforces their invariants (simple key-value settings or flags are fine). Share pure helper functions rather than collapsing unrelated entities into one generic table. The same entity held by different owners is not two entities.
- **One owner and one cache per fact:** Put each decision behind one source of truth. Avoid mirroring state owned by another store or external system in a second table or in-memory map that can drift. Keep one cache per external lookup instead of layers that each maintain their own. Keep state in the smallest scope: a reader should find where a value comes from and what can change it in seconds.
- **Event-driven waits over polling loops:** Wait on change events or completion signals (checking stored state after subscribing so wakes are never missed) instead of polling storage on a timer to wait for an in-flight operation to settle. Durable queue workers that poll for crash recovery are a legitimate exception.
- **One execution model to the boundary:** Keep domain logic in one execution model all the way to true foreign boundaries (Promise-only external libraries, SDK callbacks, framework entry points). Avoid round-trips between execution models within our own code, such as Effect to Promise and back, which lose typed errors and obscure control flow. The boundary is where foreign code calls into ours, not the code behind it: an adapter that implements a Promise-only library's interface, such as a storage it calls into, is our code, written in our model, with each interface method a one-line bridge through a runtime. Pure computation stays plain functions: wrapping it in the execution model adds nothing.

## Fixing and building

- **Fix root causes.** Reproduce first, and fix the first place the system did something wrong. When the state that triggered the symptom should never exist, find what made it; a guard, retry or swallowed error there hides the bug. Fix every place with the same fault.
- **Remove before you build.** Delete dead code, redundant checks and stale references first, then build on the simpler base.
- **Attack the premise.** When two fixes that share one assumption fail the same check, write the assumption down and test it before a third fix.
- **Shape the change as if it had been there from the start.** Don't bolt a change onto the old shape: build what you would build if its requirement had been there from the start, and carry it through every reference, including types and docs.
- **Build the lever.** For work that isn't trivial, write the smallest script or codemod that does it or checks it, instead of doing it by hand.
