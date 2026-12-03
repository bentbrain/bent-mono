import { useEffect, useInsertionEffect, useRef, useState } from "react";
import { z } from "zod";
import { agentTools, createAgent } from "@ui-sdk/react/agent";
import {
  agentRefusal,
  onPersonAsked,
  personAsked,
  startAgentCall,
  watchAgentClicks,
  agentStayed,
  forgetStayed,
} from "./agent-hooks";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
import { useRouterState } from "@tanstack/react-router";
import { buttonVariants } from "@bent/ui/sdk/button";
import { approvalWords, withoutTargets } from "./confirm";
import type { Sync } from "../sync";

type Request = { action: string };
type Execute = (input: unknown, options?: unknown) => Promise<unknown>;
type Tools = Record<string, Execute>;
type Bridge = {
  tools: Tools;
  ask: ReturnType<typeof createConfirm<Request>>;
  lifetime: AbortSignal;
  end: () => void;
  /** Answers no to any question the assistant is waiting on, and closes it. */
  dismiss: () => void;
  /** The suffix of the bridge's tool names, once registered. */
  id?: string;
};
type BrowserTool = {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, object | undefined>;
    required?: string[];
    additionalProperties?: boolean;
  };
};
type ModelContext = {
  registerTool?: (
    tool: BrowserTool & {
      annotations: Record<string, boolean>;
      execute: Execute;
    },
    options: { signal: AbortSignal },
  ) => unknown;
};
declare global {
  interface Document {
    /** WebMCP, in browsers that provide it. */
    modelContext?: ModelContext;
  }
}

const stayedMessage =
  "The person chose to keep their unsaved changes, so the page didn't change.";
const closed =
  "This Fitness account is no longer open. Ask the person to open it again.";
const actInput = z.strictObject({
  steps: z.array(
    z.strictObject({
      ref: z.string(),
      action: z.string(),
      args: z.array(z.unknown()).optional(),
    }),
  ),
});
const queryInput = z.strictObject({
  text: z.string().optional(),
  within: z.string().optional(),
  kind: z.string().optional(),
  closed: z.boolean().optional(),
  from: z.number().optional(),
  saveStatus: z.boolean().optional(),
});
const invocation = z.object({ signal: z.instanceof(AbortSignal).optional() });
const hints: Record<string, Record<string, boolean>> = {
  snapshot: { readOnlyHint: true, untrustedContentHint: true },
  query: { untrustedContentHint: true },
  act: { consequentialHint: true, untrustedContentHint: true },
};

function invalid(error: z.ZodError, takes: string) {
  return error.issues
    .map((issue) =>
      issue.code === "unrecognized_keys"
        ? `${["input", ...issue.path].join(".")} doesn't take ${issue.keys.join(", ")}. ${takes}`
        : `${["input", ...issue.path].join(".")}: ${issue.message}`,
    )
    .join(" ");
}
const actTakes = "A step takes ref, action and args; put values in args.";
const queryTakes =
  "A query takes text, within, kind, closed, from and saveStatus.";

/** The step a validation error is about, or 0 for the call itself. */
function failedStep(error: z.ZodError) {
  const [field, index] = error.issues[0]?.path ?? [];
  return field === "steps" && typeof index === "number" ? index : 0;
}

/** A signal that aborts when either one does, without `AbortSignal.any`. */
function either(first: AbortSignal, second: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const release = () => {
    first.removeEventListener("abort", abort);
    second.removeEventListener("abort", abort);
  };
  if (first.aborted || second.aborted) controller.abort();
  else {
    first.addEventListener("abort", abort, { once: true });
    second.addEventListener("abort", abort, { once: true });
  }
  return { signal: controller.signal, release };
}

const changedMessage = (words: string) =>
  `What "${words}" acts on changed or left the page while the person was deciding, so nothing was done. Send the step again to ask about the current version.`;

/** Whether a control on the page still carries this approval, as UI SDK reads it. */
function approvalOf(element: Element) {
  return (element.getAttribute("data-agent-confirm") ?? "")
    .trim()
    .slice(0, 200);
}

function approvedControl(confirm: string) {
  return Array.from(document.querySelectorAll("[data-agent-confirm]")).find(
    (element) => element.isConnected && approvalOf(element) === confirm,
  );
}

/**
 * The index of the step the person stopped: the last step that ran other
 * than expect, which only reads. Steps after it that change the page are
 * refused before they run.
 */
function stoppedAt(steps: { action: string }[], done: { step: number }[]) {
  const changes = done.filter(({ step }) => steps[step]?.action !== "expect");
  return changes.at(-1)?.step ?? 0;
}

/**
 * The agent tools for one signed-in account. Calls run one at a time, and
 * each checks the account is still open before it reads the page. Once the
 * account ends, they read nothing, return nothing from the page and refuse
 * every step they still have, including ones waiting on a question. A step
 * on a control marked `data-agent-confirm` waits for the person to allow it.
 */
