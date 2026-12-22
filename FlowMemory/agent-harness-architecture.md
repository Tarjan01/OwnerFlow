# Coordinator-owned Agent Harness

- Confirmed architecture goal: Coordinator owns the complete application-managed context and tool catalog for every OwnerFlow-managed Agent, including role-specific tool availability and direct dispatch; do not rely on Codex App Server to decide or inject the Agent's application-level context/tool set.
- `baseInstructions: ""` only clears the tested Codex base-instruction text; it is not a global switch for all Codex harness instructions or runtime behavior.
- `codex app-server --disable multi_agent` disables Codex's native multi-agent mechanism, but does not remove an application-supplied tool such as `collabAgentToolCall`; a Coordinator-owned harness must control its complete tool catalog and omit sleep/subagent tools unless explicitly approved.
- This goal covers application-managed context and tools, not provider-level hidden safety policies.
- Migrate by runtime identity: new sessions may use the Coordinator-owned runtime while existing App Server thread IDs continue with App Server until closed; they cannot be assumed directly resumable by a new runtime.