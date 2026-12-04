import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@bent/ui/sdk/button";
import { Dialog } from "@ui-sdk/react/dialog";
import { cn } from "@bent/ui/utils";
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
import {
  SheetBackdrop,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  sheetCloseClass,
} from "./ui/sheet";
import { textLinkVariants } from "./ui/text-link";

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
        className={cn(
          textLinkVariants({ kind: "standalone" }),
          "min-h-9 text-meta",
        )}
        aria-haspopup="dialog"
        onClick={open}
      >
        <Icon name="flag" size={16} />
        {reportCopy.action}
      </Button>
      <Dialog open={isOpen} onOpenChange={setOpen}>
        <SheetBackdrop />
        <SheetContent
          className="sm:max-w-120"
          // The sheet renders outside the private guide it reports on.
          data-feedback-private
          data-feedback-redact
          finalFocus={() => opener.current}
        >
          <SheetHeader>
            <SheetTitle>{reportCopy.title}</SheetTitle>
            <Button
              className={sheetCloseClass}
              aria-label="Close report"
              onClick={close}
            >
              <Icon name="close" />
            </Button>
          </SheetHeader>
          <SheetBody>
            {confirmation ? (
              <div
                data-slot="report-sent"
                className="grid justify-items-start gap-2"
                role="status"
              >
                <Icon name="check" size={28} className="text-done" />
                <h3 className="m-0 text-card-title">{confirmation.title}</h3>
                <p className="m-0 text-secondary-foreground">
                  {confirmation.body}
                </p>
                <Button
                  ref={done}
                  appearance="primary"
                  className="mt-2"
                  onClick={close}
                >
                  {reportCopy.done}
                </Button>
              </div>
            ) : (
              <form
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void send();
                }}
              >
                <p className="m-0 text-sm text-muted-foreground">
                  <strong className="text-foreground">{name}</strong> ·{" "}
                  {reportCopy.intro}
                </p>
                <div className="grid gap-1">
                  <h3 id={legend} className="m-0 text-card-title">
                    {reportCopy.reasonLabel}
                  </h3>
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
                  <FieldDescription className="m-0 text-meta text-muted-foreground">
                    {reportCopy.noteHint}
                  </FieldDescription>
                </Field>
                {error && (
                  <p
                    role="alert"
                    className="m-0 text-meta font-semibold text-missed-soft-foreground"
                  >
                    {error}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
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
          </SheetBody>
        </SheetContent>
      </Dialog>
    </>
  );
}
