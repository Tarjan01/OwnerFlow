import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { RespondAction, UserInputAction } from "./types";

export function UserInputActionCard({
  action,
  onRespondAction,
}: {
  action: UserInputAction;
  onRespondAction: RespondAction;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const [responses, setResponses] = useState<
    Record<string, { selected: string[]; otherText: string }>
  >({});

  useEffect(() => {
    setResponses(
      Object.fromEntries(
        action.questions.map((question) => [
          question.id,
          { selected: [], otherText: "" },
        ]),
      ),
    );
  }, [action.id]);

  const disabled = submitting || action.status !== "pending";

  const toggleChoice = (questionId: string, option: string) => {
    setResponses((current) => {
      const entry = current[questionId] ?? { selected: [], otherText: "" };
      const selected = entry.selected.includes(option)
        ? entry.selected.filter((choice) => choice !== option)
        : [...entry.selected, option];

      return {
        ...current,
        [questionId]: { ...entry, selected },
      };
    });
  };

  const submit = async () => {
    const nextAnswers: Record<string, { answers: string[] } | undefined> = {};

    for (const question of action.questions) {
      const entry = responses[question.id] ?? { selected: [], otherText: "" };
      const answers = [
        ...entry.selected,
        ...(question.isOther
          ? [entry.otherText.trim()]
          : question.options === null
            ? [entry.otherText.trim()]
            : []
        ).filter(Boolean),
      ];

      if (answers.length === 0 && action.isBlocking) {
        setError(question.header + " needs an answer.");
        return;
      }

      nextAnswers[question.id] = answers.length > 0 ? { answers } : undefined;
    }

    setSubmitting(true);
    setError(null);

    try {
      await Promise.resolve(
        onRespondAction(action.id, {
          actionKind: action.actionKind,
          response: {
            answers: nextAnswers,
          },
        }),
      );
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "Response failed",
      );
      setSubmitting(false);
    }
  };

  return (
    <TimelineCardFrame
      title={action.title}
      summary={action.questions.map((question) => question.header).join(" · ")}
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <div className="timeline-card__stack">
          {action.questions.map((question) => {
            const entry = responses[question.id] ?? {
              selected: [],
              otherText: "",
            };

            return (
              <fieldset key={question.id} className="action-card__question">
                <legend>{question.header}</legend>
                <p className="timeline-card__text">{question.question}</p>
                {question.options ? (
                  <div className="action-card__options">
                    {question.options.map((option) => (
                      <label key={option.label} className="action-card__option">
                        <input
                          type="checkbox"
                          disabled={disabled}
                          checked={entry.selected.includes(option.label)}
                          onChange={() =>
                            toggleChoice(question.id, option.label)
                          }
                        />
                        <span className="action-card__option-copy">
                          <span>{option.label}</span>
                          <span className="action-card__option-description">
                            {option.description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                ) : null}
                {question.isOther || question.options === null ? (
                  <label className="dialog__field">
                    <span>
                      {question.isSecret ? "Secret answer" : "Answer"}
                    </span>
                    <input
                      type={question.isSecret ? "password" : "text"}
                      className="text-field"
                      value={entry.otherText}
                      disabled={disabled}
                      onChange={(event) =>
                        setResponses((current) => ({
                          ...current,
                          [question.id]: {
                            ...entry,
                            otherText: event.target.value,
                          },
                        }))
                      }
                    />
                  </label>
                ) : null}
              </fieldset>
            );
          })}
        </div>

        <div className="action-card__button-row">
          <button
            type="button"
            className="command-button command-button--primary"
            disabled={disabled}
            onClick={() => void submit()}
          >
            <Check size={16} />
            <span>Submit answers</span>
          </button>
        </div>

        {error ? <p className="timeline-card__error">{error}</p> : null}
      </div>
    </TimelineCardFrame>
  );
}
