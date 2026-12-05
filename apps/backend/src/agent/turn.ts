import { Effect, Either } from "effect";
import { workspaceOperations, type TurnKind } from "../lib/lifecycle.ts";
import { openLiveReply, type LiveReplyWriter, type ToolActivity } from "../lib/live-reply.ts";

type ActiveTurn = {
  controller: AbortController;
  kind: TurnKind;
  commands: Map<string, ToolActivity>;
};

export const activeTurns = new Map<string, ActiveTurn>();

export function stopAgentTurn(sessionId: string): boolean {
  const active = activeTurns.get(sessionId);
  if (!active) return false;
  // The scope releases the reservation after the turn finishes persisting its result.
  active.controller.abort();
  return true;
}

export async function withAgentTurn(
  sessionId: string,
  kind: TurnKind,
  run: (turn: { controller: AbortController; reply: LiveReplyWriter }) => Promise<unknown>,
): Promise<"local-busy" | "remote-busy" | "ran"> {
  const turn = Effect.gen(function* () {
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (activeTurns.has(sessionId) || workspaceOperations.has(sessionId)) return null;
        const controller = new AbortController();
        activeTurns.set(sessionId, { controller, kind, commands: new Map() });
        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          if (controller && activeTurns.get(sessionId)?.controller === controller) {
            activeTurns.delete(sessionId);
          }
        }),
    );
    if (!controller) return "local-busy" as const;

    const reply = yield* openLiveReply(sessionId, kind, controller);
    if (!reply) return "remote-busy" as const;

    yield* Effect.tryPromise({ try: () => run({ controller, reply }), catch: (error) => error });
    return "ran" as const;
  });

  const result = await Effect.runPromise(turn.pipe(Effect.scoped, Effect.either));
  if (Either.isLeft(result)) throw result.left;
  return result.right;
}
