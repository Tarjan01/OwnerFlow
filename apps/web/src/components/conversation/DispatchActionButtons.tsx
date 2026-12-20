import { Send } from "lucide-react";
import { IconTextButton } from "../IconTextButton";
import type { UserDispatchMode } from "../../domain";

export interface DispatchActionButtonsProps {
  showWorkingIndicator: boolean;
  buttonType: "button" | "submit";
  disabled: boolean;
  pending: boolean;
  canDispatch: boolean;
  hasQueuedMessages: boolean;
  onDispatch?: (mode: UserDispatchMode) => void;
  onSteerAll?: () => void;
  steerAllRequiresDispatchContent?: boolean;
}

export function DispatchActionButtons({
  showWorkingIndicator,
  buttonType,
  disabled,
  pending,
  canDispatch,
  hasQueuedMessages,
  onDispatch,
  onSteerAll,
  steerAllRequiresDispatchContent = false,
}: DispatchActionButtonsProps) {
  const dispatchDisabled = disabled || pending || !canDispatch;
  const steerAllDisabled =
    disabled ||
    pending ||
    !hasQueuedMessages ||
    !onSteerAll ||
    (steerAllRequiresDispatchContent && !canDispatch);

  const dispatchProps = (mode: UserDispatchMode) =>
    buttonType === "submit"
      ? { type: "submit" as const, name: "dispatchMode", value: mode }
      : {
          type: "button" as const,
          onClick: () => onDispatch?.(mode),
        };

  const submitterProps = dispatchProps("queue");

  return (
    <>
      {showWorkingIndicator ? (
        <>
          <button
            {...submitterProps}
            className="command-button command-button--primary"
            disabled={dispatchDisabled}
          >
            Queue
          </button>
          <button
            {...dispatchProps("steer")}
            className="command-button"
            disabled={dispatchDisabled}
          >
            Steer
          </button>
          <button
            type="button"
            className="command-button"
            disabled={steerAllDisabled}
            aria-busy={pending}
            onClick={onSteerAll}
          >
            Steer All
          </button>
        </>
      ) : (
        <IconTextButton
          {...submitterProps}
          className="command-button command-button--primary"
          disabled={dispatchDisabled}
          icon={<Send size={16} />}
        >
          Send
        </IconTextButton>
      )}
    </>
  );
}
