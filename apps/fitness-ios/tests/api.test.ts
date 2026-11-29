import { describe, expect, test } from "bun:test";
import { reportCopy, reportQueue } from "@bent/fitness-contracts/reports";
import { ApiError, SignedOutError, createApi } from "../src/data/api";
import { OfflineError } from "../src/data/sync-engine";
import { reportFailure } from "../src/screens/root/report";

/** A session whose generation the test moves, as a sign-out or sign-in does. */
function session() {
  const state = { generation: 1, tokens: 0 };
  return {
    state,
    source: {
      token: async ({ generation }: { generation?: number } = {}) => {
        if (generation !== undefined && generation !== state.generation) throw new Error("expired");
        return `token-${state.generation}-${++state.tokens}`;
      },
      invalidate: () => undefined,
      generation: () => state.generation,
    },
  };
}

describe("app API client", () => {
  test("a 401 refreshes the token once and tries again under the same sign-in", async () => {
    const { source } = session();
    const seen: string[] = [];
    const api = createApi("https://fitness.example", source, async (_url, init) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      seen.push(auth);
      return seen.length === 1
        ? Response.json({ error: "Sign in to Fitness again.", code: "unauthorized" }, { status: 401 })
        : Response.json({ owner: "user_a", records: [] });
    });
    expect((await api.loadRecords()).owner).toBe("user_a");
    expect(seen).toEqual(["Bearer token-1-1", "Bearer token-1-2"]);
  });

  test("a reply that arrives after the sign-in changed is not used or retried", async () => {
    const { source, state } = session();
    const seen: string[] = [];
    const api = createApi("https://fitness.example", source, async (_url, init) => {
      seen.push(new Headers(init?.headers).get("authorization") ?? "");
      // Another account signs in while this request is in flight.
      state.generation = 2;
      return Response.json({ error: "Sign in to Fitness again.", code: "unauthorized" }, { status: 401 });
    });
    await expect(
      api.saveRecord({ id: crypto.randomUUID(), revision: 0, operationId: crypto.randomUUID(), data: null }),
    ).rejects.toBeInstanceOf(SignedOutError);
    expect(seen).toEqual(["Bearer token-1-1"]);
  });

  test("a reply whose body arrives after the sign-in changed is not returned", async () => {
    const { source, state } = session();
    const api = createApi("https://fitness.example", source, async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          // The body finishes only after another account signed in.
          setTimeout(() => {
            state.generation = 2;
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ owner: "user_a", records: [] })));
            controller.close();
          }, 5);
        },
      });
      return new Response(body, { headers: { "content-type": "application/json" } });
    });
    await expect(api.loadRecords()).rejects.toBeInstanceOf(SignedOutError);
  });

  test("sends an illustration report and reads whether it was new", async () => {
    const { source } = session();
    const sent: { url: string; body: unknown }[] = [];
    const api = createApi("https://fitness.example", source, async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json({ status: sent.length === 1 ? "sent" : "updated" });
    });
    const report = { exercise: "squat", revision: "29e7c9a82d", reason: "body", note: "" } as const;
    expect(await api.reportIllustration(report)).toEqual({ status: "sent" });
    expect(await api.reportIllustration(report)).toEqual({ status: "updated" });
    expect(sent[0]).toEqual({ url: "https://fitness.example/api/app/illustration-reports", body: report });
  });

  test("a refused illustration report shows Fitness's message", async () => {
    const { source } = session();
    const api = createApi("https://fitness.example", source, async () =>
      Response.json({ error: reportCopy.unknownRevision, code: "invalid_request" }, { status: 422 }),
    );
    const error = await api
      .reportIllustration({ exercise: "squat", revision: "0000000000", reason: "body" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(reportFailure(error)).toBe(reportCopy.unknownRevision);
    expect(reportFailure(new OfflineError())).toBe(reportCopy.offline);
    expect(reportFailure(new Error("socket hang up"))).toBe(reportCopy.failed);
  });

  test("a report waiting behind another is never sent after the sign-in changes", async () => {
    const { source, state } = session();
    const sent: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const api = createApi("https://fitness.example", source, async (_url, init) => {
      sent.push(String(JSON.parse(String(init?.body)).note));
      if (sent.length === 1) await held;
      return Response.json({ status: "sent" });
    });
    const send = reportQueue();
    const squat = { exercise: "squat", revision: "29e7c9a82d", reason: "other" } as const;
    // Account A sends twice; the second waits behind the first.
    const generation = source.generation();
    const first = send(squat, () => api.reportIllustration({ ...squat, note: "first" }, generation));
    const second = send(squat, () => api.reportIllustration({ ...squat, note: "second" }, generation));
    while (!sent.length) await new Promise((resolve) => setTimeout(resolve, 1));
    // Account B signs in before the first reply arrives.
    state.generation = 2;
    release();
    const errors = await Promise.all([first, second].map((report) => report.catch((e: unknown) => e)));
    expect(sent).toEqual(["first"]);
    expect(errors[0]).toBeInstanceOf(SignedOutError);
    expect(reportFailure(errors[0])).toBe(reportCopy.signInChanged);
    expect(reportFailure(errors[1])).toBe(reportCopy.signInChanged);
  });
});
