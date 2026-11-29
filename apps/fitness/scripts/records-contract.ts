/**
 * Whether a Fitness deployment understands the records contract an iPhone
 * build declares, from its `/api/contract`. The iPhone release checks
 * production with it before building and again before submitting, since a
 * build declaring a newer contract than production understands can't sync.
 */
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The `appContract` a copy of packages/fitness-contracts/src/app.ts declares. */
export function declaredContract(source: string) {
  const match = /^export const appContract = (\d+);$/m.exec(source);
  return match ? Number(match[1]) : undefined;
}

/**
 * The problem with `origin`'s records contract for a build declaring
 * `declared`, or null when it understands it. Redirects are refused.
 */
export async function recordsContractProblem({
  origin,
  declared,
  fetcher = fetch,
}: {
  origin: string;
  declared: number;
  fetcher?: Fetch;
}) {
  const url = `${origin}/api/contract`;
  let response: Response;
  try {
    response = await fetcher(url, {
      redirect: "manual",
      headers: { Accept: "application/json" },
    });
  } catch {
    return `${url} couldn't be reached.`;
  }
  if (response.status !== 200)
    return response.status >= 300 && response.status < 400
      ? `${url} redirected.`
      : `${url} answered ${response.status}.`;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return `${url} didn't answer with JSON.`;
  }
  const highest =
    body && typeof body === "object" ? Reflect.get(body, "highest") : undefined;
  if (typeof highest !== "number" || !Number.isSafeInteger(highest))
    return `${url} didn't report the highest records contract it understands.`;
  if (highest < declared)
    return `${url} understands records contract ${highest}, and this build declares ${declared}. Release the website that understands it first.`;
  return null;
}
