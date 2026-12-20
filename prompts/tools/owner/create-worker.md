Create a Worker with `task` as its private label and `message` as its first instruction. Set exactly one of `preset` or `custom`.

Preset mode:
Use `model`, `effort`, `system_prompt`, `workspaceAccess`, `modelContextWindow`, or `modelAutoCompactTokenLimit` only when overriding that preset for this Worker. The two context settings are positive integer token counts, inheriting the preset or Codex configuration when omitted.

Custom mode:
Provide first four configuration fields. Context settings are optional. Use `workspaceAccess: "read-only"` or `"workspace-write"` depending on whether the task requires modifications.