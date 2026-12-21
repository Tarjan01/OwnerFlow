# Queue steering

- Scope queue operations to the selected target. Agent targets use the project ID and agent identity. Temporary sessions use the session ID.
- A row's Steer action sends every queued message from that author in queue order. Messages without a sender belong to the user. Each Worker is identified by worker ID. The parent Owner is a distinct author for messages queued through create_worker or worker_send.
- Steer All sends the entire queue for that target. Delete removes only the selected message.
- In the conversation composer, Enter submits through the current send action and Ctrl+Enter inserts a line break. Enter used to confirm IME composition leaves the draft unsent.
