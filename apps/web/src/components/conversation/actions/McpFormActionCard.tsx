import { Ban, Check, X } from "lucide-react";
import { useEffect, useState } from "react";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { McpFormAction, RespondAction } from "./types";

type McpFieldValue = string | boolean | Array<string>;

function schemaOptionLabel(
  choice: string | number,
  titles: Array<string> | undefined,
  index: number,
): string {
  return titles?.[index] ?? String(choice);
}

export function McpFormActionCard({
  action,
  onRespondAction,
}: {
  action: McpFormAction;
  onRespondAction: RespondAction;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const [values, setValues] = useState<Record<string, McpFieldValue>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const initial: Record<string, McpFieldValue> = {};

    for (const [name, property] of Object.entries(
      action.requestedSchema.properties,
    )) {
      if (property.type === "boolean") {
        initial[name] = property.default ?? false;
      } else if (property.type === "number" || property.type === "integer") {
        initial[name] =
          property.default === undefined ? "" : String(property.default);
      } else if (property.type === "array") {
        initial[name] = Array.isArray(property.default)
          ? property.default.map((choice) => String(choice))
          : [];
      } else {
        initial[name] =
          property.default === undefined ? "" : String(property.default);
      }
    }

    setValues(initial);
    setFieldErrors({});
  }, [action.id]);

  const disabled = submitting || action.status !== "pending";

  const updateValue = (name: string, nextValue: McpFieldValue) => {
    setValues((current) => ({
      ...current,
      [name]: nextValue,
    }));
    setFieldErrors((current) => {
      if (!current[name]) {
        return current;
      }

      const next = { ...current };
      delete next[name];
      return next;
    });
  };

  const toggleArrayValue = (name: string, option: string) => {
    const selected = Array.isArray(values[name]) ? values[name] : [];
    updateValue(
      name,
      selected.includes(option)
        ? selected.filter((entry) => entry !== option)
        : [...selected, option],
    );
  };

  const submit = async (decision: "accept" | "decline" | "cancel") => {
    if (decision !== "accept") {
      setSubmitting(true);
      setError(null);

      try {
        await Promise.resolve(
          onRespondAction(action.id, {
            actionKind: action.actionKind,
            response: {
              action: decision,
              content: null,
              _meta: action._meta ?? null,
            },
          }),
        );
      } catch (submitError) {
        setError(
          submitError instanceof Error
            ? submitError.message
            : "Response failed",
        );
        setSubmitting(false);
      }

      return;
    }

    const payload: Record<string, unknown> = {};
    const nextErrors: Record<string, string> = {};
    const required = new Set(action.requestedSchema.required ?? []);

    for (const [name, property] of Object.entries(
      action.requestedSchema.properties,
    )) {
      if (property.type === "boolean") {
        payload[name] = Boolean(values[name]);
        continue;
      }

      const rawValue = typeof values[name] === "string" ? values[name] : "";

      if (property.type === "array") {
        const selected = Array.isArray(values[name]) ? values[name] : [];

        if (selected.length === 0) {
          if (required.has(name)) {
            nextErrors[name] = "Required.";
          }
          continue;
        }

        if (
          property.minItems !== undefined &&
          selected.length < property.minItems
        ) {
          nextErrors[name] = "Select at least " + property.minItems + ".";
          continue;
        }

        if (
          property.maxItems !== undefined &&
          selected.length > property.maxItems
        ) {
          nextErrors[name] = "Select at most " + property.maxItems + ".";
          continue;
        }

        if (property.items.type === "string") {
          payload[name] = selected;
          continue;
        }

        const parsedValues: Array<number> = [];
        let invalidChoice = false;

        for (const choice of selected) {
          const parsed = Number(choice);
          if (
            !Number.isFinite(parsed) ||
            (property.items.type === "integer" && !Number.isInteger(parsed))
          ) {
            nextErrors[name] = "Choose one of the allowed values.";
            invalidChoice = true;
            break;
          }

          parsedValues.push(parsed);
        }

        if (invalidChoice) {
          continue;
        }

        payload[name] = parsedValues;
        continue;
      }

      if (property.type === "number" || property.type === "integer") {
        if (!rawValue) {
          if (required.has(name)) {
            nextErrors[name] = "Required.";
          }
          continue;
        }

        const parsed = Number(rawValue);
        if (!Number.isFinite(parsed)) {
          nextErrors[name] = "Enter a number.";
          continue;
        }
        if (property.type === "integer" && !Number.isInteger(parsed)) {
          nextErrors[name] = "Enter a whole number.";
          continue;
        }
        if (property.minimum !== undefined && parsed < property.minimum) {
          nextErrors[name] = "Minimum is " + property.minimum + ".";
          continue;
        }
        if (property.maximum !== undefined && parsed > property.maximum) {
          nextErrors[name] = "Maximum is " + property.maximum + ".";
          continue;
        }
        if (property.enum && !property.enum.includes(parsed)) {
          nextErrors[name] = "Choose one of the allowed values.";
          continue;
        }

        payload[name] = parsed;
        continue;
      }

      if (!rawValue) {
        if (required.has(name)) {
          nextErrors[name] = "Required.";
        }
        continue;
      }

      if (
        property.minLength !== undefined &&
        rawValue.length < property.minLength
      ) {
        nextErrors[name] = "Minimum length is " + property.minLength + ".";
        continue;
      }

      if (
        property.maxLength !== undefined &&
        rawValue.length > property.maxLength
      ) {
        nextErrors[name] = "Maximum length is " + property.maxLength + ".";
        continue;
      }

      if (property.enum && !property.enum.includes(rawValue)) {
        nextErrors[name] = "Choose one of the allowed values.";
        continue;
      }

      payload[name] = rawValue;
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await Promise.resolve(
        onRespondAction(action.id, {
          actionKind: action.actionKind,
          response: {
            action: "accept",
            content: payload,
            _meta: action._meta ?? null,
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
      summary={
        <span className="timeline-card__inline-summary">
          <span>{action.serverName}</span>
          {action.message ? <span>{action.message}</span> : null}
        </span>
      }
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <div className="timeline-card__meta-grid">
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Server</span>
            <span className="timeline-card__meta-value">
              {action.serverName}
            </span>
          </div>
          {action.message ? (
            <div className="timeline-card__meta-row">
              <span className="timeline-card__meta-label">Message</span>
              <span className="timeline-card__meta-value">
                {action.message}
              </span>
            </div>
          ) : null}
        </div>

        <div className="action-card__form">
          {Object.entries(action.requestedSchema.properties).map(
            ([name, property]) => {
              const fieldError = fieldErrors[name];

              return (
                <label key={name} className="dialog__field">
                  <span>{property.title ?? name}</span>
                  {property.type === "boolean" ? (
                    <input
                      type="checkbox"
                      checked={Boolean(values[name])}
                      disabled={disabled}
                      onChange={(event) =>
                        updateValue(name, event.target.checked)
                      }
                    />
                  ) : property.type === "number" ||
                    property.type === "integer" ? (
                    <input
                      type="number"
                      className="text-field"
                      value={
                        typeof values[name] === "string" ? values[name] : ""
                      }
                      step={property.type === "integer" ? "1" : undefined}
                      min={property.minimum}
                      max={property.maximum}
                      disabled={disabled}
                      onChange={(event) =>
                        updateValue(name, event.target.value)
                      }
                    />
                  ) : property.type === "array" ? (
                    <div className="timeline-card__stack">
                      {property.items.enum.map((choice, index) => {
                        const choiceValue = String(choice);
                        const selected = Array.isArray(values[name])
                          ? values[name]
                          : [];

                        return (
                          <label key={choiceValue} className="dialog__checkbox">
                            <input
                              type="checkbox"
                              checked={selected.includes(choiceValue)}
                              disabled={disabled}
                              onChange={() =>
                                toggleArrayValue(name, choiceValue)
                              }
                            />
                            <span>
                              {schemaOptionLabel(
                                choice,
                                property.items.enumTitles,
                                index,
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  ) : property.enum ? (
                    <select
                      className="text-field"
                      value={
                        typeof values[name] === "string" ? values[name] : ""
                      }
                      disabled={disabled}
                      onChange={(event) =>
                        updateValue(name, event.target.value)
                      }
                    >
                      <option value="">Select one</option>
                      {property.enum.map((choice, index) => (
                        <option key={String(choice)} value={String(choice)}>
                          {schemaOptionLabel(
                            choice,
                            property.enumTitles,
                            index,
                          )}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      className="text-field"
                      value={
                        typeof values[name] === "string" ? values[name] : ""
                      }
                      disabled={disabled}
                      onChange={(event) =>
                        updateValue(name, event.target.value)
                      }
                    />
                  )}
                  {property.description ? (
                    <small className="dialog__hint">
                      {property.description}
                    </small>
                  ) : null}
                  {fieldError ? (
                    <small className="dialog__error">{fieldError}</small>
                  ) : null}
                </label>
              );
            },
          )}
        </div>

        <div className="action-card__button-row">
          <button
            type="button"
            className="command-button command-button--primary"
            disabled={disabled}
            onClick={() => void submit("accept")}
          >
            <Check size={16} />
            <span>Accept</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submit("decline")}
          >
            <X size={16} />
            <span>Decline</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submit("cancel")}
          >
            <Ban size={16} />
            <span>Cancel</span>
          </button>
        </div>

        {error ? <p className="timeline-card__error">{error}</p> : null}
      </div>
    </TimelineCardFrame>
  );
}
