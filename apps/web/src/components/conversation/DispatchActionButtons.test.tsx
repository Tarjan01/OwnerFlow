import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FormEvent } from "react";
import { describe, expect, test, vi } from "vitest";
import { DispatchActionButtons } from "./DispatchActionButtons";

describe("DispatchActionButtons", () => {
  test("keeps Composer mode buttons as form submitters", async () => {
    const user = userEvent.setup();
    const submittedModes: string[] = [];
    const onSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const submitter = (event.nativeEvent as SubmitEvent).submitter;
      submittedModes.push(submitter?.getAttribute("value") ?? "");
    };
    render(
      <form onSubmit={onSubmit}>
        <DispatchActionButtons
          showWorkingIndicator
          buttonType="submit"
          disabled={false}
          pending={false}
          canDispatch
          hasQueuedMessages
          onSteerAll={() => undefined}
        />
      </form>,
    );

    await user.click(screen.getByRole("button", { name: "Queue" }));
    await user.click(screen.getByRole("button", { name: "Steer" }));
    expect(submittedModes).toEqual(["queue", "steer"]);
    expect(screen.getByRole("button", { name: "Queue" })).toHaveAttribute(
      "name",
      "dispatchMode",
    );
  });

  test("dispatches AsyncChoice modes through callbacks", async () => {
    const user = userEvent.setup();
    const onDispatch = vi.fn();
    const onSteerAll = vi.fn();
    render(
      <DispatchActionButtons
        showWorkingIndicator
        buttonType="button"
        disabled={false}
        pending={false}
        canDispatch
        hasQueuedMessages
        onDispatch={onDispatch}
        onSteerAll={onSteerAll}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Queue" }));
    await user.click(screen.getByRole("button", { name: "Steer" }));
    await user.click(screen.getByRole("button", { name: "Steer All" }));
    expect(onDispatch.mock.calls).toEqual([["queue"], ["steer"]]);
    expect(onSteerAll).toHaveBeenCalledOnce();
  });

  test("shares normal dispatch blocking while preserving caller specific Steer All content rules", () => {
    const { rerender } = render(
      <DispatchActionButtons
        showWorkingIndicator
        buttonType="button"
        disabled={false}
        pending={false}
        canDispatch={false}
        hasQueuedMessages
        onDispatch={() => undefined}
        onSteerAll={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "Queue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer All" })).toBeEnabled();

    rerender(
      <DispatchActionButtons
        showWorkingIndicator
        buttonType="button"
        disabled={false}
        pending
        canDispatch
        hasQueuedMessages
        onDispatch={() => undefined}
        onSteerAll={() => undefined}
        steerAllRequiresDispatchContent
      />,
    );
    expect(screen.getByRole("button", { name: "Queue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer All" })).toBeDisabled();

    rerender(
      <DispatchActionButtons
        showWorkingIndicator
        buttonType="button"
        disabled={false}
        pending={false}
        canDispatch={false}
        hasQueuedMessages
        onDispatch={() => undefined}
        onSteerAll={() => undefined}
        steerAllRequiresDispatchContent
      />,
    );
    expect(screen.getByRole("button", { name: "Steer All" })).toBeDisabled();
  });

  test("uses the Composer Send submitter when the turn is idle", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <DispatchActionButtons
          showWorkingIndicator={false}
          buttonType="submit"
          disabled={false}
          pending={false}
          canDispatch
          hasQueuedMessages={false}
        />
      </form>,
    );
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toHaveAttribute("name", "dispatchMode");
    expect(send).toHaveAttribute("value", "queue");
    await user.click(send);
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});
