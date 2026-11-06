import { useEffect, useState } from "react";
import type { TimelineActionItem } from "../../../domain";
import type { BadgeTone } from "../../Badge";

export function actionStatusMeta(status: TimelineActionItem["status"]): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "pending":
      return { label: "Pending", tone: "queued" };
    case "responding":
      return { label: "Responding", tone: "status" };
    case "resolved":
      return { label: "Resolved", tone: "sent" };
    case "failed":
      return { label: "Failed", tone: "failed" };
  }
}

export function useSubmissionState(
  actionId: string,
  status: TimelineActionItem["status"],
) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status !== "pending") {
      setSubmitting(false);
      setError(null);
    }
  }, [actionId, status]);

  return { submitting, setSubmitting, error, setError };
}
