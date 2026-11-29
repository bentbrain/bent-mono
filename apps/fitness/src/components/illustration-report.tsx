import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@bent/ui/sdk/button";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  Field,
  FieldDescription,
  FieldLabel,
  Radios,
  Textarea,
} from "@bent/ui/sdk/field";
import {
  illustrationReportReasons,
  reportConfirmation,
  reportCopy,
  reportProblem,
  reportQueue,
} from "@bent/fitness-contracts/reports";
import type {
  IllustrationReportReason,
  IllustrationReportReply,
} from "@bent/fitness-contracts/reports";
import { reportIllustration } from "../server/report-functions";
import { useAccount } from "./account-context";
import { Icon } from "./icons";

const reasons = illustrationReportReasons.map(({ value, label }) => ({
  value,
  label,
}));
/** Reports of one sheet go one at a time, so the latest is saved last. */
const queued = reportQueue();
const isReason = (value: string): value is IllustrationReportReason =>
  reasons.some((reason) => reason.value === value);

/**
 * "Report a problem with this illustration" under a guide's illustration.
 * It opens a sheet with a reason, an optional note and, once sent, a
 * confirmation. Closing it returns focus to the button.
 */
export function IllustrationReport({
  exercise,
  revision,
  name,
}: {
  exercise: string;
  /** The revision of the sheet the guide shows. */
  revision: string;
  name: string;
}) {
  const { owner } = useAccount();
  const [isOpen, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const legend = useId();
  const [reason, setReason] = useState<IllustrationReportReason | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<IllustrationReportReply["status"] | null>(
    null,
  );
  // Each opening of the sheet starts a new report. A reply to an earlier
  // one never changes the form shown now.
  const opened = useRef(0);
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sent) done.current?.focus();
  }, [sent]);
  function open() {
    opened.current += 1;
    setReason(null);
    setNote("");
    setError(null);
    setSending(false);
    setSent(null);
    setOpen(true);
  }
  const close = () => setOpen(false);
  /** Sends the report and returns why it didn't send, if it didn't. */
  async function send(): Promise<string | null> {
    if (sending) return "The report is still sending.";
    const problem = reportProblem(reason, note);
    if (problem || !reason) {
      setError(problem);
      return problem ?? reportCopy.failed;
    }
    setError(null);
    setSending(true);
    const sheet = opened.current;
    const current = () => sheet === opened.current;
    try {
      const result = await queued({ exercise, revision }, () =>
        reportIllustration({
          data: {
            owner,
            report: { exercise, revision, reason, note: note.trim() },
          },
        }),
      );
      if (current()) {
        if (result.status) setSent(result.status);
        else setError(result.error);
      }
      return result.status ? null : result.error;
    } catch {
      const failure = navigator.onLine ? reportCopy.failed : reportCopy.offline;
      if (current()) setError(failure);
      return failure;
    } finally {
      if (current()) setSending(false);
    }
  }
  const confirmation = sent ? reportConfirmation[sent] : null;
  return (
    <>
      <Button
        ref={opener}
        className="text-link report-link"
        aria-haspopup="dialog"
        onClick={open}
      >
        <Icon name="flag" size={16} />
        {reportCopy.action}
      </Button>
      <Dialog open={isOpen} onOpenChange={setOpen}>
        <DialogBackdrop className="sheet-backdrop" />
        <DialogContent
          className="sheet report-sheet"
          // The sheet renders outside the private guide it reports on.
          data-feedback-private
          data-feedback-redact
          finalFocus={() => opener.current}
        >
          <div className="sheet-body">
            <div className="sheet-head">
              <DialogTitle>{reportCopy.title}</DialogTitle>
              <Button
                className="icon-button"
                aria-label="Close report"
                onClick={close}
              >
                <Icon name="close" />
              </Button>
            </div>
            {confirmation ? (
              <div className="report-sent" role="status">
                <Icon name="check" size={28} />
                <h3>{confirmation.title}</h3>
                <p>{confirmation.body}</p>
                <Button ref={done} appearance="primary" onClick={close}>
                  {reportCopy.done}
                </Button>
              </div>
            ) : (
              <form
                className="report-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void send();
                }}
              >
                <p className="muted">
                  <strong>{name}</strong> · {reportCopy.intro}
                </p>
                <div className="report-reasons">
                  <h3 id={legend}>{reportCopy.reasonLabel}</h3>
                  <Radios
                    items={reasons}
                    value={reason}
                    // The report sends the values shown when Send was pressed.
                    disabled={sending}
                    onValueChange={(next) => {
                      if (isReason(next)) setReason(next);
                      setError(null);
                    }}
                    aria-labelledby={legend}
                  />
                </div>
                <Field>
                  <FieldLabel>
                    {reason === "other"
                      ? reportCopy.noteRequiredLabel
                      : reportCopy.noteLabel}
                  </FieldLabel>
                  <Textarea
                    value={note}
                    rows={3}
                    disabled={sending}
                    onValueChange={(next) => {
                      setNote(next);
                      setError(null);
                    }}
                  />
                  <FieldDescription className="report-hint">
                    {reportCopy.noteHint}
                  </FieldDescription>
                </Field>
                {error && <p role="alert">{error}</p>}
                <div className="form-actions">
                  <Button
                    appearance="primary"
                    type="submit"
                    disabled={sending}
                    aria-busy={sending || undefined}
                    data-agent-confirm={`Sends a report about the ${name} illustration to the app owner`}
                    onClick={(event, details) => {
                      // People submit the form. An agent's press sends here,
                      // so its step waits for the reply and fails with the
                      // reason the report didn't send.
                      if (details.source !== "agent") return;
                      event.preventDefault();
                      return send().then((failure) => {
                        if (failure) throw new Error(failure);
                      });
                    }}
                  >
                    {sending ? reportCopy.sending : reportCopy.send}
                  </Button>
                  <Button appearance="outline" onClick={close}>
                    {reportCopy.cancel}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
