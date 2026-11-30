import { AppIndex } from "@/components/showcase/app-index";

const socialLinks = [
  { label: "X", handle: "@liamtc", href: "https://x.com/liamtc" },
  {
    label: "GitHub",
    handle: "bentbrain",
    href: "https://github.com/bentbrain",
  },
] as const;

export default function Home() {
  return (
    <>
      <main className="mx-auto max-w-7xl px-4 pb-20 md:px-8">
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
            everyone; others need a sign-in or an invitation. Select an app to
            see screenshots and details.
          </p>
        </section>

        <AppIndex />
      </main>

      <footer className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-3 px-4 pb-12 font-mono text-xs text-muted-foreground md:px-8">
        <span>bent.build</span>
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          {socialLinks.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                target="_blank"
                rel="me noopener noreferrer"
                data-ph-capture-attribute-interaction="open_social"
                data-ph-capture-attribute-destination={link.label}
                className="underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
              >
                <span className="text-foreground">{link.label}</span>{" "}
                {link.handle}
                <span className="sr-only"> (opens in a new tab)</span>
                <span aria-hidden="true"> ↗</span>
              </a>
            </li>
          ))}
        </ul>
      </footer>
    </>
  );
}
