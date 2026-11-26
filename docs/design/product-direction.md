# OwnerFlow Product Direction

This document records accepted product decisions that are not yet all present
in the current live slice. Current behavior remains documented in `README.md`;
unimplemented compromises remain documented in `MVP_TECH_DEBT.md`.

## Product principles

- The Coordinator is the application backend, not an Agent. It owns App Server
  connections, persistence, routing, lifecycle operations, and Git integration.
- Owners are long-lived technical leads. They may make small, well-scoped edits
  in their own worktree, but large implementation, experiments, research, and
  noisy validation should move to Workers.
- The UI must distinguish persisted facts, provider events, local drafts, and
  inferred presentation state. Do not display one role or delivery state as
  another.
- Observation must not become hidden Agent intervention. When the Coordinator
  detects an unexpected but recoverable workspace condition, it reports the
  fact to the user without steering, interrupting, or appending a warning to an
  Owner or Worker thread. It must not silently rewrite, copy, discard, or
  reconcile files. The user decides the next action unless an explicit project
  policy or requested Coordinator operation already authorizes it.
- Owner context should stay small. Durable knowledge belongs in progressively
  disclosed Project Memory; large tool output and exploratory reasoning belong
  in Worker threads or collapsed activity details.

## Persistence and project tabs

Operational state remains in the platform OwnerFlow data directory, currently
`~/.local/share/OwnerFlow/` on Linux. Do not store Owner thread ids, private
conversation state, absolute worktree paths, or runtime metadata in a hidden
folder inside the imported repository.

Closing a project tab means hiding the project from the current tab bar. It
does not interrupt an active Owner and does not delete the project, thread,
conversation, branch, or worktree. Open/closed tab state is persisted. Opening
the same canonical repository later reopens the existing project and resumes
its persisted Owner instead of importing a duplicate. Destructive project,
thread, and worktree deletion remain separate explicit operations.

A System Settings tab is permanently available and cannot be closed.

## Context transparency

Add a Context Inspector rather than representing non-user instructions as a
user message. It should disclose every context source that OwnerFlow or App
Server can truthfully expose:

- the rendered OwnerFlow developer instruction;
- the selected preset or custom profile prompt;
- model, reasoning effort, cwd, sandbox, approval, and runtime settings;
- applicable `AGENTS.md` and Project Memory documents;
- discovered skills and their paths;
- MCP servers, tools, authentication state, and approval settings;
- stored thread, turn, and item history.

Each entry must identify its source and role. Provider-managed instructions
that App Server does not expose must be labeled as unavailable rather than
reconstructed or implied. A compact `Developer context initialized` event may
link to this inspector, but it must not be labeled as a User message.

Persist the exact rendered OwnerFlow developer instruction sent when a thread
is created. The inspector must not re-render the current template and present
it as historical fact after prompt files change. Context sources that App
Server resolves dynamically, such as current skills or project instructions,
must be labeled as current/effective unless an exact historical snapshot is
available.

## System Settings

The first Settings slice is read-only and uses App Server as the authority for
skills, MCP servers, tools, authentication state, and effective configuration.
Later mutation support may use the official App Server configuration methods.

Changing a shared Codex setting can affect Codex CLI, IDE, and other clients on
the same host. Any future write UI must label that scope explicitly, require a
confirmation, preserve truthful success/failure state, and reload the affected
MCP configuration. MCP approval settings may eventually be configured per
server and per tool, including automatic approval, but must not be silently
changed by OwnerFlow.

## Conversation and status presentation

- A healthy, ready Coordinator leaves the top connection banner hidden;
  connection, authentication, recovery, and request failures remain visible.
- User delivery remains `Sent`; an accepted Owner or Worker message displays
  `Received`.
- `Working` uses a visually distinct orange-red status badge.
- While a real turn is actively working, the timeline ends with a small
  animated three-dot indicator. It disappears at terminal `Idle`, `Error`, or
  `Interrupted` state and while the Agent is waiting for user action.
- Activity disclosure controls and status badges stay in the top-right of the
  card header. Long summaries wrap or truncate only in the left header region.