function createBridge(readSaveStatus: Sync["readSaveStatus"]): Bridge {
  const ask = createConfirm<Request>();
  // Closing the dialog updates React, so it waits until any commit that
  // ended the account has finished.
  const closeLater = () => queueMicrotask(() => ask.controller.close());
  const lifetime = new AbortController();
  const live = () => !lifetime.signal.aborted;
  // Closing the dialog doesn't answer it, so a dismissal answers no itself.
  const waiting = new Set<() => void>();
  const dismiss = () => {
    for (const refuse of waiting) refuse();
    closeLater();
  };
  const question = (action: string) => {
    let refuse = (): void => undefined;
    return new Promise<boolean>((resolve) => {
      refuse = () => resolve(false);
      waiting.add(refuse);
      ask({ action }).then(resolve, refuse);
    }).finally(() => waiting.delete(refuse));
  };
  // The person's own question goes in front, and the assistant's step that
  // was waiting is refused.
  const stopClosing = onPersonAsked(dismiss);
  let lastAsked: { ref: string; confirm: string } | undefined;
  const agent = createAgent({
    allow: async (step, { signal }) => {
      if (!live()) return false;
      // The steps after a press the person stopped don't run on the wrong page.
      if (agentStayed()) throw new Error(stayedMessage);
      const reason =
        step.label === undefined
          ? undefined
          : agentRefusal(step.label, step.action, step.args);
      if (reason) throw new Error(reason);
      if (!step.confirm) return true;
      // UI SDK asks again when the approval's text changed while the person
      // was deciding. Its words being the same means the record changed.
      const words = approvalWords(step.confirm);
      const before = lastAsked;
      lastAsked = { ref: step.ref, confirm: step.confirm };
      if (
        before?.ref === step.ref &&
        before.confirm !== step.confirm &&
        approvalWords(before.confirm) === words
      )
        throw new Error(changedMessage(words));
      // A native modal dialog makes the question underneath it unanswerable.
      if (document.querySelector("dialog:modal")) return false;
      if (personAsked())
        throw new Error(
          "The person is answering a question in the app. Try again after they answer.",
        );
      // UI SDK presses the control it found, even after it has left the page,
      // as when another tab removed its record or the section redrew it.
      // Then nothing runs, so the person approves that control alone.
      const control = approvedControl(step.confirm);
      if (!control) throw new Error(changedMessage(words));
      signal.addEventListener("abort", closeLater, { once: true });
      if (!(await question(words)) || !live()) return false;
      if (!control.isConnected || approvalOf(control) !== step.confirm)
        throw new Error(changedMessage(words));
      return true;
    },
  });
  const refused = (message = closed, step = 0) => ({
    ok: false,
    error: { step, message },
    steps: [],
    appeared: [],
    values: {},
  });
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(task: () => Promise<T>) => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  const tools: Tools = {
    // What the assistant reads names approvals by their words alone.
    snapshot: async () => (live() ? withoutTargets(agent.snapshot()) : []),
    query: (input) => {
      const request = queryInput.safeParse(input ?? {});
      if (!request.success)
        return Promise.resolve({ error: invalid(request.error, queryTakes) });
      return inTurn(async () => {
        if (!live()) return { error: closed };
        if (request.data.saveStatus) return { saveStatus: readSaveStatus() };
        const found = await agent.query(request.data);
        return live() ? withoutTargets(found) : { error: closed };
      });
    },
    act: (input, options) => {
      const request = actInput.safeParse(input);
      if (!request.success)
        return Promise.resolve(
          refused(invalid(request.error, actTakes), failedStep(request.error)),
        );
      const caller = invocation.safeParse(options ?? {});
      const cancel = caller.success ? caller.data.signal : undefined;
      let started = false;
      let stopWaiting: () => void = () => undefined;
      const run = inTurn(async () => {
        started = true;
        stopWaiting();
        if (!live()) return refused();
        if (cancel?.aborted) return refused("The call was cancelled.");
        // Each running call gets a signal of its own, linked to the account
        // until it settles, so the account's signal keeps no listeners from it.
        const { signal, release } = either(
          cancel ?? new AbortController().signal,
          lifetime.signal,
        );
        const end = startAgentCall();
        forgetStayed();
        lastAsked = undefined;
        try {
          const result = await agent.act(request.data, { signal });
          if (!live()) return refused();
          // The call stops at the press the person stopped. Steps that don't
          // ask first, like expect, may have run after it; they don't count.
          if (agentStayed()) {
            const step = stoppedAt(request.data.steps, result.steps);
            return withoutTargets({
              ...result,
              ok: false,
              steps: result.steps.filter((done) => done.step <= step),
              error: { step, message: stayedMessage },
              saveStatus: readSaveStatus(),
            });
          }
          // UI SDK refuses disabled buttons before invoking allow. Resolve
          // the ref it refused so a screen can explain that same failure.
          const failure = result.error;
          const blocked = failure
            ? /^button (c\d+) has nothing to press now\./.exec(failure.message)
            : null;
          if (failure && blocked) {
            const entries = await agent.query({ within: blocked[1] });
            if (!live()) return refused();
            const control = Array.isArray(entries) ? entries[0] : undefined;
            if (control?.disabled && control.label) {
              const args = request.data.steps[failure.step]?.args ?? [];
              const reason = agentRefusal(control.label, "press", args);
              if (reason)
                failure.message =
                  reason + failure.message.slice(blocked[0].length);
            }
          }
          return withoutTargets({ ...result, saveStatus: readSaveStatus() });
        } finally {
          end();
          release();
        }
      });
      if (!cancel) return run;
      // A call still queued behind another reports its cancellation at once.
      // Once it runs, the bridge reports which steps finished.
      const queued = new Promise((resolve) => {
        const settle = () => {
          if (!started) resolve(refused("The call was cancelled."));
        };
        if (cancel.aborted) return settle();
        cancel.addEventListener("abort", settle, { once: true });
        stopWaiting = () => cancel.removeEventListener("abort", settle);
      });
      return Promise.race([run, queued]);
    },
  };
  return {
    tools,
    ask,
    lifetime: lifetime.signal,
    dismiss,
    end: () => {
      lifetime.abort();
      stopClosing();
      dismiss();
    },
  };
}

