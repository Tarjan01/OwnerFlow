# Source Structure

`packages/shared/src/` defines the domain, HTTP, SSE, MCP, and persistence
contracts used by the Coordinator and Web app.

The Coordinator source is organized by responsibility:

```text
apps/coordinator/src/
├── index.ts, server.ts, cli.ts  # process, HTTP/SSE, and CLI entry points
├── coordinator.ts               # composition, shared state, and API facade
├── app-server/                  # Codex transport, config, protocol, snapshots, and failure projection
├── artifacts/                   # Owner-scoped Artifact storage and migration
├── diagnostics/                 # Coordinator logs and diagnostics
├── git/                         # repository and worktree operations
├── mcp/                         # MCP bridge and server identity
├── memory/                      # Project Memory storage and operations
├── messaging/                   # FIFO dispatch, interruption, and conversation helpers
├── owner/                       # Owner lifecycle, model, compaction, and deletion state
├── project/                     # project lifecycle, close state, Git/Memory integration
├── settings/                    # settings and context inspection
├── storage/                     # persisted application state
├── support/                     # shared JSON, deferred, identity, and path helpers
├── temporary/                   # Temporary Session lifecycle and policy
└── worker/                      # Worker lifecycle, permissions, presets, reports, and attention state
```

`coordinator.ts` connects the Coordinator's feature modules and owns shared
in-memory state. The shared direct-send path and controller adapters also
remain there. `app-server/threadSnapshot.ts`, `app-server/turnSnapshot.ts`,
and `app-server/transportFailure.ts` project Agent state from explicit App
Server snapshots. Domain controllers use
typed host interfaces to access the operations they need. Unit tests live next
to their implementations;
cross-domain Coordinator, HTTP, MCP, and smoke tests live at the source root.

`artifacts/service.ts` owns Artifact operations and `artifacts/migration.ts`
migrates files from the two legacy Artifact roots before Worker recovery. Model and
effort selection lives in `settings/modelSelection.ts`; Worker close state
projections live in `worker/closeState.ts`. The Coordinator serializes their
persisted state updates.

`worker/transport.ts` owns the Worker-specific `thread/start` and
`thread/resume` request construction, MCP binding config merge, and response
normalization. Coordinator remains responsible for transport lifetime and
current-transport checks.

`app-server/config.ts` contains the shared `config/read` project mapping used
by project and Owner worktree trust checks.

`support/deferred.ts` provides the single deferred-promise helper used by the
Coordinator and lifecycle controllers.

Owner deletion projections live in `owner/deletionState.ts`, project close
rollback transforms live in `project/closeState.ts`, and Worker terminal
delivery attention lives in `worker/terminalAttention.ts`. These modules only
calculate or coordinate their own feature state; Coordinator remains the sole
publisher and persisted-state writer.

In `apps/web/src/`, `App.tsx` connects application state and Coordinator API
calls, `components/` contains the views, and `selectors.ts`, `state.ts`, and
`coordinator.ts` hold shared UI state, selectors, and API access. The
`components/dialogs/` directory groups project, Owner, Worker, and Temporary
Session dialogs around their shared `DialogFrame`. `components/preview/` holds
Memory and Artifact previews. `components/conversation/` separates timeline
cards, approval forms, and project panels from the conversation view. Runtime
prompts are indexed in [`prompts/README.md`](../../prompts/README.md).
