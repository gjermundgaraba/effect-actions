# Comment review

Read the comment rule in AGENTS.md. Work only on comments in the supplied scope. Leave application code unchanged.

Keep comments covered by a listed exception, including documented negative type checks and permitted lint suppressions. Preserve constraints awaiting the caller's decision. Remove narration, commented-out code and comments that repeat the implementation.

For a claimed constraint or workaround, inspect the code path and trace the [rationale](rationale.md) when the reason is unclear. Flag unresolved claims for the caller. If a comment explains surprising behavior in our own code, identify what a name, type or structural change could make clear.

Report touched files, deletion count and skips. Mark each needed code change or disallowed suppression with `MUST KILL`, the exact symbol and one line of evidence. The caller owns those fixes.
