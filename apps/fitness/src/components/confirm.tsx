import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
import { Button, buttonVariants } from "@bent/ui/sdk/button";
import type { ComponentProps } from "react";
import { noteStayed, startPersonQuestion } from "./agent-hooks";
import { useEffect, useRef } from "react";
import { useRouterState } from "@tanstack/react-router";

/** A question for the person, worded as the iPhone app asks it. */
export type Question = {
  title: string;
  description?: string;
  /** The answer that goes ahead, like "Remove". */
  confirm: string;
  /** The answer that goes back. "Cancel" when left out. */
  cancel?: string;
};

const ask = createConfirm<Question>();

const waiting = new Set<() => void>();

async function askPerson(question: Question) {
  const end = startPersonQuestion();
  let refuse = (): void => undefined;
  try {
    // Closing the dialog doesn't answer it, so a dismissal answers no itself.
    return await new Promise<boolean>((resolve) => {
      refuse = () => resolve(false);
      waiting.add(refuse);
      ask(question).then(resolve, refuse);
    });
  } finally {
    waiting.delete(refuse);
    end();
  }
}

/** Answers no to the person's open question and closes it. */
function dismissPerson() {
  for (const refuse of waiting) refuse();
  ask.controller.close();
}

/** Marks the target an approval is bound to, at the start of its text. */
const mark = "\u2063";

/** A short code for a target, so it stays within the text UI SDK compares. */
function code(target: string) {
  let hash = 5381;
  for (let i = 0; i < target.length; i++)
    hash = (hash * 33) ^ target.charCodeAt(i);
  return (hash >>> 0).toString(36);
}

/**
 * The words of an approval, without the target it's bound to. Only a
 * leading mark pair counts, so a mark someone typed into a name stays text.
 */
export function approvalWords(confirm: string) {
  if (!confirm.startsWith(mark)) return confirm;
  const end = confirm.indexOf(mark, 1);
  return end < 0 ? confirm : confirm.slice(end + 1);
}

// UI SDK's messages start by quoting an approval in one of these ways.
const quoted = new RegExp(
  `^(The person said no to "|Needs a person: ")${mark}[0-9a-z]+${mark}`,
);

/**
 * Takes the targets out of approvals in what the assistant reads: each
 * approval, and the approvals UI SDK quotes in its messages. Other text,
 * like a name someone typed, stays as it is.
 */
export function withoutTargets(value: unknown, key?: string): unknown {
  if (typeof value === "string")
    return key === "confirm"
      ? approvalWords(value)
      : key === "message"
        ? value.replace(quoted, "$1")
        : value;
  if (Array.isArray(value)) return value.map((item) => withoutTargets(item));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        withoutTargets(item, name),
      ]),
    );
  return value;
}

/** Navigation a press starts, rather than Back or Forward. */
const leaving = ["PUSH", "REPLACE"];

/**
 * Asks before leaving unsaved changes, with the browser's own prompt, which
 * holds the page until the person answers. When a press during a browser
 * agent's call would have left, and the person stays, that call fails with
 * the reason. Going back or forward is the person's own doing.
 */
export function confirmLeave(message: string, action: string | undefined) {
  const leave = window.confirm(message);
  if (!leave && action && leaving.includes(action)) noteStayed();
  return leave;
}

/**
 * A button that asks before it acts. A person answers the question in the
 * page. A browser agent's press waits for the person to allow
 * `agentConfirm` first, so it isn't asked twice. With `when` false it acts
 * without asking, like Cancel on a correction with no changes.
 */
export function ConfirmButton({
  question,
  agentConfirm,
  when = true,
  target,
  onConfirm,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick"> & {
  question: Question;
  /**
   * What the press acts on, like a record's id and revision. When it
   * changes or the button leaves the page while the person is being asked,
   * the question closes unanswered.
   */
  target?: string;
  /** What the press does, for the person to allow when an agent presses it. */
  agentConfirm: string;
  when?: boolean;
  /** Runs once the press may go ahead, with who pressed. */
  onConfirm: (source: string | undefined) => unknown;
}) {
  const asking = useRef(false);
  useEffect(
    () => () => {
      if (asking.current) dismissPerson();
    },
    [target],
  );
  return (
    <Button
      {...props}
      // UI SDK checks this text again before the press runs, and compares
      // its first 200 characters, so the target's code leads it.
      data-agent-confirm={
        when
          ? `${target ? `${mark}${code(target)}${mark}` : ""}${agentConfirm}`
          : undefined
      }
      onClick={async (_event, details) => {
        if (when && details.source !== "agent") {
          asking.current = true;
          try {
            if (!(await askPerson(question))) return;
          } finally {
            asking.current = false;
          }
        }
        await onConfirm(details.source);
      }}
    />
  );
}

/**
 * Where the app asks the person. Agents can't see or answer it: their steps on
 * marked controls are approved in the assistant's own question.
 */
export function ConfirmDialog() {
  const href = useRouterState({ select: (state) => state.location.href });
  // A question about the page before isn't about this one.
  useEffect(() => dismissPerson(), [href]);
  return (
    <AlertDialog controller={ask.controller}>
      <AlertDialogBackdrop className="agent-confirm-backdrop" />
      <AlertDialogContent<Question>
        className="agent-confirm"
        data-agent-hidden
        data-feedback-private
        data-feedback-redact
      >
        {(state) => (
          <>
            <AlertDialogTitle>{state.payload?.title}</AlertDialogTitle>
            {state.payload?.description && (
              <AlertDialogDescription>
                {state.payload.description}
              </AlertDialogDescription>
            )}
            <div className="agent-confirm-actions">
              <AlertDialogClose
                className={buttonVariants({ appearance: "outline" })}
              >
                {state.payload?.cancel ?? "Cancel"}
              </AlertDialogClose>
              <AlertDialogClose
                className={buttonVariants({ appearance: "primary" })}
                value="confirm"
              >
                {state.payload?.confirm}
              </AlertDialogClose>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