/**
 * Registers the tools with the browser's WebMCP until `signal` aborts. A
 * browser can keep a tool by name across registrations and page loads in a
 * tab, so every registration gets names of its own, and an earlier handle,
 * like one from another account, can't reach it.
 */
function registerBrowserTools(bridge: Bridge, signal: AbortSignal) {
  const context = document.modelContext;
  if (typeof context?.registerTool !== "function" || signal.aborted) return;
  const id = (bridge.id ??= crypto.randomUUID().replaceAll("-", ""));
  for (const tool of agentTools) {
    const execute = bridge.tools[tool.name];
    if (!execute) continue;
    const name = `${tool.name}_${id}`;
    const definition: BrowserTool = { ...tool, name };
    if (tool.name === "query") {
      definition.description +=
        ' Use { "saveStatus": true } to read the account save queue and check for conflicts or failures.';
      definition.inputSchema = {
        ...tool.inputSchema,
        properties: {
          ...tool.inputSchema.properties,
          saveStatus: { type: "boolean" },
        },
      };
    } else if (tool.name === "act") {
      definition.description =
        "Runs Fitness controls in order and stops when a step fails. " +
        "Use a label, a row's text, a component kind, or a region and label as ref. " +
        "Actions include press, setValue, setChecked and expect. Expect reads a value without changing it. " +
        "A step that needs a person waits for approval. " +
        "The result reports the controls that ran and saveStatus for the account queue. " +
        "Queued changes are still on this device. Use query with saveStatus to check for a conflict or failure before reporting that changes are saved.";
    }
    try {
      void Promise.resolve(
        context.registerTool(
          { ...definition, annotations: hints[tool.name] ?? {}, execute },
          { signal },
        ),
      ).catch(() => undefined);
    } catch {
      // A browser that refuses one tool still gets the others.
    }
  }
}

/**
 * Lets a browser agent read and use the signed-in app through WebMCP while
 * this account is open. Every step on a marked control waits for the person
 * to answer in this dialog.
 */
export function AgentBridge({
  readSaveStatus,
}: {
  readSaveStatus: Sync["readSaveStatus"];
}) {
  const [bridge, setBridge] = useState<Bridge>();
  const current = useRef<Bridge>(undefined);
  const href = useRouterState({ select: (state) => state.location.href });
  // A question about the page before isn't about this one.
  useEffect(() => {
    bridge?.dismiss();
  }, [bridge, href]);
  useEffect(() => watchAgentClicks(), []);
  useEffect(() => {
    const next = createBridge(readSaveStatus);
    current.current = next;
    setBridge(next);
    return next.end;
  }, [readSaveStatus]);
  // Ends the tools as React removes the account, before the next account's
  // screen is on the page. Unlike a layout effect, it doesn't run while a
  // Suspense boundary only hides this screen.
  useInsertionEffect(() => () => current.current?.end(), []);
  useEffect(() => {
    if (!bridge) return;
    // Runs after the dialog below has mounted, so a first call can ask.
    const registration = new AbortController();
    const { signal, release } = either(registration.signal, bridge.lifetime);
    registerBrowserTools(bridge, signal);
    return () => {
      registration.abort();
      release();
    };
  }, [bridge]);
  if (!bridge) return null;
  const { ask } = bridge;
  return (
    <AlertDialog controller={ask.controller}>
      <AlertDialogBackdrop className="agent-confirm-backdrop" />
      <AlertDialogContent<Request>
        className="agent-confirm"
        data-agent-hidden
        data-feedback-private
      >
        {(state) => (
          <>
            <AlertDialogTitle>
              Allow your assistant to do this?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {state.payload?.action}
            </AlertDialogDescription>
            <div className="agent-confirm-actions">
              <AlertDialogClose
                className={buttonVariants({ appearance: "outline" })}
              >
                Not now
              </AlertDialogClose>
              <AlertDialogClose
                className={buttonVariants({ appearance: "primary" })}
                value="confirm"
              >
                Allow
              </AlertDialogClose>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
