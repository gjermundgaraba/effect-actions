# CLI commands

`ActionCli.remote` derives a command per action from the HTTP binding, calling the server, beside commands written by hand. notes-service's is `src/cli.ts`.

## Sub-features

- `cli-call` runs a derived command, an input field read from stdin.
- `cli-refuse` prints a declared error and exits 1.
- `cli-help` lists the commands and their flags.

## How to get to it (user POV)

A user runs `node --import tsx examples/notes-service/src/cli.ts <command>`, with `NOTES_URL` naming the server and `NOTES_TOKEN` their token.

## Driving it with the example's CLI

Preconditions: notes-service is launched on `$B`; `export NOTES_URL=$B NOTES_TOKEN=ada`.

- **Help.** `… cli.ts --help` lists `create-note`, `list-notes` and the hand-written `export` and `import`.
- **Create.** `echo "First draft" | … cli.ts create-note --title Plan` prints the note as JSON and exits 0.
- **Read back.** `… cli.ts list-notes` prints it, and `listNotes` over HTTP ([http.md](http.md)) lists the same `id`.
- **Refusal.** `echo hi | NOTES_TOKEN=reader … cli.ts create-note --title X` prints `ERROR` and `{"_tag":"Forbidden","message":"Requires notes:write.",…}` and exits 1.

## Gotchas

- Every command but `--help` needs `NOTES_TOKEN`, `get-status` included; without it the CLI prints one message saying to set it and exits 1.
- `export notes.md` writes a file in the working directory: write it into `$run`.
