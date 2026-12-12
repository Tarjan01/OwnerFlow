Read a Worker by `name`. The default summary gives the latest turn's last reply, edited paths and command counts. `alreadyRead` previews up to 100 Unicode code points.

Use `mode: "detail"` to reread the latest five turns. Set `limit` up to 20 and `truncate` for earlier messages (default 100 code points). A final Worker reply stays full. Both modes take pending `queuedMessages` and return independent messages in full. Duplicate terminal reports keep only extra information and a pointer to the reply.
