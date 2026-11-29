import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@bent/ui/sdk/button";
import type { ComponentProps } from "react";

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

/** Asks the person in the page, and resolves true when they agree. */
export function confirmAction(question: Question) {
  return ask(question);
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
  onConfirm,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick"> & {
  question: Question;
  /** What the press does, for the person to allow when an agent presses it. */
  agentConfirm: string;
  when?: boolean;
  /** Runs once the press may go ahead, with who pressed. */
  onConfirm: (source: string | undefined) => unknown;
}) {
  return (
    <Button
      {...props}
      data-agent-confirm={when ? agentConfirm : undefined}
      onClick={async (_event, details) => {
        if (when && details.source !== "agent" && !(await ask(question)))
          return;
        await onConfirm(details.source);
      }}
    />
  );
}

/**
 * Where `confirmAction` asks. Agents can't see or answer it: their steps on
 * marked controls are approved in the assistant's own question.
 */
export function ConfirmDialog() {
  return (
    <AlertDialog controller={ask.controller}>
      <AlertDialogBackdrop className="agent-confirm-backdrop" />
      <AlertDialogContent<Question>
        className="agent-confirm"
        data-agent-hidden
        data-feedback-private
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
              <AlertDialogClose className="bent-button bent-button--outline">
                {state.payload?.cancel ?? "Cancel"}
              </AlertDialogClose>
              <AlertDialogClose
                className="bent-button bent-button--primary"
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
