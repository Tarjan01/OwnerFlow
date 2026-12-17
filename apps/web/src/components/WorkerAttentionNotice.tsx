import type { Agent, Project } from "../domain";
import { getWorkerAgents, getWorkerAttention } from "../selectors";
import { Badge } from "./Badge";
import { AuxiliarySection } from "./conversation/panels/AuxiliarySection";

interface WorkerAttentionNoticeProps {
  projects: Project[];
  onSelectWorker: (projectId: string, conversationId: string) => void;
}

interface AttentionOwnerGroup {
  id: string;
  name: string;
  workers: Array<{
    worker: Agent;
    attention: NonNullable<ReturnType<typeof getWorkerAttention>>;
  }>;
}

function attentionOwners(project: Project): AttentionOwnerGroup[] {
  return project.agents
    .filter((agent) => agent.kind === "owner")
    .map((owner) => ({
      id: owner.id,
      name: owner.name,
      workers: getWorkerAgents(project, owner.id).flatMap((worker) => {
        const attention = getWorkerAttention(project, worker);
        return attention ? [{ worker, attention }] : [];
      }),
    }))
    .filter(({ workers }) => workers.length > 0);
}

export function WorkerAttentionNotice({
  projects,
  onSelectWorker,
}: WorkerAttentionNoticeProps) {
  const attentionProjects = projects.flatMap((project) => {
    const owners = attentionOwners(project);
    return owners.length > 0 ? [{ project, owners }] : [];
  });
  const count = attentionProjects.reduce(
    (total, project) =>
      total +
      project.owners.reduce(
        (ownerTotal, owner) => ownerTotal + owner.workers.length,
        0,
      ),
    0,
  );

  if (count === 0) {
    return null;
  }

  return (
    <AuxiliarySection
      title="Worker attention"
      ariaLabel="Worker attention"
      count={count}
      className="worker-attention-panel"
    >
      <ul className="worker-attention-list">
        {attentionProjects.map(({ project, owners }) => (
          <li className="worker-attention-project" key={project.id}>
            <strong className="worker-attention-project__name">
              {project.name}
            </strong>
            <ul className="worker-attention-list">
              {owners.map(({ id, name, workers }) => (
                <li className="worker-attention-owner" key={id}>
                  <strong className="worker-attention-owner__name">
                    {name}
                  </strong>
                  <ul className="worker-attention-list">
                    {workers.map(({ worker, attention }) => (
                      <li className="worker-attention-item" key={worker.id}>
                        <button
                          type="button"
                          className="worker-attention-item__button"
                          onClick={() =>
                            onSelectWorker(project.id, worker.conversationId)
                          }
                        >
                          <span className="worker-attention-item__summary">
                            <strong>{worker.name}</strong>
                            <Badge
                              label={attention.label}
                              tone={
                                attention.level === "error"
                                  ? "failed"
                                  : "queued"
                              }
                            />
                          </span>
                          {worker.runtimeError ? (
                            <span className="worker-attention-item__detail">
                              {worker.runtimeError}
                            </span>
                          ) : null}
                          <span className="worker-attention-item__open">
                            Open Worker conversation
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </AuxiliarySection>
  );
}
