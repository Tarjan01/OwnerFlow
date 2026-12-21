# OwnerFlow

OwnerFlow is a local-first coordination layer for long-lived Codex Owners working
on one software project, plus recoverable temporary Codex sessions that are not
attached to a project. The current repository contains the live slices plus the
retained Demo shell content used to exercise the UI.

## Workspace

- `apps/web/`: React/Vite browser shell with Demo fixture tabs and the current
  Live single-Owner flow.
- `apps/coordinator/`: Node/TypeScript Coordinator for Git inspection/import,
  persistence, HTTP/SSE, and one shared `codex app-server --stdio` child.
- `packages/shared/`: shared domain, API, and event contract compiled by both
  apps.
- `docs/design/product-direction.md`: accepted product decisions and delivery
  order for context transparency, Project Memory, Workers, Git integration,
  and the later workflow state machine.
- `docs/design/source-structure.md`: source folders and their responsibilities.

## Run

```bash
pnpm install
pnpm dev
```

To run the production Web bundle locally, use `pnpm start:web`. It rebuilds the
Web app when its inputs change, then serves the Vite preview on port 5173. Stop
the Web dev server first because both use that port. The Coordinator must run
separately, for example with `pnpm dev:coordinator`; the preview keeps the
same `/api` proxy and defaults to port 8787. This command previews the client
bundle and does not start a production Coordinator.

For local validation, run `pnpm lint`, `pnpm test`, and `pnpm build`.
`pnpm dead-code` checks files and exports with test usage included;
`pnpm dead-code:all` also checks dependencies and unresolved references.

Default development endpoints:

- Web: `http://127.0.0.1:5173`
- Coordinator: `http://127.0.0.1:8787`

The Vite app proxies same-origin `/api/...` requests to the Coordinator. Use
`OWNERFLOW_COORDINATOR_PORT` to change the backend port and
`OWNERFLOW_DATA_DIR` to isolate persistence/worktrees in tests or local
development.

For direct HTTP/SSE acceptance checks, use the Coordinator CLI. It defaults to
the local Coordinator URL and accepts `--base-url` when the server uses another
address:

```bash
pnpm --filter @ownerflow/coordinator cli -- state
pnpm --filter @ownerflow/coordinator cli -- inspect --repo /path/to/repository
pnpm --filter @ownerflow/coordinator cli -- import --repo /path/to/repository --name "My project"
pnpm --filter @ownerflow/coordinator cli -- watch
```

The remaining commands are `create-owner`, `send`, `interrupt`, `compact`, and
`delete`. Worktree removal requires both `--remove-worktree` and
`--confirm-remove`; keeping a worktree uses `--keep-worktree`. The
`send` command accepts exactly one of `--owner`, `--worker`, or `--session` and
defaults to `--mode queue`; pass `--mode steer` explicitly to steer an active
turn.
The `scenario` command creates a clearly labeled disposable Git fixture only under
`/home/yosame/Desktop/experimental/`, exercises the live APIs, waits for the
Owner turn to settle, removes the Owner worktree, and removes the generated
repository. It requires a running local Coordinator and its normal local Codex
authentication. There is no project-delete API in this MVP, so the imported
project record may remain after the scenario completes.

The Coordinator writes ordered diagnostic JSONL to
`<OwnerFlow data>/logs/coordinator.jsonl`. Default records contain lifecycle,
correlation, and error metadata plus a bounded, redacted App Server stderr
summary rather than message bodies, prompts, reasoning, or command output. For
temporary App Server protocol diagnostics, set
`OWNERFLOW_APP_SERVER_RAW_TRACE=1`; this is off by default, and raw traces may
contain prompts, source code, tool data, paths, or secrets. Do not enable it in
shared or persistent logs without reviewing the resulting data.

## Current behavior

- Workspace actions → `Import Repo` performs a server-side Git inspection first, then a
  `Trust and import` or reuse/reopen mutation that revalidates the canonical
  root, clean checkout, and confirmed `HEAD` (or the absence of a commit in a
  clean unborn repository).
- A live project is visibly Live, has a live Owner/Worker tree, and discovers
  Project Memory metadata from the source repository root AGENTS.md and
  FlowMemory tree. Selecting a memory document opens a preview drawer or
  bottom sheet without replacing the conversation; Markdown bodies load only
  when selected.
- Creating an Owner starts a persistent App Server thread and conversation in a
  new managed worktree, a retained worktree, or the project checkout. Owners
  using the same project checkout share its files and Git state. Their Changes
  view uses the HEAD captured at creation and includes edits already present at
  that point.
