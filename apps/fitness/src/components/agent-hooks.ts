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

let asking = 0;
const closers = new Set<() => void>();

/**
 * Runs `close` whenever the app asks the person something itself, so a
 * question the assistant is waiting on doesn't sit under it. Returns a
 * function that stops it.
 */
export function onPersonAsked(close: () => void) {
  closers.add(close);
  return () => {
    closers.delete(close);
  };
}

/**
 * Marks a question to the person as open until the returned function runs,
 * and closes any question the assistant is waiting on.
 */
export function startPersonQuestion() {
  for (const close of closers) close();
  asking++;
  let ended = false;
  return () => {
    if (!ended) asking--;
    ended = true;
  };
}

/** Whether the app is asking the person something. */
export function personAsked() {
  return asking > 0;
}

let stayed = false;

let agentClick = false;

/**
 * Watches the page's clicks until the returned function runs. An agent's
 * press clicks from script, which the browser marks untrusted; a person's
 * click is trusted. The mark lasts until the click's work has run.
 */
export function watchAgentClicks() {
  const watch = (event: MouseEvent) => {
    // A person's click is theirs, even while an agent's mark is still set.
    if (event.isTrusted || calls === 0) {
      agentClick = false;
      return;
    }
    agentClick = true;
    setTimeout(() => {
      agentClick = false;
    });
  };
  document.addEventListener("click", watch, true);
  return () => document.removeEventListener("click", watch, true);
}

/**
 * Notes that the person kept unsaved changes when an agent's press would
 * have left them. The person's own clicks don't count against the agent.
 */
export function noteStayed() {
  if (calls > 0 && agentClick) stayed = true;
}

/** Whether the person kept unsaved changes during this agent call. */
export function agentStayed() {
  return stayed;
}

/** Starts a new agent call's record of whether the person kept unsaved changes. */
export function forgetStayed() {
  stayed = false;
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
