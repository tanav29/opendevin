import type { ModelMessage, ToolResultPart } from "ai";
import { z } from "zod";

const questionItemSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
    prompt: z.string().trim().min(1).max(500),
    description: z.string().trim().min(1).max(500).optional(),
    required: z.boolean().describe("False if the user can skip this question"),
    multiple: z.boolean().optional().describe("True to allow multiple answers"),
    choices: z
      .array(
        z.object({
          value: z.string().trim().min(1).max(100),
          label: z.string().trim().min(1).max(200),
          description: z.string().trim().min(1).max(300).optional(),
        }),
      )
      .max(6),
    input: z
      .object({
        label: z.string().trim().min(1).max(100),
        placeholder: z.string().trim().min(1).max(200).optional(),
      })
      .optional()
      .describe("Include to allow a freeform answer"),
  })
  .refine(
    (item) =>
      (item.choices.length > 0 || item.input) &&
      new Set(item.choices.map(({ value }) => value)).size ===
        item.choices.length,
    "Provide choices with unique values, a freeform input, or both",
  );

export const questionnaireSchema = z
  .object({
    items: z.array(questionItemSchema).min(1).max(5),
  })
  .refine(
    ({ items }) => new Set(items.map(({ name }) => name)).size === items.length,
    "Question names must be unique",
  );

export function questionnaireMarkerJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/'/g, "&#39;");
}

function parseAnswers(
  items: z.infer<typeof questionItemSchema>[],
  answer: string,
) {
  let value: unknown;
  try {
    value = JSON.parse(answer);
  } catch {
    return null;
  }
  const parsed = z
    .record(z.string(), z.array(z.string().trim().min(1).max(1000)))
    .safeParse(value);
  if (!parsed.success || Object.keys(parsed.data).length !== items.length)
    return null;
  for (const item of items) {
    if (!Object.hasOwn(parsed.data, item.name)) return null;
    const answers = parsed.data[item.name];
    if (item.required && !answers.length) return null;
    const choices = new Set(item.choices.map((choice) => choice.value));
    const selected = new Set(answers.filter((answer) => choices.has(answer)));
    const other = answers.length - selected.size;
    if ((!item.multiple && answers.length > 1) || other > (item.input ? 1 : 0))
      return null;
  }
  return parsed.data;
}

// Keep the answer in model tool history, while the UI stores only completion state.
export function answerQuestionnaire(
  content: string,
  history: ModelMessage[],
  answer: string,
) {
  const match = [...content.matchAll(/<div data-question='(.*)'>/g)].at(-1);
  if (!match) return null;
  try {
    const question = JSON.parse(match[1].replace(/&#39;/g, "'"));
    if (!question || question.answered) return null;
    const calls = history.flatMap((message) =>
      message.role === "assistant" && Array.isArray(message.content)
        ? message.content.filter(
            (part) => part.type === "tool-call" && part.toolName === "ask_user",
          )
        : [],
    );
    const call = calls.at(-1);
    if (!call || call.type !== "tool-call") return null;
    if (question.toolCallId && question.toolCallId !== call.toolCallId)
      return null;
    let output: ToolResultPart["output"] = { type: "text", value: answer };
    if (Array.isArray(question.items)) {
      if (question.toolCallId !== call.toolCallId) return null;
      const input = questionnaireSchema.safeParse(call.input);
      if (!input.success) return null;
      const answers = parseAnswers(input.data.items, answer);
      if (!answers)
        return { error: "Check your questionnaire answers and try again." };
      output = { type: "json", value: { answers } };
    } else {
      const input = call.input as { question?: string };
      if (
        typeof question.question !== "string" ||
        input?.question?.slice(0, 500) !== question.question
      )
        return null;
    }
    let updated = false;
    const modelHistory = history.map((message) => {
      if (message.role !== "tool") return message;
      return {
        ...message,
        content: message.content.map((part) => {
          if (
            part.type !== "tool-result" ||
            part.toolCallId !== call.toolCallId
          )
            return part;
          updated = true;
          return { ...part, output };
        }),
      };
    });
    if (!updated) return null;
    const payload = questionnaireMarkerJson({ ...question, answered: true });
    return {
      content:
        content.slice(0, match.index) +
        `<div data-question='${payload}'>` +
        content.slice(match.index! + match[0].length),
      modelHistory,
    };
  } catch {
    return null;
  }
}
