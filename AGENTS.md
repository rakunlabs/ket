# Agent notes

- Go follows the rakunlabs layout: `cmd/ket`, `internal/*`, UI in `_ui/`
  built into `internal/server/dist` and embedded.
- **The command registry in `_ui/src/engine` is the source of truth.** After
  adding or changing a command, run `make gen` so `internal/catalog/catalog.json`
  (and so MCP and the agent) match. Every new capability ships as a command
  plus a way to verify it (query, check or render), never as UI-only code.
- Commands must be pure functions of the document (`apply`), so replaying
  the op log is deterministic. Error messages are read by models: say what
  is wrong and what to do.
- Commands that need the network (parts, autoroute) do it in `prepare`,
  and the fetched data goes into the op's arguments (`internal` fields hidden
  from tool schemas). `apply` never does I/O.
- replicad operations consume their inputs: work on `kernel.shape(name)`
  (a clone), never on cached shapes.
- Verify: `make lint` (golangci-lint, goreleaser check, svelte-check),
  `go test ./...`, `cd _ui && pnpm test`. Store tests need `KET_TEST_DSN`
  (see `make env`).
- Node.js and pnpm are pinned in `_ui/package.json`: run tools with
  `pnpm exec` (`pnpm exec tsx ...`), not `npx`, which refuses another Node.

## When Ket is missing something

An agent driving Ket over MCP (designing a part or a board) works inside
this repository, so a gap in Ket is fixed in Ket, not worked around in
the design. Examples: no command for the job, a command that cannot take
a needed option, a query that does not say what you need to know, a
render that cannot show it, a part or footprint the library lacks, an
error message that does not say what to do, or a bug.

1. Note the gap where it shows up, then finish the current step with what
   exists if you can. Do not fake the result: no hand-placed geometry
   standing in for a missing feature, no weakened checks.
2. Add the missing piece to the engine as a command, an option or a query
   (see the rules above): schema descriptions that tell a model when to use
   it, errors that say what to do, pure `apply`, I/O only in `prepare`.
3. Add a test in `_ui/tests` and a way to verify the result (a query,
   check or render option).
4. `make gen`, then `cd _ui && pnpm test` and `pnpm build`. The server
   serves the new build at once (`make run` reads `internal/server/dist`);
   call the `reload_ui` MCP tool so the open tabs load it, then use the new
   command on the design you were working on.
5. If the change affects how agents should work, update the agent guide
   (`_ui/src/engine/guide.ts`, served as the MCP instructions after
   `make gen`) and the README.
6. Tell the user what was added to Ket and why, separately from the design
   work. Commit or push only when they ask.

Keep each addition general: it should help the next design too, not only
the one in front of you. If it is large or changes existing behaviour, ask
the user first.
