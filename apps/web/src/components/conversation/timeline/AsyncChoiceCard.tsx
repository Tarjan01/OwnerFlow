import { useRef, useState } from "react";
import type { AsyncChoiceQuestion, UserDispatchMode } from "../../../domain";
import { TimelineCardFrame } from "../TimelineCardFrame";

export function AsyncChoiceCard({
  question,
  answer,
  onAnswerChange,
  onAnswerDraftChange,
  showWorkingIndicator,
  error,
  onSubmit,
}: {
  question: AsyncChoiceQuestion;
  answer?: string;
  onAnswerChange: (answer: string) => void;
  onAnswerDraftChange?: (answer: string) => void;
  showWorkingIndicator: boolean;
  error?: string;
  onSubmit: (answer: string, dispatchMode: UserDispatchMode) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const options = question.options ?? [];
  const [answerDraft, setAnswerDraft] = useState(answer ?? "");
  const answerDraftRef = useRef(answerDraft);
  const [selectedOption, setSelectedOption] = useState<number | null>(
    answer || options.length === 0 ? null : 0,
  );
  const selectedAnswer =
    selectedOption === null ? answerDraft : (options[selectedOption] ?? "");

  const handleAnswerDraftChange = (nextAnswer: string) => {
    answerDraftRef.current = nextAnswer;
    setAnswerDraft(nextAnswer);
    onAnswerDraftChange?.(nextAnswer);
  };

  const commitAnswerDraft = () => {
    onAnswerChange(answerDraftRef.current);
  };

  const submit = async (dispatchMode: UserDispatchMode) => {
    const trimmedAnswer = selectedAnswer.trim();
    if (!trimmedAnswer || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmissionError(null);
    if (selectedOption === null) {
      commitAnswerDraft();
    }
    try {
      await onSubmit(trimmedAnswer, dispatchMode);
    } catch (submitError) {
      setSubmissionError(
        submitError instanceof Error ? submitError.message : "Answer failed",
      );
      setSubmitting(false);
    }
  };

  return (
    <TimelineCardFrame
      title={question.title || "Question"}
      badge={{ label: "Question", tone: "queued" }}
      ariaLabel={question.title || "Question"}
      className="async-choice-card action-card"
    >
      <div className="timeline-card__content">
        {options.length > 0 ? (
          <fieldset className="async-choice-card__options">
            <legend>Choose an option</legend>
            {options.map((option, index) => (
              <label className="async-choice-card__option" key={index}>
                <input
                  type="radio"
                  name={question.id}
                  checked={selectedOption === index}
                  disabled={submitting}
                  onChange={() => setSelectedOption(index)}
                />
                <span>{option}</span>
              </label>
            ))}
            <label className="async-choice-card__option">
              <input
                type="radio"
                name={question.id}
                checked={selectedOption === null}
                disabled={submitting}
                onChange={() => setSelectedOption(null)}
              />
              <span>Write an answer</span>
            </label>
          </fieldset>
        ) : null}
        {selectedOption === null ? (
          <label className="async-choice-card__answer">
            <span>Your answer</span>
            <textarea
              className="text-field text-field--multiline"
              aria-label={"Answer: " + (question.title || "Question")}
              value={answerDraft}
              rows={3}
              disabled={submitting}
              onChange={(event) => handleAnswerDraftChange(event.target.value)}
              onBlur={commitAnswerDraft}
            />
          </label>
        ) : null}
        <div className="action-card__button-row">
          {showWorkingIndicator ? (
            <>
              <button
                type="button"
                className="command-button command-button--primary"
                disabled={submitting || !selectedAnswer.trim()}
                onClick={() => void submit("queue")}
              >
                Queue
              </button>
              <button
                type="button"
                className="command-button"
                disabled={submitting || !selectedAnswer.trim()}
                onClick={() => void submit("steer")}
              >
                Steer
              </button>
            </>
          ) : (
            <button
              type="button"
              className="command-button command-button--primary"
              disabled={submitting || !selectedAnswer.trim()}
              onClick={() => void submit("queue")}
            >
              Send
            </button>
          )}
        </div>
        {submissionError || error ? (
          <p className="timeline-card__error" role="alert">
            {submissionError ?? error}
          </p>
        ) : null}
        {submitting ? <p role="status">Sending answer…</p> : null}
      </div>
    </TimelineCardFrame>
  );
}
