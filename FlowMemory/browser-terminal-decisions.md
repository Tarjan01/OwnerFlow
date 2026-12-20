# Browser terminal MVP decisions

- The terminal starts in the operating system user's home directory (`~`), independently of the selected project, repository path, or Owner worktree.
- Terminal sessions are valid only while the Coordinator process remains running. Coordinator restart does not restore terminal sessions.
- Same-origin OwnerFlow clients can open Coordinator-managed shells in numbered tabs (`Terminal 1`, `Terminal 2`, …). Switching tabs and refreshing the page keep the shell running. Refresh reattaches to the existing session.
- Closing a tab ends its shell. Natural shell exit leaves the tab open with its exit status.
