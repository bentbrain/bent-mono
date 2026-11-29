import { AppIndex } from "@/components/showcase/app-index";

export default function Home() {
  return (
    <main className="mx-auto max-w-7xl px-4 pb-24 md:px-8">
      <section
        aria-labelledby="intro-title"
        className="pb-16 pt-16 md:pb-24 md:pt-32"
      >
        <h1
          id="intro-title"
          className="text-[clamp(3.5rem,12vw,11rem)] font-semibold leading-[0.85] tracking-tighter"
        >
          Apps on
          <br />
          bent<span className="text-cobalt">.</span>build
        </h1>
        <p className="mt-10 max-w-xl text-lg text-muted-foreground text-pretty">
          Each app runs on its own bent.build subdomain. Some are open to
          everyone; others need a sign-in or an invitation. Select an app to see
          screenshots and details.
        </p>
      </section>

      <AppIndex />
    </main>
  );
}