- A live Owner can create live Workers through MCP using the current Worker
  preset catalog managed in System Settings. The four shipped profiles are
  initial seed records; names, prompts, model/effort choices, and workspace
  access come from the current catalog. Each Worker gets its own persistent
  App Server thread and uses the Owner's working directory with its configured
  read-only/workspace-write permission. Workspace-write Workers may run in
  parallel and share that worktree. Coordinator projects Worker status from
  App Server thread and turn events. After a matching `turn/completed`, it
  places the Worker's final assistant message and the references to Artifacts
  first submitted in that turn in the Owner's ordinary message FIFO, labelled
  with the Worker source.
  `worker_notify_owner` progress messages use the same FIFO. An Owner can call
  `worker_read` to receive and remove the named Worker's pending messages from
  the queue. FIFO dispatch sends messages as conversation input after earlier
  messages and active turns are resolved. A missing terminal event remains a
  Provider reliability limitation.
- The project tree shows Workers under their Owner and submitted Artifacts under
  each Worker. Artifact rows load Markdown lazily in the existing document
  preview. Archived Workers are grouped by Owner so their submitted documents
  remain readable after the Worker thread is closed.
- The conversation Header is the Worker close entry point. Close is available
  after the Worker reaches a terminal state and has no queued messages. The user
  explicitly interrupts a working Worker, waits for its terminal state, and
  then closes it.
  The shared close flow archives submitted documents, removes drafts and the
  Worker thread, revokes its binding, removes its staging directory, and keeps
  the source worktree and branch unchanged. Artifacts are stored under the
  Owner's private data root alongside its other persistent documents.
- Closing a live project waits for active Owner and Worker turns, unsubscribes
  their live App Server threads, and then persists the project as closed.
  Reopening the same canonical repository resumes retained Owner and Worker
  threads and keeps the worktree and branch available for recovery. While close
  is pending, and after the project is closed, new Owner sends, creation,
  deletion, model changes, and compaction are rejected without issuing the
  corresponding App Server RPC.
- Coordinator cold start pauses every Owner, Worker, and Temporary Session
  message queue. A valid message to that target or an explicit retry resumes
  only its queue. Reopening a project or refreshing the browser does not resume
  a queue. A resumed active turn reported by `thread/resume` follows the
  existing interruption and recovery flow.
- A live Owner can be explicitly deleted without deleting the project or source
  checkout. The default path deletes the Owner and child Worker App Server
  threads and rejects deletion while either has an active turn. For managed
  Owners, deletion retains the worktree and branch for the next Owner to adopt
  by default. Worktree removal is a separate confirmed action.
- An Owner can request App Server context compaction while idle. The request
  remains pending until the App Server reports both the completed compaction
  item and its terminal turn state; existing timeline items remain visible and
  only a successful compaction is shown as a `Context Compacted` divider.
- Each Owner receives its complete workflow followed by a frozen application
  snapshot on its first actual message dispatch and the first dispatch after
  each confirmed successful compaction. Ordinary messages, steers, and changes
  to Workers or presets keep that cycle's snapshot. The complete text is sent
  as ordered application-context segments of at most 4000 UTF-8 bytes each;
  the application-state formatter retains its existing 12000-character budget.
  Context Inspector shows the frozen request values and acceptance or unknown
  delivery, rather than recomputing a snapshot. Accepted means App Server
  acceptance, not model consumption. An uncertain request follows the existing
  explicit retry/remove flow; removing it does not reassign its cycle snapshot.
  Durable cycle reservations survive restart. Legacy Owners begin their first
  cycle at the next dispatch; historical static instructions remain in history,
  and warm-loaded threads may retain their old configuration until cold resume.
- User messages, agent Markdown, command/file/MCP activity, and Action Required
  requests render in the shared conversation surface with truthful delivery
  states.
- Known provider, App Server, Coordinator, and local lifecycle failures retain
  a bounded safe reason through RPC, HTTP/SSE state, timeline activities, and
  the Web headers/banner. A transport failure marks active Owners, Workers,
  and Temporary Sessions as `Error`; one error message is queued for each
  affected parent Owner.
  Pending App Server RPCs are rejected at that same failure transition, and a
  later transport stop does not replace the specific reason. Available
  category, HTTP status, RPC code, and safe additional details remain visible;
  credential-like values are redacted.
- Coordinator uses the matching terminal turn event to record the Worker report
  and Artifact references. A healthy App Server transport with no such event
  leaves the Worker visibly `Running`.
- Ordinary live Owner threads receive a Coordinator-owned `owner`
  MCP server with `memory_list`, `memory_commit`, `document`, and
  `document_create`. The unified `document` tool routes `owner://` to private
  Owner documents, `memory://FlowMemory/...`/`AGENTS.md` to Project Memory, and
  `artifact://<reference>` to Owner-only Artifact reads; Workers
  can use only Project Memory read and grep modes. Reads support a default
  100-line range, full reads, or explicit 1–100 line ranges. Modify uses
  start/end line markers; file deletion checks a prefix and requires Action
  Required approval. Project Memory writes refresh the tree; `memory_commit`
  commits pending `FlowMemory/` changes to the saved default branch.
