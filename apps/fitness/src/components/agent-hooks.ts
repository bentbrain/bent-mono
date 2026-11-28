import { useEffect, useLayoutEffect, useRef } from "react";

type Check = (label: string, action: string) => string | undefined;
const checks = new Set<Check>();
const beforeActs = new Set<() => void>();

/** Runs each screen's work that comes before an agent's call changes the page. */
export function beforeAgentActs() {
  for (const handler of beforeActs) handler();
}

/** The reason a screen refuses an agent's step on a control with this label, if any. */
export function agentRefusal(label: string, action: string) {
  for (const check of checks) {
    const reason = check(label, action);
    if (reason) return reason;
  }
  return undefined;
}

function useLatest<T>(value: T) {
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  });
  return latest;
}

/**
 * Runs before each agent call that can change the page, after the call
 * starts. The handler runs whether or not the call's steps go on to succeed.
 */
export function useBeforeAgentActs(handler: () => void) {
  const latest = useLatest(handler);
  useEffect(() => {
    const run = () => latest.current();
    beforeActs.add(run);
    return () => {
      beforeActs.delete(run);
    };
  }, [latest]);
}

/**
 * Refuses an agent's step on a control with this label when `refuse` returns
 * a reason. It runs before the step and must not change anything. Controls
 * that share a label share the check.
 */
export function useAgentCheck(
  label: string,
  refuse: (action: string) => string | undefined,
) {
  const latest = useLatest({ label, refuse });
  useEffect(() => {
    const run: Check = (asked, action) =>
      asked === latest.current.label
        ? latest.current.refuse(action)
        : undefined;
    checks.add(run);
    return () => {
      checks.delete(run);
    };
  }, [latest]);
}
