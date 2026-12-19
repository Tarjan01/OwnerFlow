# Source and Owner merge directions

- Source-to-Owner merge uses the source repository's current local default-branch HEAD and does not fetch remote changes. Source and Owner worktrees must both be clean before starting.
- The source commit fast-forwards the Owner branch when possible. Diverged histories use a merge commit.
- If Git reports conflicts, keep the merge in progress in the Owner worktree and expose the conflict paths. The user may ask the Owner to resolve and commit the merge.
- After conflict resolution is committed, reuse the existing Owner Preview Diff and Merge flow to merge the Owner result back into source. Do not auto-resolve or reset a conflicted merge.
