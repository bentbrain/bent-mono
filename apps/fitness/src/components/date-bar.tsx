import { Link, useNavigate } from "@tanstack/react-router";
import { Button, buttonVariants } from "@bent/ui/sdk/button";
import { Field, FieldLabel, Input } from "@bent/ui/sdk/field";
import { cn } from "@bent/ui/utils";
import { fits } from "./fields";
import {
  addDays,
  dateSearch,
  formatDate,
  formatShortDate,
} from "@bent/fitness-contracts/domain";
import { useAccount } from "./account-context";
import { Icon } from "./icons";
import { textLinkVariants } from "./ui/text-link";

const stepClass = cn(
  buttonVariants({ appearance: "outline", size: "icon" }),
  "size-10 border-border",
);

/**
 * Shows the date a screen is using, with day steps and a date picker. Each
 * change adds a browser history entry. On another day, the line under the
 * date returns to today, so the bar keeps its height whichever day is shown.
 */
export function DateBar({
  path,
  step = false,
}: {
  path: "/" | "/food" | "/body";
  step?: boolean;
}) {
  const { date, today } = useAccount();
  const navigate = useNavigate();
  const isToday = date === today;
  const previous = addDays(date, -1);
  const next = addDays(date, 1);
  return (
    <div
      data-slot="date-bar"
      className="flex flex-wrap items-center gap-2"
      data-feedback-private
      data-feedback-redact
    >
      {step && (
        <Button
          className={stepClass}
          render={
            <Link
              to={path}
              search={dateSearch(previous, today)}
              activeOptions={{ exact: true }}
              aria-label={`Previous day, ${formatDate(previous)}`}
            />
          }
        >
          <Icon name="back" />
        </Button>
      )}
      <p
        data-slot="date-label"
        className="m-0 mr-auto grid min-w-0 grid-cols-1 leading-tight [&>*]:truncate"
      >
        <strong className="text-card-title font-bold">
          {isToday ? "Today" : formatShortDate(date)}
          {!isToday && (
            <span className="sr-only">
              {" "}
              {date.slice(0, 4)}. New entries here use this date.
            </span>
          )}
        </strong>
        {isToday ? (
          <span className="text-meta text-muted-foreground">
            {formatShortDate(date)}
          </span>
        ) : (
          <Button
            className={cn(textLinkVariants(), "justify-self-start text-meta")}
            render={
              <Link
                to={path}
                search={{}}
                activeOptions={{ exact: true }}
                aria-label={`Back to today, ${formatDate(today)}`}
              />
            }
          >
            Back to today
          </Button>
        )}
      </p>
      {step && (
        <Button
          className={stepClass}
          render={
            <Link
              to={path}
              search={dateSearch(next, today)}
              activeOptions={{ exact: true }}
              aria-label={`Next day, ${formatDate(next)}`}
            />
          }
        >
          <Icon name="forward" />
        </Button>
      )}
      <Field
        className={cn(
          "flex flex-auto items-center justify-end gap-2 sm:flex-none",
          step && "max-[419px]:basis-full",
        )}
      >
        <FieldLabel className="sr-only text-meta text-muted-foreground lg:not-sr-only">
          Choose date
        </FieldLabel>
        <Input
          className="min-h-11 w-auto flex-auto rounded-full px-3 py-1.5 text-sm tabular-nums sm:flex-none"
          type="date"
          value={date}
          onValueChange={(value, details) => {
            if (!fits(value, { type: "date" })) {
              // Cancelling a person's typing in a date input throws in UI
              // SDK 0.1.0-beta.18 (https://github.com/vercel-labs/ui/issues/1485),
              // so only an agent's date is cancelled. Neither one navigates.
              if (details.source === "agent") details.cancel();
              return;
            }
            void navigate({
              to: path,
              search: dateSearch(value || today, today),
            });
          }}
        />
      </Field>
    </div>
  );
}
