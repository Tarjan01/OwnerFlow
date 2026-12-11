# OwnerFlow Git Workflow

By default, OwnerFlow gives each live Owner one persistent branch and one
persistent managed worktree. A new worktree starts from the current HEAD of the
project default branch. An empty clean repository starts an orphan branch with
no commit. An Owner can instead use the imported project checkout directly; the
direct-checkout flow is described below.

Import saves the current local branch as the project default. Project settings
can select another local branch and switch the source checkout to it. Reopening
a project restores its saved branch before resuming sessions. If Git cannot
switch safely, OwnerFlow shows the error so the user can fix it and retry.

OwnerFlow does not automatically commit arbitrary dirty files. Import requires
a clean checkout. A completely empty unborn repository is clean and can be
imported directly; an unborn repository with staged, unstaged, or untracked
initial files must have those files committed before import. Owner changes need
checkpoint commits before the user can approve a merge.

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
or interrupt boundaries, Memory mutations, branch changes, merges, and an
explicit browser state snapshot refresh. There are no filesystem watchers or
polling in this slice, so changes made between those lifecycle boundaries may
remain stale until the next refresh.

## Owner lifecycle cleanup

Deleting an Owner removes its live conversation and App Server thread while
preserving the imported project and source checkout. By default the managed
worktree and its persistent branch are detached and retained. When creating an
Owner, the user may select an available, unassigned retained checkout. Adoption
preserves its files and branch and creates a new Owner identity and thread.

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
record remains audit-visible. The user can choose an available retained
checkout or create a new managed worktree.

## Owner audit and merge

The Owner commits completed work on its managed branch. Preview Diff in the
Owner's Git panel opens the workspace's Diff Review tab. Opening a preview from
another Owner updates the same tab. The user selects a file, reviews its changes
against the project default branch, and clicks Merge to approve integration.
The preview includes committed, staged, unstaged, and unignored untracked changes.
Merge requires a preview the tab can display successfully.

The Coordinator re-inspects the source checkout and Owner worktree for every
preview and merge. Merge requires the source checkout to be on the selected
target branch, both checkouts to be clean and belong to the project repository,
and the reviewed target OID to be an ancestor of the reviewed Owner OID. The
Owner branch and both reviewed OIDs must still match when the user clicks
Merge. If the Owner branch is behind or diverged, the Owner brings the target
branch into its own worktree, resolves conflicts, and commits there. The user
then reviews a fresh diff. A reviewed merge uses `git merge --ff-only
--no-overwrite-ignore <reviewed Owner OID>` in the source checkout, so Git
updates the selected branch and its index/worktree together and preserves an
ignored path that would be overwritten. Configured Git hooks run and their
failures are returned to the user.

Successful Project Memory create, update, and delete operations commit dirty
source `FlowMemory/` paths to the saved default branch using the stable message
`OwnerFlow: update Project Memory`. The source checkout must be on that branch
before a Memory write starts. Git commits only `FlowMemory/`, preserving
unrelated staged and unstaged source changes. Commit errors return through the
Memory operation result. Owner code remains on its managed branch until a clean
frontend review is approved and the reviewed target ref is advanced.

## Direct source-checkout Owners

Create Owner can select **Use project checkout**. OwnerFlow starts the thread in
the imported checkout at its current branch and HEAD after the normal project
lifecycle and trust checks. It records the full HEAD as that Owner's change
baseline, or `null` when the repository has no commit yet. Direct Owners do not
create a managed branch or worktree. Multiple direct Owners can use the same
checkout, so their edits and edits from other actors are shared.

The direct Owner and its Workers use the imported checkout path as their cwd.
Worker workspace permissions continue to use the existing workspace access
setting and that same path.

The direct Owner's **Changes** review compares committed history from its
captured baseline to the current HEAD, then includes staged, unstaged, and
standard unignored untracked files in the checkout. This includes changes that
were already present when the Owner started and changes made by other actors.
An unborn baseline uses the repository's empty tree, so later first commits are
visible. Direct-checkout changes have no branch-to-branch merge action because
they are already in the imported checkout.

Deleting a direct Owner uses keep mode: Owner and Worker threads and temporary
documents are cleaned up while the checkout's files, index, HEAD, and branch
are preserved. The checkout is not added to the retained managed-worktree
pool. Requests to remove a direct Owner's checkout are rejected before thread
or temporary-document cleanup begins.

Reopening a project with a persisted direct Owner can resume that Owner on a
dirty unborn checkout when it remains on the saved symbolic default branch.
Initial import still requires a clean checkout, and the existing source branch
switch rules are unchanged.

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
delete, or ignore the files. Source `FlowMemory/` changes may be committed by
the authorized MCP Memory operation; Owner worktree Memory files still require
the Owner to commit them on the Owner branch. Worker changes are reported to
the Owner and are never integrated by a Worker.
