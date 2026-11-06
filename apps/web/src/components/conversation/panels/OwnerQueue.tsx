import type { OwnerRequest, Project } from "../../../domain";
import { getAgent } from "../../../selectors";
import { Badge, type BadgeTone } from "../../Badge";
import { AuxiliarySection } from "./AuxiliarySection";

function requestStatusMeta(status: OwnerRequest["status"]): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "queued":
      return { label: "Queued", tone: "queued" };
    case "processing":
      return { label: "Processing", tone: "preview" };
    case "answered":
      return { label: "Answered", tone: "sent" };
    case "cancelled":
      return { label: "Cancelled", tone: "failed" };
    case "superseded":
      return { label: "Superseded", tone: "status" };
  }
}

export function OwnerQueue({
  project,
  requests,
  onSelectConversation,
}: {
  project: Project;
  requests: OwnerRequest[];
  onSelectConversation?: (conversationId: string) => void;
}) {
  if (requests.length === 0) {
    return null;
  }

  return (
    <AuxiliarySection
      title="Owner requests"
      ariaLabel="Owner requests"
      count={requests.length}
      className="owner-queue"
    >
      <ol className="owner-request-list">
        {requests.map((request) => {
          const worker = getAgent(project, request.workerId);
          const status = requestStatusMeta(request.status);

          return (
            <li key={request.id} className="owner-request">
              <div className="owner-request__top">
                <div className="owner-request__worker">
                  {worker ? worker.name : request.workerId}
                </div>
                <Badge label={status.label} tone={status.tone} />
              </div>
              <p className="owner-request__summary">{request.summary}</p>
              <p className="owner-request__question">{request.question}</p>
              {worker && onSelectConversation ? (
                <button
                  type="button"
                  className="text-button owner-request__open"
                  onClick={() => onSelectConversation(worker.conversationId)}
                >
                  Open Worker conversation
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </AuxiliarySection>
  );
}
