Inspect messages queued for the current Owner.

- `mode: "summary"` lists queued messages in FIFO order with age, sender, and a body preview of at most 40 characters.
- `mode: "read"` sends queued messages as new inputs to the current Owner turn using steer. Omit `sender` to send all queued messages. Set `sender` to `user` or a Worker ID/name from the summary to send that sender's messages.
- The result reports dispatch status without repeating message bodies. Message text and images use the existing send path.
