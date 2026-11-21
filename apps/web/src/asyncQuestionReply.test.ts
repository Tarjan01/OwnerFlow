import { describe, expect, test } from "vitest";
import {
  formatAsyncQuestionReply,
  parseAsyncQuestionReplies,
} from "./asyncQuestionReply";

describe("Codex async question replies", () => {
  test("matches the compact Codex user-message envelope byte for byte", () => {
    const body = formatAsyncQuestionReply({
      questionItemId: '["request_user_input_async","questions",0]',
      question: "Same title?",
      answer: "Answer from **desktop**",
    });

    expect(body).toBe(
      '<send_user_message_question_reply>\n[{"answer":"Answer from **desktop**","question":"Same title?","questionItemId":"[\\"request_user_input_async\\",\\"questions\\",0]"}]\n</send_user_message_question_reply>',
    );
    expect(parseAsyncQuestionReplies(body)).toEqual([
      {
        questionItemId: '["request_user_input_async","questions",0]',
        question: "Same title?",
        answer: "Answer from **desktop**",
      },
    ]);
  });

  test("bounds the quoted title to complete UTF-8 characters", () => {
    const body = formatAsyncQuestionReply({
      questionItemId: "question-id",
      question: "A\r\n" + "问".repeat(200),
      answer: "Answer",
    });

    expect(parseAsyncQuestionReplies(body)?.[0].question).toBe(
      "A  " + "问".repeat(169),
    );
  });

  test("parses a reply after Codex IDE context and rejects partial envelopes", () => {
    const body = formatAsyncQuestionReply({
      questionItemId: "question-id",
      question: "Where?",
      answer: "Use main",
    });

    expect(
      parseAsyncQuestionReplies(
        "# Context from my IDE setup:\n\n## Open tabs:\n- lib.rs: src/lib.rs\n\n## My request for Codex:\n" +
          body,
      ),
    ).toEqual([
      { questionItemId: "question-id", question: "Where?", answer: "Use main" },
    ]);
    expect(parseAsyncQuestionReplies(body.slice(1))).toBeUndefined();
  });
});
