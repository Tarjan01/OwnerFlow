# Browser terminal MVP decisions

- The terminal starts in the operating system user's home directory (`~`), independently of the selected project, repository path, or Owner worktree.
- Terminal sessions are valid only while the Coordinator process remains running. Coordinator restart does not restore terminal sessions.
