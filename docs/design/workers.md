# Workers

This document records the current Worker behavior in OwnerFlow.

## Creation

- A live Owner creates a Worker through the Coordinator-backed `create_worker`
  MCP tool. The Owner identity and project come from the bound MCP credential.
- Worker presets come from the editable Coordinator application-data catalog.
  The shipped profiles are seed records. A confirmed preset may be selected
  with field overrides; a custom configuration creates a pending preset draft
  and starts a Worker.
- `task` is the Owner's private Worker label. `message` is the first task
  instruction sent to the Worker.
- The Coordinator assigns the display name from its fixed common-name pool.
  Worker threads are separate from the Owner conversation history.
- The Worker record and initial task message are persisted together before the
  Worker is published and the first message is dispatched.

## Prompt and permissions

- A Worker developer instruction combines the shared Worker guide, task
  metadata, and the selected preset prompt. The current prompt sources are
  `prompts/system/worker-prompt.md`, the Worker task template, and the selected
  preset.
- Workspace access comes from the selected preset or confirmed custom setup.
  `read-only` Workers receive the read-only sandbox; `workspace-write` Workers
  can modify the parent Owner worktree.
- Workspace-write Workers share the Owner worktree and may run concurrently.
  Owners give parallel Workers clear task scopes and inspect their resulting
  changes before integration.
- Each Worker has a private Artifact staging directory. Submitted Artifacts are
  managed by the Artifact Store and remain separate from the Worker worktree.
- Each Worker also has a private temporary-document directory under OwnerFlow
  application data, outside the project worktree. Each Worker gets a separate
  writable scratch root; worktree access continues to follow `workspaceAccess`.
  Scratch contents are temporary, must not be committed or merged, and should
  be submitted as an Artifact when they need to be kept.

## Message delivery

- Each Owner, Worker, and Temporary Session thread has one persisted Coordinator
  FIFO. User messages, Owner-to-Worker messages, Worker progress messages, and
  Worker terminal reports use the same target queue and delivery state.
- FIFO dispatch sends Owner and Worker messages as App Server `userMessage`
  input. The Coordinator labels them with the source name in conversation
  history.
- `worker_notify_owner` queues a concise progress message for the parent Owner.
  A terminal Worker turn queues the final public `agentMessage.text` and appends
  references to Artifacts first submitted during that turn. The Owner can find
  earlier Artifacts with `artifact_list`. If Artifact lookup for a terminal
  report fails, the report directs the Owner to `artifact_list`. OwnerFlow does
  not parse a result schema or make an extra model call to summarize the report.
- By default, `worker_read` summarizes the latest turn with the last direct
  Worker reply, distinct edited paths, and counts by leading command name.
  Subsequent summaries mark the same reply `alreadyRead` and preview up to
  100 Unicode code points. The Owner MCP session remembers fully returned
  replies, including progress updates. Sent terminal reports remain
  identifiable in restored Owner history by Worker and turn.
- Use `mode: "detail"` to reread recent messages. The default `limit` is five
  turns with a maximum of 20. Earlier messages use `truncate` (default 100
  Unicode code points). A Worker reply at the end is returned in full.
- Both modes take the named Worker's pending messages in FIFO order.
  `queuedMessages` includes independent notifications in full. When the
  summary or detail already covers a terminal report for the same Worker
  and turn, the tool omits the duplicate queue entry. Any Artifact references,
  lookup notice or error flag stay in the entry with a pointer to the reply.
  A clipped detail message keeps its full queued report. The Coordinator
  removes the delivered entries together. Other entries retain their order
  and delivery state, including messages whose delivery is uncertain.
- `worker_send` without `dispatchMode` steers an active Worker immediately. If
  no turn is active, it enters the Worker's ordinary FIFO queue. Explicit
  `queue` waits behind earlier messages; explicit `steer` sends to an active
  turn without consuming earlier queued messages.
