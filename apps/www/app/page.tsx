import Image from "next/image";
import { ArrowUp, ArrowUpRight, Mail } from "lucide-react";
import { descriptions } from "@/lib/agents";
import { email } from "@/lib/contact";
import { person } from "@/lib/person";
import {
  PortfolioDialog,
  PortfolioPane,
} from "@/components/showcase/portfolio";
import { WeeklyMerges } from "@/components/github-activity";
import { Nameplate } from "@/components/nameplate";
import { AppIndex } from "@/components/showcase/app-index";
import { LocalTime, ThemeSwitch } from "@/components/studio";
import { Button } from "@/components/ui/button";

const socialLinks = [
  {
    name: "GitHub",
    handle: "bentbrain",
    url: "https://github.com/bentbrain",
    path: "M12 .5a11.8 11.8 0 0 0-3.73 23c.59.11.81-.25.81-.57v-2.2c-3.3.72-4-1.39-4-1.39-.54-1.38-1.32-1.75-1.32-1.75-1.08-.74.08-.72.08-.72 1.19.09 1.82 1.23 1.82 1.23 1.06 1.82 2.79 1.3 3.46 1 .1-.77.41-1.3.75-1.6-2.63-.3-5.39-1.32-5.39-5.86 0-1.3.46-2.36 1.22-3.19-.12-.3-.53-1.5.12-3.14 0 0 1-.32 3.26 1.22a11.3 11.3 0 0 1 5.94 0c2.26-1.54 3.26-1.22 3.26-1.22.65 1.64.24 2.84.12 3.14.76.83 1.22 1.89 1.22 3.19 0 4.55-2.77 5.55-5.41 5.85.43.37.81 1.1.81 2.22v3.22c0 .32.22.69.82.57A11.8 11.8 0 0 0 12 .5Z",
  },
  {
    name: "X",
    handle: "@liamtc",
    url: "https://x.com/liamtc",
    path: "M18.9 2H22l-7.6 8.7L23.4 22h-7L11 14.9 4.8 22H1.6l7.9-9L.9 2h7.2l5 6.5L18.9 2Zm-1.1 18h1.9L7 3.9H5L17.8 20Z",
  },
];

function Socials({ showHandles = false }: { showHandles?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 sm:gap-x-6 split:gap-x-4 split:max-[800px]:gap-x-3">
      {socialLinks.map(({ url, name, handle, path }) => (
        <a
          key={name}
          href={url}
          target="_blank"
          rel="me noopener noreferrer"
          data-ph-capture-attribute-interaction="open_social"
          data-ph-capture-attribute-destination={name}
          aria-label={`Follow ${handle} on ${name} (opens in a new tab)`}
          className="flex min-h-11 items-center gap-2 text-[.9375rem] font-medium underline-offset-4 hover:underline"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-5 fill-current"
          >
            <path d={path} />
          </svg>
          {showHandles
            ? handle
            : name === "GitHub" && (
                <span className="hidden min-[390px]:inline split:max-[800px]:hidden">
                  {name}
                </span>
              )}
          <ArrowUpRight className="-ml-1 size-4 text-muted-foreground" />
        </a>
      ))}
    </div>
  );
}

function ProfileActions() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:gap-x-6 lg:gap-x-8 split:gap-x-4">
      <Button
        className="h-12 gap-2.5 bg-tangerine px-5 text-[.9375rem] font-semibold text-neutral-950 shadow-none hover:bg-[#ff7847] sm:h-13 sm:px-6 sm:text-base split:h-11 split:max-[800px]:gap-2 split:max-[800px]:px-4 watch:h-11 watch:w-full"
        render={
          <a
            href="#contact"
            data-ph-capture-attribute-interaction="open_contact"
          />
        }
      >
        <Mail /> Work with me
      </Button>
      <Socials />
    </div>
  );
}

