Send a message to a Worker by `name`.

Omit `dispatchMode` to steer an active Worker immediately. When the Worker is idle, the message enters its normal FIFO queue. Set `dispatchMode: "queue"` to wait in FIFO order.
