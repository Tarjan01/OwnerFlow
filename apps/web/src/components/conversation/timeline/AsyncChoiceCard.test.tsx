import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { AsyncChoiceCard } from "./AsyncChoiceCard";

describe("AsyncChoiceCard", () => {
  test("preselects the first option and submits only on explicit Send", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {});
    const onAnswerChange = vi.fn();
    render(
      <AsyncChoiceCard
        question={{
          id: "question-choice",
          title: "Pick one",
          options: ["A", "B"],
        }}
        showWorkingIndicator={false}
        onAnswerChange={onAnswerChange}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByRole("radio", { name: "A" })).toBeChecked();
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: "B" }));
    expect(screen.getByRole("radio", { name: "B" })).toBeChecked();
    expect(onAnswerChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledWith("B", "queue");
  });

  test("supports freeform input and exposes Queue and Steer for an active turn", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {});
    const onAnswerChange = vi.fn();
    const onAnswerDraftChange = vi.fn();
    function Question() {
      const [answer, setAnswer] = useState("");
      return (
        <AsyncChoiceCard
          question={{
            id: "question-freeform",
            title: "Add detail",
            options: ["Default"],
          }}
          showWorkingIndicator
          answer={answer}
          onAnswerChange={(nextAnswer) => {
            onAnswerChange(nextAnswer);
            setAnswer(nextAnswer);
          }}
          onAnswerDraftChange={onAnswerDraftChange}
          onSubmit={onSubmit}
        />
      );
    }
    render(<Question />);

    await user.click(screen.getByRole("radio", { name: "Write an answer" }));
    const answer = screen.getByRole("textbox", { name: "Answer: Add detail" });
    await user.type(answer, "More context");
    expect(answer).toHaveValue("More context");
    expect(onAnswerDraftChange).toHaveBeenLastCalledWith("More context");
    expect(onAnswerChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: "Default" }));
    expect(onAnswerChange).toHaveBeenCalledWith("More context");
    await user.click(screen.getByRole("radio", { name: "Write an answer" }));
    expect(
      screen.getByRole("textbox", { name: "Answer: Add detail" }),
    ).toHaveValue("More context");
    expect(screen.getByRole("button", { name: "Queue" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Steer" }));
    expect(onSubmit).toHaveBeenCalledWith("More context", "steer");
  });

  test("retains the choice and reports a failed send", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {
      throw new Error("send failed");
    });
    render(
      <AsyncChoiceCard
        question={{ id: "question-failed", title: "Pick", options: ["A"] }}
        showWorkingIndicator={false}
        onAnswerChange={() => undefined}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("send failed");
    expect(screen.getByRole("radio", { name: "A" })).toBeChecked();
  });
});
