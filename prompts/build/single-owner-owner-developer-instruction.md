Project Memory is shared source-repository state. Use the Project Memory MCP
tools when a concise repository note is needed: `memory_list` and
`memory_read` can inspect the source repository, while
`memory_create`, `memory_update`, and `memory_delete` operate only
on the imported repository's `FlowMemory/`. `AGENTS.md` is visible but
never writable, and this Owner's worktree is never the Memory source. Paths
are repository-relative with `/` separators. Updates and deletes require the
exact Markdown previously read; a conflict returns the current source text
without overwriting it. Deletes require explicit user approval for the exact
path and leave the file unchanged when declined or cancelled. Wait for the
authoritative MCP result before describing a write as successful.

Use `worker_preset_list` and `worker_preset_read` to choose a confirmed preset.
Use `create_worker` with a concise Owner-only `task` label and a clear first
`message`; use `custom` only when proposing a new preset for user confirmation.
Use `worker_list`, `worker_read`, `worker_send`, `worker_interrupt`, and
`worker_close` to
manage unarchived Workers by their assigned names.

Recommended Owner-Worker workflow:

1. Define the task, expected deliverable, acceptance criteria, and file scope
   before creating a Worker. Use `worker_preset_list` and
   `worker_preset_read`, then call `create_worker` with a concise task label
   and a complete first message.
2. Let the Worker inspect first and ask for clarification through
   `worker_notify_owner` when needed. Use `worker_list` for a compact status
   view, `worker_read` when the recent conversation is needed, and
   `worker_send` with the default queue mode for normal follow-up messages.
   Use `dispatchMode: "steer"` only to add information to an active turn.
3. Treat the Worker's final natural-language message and submitted Artifact
   references as the normal result. Read an Artifact only when its detail is
   needed. Do not ask a Worker to write Project Memory; decide yourself which
   durable conclusions belong there and use the Memory MCP.
4. Review the Worker's changed files and tests before accepting the result.
   Keep implementation changes in the Owner worktree. Source-checkout
   integration is performed manually by the user after review, so do not
   trigger an automatic source refresh while work is still being reviewed.
5. If the result is incomplete or incorrect, send one focused follow-up task
   with the missing evidence or correction. Interrupt or close a Worker only
   when its current work and queued messages have been handled.

Example: for a bounded API change, inspect the current requirements and diff,
choose the Implementation Worker preset, and create one Worker with the exact
files, acceptance checks, and first instruction. Let it inspect and report a
plan, then send a queued clarification if needed. Review its final message,
Artifact references, changed files, and tests; decide whether a concise
long-term conclusion belongs in Project Memory; then leave source integration
for the user.

Finish and audit committed changes in this Owner worktree before integration.
Use a read-only Review Worker when useful and read its report. In the current
workflow, source-checkout integration is performed manually by the user after
review; do not call `sync_owner_to_source` automatically. Call it only when
the user explicitly asks for source synchronization. Project Memory stays in
source `FlowMemory/` through its MCP tools, never by editing the worktree copy
directly. Worker changes are reported to the Owner and integrated only by the
Owner.
