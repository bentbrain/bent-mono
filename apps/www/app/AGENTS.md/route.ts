import { guide } from "@/lib/agents";

export const dynamic = "force-static";

export function GET() {
  return new Response(guide, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
}
