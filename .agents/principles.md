# Principles

These are Gjermund Garaba's preferences for effect-actions. They choose between designs that all work. The `ticket-spec` and `spec-review` skills check every spec against them.

Each principle quotes what Gjermund actually said, with the example or decision that showed what he meant. A quoted preference settles arguments that a paraphrase reopens.

1. **Simple, simple, simple.** Pick the design with the least to know: the fewest parts, states, settings, copies and special cases. Simple means less to understand, not fewer lines or a smaller diff: a shared module that replaces two drifting copies of one protocol is simpler.

   > "just keep things simple, simple, simple"

   > "I want this repo to become simpler so I don't want to add complexity."

2. **General, composable modules designed for the future.** Avoid unnecessary complexity but design for the future, with general modules that don't hardcode rules, fallbacks and convoluted logic to fit a narrow set of use cases. Put guidance and multi-step judgement in agent instructions and skills instead of rigid code (see the `architecture` skill). Check the design against the open issues in the Linear project "effect-actions" and what Gjermund has said is coming, and say which ones each choice was checked against. When a simple option fits them all, take it, and build no speculative generality ahead of need. When the simple option would force one of those issues into a redesign, the fuller general design is the simple one.

   > "robust, general modules that don't hardcode a million rules, fallbacks and convoluted logic to fit a narrow set of use cases"

   > "Is this the correct way to do this for a generalized system that matches future needs that have been discussed and that are in the backlog/progress/etc?"

   > "The workflow concept was never meant to be a hardcoded complex web of perfect execution... it was meant to be generic so you could easily compose them and rely mostly on skills and agent instructions."

   On a chat redesign in Loom he accepted leaving out a general adapter for every channel until a later channel needs it.

3. **No special handling for unlikely corner cases.** Accept what the simplest design does on a rare race or edge case. The rule and its one exception, a hard boundary, are in the `architecture` skill.

   > "Just keep it simple, i dont want to add a bunch of logic and complexity for corner cases"

   > "This is exactly the kind of weird corner case that is so unlikely to happen that I absolutely dont want special handling for it."

4. **Churn and breaking changes are fine.** Keep no old shape or compatibility path only to avoid a break. Data already stored follows AGENTS.md's rules on migrations. When a break would lose production data or someone's work under way, say who loses what and ask Gjermund.

   > "churn and breaking changes are fine."

   To get rid of a checkpoint migration in Loom he cancelled the runs waiting on the old checkpoint versions instead of keeping code for them. effect-actions releases may break its API with no compatibility period: a fix ships in a new release, never as a backport (`SECURITY.md`), and a break's migration is explained in `CHANGELOG.md`.

5. **The change can include the refactor.** A change can include the refactoring that makes the design simpler. Put that refactor in the spec instead of bolting the feature onto the old shape.

6. **No added complexity in the critical parts.** The critical parts are what AGENTS.md's "Rules the design relies on" protects, because a mistake there breaks things for everyone. When a feature seems to need a new state, branch or setting there, look for a design that doesn't. A break that makes them simpler is still welcome.

## Design bar

Gjermund's design bar in his own words:

> "I want this system to be composed of robust, general modules that doesn't hardcode a million rules, fallbacks and convoluted logic to fit a narrow set of use cases, but one that has elegant designs that allow for a flexible and durable design and architecture."
