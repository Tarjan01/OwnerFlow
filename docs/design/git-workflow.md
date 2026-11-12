# OwnerFlow Git Workflow

OwnerFlow gives each live Owner one persistent branch and one persistent
worktree. A committed repository starts that worktree from the imported base
commit. An empty clean repository starts an orphan branch with no commit.

Import does not automatically switch the user's source checkout. The source
checkout remains on its existing branch, and Owner work happens in the managed
worktree.

OwnerFlow does not automatically commit arbitrary dirty files. Import requires
a clean checkout. A completely empty unborn repository is clean and can be
imported directly; an unborn repository with staged, unstaged, or untracked
initial files must have those files committed before import. Owner changes need
checkpoint commits before calling `sync_owner_to_source`.

## Read-only status and worktree health

OwnerFlow observes the source checkout and each live Owner worktree separately.
The status includes the checkout path, symbolic branch when available, full and
short HEAD, clean or changed state, and changed paths without file contents.
An empty clean unborn checkout reports its branch with `No commits yet`.

The source checkout and Owner worktree may have different cleanliness. A missing
managed worktree is reported as `Missing`; an existing path that cannot be read
as a usable Git checkout is reported as `Unavailable`. These states are visible
to the user and never trigger automatic recreation, reset, cleanup, commit, or
branch changes.

Status is recomputed at runtime hydration, import, Owner creation, terminal turn
or interrupt boundaries, synchronization, and an explicit browser state
snapshot refresh. There are no filesystem watchers or polling in this slice, so
changes made between those lifecycle boundaries may remain stale until the next
refresh.

## Owner lifecycle cleanup

Deleting an Owner removes its live conversation and App Server thread while
preserving the imported project and source checkout. By default the managed
worktree and its persistent branch are detached and retained for the next
Owner; a new Owner adopts the one retained checkout in place without reset,
stash, commit, or overwrite operations. The source checkout is never switched
automatically.

Closing a live project is not deletion. It waits for the active turn to reach a
terminal state, then unsubscribes the retained App Server thread and persists
the project as closed. Reopening the same canonical repository revalidates the
source checkout, resumes the retained thread, and restores the existing
project and worktree instead of creating a duplicate.

A pending close is a project lifecycle boundary. New unique Owner sends,
creation, deletion, model/effort updates, and compaction are rejected immediately
while close is pending and while the project is closed. Operations already in
flight when close begins are allowed to quiesce, and completed client-id replays
retain their existing idempotent result. Interrupt remains available only for a
real active turn. These guards are project-scoped and do not serialize unrelated
projects.

Removing a retained worktree is a separate explicit operation. It verifies the
checkout belongs to the imported repository, requires confirmation for clean
worktrees, and requires a second confirmation before discarding dirty files.
The branch is retained even when its worktree is removed. A removed worktree
record remains audit-visible but is not adopted by a later Owner; that Owner
gets a new managed worktree. Automatic branch deletion, multi-retained-worktree
selection, and multi-Owner integration are deferred.

## Owner audit and source synchronization

The Owner is the decision maker for the single-Owner integration path. It may
audit its own branch or ask a read-only Review Worker to inspect the Owner
worktree. Workers report findings and never integrate Git changes. The Owner
commits completed work on its managed branch, then calls the Owner-only
`sync_owner_to_source` MCP tool when the work is ready.

The Coordinator re-inspects the source checkout and Owner worktree for every
call. It requires a symbolic source branch, a clean committed Owner branch,
matching managed-repository identity, and a source HEAD that is an ancestor of
the Owner HEAD. If the Owner branch is behind or diverged, the result is a
visible conflict; the Owner merges the current source branch in its own
worktree, resolves and commits there, and retries. The Coordinator never leaves
a merge conflict in the source checkout and never switches that checkout to a
different branch.

Before the ancestry check, dirty source paths are partitioned. Only dirty paths
under source `FlowMemory/` may be staged and committed automatically, using the
stable message `OwnerFlow: update Project Memory`. Any other dirty source path
blocks synchronization without staging or committing it. A successful call
performs only `git merge --ff-only <owner-branch>` in the source checkout; an
already equal source and Owner HEAD is a successful no-op. Blocked, conflict,
failed, and successful results include truthful bounded Git details in the
Owner timeline, Project Activity, and refreshed Git status.

Multi-Owner integration, branch deletion, automatic retries, and temporary
integration worktrees remain deferred.

## Shared Project Memory

Project Memory belongs to the imported source repository. The root
`AGENTS.md` and Markdown files under `FlowMemory/` are read from the
source checkout, never from an Owner worktree. Ordinary live Owner and Worker
threads receive Coordinator-backed MCP list/read/create/update/delete tools.
`AGENTS.md` is visible but read-only; mutations target only source
`FlowMemory/`. After a durable successful write, the Coordinator refreshes
Project Memory and publishes the updated project snapshot over SSE. Temporary
sessions do not receive these tools.

OwnerFlow does not change whether the user tracks `FlowMemory/` in Git.
When it is tracked, an Owner worktree can contain a branch-local copy. That
copy is not authoritative Project Memory. If it is modified, the Coordinator
reports a visible warning to the user but does not steer or interrupt the
Agent, append a warning to its conversation, or automatically copy, restore,
delete, or ignore the files. Source `FlowMemory/` changes are committed only by
the Owner synchronization preflight; Owner worktree Memory files still require
the Owner to commit them on the Owner branch. Worker changes are reported to
the Owner and are never integrated by a Worker.
