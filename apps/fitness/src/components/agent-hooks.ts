import { useEffect, useLayoutEffect, useRef } from "react";

type Check = (
  label: string,
  action: string,
  args: unknown[],
) => string | undefined;
const checks = new Set<Check>();
// UI SDK reads a control's name with its spaces collapsed.
const plain = (label: string) => label.replace(/\s+/g, " ").trim();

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
