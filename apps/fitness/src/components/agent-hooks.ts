import { useEffect, useLayoutEffect, useRef } from "react";

type Check = (
  label: string,
  action: string,
  args: unknown[],
) => string | undefined;
const checks = new Set<Check>();
let calls = 0;

/** A control's name as UI SDK reads it, with its spaces collapsed. */
export function plainName(label: string) {
  return label.replace(/\s+/g, " ").trim();
}
const plain = plainName;

/** Marks an agent's call as running until the returned function runs. */
export function startAgentCall() {
  calls++;
  let ended = false;
  return () => {
    if (!ended) calls--;
    ended = true;
  };
}

/**
 * Whether focus moving to `next` is an agent's doing: UI SDK opens a popup,
 * like a select's list or a question to the person, while an agent's call
 * runs. That isn't the person leaving a field.
 */
export function agentMovedFocus(next: EventTarget | null) {
  return (
    calls > 0 &&
    next instanceof Element &&
    next.closest('[role="listbox"], [role="menu"], [role="alertdialog"]') !==
      null
  );
}

/** The reason a screen refuses an agent's step on a control with this label, if any. */
export function agentRefusal(label: string, action: string, args: unknown[]) {
  for (const check of checks) {
    const reason = check(plain(label), action, args);
    if (reason) return reason;
  }
  return undefined;
}

/**
 * Refuses an agent's step on a control with this label when `refuse` returns
 * a reason. It runs before the step and must not change anything. UI SDK
 * skips a value the control already shows, so this is where a screen sees
 * that step. Controls that share a label share the check.
 */
export function useAgentCheck(
  label: string,
  refuse: (action: string, args: unknown[]) => string | undefined,
) {
  const latest = useRef({ label, refuse });
  useLayoutEffect(() => {
    latest.current = { label, refuse };
  });
  useEffect(() => {
    const run: Check = (asked, action, args) =>
      asked === plain(latest.current.label)
        ? latest.current.refuse(action, args)
        : undefined;
    checks.add(run);
    return () => {
      checks.delete(run);
    };
  }, []);
}
