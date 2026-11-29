Read recent messages from a Worker by `name`. Omit `limit` for the latest five turns; increase it up to 20 when more turns are needed. Omit `truncate` for the default 100 Unicode-code-point limit; increase it only when earlier messages need more detail.

A successful read also takes the Worker's pending messages from your queue and returns them in `queuedMessages`. These entries contain the full text and any Artifact references or Worker error flag.
