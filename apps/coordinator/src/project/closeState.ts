import type { PersistedStateV1 } from "@ownerflow/shared";
import { restoreProjectOpen } from "./state";

export function restorePersistedProjectClose(
  state: PersistedStateV1,
  input: {
    projectId: string;
    previousOpen: boolean | undefined;
    previousActiveProjectId: string | undefined;
    restoreActiveProjectId: boolean;
    onlyIfClosed: boolean;
  },
): PersistedStateV1 {
  const projects = state.projects.map((project) =>
    project.id === input.projectId &&
    (!input.onlyIfClosed || project.open === false)
      ? restoreProjectOpen(project, input.previousOpen)
      : project,
  );
  const nextState = { ...state, projects };
  if (!input.restoreActiveProjectId) return nextState;
  if (input.previousActiveProjectId === undefined) {
    const { activeProjectId: _activeProjectId, ...withoutActive } = nextState;
    return withoutActive;
  }
  return { ...nextState, activeProjectId: input.previousActiveProjectId };
}
