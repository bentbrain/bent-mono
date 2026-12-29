"use client";

import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useRef, useState, type ElementType } from "react";
import { Button as IconButton } from "@bent/ui/sdk/button";
import { Button } from "@/components/ui/button";
import { email } from "@/lib/contact";

export function Contact({ Title }: { Title: ElementType }) {
  const address = useRef<HTMLAnchorElement>(null);
  const [status, setStatus] = useState("");

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(email);
      setStatus("Email copied");
    } catch {
      if (address.current)
        window.getSelection()?.selectAllChildren(address.current);
      setStatus("Select and copy the address above");
    }
  }

  return (
    <div className="p-5 min-[360px]:p-7 sm:p-10 watch:p-3">
      <Title className="text-4xl font-semibold tracking-tighter watch:pr-12 watch:text-2xl">
        Let’s talk<span className="text-tangerine">.</span>
      </Title>
      <p className="mt-4 max-w-prose text-muted-foreground">
        Tell me a bit about your project, what you need help with and when you’d
        like to start.
      </p>
      <div className="mt-7 flex max-w-md items-center gap-2 watch:mt-4">
        <Button
          className="h-12 min-w-0 flex-1 px-4 text-base watch:h-11 watch:px-2 watch:text-sm"
          render={
            <a
              ref={address}
              href={`mailto:${email}?subject=Project%20enquiry`}
              data-ph-capture-attribute-interaction="email_liam"
            />
          }
        >
          {email} <ArrowUpRight />
        </Button>
        <IconButton
          type="button"
          aria-label="Copy email address"
          title="Copy email address"
          onClick={copyEmail}
          data-ph-capture-attribute-interaction="copy_email"
          className="grid size-12 watch:hidden place-items-center rounded-full border hover:bg-foreground/5"
        >
          {status === "Email copied" ? (
            <Check className="size-5" />
          ) : (
            <Copy className="size-5" />
          )}
        </IconButton>
      </div>
      <p role="status" className="mt-3 text-sm text-muted-foreground">
        {status}
      </p>
    </div>
  );
}
