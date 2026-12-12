import { NextResponse, type NextRequest } from "next/server";

// Agents that ask for Markdown get the agent guide at the homepage URL.
// Browsers keep the HTML page.
export function middleware(request: NextRequest) {
  const response = request.headers.get("accept")?.includes("text/markdown")
    ? NextResponse.rewrite(new URL("/AGENTS.md", request.url))
    : NextResponse.next();
  response.headers.append("Vary", "Accept");
  return response;
}

export const config = { matcher: "/" };