- Model and reasoning effort remain adjacent on desktop and the tested mobile
  layout. The overall toolbar may move below the title when space is tight.
- Git `Changed paths` is collapsed by default and shows its count before
  expansion.
- Git status, Owner clarification queues, Worker messages/results, and
  Project Activity have default-collapsed bodies and compact status/count
  headers. Expanded auxiliary content stays bounded so the chat timeline and
  composer remain usable.
- Worker selection opens the actual Worker conversation, context, approvals,
  send, and interrupt controls in connected mode. Pending approvals and
  failures remain discoverable from the Owner view with navigation to the
  affected Worker.
- Worker execution state and message delivery state are distinct: App Server
  thread and turn data provide execution status, while a completed Worker's
  source-labelled report may wait in the Owner's ordinary message FIFO. Persisted
  queue records and accepted outcomes provide the durable delivery state.

## Project Activity

Project Activity is an on-demand, project-scoped view of the existing bounded
Coordinator operation log. It records Memory mutation attempts with timestamp,
responsible Agent when known, path, operation, and actual outcome. Successful
source changes are distinguishable from failures and read-only operations.
Technical transport diagnostics remain available through Context Inspector.

New records cover Memory operations rather than every filesystem edit
performed by a shell or external application. Historical Owner synchronization
records remain readable with their available outcome, branch, HEAD, and
Memory-commit metadata; OwnerFlow no longer emits new records for that tool.

## Project Memory

Project Memory is shared source-repository state:

- root `AGENTS.md` is a visible level-zero document and also remains available
  to Codex through its normal project-instruction mechanism;
- durable notes live under source-root `FlowMemory/**/*.md`;
- discovery and reads are progressively disclosed;
- Owner worktree copies are never the Project Memory authority.

The live Memory phase exposes Coordinator-backed MCP list, read, create, update,
and delete tools to ordinary Owner threads. Writes are confined to source-root
`FlowMemory/**/*.md`, use exact expected Markdown for compare-and-write, and
refresh the existing Project Memory snapshot only after durable success. Delete
uses the existing explicit Action Required approval path. Raw searches, full
logs, long test output, and conversation transcripts do not belong in Project
Memory. Useful targets include accepted decisions, expensive code
understanding, external research conclusions, and unresolved questions.

Memory write authorization, refresh failure behavior, and Git visibility are
tested before broadening beyond the first live Worker. Successful Memory
create, update, and approved delete operations commit dirty source
`FlowMemory/` paths to the saved default branch with
`OwnerFlow: update Project Memory`. The source checkout must already be on
that branch. Git commits only `FlowMemory/`, preserving unrelated staged and
unstaged source changes, and commit errors return through the Memory operation
result.

Git-tracked `FlowMemory/` files may also appear as ordinary branch copies in an
Owner worktree. Those copies are not Project Memory authority; Memory MCP reads
and writes operate directly on the source checkout. Changed branch-local
Memory paths are explained as neutral information inside the expanded Git
section; the presentation is not a content-divergence check or evidence that a
source MCP write failed. The Owner must commit any intended Owner-branch
changes before the user can merge them.

## Worker order

The current slice supports multiple Workers under one Owner and uses editable
Worker presets stored in Coordinator application data. Each Worker has its own
App Server thread and uses the Owner worktree with its configured read-only or
workspace-write permission. Workspace-write Workers may run concurrently and
share the Owner worktree; task scopes are coordinated by the Owner.

Owner, Worker, and user messages use one persisted FIFO per receiving thread.
Worker progress messages and the final natural-language Worker report, with
submitted Artifact references, enter the Owner's normal message history as
source-labelled user input. The App Server's accepted response records delivery
acceptance; `turn/completed` records the end of that individual turn. OwnerFlow
does not create a separate Owner continuation or impose a result schema.

`worker_send` without `dispatchMode` steers an active Worker immediately and
uses the ordinary FIFO queue when no turn is active. Explicit `queue` waits
behind earlier messages; explicit `steer` may enter an active Worker turn
without consuming messages already waiting in that Worker's FIFO. Failed or
uncertain delivery pauses the target queue. A connection loss after sending may
leave the outcome uncertain; the UI retains that state across restart and labels
explicit resend as potentially duplicating the message.

