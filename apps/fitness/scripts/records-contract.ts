/**
 * Reading a Fitness deployment's `/api/contract`. The iPhone release checks
 * production with it before building and again before submitting, since a
 * build can sync only while its contract is between the minimum the
 * deployment serves and the highest it understands.
 */
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const fitnessProduction = "https://fitness.bent.build";

/** The `appContract` a copy of packages/fitness-contracts/src/app.ts declares. */
export function declaredContract(source: string) {
  const match = /^export const appContract = (\d+);$/m.exec(source);
  return match ? Number(match[1]) : undefined;
}

/**
 * What `/api/contract` reports: the contracts a deployment serves, the
 * deployment, the identity of the database it reads, the nonce the last
 * raise run stored there and the schema it reads. Deployments from before
 * the last two report neither, which reads as null.
 */
export type ContractRange = {
  highest: number;
  minimum: number;
  deployment: string | null;
  database: string;
  nonce: string | null;
  /** The schema the deployment is configured to read. */
  schema: string | null;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A Vercel deployment ID, as `/api/contract` reports it. */
const deploymentId = /^dpl_[A-Za-z0-9]+$/;

/**
 * One sample of a deployment's `/api/contract`: its range, or the fact
 * that kept it from giving one.
 */
export type ContractSample =
  { ok: true; range: ContractRange } | { ok: false; fact: string };

/**
 * The range a reply reports, or null unless it is `{highest, minimum,
 * deployment, database}` with whole numbers `1 <= minimum <= highest`,
 * `deployment` present as a Vercel deployment ID (`dpl_…`) or null, as
 * scripts/release-vercel.mjs requires of a staged deployment's reply,
 * `database` a UUID, and, when present, `nonce` a UUID or null and
 * `schema` a schema name.
 */
export function contractRange(body: unknown): ContractRange | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const highest: unknown = Reflect.get(body, "highest");
  const minimum: unknown = Reflect.get(body, "minimum");
  const deployment: unknown = Reflect.get(body, "deployment");
  const database: unknown = Reflect.get(body, "database");
  const nonce: unknown = Reflect.get(body, "nonce") ?? null;
  const schema: unknown = Reflect.get(body, "schema") ?? null;
  if (
    typeof highest !== "number" ||
    typeof minimum !== "number" ||
    !Number.isSafeInteger(highest) ||
    !Number.isSafeInteger(minimum) ||
    minimum < 1 ||
    minimum > highest ||
    !Reflect.has(body, "deployment") ||
    (deployment !== null &&
      (typeof deployment !== "string" || !deploymentId.test(deployment))) ||
    typeof database !== "string" ||
    !uuid.test(database) ||
    (nonce !== null && (typeof nonce !== "string" || !uuid.test(nonce))) ||
    (schema !== null &&
      (typeof schema !== "string" || schema.length < 1 || schema.length > 63))
  )
    return null;
  return { highest, minimum, deployment, database, nonce, schema };
}

/**
 * Samples `origin`'s `/api/contract` once, within `timeoutMs`. Only a 200
 * reply whose body `contractRange` accepts counts; redirects are refused.
 */
export async function sampleContract(
  origin: string,
  fetcher: Fetch = fetch,
  timeoutMs = 5000,
): Promise<ContractSample> {
  const url = `${origin}/api/contract`;
  let response: Response;
  try {
    response = await fetcher(url, {
      redirect: "manual",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, fact: `${url} didn't answer.` };
  }
  if (response.status >= 300 && response.status < 400)
    return { ok: false, fact: `${url} redirected.` };
  if (response.status !== 200)
    return { ok: false, fact: `${url} answered ${response.status}.` };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, fact: `${url} didn't answer with JSON.` };
  }
  const range = contractRange(body);
  return range
    ? { ok: true, range }
    : {
        ok: false,
        fact: `${url} didn't report a valid records contract range.`,
      };
}

/**
 * The problem with `origin`'s records contract for a build declaring
 * `declared`, or null when `minimum <= declared <= highest`.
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
  const sample = await sampleContract(origin, fetcher);
  if (!sample.ok) return sample.fact;
  const { highest, minimum } = sample.range;
  const url = `${origin}/api/contract`;
  if (highest < declared)
    return `${url} understands records contract ${highest}, and this build declares ${declared}. Release the website that understands it first.`;
  if (minimum > declared)
    return `${url} serves records contract ${minimum} and later, and this build declares ${declared}. Build from a commit that declares ${minimum} or later.`;
  return null;
}
