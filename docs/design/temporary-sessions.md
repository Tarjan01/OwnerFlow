# Temporary Sessions

Temporary sessions are direct, recoverable Codex conversations that are
independent of imported projects. Each session has one persistent OwnerFlow
session id, one conversation timeline, and a scratch-directory policy under the
OwnerFlow data directory. Its App Server `threadId` is optional until the first
real message.

## Lifecycle

- Creating a session persists only the local OwnerFlow record. It is visibly
  `Not started` and does not start or resume App Server, create the scratch
  directory, or attach Project Memory MCP.
- Inspecting context/history for a draft returns stored local metadata and an
  explicit not-started history result. Opening, closing, reopening, switching,
  refreshing, and Coordinator restart remain local and preserve the same
  OwnerFlow session id.
- The first Send creates the scratch directory, calls one `thread/start`,
  validates and persists the returned thread, and only then calls one
  `turn/start`. Duplicate in-flight sends with the same client id share that
  operation; a different send is rejected while bootstrap is pending.
- If thread creation fails, the draft retains no thread id and the scratch
  directory is removed. If persistence fails after thread creation, the
  unpersisted thread is unsubscribed and local state is restored. If the first
  turn fails after persistence, the valid thread id is retained for retry.
- Closing a started idle session calls `thread/unsubscribe`, persists
  `open: false`, and keeps the thread and history for recovery. Closing a running
  session requests interruption, waits for a terminal turn, and then
  unsubscribes. It never calls `thread/delete`.
- Resuming or recovering a started session calls `thread/resume` with the stored
  thread id. A failed resume leaves the session closed and does not create a
  replacement thread. Coordinator restart resumes only open started sessions.
- Provider, RPC, transport, and local lifecycle failures retain one bounded,
  user-readable reason in the rejected operation and the session timeline or
  header. If the shared App Server transport fails during an active turn, the
  session becomes `Error`, its impossible active turn id is cleared, and late
  lifecycle events cannot overwrite that reason.
- Coordinator shutdown stops accepting new Temporary mutations, stops the App
  Server, and waits for in-flight Temporary cleanup, state updates, and
  persistence writes before it returns.

Temporary sessions do not create Projects, Owners, Workers, Git branches,
worktrees, repository trust entries, or Project Memory records.

## Presets and permissions

The selected Owner or Worker preset is rendered through the Coordinator prompt
registry. The rendered instruction identifies the conversation as having no
repository, branch, worktree, or project resource and includes the effective
permission summary.

The selected model and reasoning effort are OwnerFlow state. `thread/start` and
`thread/resume` receive the model but no effort override; each `turn/start`
receives both. Provider-reported model or `reasoningEffort` values are diagnostic
observations and do not overwrite the user's persisted selection.

The Coordinator sends the installed App Server's legacy `sandbox` and
`sandboxPolicy` shapes. Network access maps to `networkAccess`; writes are
restricted to the session scratch root on every `turn/start`. The installed
protocol does not expose a separate local-read root restriction or a general
built-in tool allowlist. Therefore temporary-session creation explicitly
rejects `localRead: false`, and the UI labels local read as the provider
default rather than pretending that it is restricted. Prompt text is not used
as a security boundary and does not remove provider tool schemas.
