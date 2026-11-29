/**
 * Whether a Fitness deployment serves the records contract an iPhone build
 * declares, from its `/api/contract`. The iPhone release checks production
 * with it before building and again before submitting, since a build can
 * sync only while its contract is between the minimum the deployment
 * serves and the highest it understands.
 */
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The `appContract` a copy of packages/fitness-contracts/src/app.ts declares. */
export function declaredContract(source: string) {
  const match = /^export const appContract = (\d+);$/m.exec(source);
  return match ? Number(match[1]) : undefined;
}

/**
 * The problem with `origin`'s records contract for a build declaring
 * `declared`, or null when `minimum <= declared <= highest`. Redirects are
 * refused.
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
  const field = (name: string) =>
    body && typeof body === "object" ? Reflect.get(body, name) : undefined;
  const highest = field("highest");
  const minimum = field("minimum");
  if (typeof highest !== "number" || !Number.isSafeInteger(highest))
    return `${url} didn't report the highest records contract it understands.`;
  if (typeof minimum !== "number" || !Number.isSafeInteger(minimum))
    return `${url} didn't report the records contract it serves.`;
  if (highest < declared)
    return `${url} understands records contract ${highest}, and this build declares ${declared}. Release the website that understands it first.`;
  if (minimum > declared)
    return `${url} serves records contract ${minimum} and later, and this build declares ${declared}. Build from a commit that declares ${minimum} or later.`;
  return null;
}
