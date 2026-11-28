"use client";

import { Questionnaire } from "@shadcn/react/questionnaire";
import { cn } from "cn";
import { z } from "zod";
import { buttonVariants } from "@/components/ui/button";

const questionItemsSchema = z
  .array(
    z.object({
      name: z.string(),
      prompt: z.string(),
      description: z.string().optional(),
      required: z.boolean(),
      multiple: z.boolean().optional(),
      choices: z.array(
        z.object({
          value: z.string(),
          label: z.string(),
          description: z.string().optional(),
        }),
      ),
      input: z
        .object({
          label: z.string(),
          placeholder: z.string().optional(),
        })
        .optional(),
    }),
  )
  .min(1);

export type Question = {
  items: z.infer<typeof questionItemsSchema>;
  answered: boolean;
  legacy?: boolean;
};

export function parseQuestion(content: string): Question | null {
  const match = [...content.matchAll(/<div data-question='(.*)'>/g)].at(-1);
  if (!match) return null;
  try {
    const value = JSON.parse(match[1].replace(/&#39;/g, "'"));
    const answered = value?.answered === true;
    if (value?.items) {
      const items = questionItemsSchema.safeParse(value.items);
      return items.success ? { items: items.data, answered } : null;
    }
    if (typeof value?.question !== "string") return null;
    const options = Array.isArray(value.options)
      ? value.options.filter((option: unknown): option is string => typeof option === "string")
      : [];
    return {
      answered,
      legacy: true,
      items: [
        {
          name: "answer",
          prompt: value.question,
          required: true,
          choices: [...new Set<string>(options)].map((option) => ({
            value: option,
            label: option,
          })),
          input: { label: "Your answer", placeholder: "Write your own answer" },
        },
      ],
    };
  } catch {
    return null;
  }
}

export default function ChatQuestionnaire({
  question,
  disabled = false,
  onSubmit,
}: {
  question: Question;
  disabled?: boolean;
  onSubmit: (answer: string) => void;
}) {
  const { items } = question;
  return (
    <Questionnaire.Root
      items={items}
      inert={disabled}
      aria-label="Questionnaire"
      className="mx-auto flex max-h-[min(32rem,60dvh)] w-full max-w-3xl flex-col rounded-2xl border bg-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        const data = new FormData(event.currentTarget);
        const answers = Object.fromEntries(
          items.map(({ name }) => [name, data.getAll(name).map((value) => String(value).trim())]),
        );
        onSubmit(question.legacy ? answers.answer[0] : JSON.stringify(answers));
      }}
    >
      <div className="min-h-0 overflow-y-auto p-4">
        {items.length > 1 && (
          <Questionnaire.Progress className="mb-2 text-xs font-medium tabular-nums text-muted-foreground" />
        )}
        {items.map((item) => (
          <Questionnaire.Item
            key={item.name}
            name={item.name}
            required={item.required}
            multiple={item.multiple}
            className="min-w-0"
          >
            <Questionnaire.Title className="w-full text-sm font-semibold leading-6 wrap-break-word">
              {item.prompt}
            </Questionnaire.Title>
            {(item.description || item.multiple) && (
              <Questionnaire.Description className="mt-1 text-xs leading-5 text-muted-foreground">
                {item.description || "Select all that apply."}
              </Questionnaire.Description>
            )}
            <Questionnaire.Choices className="mt-3 space-y-2">
              {item.choices.map((choice) => (
                <Questionnaire.Choice
                  key={choice.value}
                  value={choice.value}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm hover:bg-muted/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring data-checked:border-primary data-checked:bg-muted"
                >
                  <Questionnaire.ChoiceInput className="size-4 shrink-0 accent-primary" />
                  <Questionnaire.ChoiceLabel className="min-w-0 wrap-break-word">
                    <span className="block font-medium">{choice.label}</span>
                    {choice.description && (
                      <span className="block text-xs leading-5 text-muted-foreground">
                        {choice.description}
                      </span>
                    )}
                  </Questionnaire.ChoiceLabel>
                </Questionnaire.Choice>
              ))}
              {item.input && (
                <label className="block space-y-1 text-xs font-medium">
                  <span>{item.input.label}</span>
                  <Questionnaire.Input
                    maxLength={1000}
                    placeholder={item.input.placeholder}
                    className="h-11 w-full rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </label>
              )}
            </Questionnaire.Choices>
            <Questionnaire.Error className="mt-2 text-xs text-destructive">
              {item.choices.length
                ? "Choose an answer to continue."
                : "Enter an answer to continue."}
            </Questionnaire.Error>
          </Questionnaire.Item>
        ))}
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 rounded-b-2xl border-t px-4 py-3">
        <Questionnaire.Previous
          className={cn(buttonVariants({ variant: "outline" }), "data-hidden:hidden")}
        />
        <Questionnaire.Skip
          className={cn(buttonVariants({ variant: "ghost" }), "data-hidden:hidden")}
        />
        <Questionnaire.Next className={cn(buttonVariants(), "data-hidden:hidden")} />
        <Questionnaire.Submit className={cn(buttonVariants(), "data-hidden:hidden")}>
          {items.length === 1 ? "Submit answer" : "Submit answers"}
        </Questionnaire.Submit>
      </div>
    </Questionnaire.Root>
  );
}
