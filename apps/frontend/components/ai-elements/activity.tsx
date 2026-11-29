"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BrainIcon,
  FileIcon,
  FilePenIcon,
  FolderTreeIcon,
  SearchIcon,
  Trash2Icon,
  ShareIcon,
  CircleHelpIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  LoaderCircleIcon,
  RouteIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";

// Compositions from https://ui.shadcn.com/docs/ai-elements.
export type ToolActivity = {
  id: string;
  name: string;
  argument: string;
  output?: string;
  state: "running" | "complete" | "error";
};

export function ToolGroup({ names, children }: { names: string[]; children: ReactNode }) {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const title = [...counts]
    .map(([name, count]) => `${count} ${name.replaceAll("_", " ")}`)
    .join(", ");
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <WrenchIcon />
            </TraceIcon>
            <TraceTitle className="whitespace-normal break-words">{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <div className="space-y-2">{children}</div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export function Tool({
  name,
  argument,
  output,
  state,
}: {
  name: string;
  argument?: string;
  output?: string;
  state: "running" | "complete" | "error" | "interrupted" | "waiting";
}) {
  const running = state === "running";
  const failed = state === "error";
  const liveCommand = running && name === "run_command";
  const log = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (liveCommand && follow.current && log.current) {
      log.current.scrollTop = log.current.scrollHeight;
    }
  }, [liveCommand, output]);
  const Icon =
    (
      {
        list_files: FolderTreeIcon,
        read_file: FileIcon,
        read_files: FileIcon,
        write_file: FilePenIcon,
        edit_file: FilePenIcon,
        delete_file: Trash2Icon,
        search: SearchIcon,
        run_command: TerminalIcon,
        share_file: ShareIcon,
        shareFile: ShareIcon,
        ask_user: CircleHelpIcon,
        Questionnaire: CircleHelpIcon,
      } as Record<string, typeof WrenchIcon>
    )[name] ?? WrenchIcon;
  const line = (
    <TraceLine status={running ? "running" : failed ? "error" : undefined}>
      <TraceIcon>
        <Icon aria-label={name.replaceAll("_", " ")} />
      </TraceIcon>
      <TraceTitle className="whitespace-normal break-words">
        {name.replaceAll("_", " ")}
        {argument ? ` · ${argument}` : ""}
      </TraceTitle>
      <TraceDescription className="text-xs">
        {running
          ? "Running"
          : failed
            ? "Failed"
            : state === "waiting"
              ? "Waiting for answer"
              : state === "interrupted"
                ? "Interrupted"
                : "Done"}
      </TraceDescription>
    </TraceLine>
  );

  return (
    <Trace>
      {output ? (
        <TraceCollapsible defaultOpen={failed || liveCommand}>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <CodeBlock size="sm" variant={failed ? "destructive" : "default"}>
              <CodeBlockContent
                wrap
                className="max-h-64"
                ref={log}
                onScroll={
                  liveCommand
                    ? ({ currentTarget }) => {
                        const { scrollHeight, scrollTop, clientHeight } = currentTarget;
                        follow.current = scrollHeight - scrollTop - clientHeight < 8;
                      }
                    : undefined
                }
              >
                {output}
              </CodeBlockContent>
            </CodeBlock>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        line
      )}
    </Trace>
  );
}

export function Reasoning({ text = "", running = false }: { text?: string; running?: boolean }) {
  const [open, setOpen] = useState<boolean>();
  const line = (
    <TraceLine status={running ? "running" : undefined}>
      <TraceIcon>
        {running ? <LoaderCircleIcon className="motion-safe:animate-spin" /> : <BrainIcon />}
      </TraceIcon>
      <TraceTitle>{running ? "Thinking" : "Thought"}</TraceTitle>
    </TraceLine>
  );

  return (
    <Trace>
      {text ? (
        <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="whitespace-pre-wrap">{text}</TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <div role="status">{line}</div>
      )}
    </Trace>
  );
}

export function Plan({
  tasks,
  streaming = false,
}: {
  tasks: { title: string; status: string }[];
  streaming?: boolean;
}) {
  const done = tasks.filter((task) => task.status === "done").length;
  return (
    <Trace>
      <TraceCollapsible defaultOpen>
        <TraceCollapsibleTrigger>
          <TraceLine status={streaming && done < tasks.length ? "running" : undefined}>
            <TraceIcon>
              <RouteIcon />
            </TraceIcon>
            <TraceTitle>Plan</TraceTitle>
            <TraceDescription>
              {done} of {tasks.length} done
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace role="list" aria-label="Plan steps">
            {tasks.map((task, index) => (
              <TraceLine
                key={`${index}-${task.title}`}
                role="listitem"
                status={
                  task.status === "pending"
                    ? "pending"
                    : streaming && task.status === "in_progress"
                      ? "running"
                      : undefined
                }
              >
                <TraceIcon>
                  {task.status === "done" ? (
                    <CircleCheckIcon />
                  ) : task.status === "in_progress" ? (
                    <CircleDotIcon />
                  ) : (
                    <CircleIcon />
                  )}
                </TraceIcon>
                <TraceTitle className="whitespace-normal">{task.title}</TraceTitle>
                <span className="sr-only">{task.status.replaceAll("_", " ")}</span>
              </TraceLine>
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