- A matching `turn/completed: completed` event marks the end of a turn and
  allows the next FIFO message to dispatch when the target is not paused. A
  completed turn does not itself mean the Worker task is complete.
- Provider rejection and uncertain delivery pause the target FIFO. If a
  request was written but no response arrived, the queued message remains
  marked uncertain across restart. The user can explicitly send it again or
  remove it; a resend may duplicate a message that already reached Codex.
- Coordinator cold start pauses Owner, Worker, and Temporary Session queues.
  After an Owner thread recovers successfully to a dispatch-ready state, its
  recovery pause is released after startup queue reconciliation and Worker
  progress or terminal notices can wake the Owner FIFO automatically. A notice
  that arrives during recovery waits for that reconciliation; a notice that
  arrives while the Owner turn is active waits for the normal turn boundary.
  Recovery failure, an interrupted recovery snapshot, explicit interruption or
  turn failure, transport uncertainty, and project or Worker close keep their
  own queue pause until the corresponding explicit recovery or retry path.
  A valid user message or explicit retry retains its existing per-target resume
  behavior. Project reopen, browser refresh, unrelated Agent completion, and
  message deletion do not resume a paused queue. New Worker initial messages
  follow the same rule.

## Status and attention

- Worker execution status comes from App Server thread and turn events. The
  persisted Worker record stores configuration and thread identity; it does
  not store a duplicate lifecycle status or latest result.
- The final Worker report reaches the Owner through FIFO dispatch or a
  `worker_read` tool result. FIFO dispatch shows the report as a source-labelled
  message in the conversation.
- A Worker error notice is yellow after the Owner message has been accepted.
  The color remains yellow after a normal Owner turn completion, turns red if
  the Owner also fails, and clears when the Worker returns actual content in a
  new turn. An undelivered error notice remains red. Ordinary progress messages
  do not create error attention.
- A terminal-report persistence failure is correlated with its own error
  notice, so an older delivered Worker error notice does not turn a new failure
  yellow.
- If both writes of a terminal Worker report fail, OwnerFlow keeps the Worker
  error visible and queues a short error notice through the Owner FIFO. If the
  Coordinator exits before that notice is queued, after restart the user
  inspects the resumed Worker conversation with `worker_read` and checks
  submitted Artifacts manually.
- Owner MCP tools include `worker_list`, `worker_preset_list`, `worker_read`,
  `worker_send`, `worker_interrupt`, and `worker_close`. Owner-facing Worker tools identify Workers by display name;
  internal project, Owner, Worker, thread, and turn ids remain Coordinator
  details.
- `worker_list` returns every unarchived Worker for the bound Owner regardless
  of lifecycle status. `worker_preset_list` returns confirmed reusable presets.

## Close and Artifacts

- A Worker with an active turn or queued messages cannot be closed. The user
  explicitly interrupts a working Worker, waits for its terminal state, and
  then closes it.
- Close archives submitted Artifacts, deletes the App Server thread, revokes
  the Worker MCP binding, removes its temporary-document directory and Artifact
  staging directory, and removes the Worker from active project collections.
  Submitted documents remain visible under the archived Worker name.
- If a delivered report's active Artifact reference no longer resolves after
  close, use `artifact_list({ archived: true })` and read the returned
  `archiveReference` with `document({ mode: "read", path: "artifact://<archiveReference>" })`. Active references use the listed `workerName/documentName` pair.
- The project tree renders `Owner -> Worker -> Artifact`. Artifact bodies load
  lazily in the existing document preview. Artifact files live under each
  Owner's private data root.

## Current limits

- Workers share one Owner worktree. OwnerFlow does not isolate overlapping
  writes or automatically integrate Worker changes into Git.
- Worker reports are scoped to the parent Owner and enter that Owner's FIFO.
- A provider that omits the terminal turn event leaves completion unknown;
  OwnerFlow does not infer it from idle status or ordinary message text.