Coordinator cold start pauses Owner, Worker, and Temporary Session queues.
Valid activity or explicit retry resumes only the affected target. Project
reopen, browser refresh, unrelated turn completion, and message deletion do not
resume a paused queue. App Server thread and turn events remain the authority
for Worker execution status.

Users can inspect a Worker's real thread, send or queue input, interrupt it,
review its Artifacts, and close it after it is terminal and has no queued
messages. Worker-to-Owner communication remains serialized by the Owner thread
FIFO. Worker Git integration and Owner-to-Owner collaboration are not part of
this slice.

Advanced multi-Worker scheduling, Owner-to-Owner collaboration, priority
policies, relevance probes, group alignment, and bounded discussion rounds
remain future work.

## Git integration

The project saves a local default branch. The user reviews the Owner worktree
diff against that branch and approves integration with the Merge button. The
workspace has one Diff review tab. Opening a preview from another Owner updates
that tab to the newly selected Owner. The first version shows a file list and
an inline diff with old and new line numbers. The Coordinator verifies both
checkouts are clean, the reviewed HEADs still match,
and the target HEAD is an ancestor of the Owner HEAD before running
`git merge --ff-only`. An Owner with a behind or divergent branch brings the
target branch into its own worktree, resolves conflicts, and commits there
before the user reviews a fresh diff. Successful Project Memory mutations
commit only source `FlowMemory/` changes to the saved default branch.

A project may have multiple independent Owners, each with its own thread,
branch, and managed worktree. Owner creation can continue an available,
unassigned retained worktree with a new Owner identity and thread, or create a
new worktree from the selected default branch's current HEAD. Each Owner has
its own conversation and review.

Future review assistance can help users assess the scope, purpose, and quality
of a change. Candidate capabilities include change summaries, data flow
analysis, and annotations on introduced constants and fallback code. Show
findings alongside the relevant changes so users can verify them in the diff.

## Workflow state machine

The configurable state machine remains an important differentiator but is
deliberately later than Project Memory and the bounded multi-Worker slice.

Runtime status (`Working`, `Idle`, `Action Required`, `Error`) is separate from
workflow status (`Exploring`, `Editing`, `Validating`, `Ready to Integrate`,
`Needs Alignment`, `Completed`). At the end of a turn, the Owner will eventually
use a Coordinator tool to select an allowed next workflow state. Entering a
state can trigger a small reviewed Coordinator action, such as integration or a
user-alignment barrier.

If a completed turn omits a required transition, an ephemeral read-only
`thread/fork` may classify the next state without modifying the Owner thread or
files. Uncertainty stops at `Needs Alignment`; it does not silently claim task
completion. User-defined states may select only reviewed Coordinator actions,
never arbitrary shell commands.

## Delivery order

1. Repair the bounded conversation UI issues listed above.
2. Add close/reopen project tabs and the fixed read-only System Settings shell.
3. Add the Context Inspector and diagnostics views.
4. Add Coordinator-backed Project Memory list/read/write MCP tools.
5. Validate the bounded multi-Worker support and Owner/Worker/Memory
   interaction.
6. Add user-reviewed source fast-forward integration.
7. Add independent Owner creation with explicit retained-worktree selection.
8. Add advanced multi-Worker scheduling and Owner-to-Owner coordination.
9. Add the configurable workflow state machine and its ephemeral transition
   audit.

User-reviewed Git integration follows Project Memory and bounded multi-Worker
support. Owner-to-Owner coordination and the configurable state machine remain
later work.

## First repair boundary

The first repair is UI-only and includes:

- keeping every activity disclosure control in the card header's top-right;
- laying out Model and Effort horizontally on wide screens;
- displaying `Received` for Agent messages while preserving `Sent` for users;
- using an orange-red `Working` badge and a terminal timeline three-dot working
  indicator driven by real turn state;
- collapsing Git changed paths by default.

It does not add project close/reopen, Context Inspector, Settings data, Memory
writes, Worker behavior, Git integration, or workflow states. Each behavior
requires focused Web regression coverage, including narrow-screen layout.