export default function Home() {
  return (
    <div
      id="top"
      className="px-gutter split:grid split:grid-cols-2 split:grid-rows-[auto_1fr] split:px-0 canvas:grid canvas:h-svh canvas:grid-cols-[24fr_48fr_28fr] canvas:grid-rows-[1fr_auto] canvas:px-0"
    >
      {descriptions.map(({ href, type, title }) => (
        <link
          key={href}
          rel="describedby"
          type={type}
          href={href}
          title={title}
        />
      ))}
      <script
        type="application/ld+json"
        // JSON.stringify output is safe in a script once "<" is escaped.
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(
            person(socialLinks.map(({ url }) => url)),
          ).replace(/</g, "\\u003c"),
        }}
      />
      <div className="split:sticky split:top-0 split:row-span-2 split:flex split:h-svh split:flex-col split:overflow-y-auto split:pl-safe-l split:pr-6 canvas:min-h-0 canvas:overflow-y-auto canvas:px-8">
        <header className="flex h-20 shrink-0 items-center justify-between border-b md:h-24 split:h-[clamp(3rem,13svh,5rem)] canvas:h-20 watch:hidden">
          <a
            href="#top"
            className="flex items-center gap-2.5 text-xl font-bold tracking-tighter sm:text-2xl"
          >
            <Image
              src="/mark.svg"
              alt=""
              width={32}
              height={32}
              className="size-7 sm:size-8"
            />
            bent.build
          </a>
          <div className="hidden md:block split:hidden canvas:block">
            <LocalTime />
          </div>
          <nav className="flex items-center gap-2 text-sm font-medium min-[360px]:gap-4 sm:gap-8 sm:text-[.9375rem]">
            <a
              href="#apps"
              className="underline-offset-4 hover:underline max-[360px]:hidden split:hidden canvas:hidden"
            >
              Work
            </a>
            <a
              href="#about"
              className="hidden underline-offset-4 hover:underline sm:block canvas:hidden"
            >
              About
            </a>
            <a
              href="#contact"
              data-ph-capture-attribute-interaction="open_contact"
              className="flex items-center gap-1 underline-offset-4 hover:underline split:hidden canvas:hidden"
            >
              Contact <ArrowUpRight className="size-4" />
            </a>
            <span className="-mr-2 flex items-center border-l pl-2 sm:pl-5 canvas:border-0 canvas:pl-0">
              <ThemeSwitch />
            </span>
          </nav>
        </header>

        <section className="py-rhythm split:flex split:flex-1 split:flex-col split:pb-safe-b">
          <Nameplate />
          <div className="mt-rhythm flex flex-wrap items-center justify-between gap-6 split:flex-1 split:flex-col split:flex-nowrap split:items-start split:gap-3 low:gap-3 canvas:flex-col canvas:items-start watch:gap-3">
            <div>
              <p className="max-w-[23em] text-pretty text-xl leading-snug tracking-[-0.03em] sm:text-2xl lg:text-[1.7rem] split:text-[clamp(1.0625rem,4svh,1.5rem)] watch:text-base">
                I’m a design engineer in Brisbane. I design and build websites
                and apps.
              </p>
              <div className="mt-3 flex min-h-6 items-center split:mt-0 split:min-h-0 low:mt-0 low:min-h-0 watch:mt-0 watch:min-h-0">
                <WeeklyMerges />
              </div>
            </div>
            <ProfileActions />
          </div>
        </section>
      </div>

      <main className="split:pl-6 split:pr-safe-r canvas:contents">
        <AppIndex />

        <section
          id="about"
          className="mt-20 grid gap-7 border-t py-16 md:grid-cols-2 md:gap-12 split:mt-10 split:grid-cols-1 split:gap-5 split:py-10 canvas:col-start-1 canvas:row-start-2 canvas:mx-8 canvas:mt-0 canvas:grid-cols-1 canvas:gap-3 canvas:py-6 low:gap-2 low:py-3 watch:mt-6 watch:gap-3 watch:py-6"
        >
          <h2 className="text-4xl font-semibold tracking-tighter sm:text-5xl split:text-4xl canvas:text-2xl watch:text-2xl">
            About me<span className="text-tangerine">.</span>
          </h2>
          <div className="max-w-xl text-lg leading-relaxed tracking-tight canvas:text-base watch:text-base watch:leading-snug">
            <p>
              I’m Liam, a design engineer in Brisbane, Australia. I design and
              build software for Energy Queensland. Outside work, I make things
              for my own routines, like planning a run or turning a GPS track
              into a video.
            </p>
            <p className="mt-4 low:hidden">
              Have a project in mind? I’d love to hear about it.
            </p>
            <a
              href={`mailto:${email}`}
              data-ph-capture-attribute-interaction="email_liam"
              className="mt-5 inline-flex items-center gap-2 text-2xl canvas:mt-3 canvas:text-lg watch:text-base font-semibold tracking-tight underline decoration-tangerine underline-offset-8 hover:decoration-foreground"
            >
              {email} <ArrowUpRight />
            </a>
          </div>
        </section>
      </main>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t pb-safe-b pt-4 split:ml-6 split:mr-safe-r canvas:hidden">
        <Socials showHandles />
        <a href="#top" className="flex items-center gap-2 text-sm font-medium">
          Back to top <ArrowUp className="size-4" />
        </a>
      </footer>
      <PortfolioPane />
      <PortfolioDialog />
    </div>
  );
}
