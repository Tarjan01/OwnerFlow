Synchronize the audited, committed Owner branch into the imported source
checkout. This is an Owner-only operation with no arguments: the Coordinator
derives the project, source checkout, and Owner branch from this authenticated
session. Before calling it, finish and audit the Owner worktree, use a
read-only Review Worker when useful, commit the completed Owner changes on the
Owner branch, and keep Project Memory edits in source `FlowMemory/` through the
Memory MCP. A successful result means the source branch was fast-forwarded.
For a `blocked` or `conflict` result, inspect the reported Git state, merge the
current source branch into the Owner worktree, resolve and commit there, then
retry. In the current workflow, call this tool only after the user explicitly
asks for source synchronization; ordinary review does not trigger it.
