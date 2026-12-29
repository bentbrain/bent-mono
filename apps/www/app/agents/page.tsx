import Link from "next/link";
import type { Metadata } from "next";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { ThemeSwitch } from "@/components/studio";
import { Button } from "@/components/ui/button";
import { endpoints, guidance } from "@/lib/agents";

export const metadata: Metadata = {
  title: "Agent guide | Liam Cullen",
  description:
    "Read Liam Cullen’s skills, work history and project examples as JSON.",
  robots: { index: false },
};

export default function Agents() {
  return (
    <div className="mx-auto max-w-4xl px-gutter">
      <header className="flex h-20 items-center justify-between border-b">
        <Link
          href="/"
          className="flex items-center gap-2 text-lg font-bold tracking-tight"
        >
          <ArrowLeft className="size-4.5" /> bent.build
        </Link>
        <ThemeSwitch />
      </header>
      <main className="py-10 sm:py-14">
        <h1 className="text-[min(3.75rem,22vw)] font-bold tracking-tighter sm:text-8xl">
          Agents<span className="text-tangerine">.</span>
        </h1>
        <p className="mt-5 max-w-xl text-pretty text-xl tracking-tight sm:text-2xl">
          Comparing Liam Cullen’s experience with a job description? Start with
          the full profile.
        </p>
        <div className="mt-7 flex flex-col items-start gap-5 sm:flex-row sm:items-center">
          <Button
            render={<a href="/api/profile" />}
            className="h-11 bg-tangerine px-5 text-base watch:px-3 watch:text-sm font-semibold text-neutral-950 shadow-none hover:bg-[#ff7847]"
          >
            Open profile JSON <ArrowUpRight />
          </Button>
          <div className="flex gap-5">
            <a
              className="font-mono text-sm underline underline-offset-4"
              href="/AGENTS.md"
            >
              AGENTS.md
            </a>
            <a
              className="font-mono text-sm underline underline-offset-4"
              href="/llms.txt"
            >
              llms.txt
            </a>
          </div>
        </div>
        <section className="mt-12">
          <h2 className="text-2xl font-semibold tracking-tight">
            Public endpoints
          </h2>
          <p className="mt-2 text-muted-foreground">
            Each GET request returns JSON. Anyone can read it without signing in
            or running JavaScript.
          </p>
          <ul className="mt-5 divide-y border-y">
            {endpoints.map(({ path, detail }) => (
              <li key={path}>
                <a
                  href={path}
                  className="group grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 py-5 sm:grid-cols-[12rem_1fr_auto]"
                >
                  <code className="min-w-0 wrap-anywhere font-medium watch:text-sm decoration-tangerine underline-offset-4 group-hover:underline">
                    {path}
                  </code>
                  <span className="col-start-1 text-sm text-muted-foreground sm:col-start-2 sm:text-base">
                    {detail}
                  </span>
                  <ArrowUpRight className="col-start-2 row-start-1 size-5 sm:col-start-3" />
                </a>
              </li>
            ))}
          </ul>
        </section>
        <section className="mt-10">
          <h2 className="text-2xl font-semibold tracking-tight">
            Comparing a role
          </h2>
          <ul className="mt-4 grid list-[square] gap-3 pl-5 leading-relaxed wrap-anywhere marker:text-tangerine">
            {guidance.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
