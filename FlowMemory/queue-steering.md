# Queue steering

- Scope queue operations to the selected target. Agent targets use the project ID and agent identity. Temporary sessions use the session ID.
- A row's Steer action sends every queued message from that author in queue order. Messages without a sender belong to the user. Each Worker is identified by worker ID. The parent Owner is a distinct author for messages queued through create_worker or worker_send.
- Steer All sends the entire queue for that target. Delete removes only the selected message.
- Support Steer for Protocol Owners and Workers using the existing target and sender selection rules. Steer supplies ordered new input to the same active logical turn; Queue waits for the turn to finish, and Interrupt is distinct. Reject an idle or stale target for explicit Steer and retain unsent queued messages.
- Make the turn steerable during the initial HTTP/SSE generation without falsely acknowledging delivery. Steer stops reading the current generation, not the entire logical turn. Keep already displayed partial text visibly marked as interrupted, not as a complete assistant answer in the model history. Keep completed work and use only confirmed context/continuation IDs, never an unfinished response ID.
- Let a started tool finish and persist its result before continuing. Skip tools not yet started, explicitly accounting for already registered calls as not executed. Preserve call/result pairs without re-execution. Hold new instructions through automatic compaction and consume them once in order at the next safe request within the same turn.
- In the conversation composer, Enter submits through the current send action and Ctrl+Enter inserts a line break. Enter used to confirm IME composition leaves the draft unsent.
