export interface AsyncQuestionReply {
  questionItemId: string;
  question: string;
  answer: string;
}

const openingTag = "<send_user_message_question_reply>";
const closingTag = "</send_user_message_question_reply>";

export function formatAsyncQuestionReply({
  questionItemId,
  question,
  answer,
}: AsyncQuestionReply): string {
  const questionBytes = new TextEncoder().encode(question);
  let end = Math.min(questionBytes.length, 512);
  while (end < questionBytes.length && (questionBytes[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  const title = new TextDecoder("utf-8", { ignoreBOM: true })
    .decode(questionBytes.subarray(0, end))
    .replace(/[\r\n]/g, " ");
  const replies = JSON.stringify([{ answer, question: title, questionItemId }]);
  return `${openingTag}\n${replies}\n${closingTag}`;
}

export function parseAsyncQuestionReplies(
  body: string,
): AsyncQuestionReply[] | undefined {
  let text = body.trim();
  const idePrefix = "# Context from my IDE setup:\n";
  const ideRequestSeparator = "\n## My request for Codex:\n";
  if (text.startsWith(idePrefix)) {
    const separatorIndex = text.lastIndexOf(ideRequestSeparator);
    if (separatorIndex < 0) {
      return undefined;
    }
    text = text.slice(separatorIndex + ideRequestSeparator.length).trim();
  }
  if (!text.startsWith(openingTag) || !text.endsWith(closingTag)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(
      text.slice(openingTag.length, -closingTag.length),
    );
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return undefined;
    }
    const replies = parsed.filter(
      (reply): reply is AsyncQuestionReply =>
        typeof reply === "object" &&
        reply !== null &&
        typeof (reply as AsyncQuestionReply).questionItemId === "string" &&
        typeof (reply as AsyncQuestionReply).question === "string" &&
        typeof (reply as AsyncQuestionReply).answer === "string",
    );
    return replies.length === parsed.length ? replies : undefined;
  } catch {
    return undefined;
  }
}