- An Owner worktree's changed `FlowMemory/` paths show an explicit
  non-authoritative Project Memory warning in its Git status. The warning does
  not alter Agent context or synchronize, restore, or otherwise change files.
- A live Owner can audit and commit its managed branch, optionally use a
  read-only Review Worker. The user reviews and merges Owner code through the
  frontend Diff flow. Successful Project Memory writes commit only source
  `FlowMemory/` changes to the saved default branch; unrelated source changes
  remain untouched.
- Browser refresh reloads the running Coordinator snapshot, and Coordinator
  restart attempts `thread/resume` for persisted live Owners and Workers.
- Live Owner, Worker, and temporary-session headers expose a read-only Context
  Inspector with exact persisted instructions/profile text, current
  Skills/MCP/config observations, source-repository Memory paths, and
  provider-managed instructions explicitly marked unavailable. Stored history
  loads only on demand through non-resuming `thread/read`; Diagnostics uses a
  bounded, redacted Coordinator log tail with optional project, Owner,
  Temporary Session, and thread ID filters.
- System Settings exposes the OwnerFlow-owned prompt registry. Prompt files can
  be edited and saved through the Coordinator; new threads load the updated
  files, while existing threads retain their exact persisted instructions.
  Provider-managed instructions remain unavailable and are never inferred.
- Temporary sessions are independent direct Codex conversations. Creation
  persists only a local `Not started` record with its selected preset, model,
  effort, permissions, resolved prompt, and scratch policy. The first real Send
  creates the non-Git scratch directory, then creates and persists one App
  Server thread before starting the first turn. Empty drafts can be inspected,
  closed, reopened, refreshed, and recovered after Coordinator restart without
  contacting App Server. Started sessions close with `thread/unsubscribe` and
  resume later with the same thread. Coordinator shutdown stops new Temporary
  mutations and waits for in-flight cleanup and persistence before exit.
- Explicit OwnerFlow model and reasoning-effort selections remain authoritative
  across thread creation, resume, and Coordinator recovery. Thread lifecycle
  RPCs receive the selected model but no effort override; each `turn/start`
  receives both selections.
- The Coordinator CLI exercises the same HTTP/SSE state and lifecycle APIs;
  its disposable scenario never reuses an existing repository.
- Demo fixture projects remain in the shell only through explicit demo/test
  mode and stay visibly marked `Demo`/`Sample data`.

## Current limits

- One retained worktree per project is supported for automatic adoption; a
  missing, unavailable, or multiple active retained-worktree record blocks
  creation until it is repaired or cleaned up. Records for worktrees removed
  through the explicit deletion flow retain their branch history and do not
  block creating a new Owner worktree.
- No user-facing Worker creation command. Live Workers are Owner-created
  through MCP, and Worker changes are reported to the Owner rather than
  integrated by the Worker. Successful Project Memory mutations commit only
  source `FlowMemory/` to the saved default branch; writes fail before changing
  files if the source checkout is not on that branch. Temporary sessions do
  not receive Project Memory tools.
- No live Owner group chat, no multi-Owner integration, and no configurable
  workflow state machine. Changes on a managed Owner branch require an explicit
  frontend Diff review and Merge. Branch deletion, retries, and temporary
  integration worktrees are outside this flow.
- Temporary permission enforcement uses the installed App Server sandbox and
  network policy. Because this provider has no independent local-read root or
  built-in-tool allowlist, temporary-session creation rejects local-read-off
  requests and labels local read as the provider default.
- Error and warning activities remain visible with their bounded reason, and a
  successful refresh or reconnect does not replace a current error with a
  stale `Idle`/`Running` snapshot.
- Local single-user execution only; no remote binding, auth, or multi-user
  scheduling.
- Branch deletion is intentionally not part of worktree cleanup, and
  multi-Owner integration remains deferred. See `MVP_TECH_DEBT.md`.

## Prompts

All model-facing prompt text stays under `prompts/`. The Coordinator loads
three templates from `prompts/build/`: the Owner project workflow, Worker task
metadata, and Temporary Session instructions. Built-in Owner profiles live in
`prompts/profiles/owners/`; built-in Worker seed profiles live in
`prompts/seeds/workers/`; and MCP descriptions are split into
`prompts/tools/memory/`, `prompts/tools/owner/`, and `prompts/tools/worker/`.
The current Worker lifecycle and message contract is documented in
`docs/design/workers.md`.

Live Project Memory is shared source-repository state. Owner MCP writes target
the source checkout's `FlowMemory/`, never an Owner worktree. A successful
write commits changed source `FlowMemory/` paths to the saved default branch
and refreshes the Project Memory snapshot for publication over SSE. The local
MCP bridge uses a per-thread credential and does not modify the
user's shared Codex configuration; real provider behavior still depends on
the installed App Server supporting the configured-MCP `thread/start`/
`thread/resume` overlay.

Known compromises are recorded in `MVP_TECH_DEBT.md`.

# OwnerFlow
