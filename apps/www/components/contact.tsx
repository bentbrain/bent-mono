"use client";

import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { email } from "@/lib/contact";

export function Contact() {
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
    <div className="p-5 min-[360px]:p-7 sm:p-10">
      <h2
        id="contact-title"
        className="text-4xl font-semibold tracking-tighter"
      >
        Let’s talk<span className="text-tangerine">.</span>
      </h2>
      <p className="mt-4 text-muted-foreground">
        Tell me a bit about your project, what you need help with and when you’d
        like to start.
      </p>
      <div className="mt-7 flex items-center gap-2">
        <Button
          asChild
          className="h-12 flex-1 rounded-full bg-foreground px-4 text-base text-background hover:bg-foreground/85"
        >
          <a
            ref={address}
            href={`mailto:${email}?subject=Project%20enquiry`}
            data-ph-capture-attribute-interaction="email_liam"
          >
            {email} <ArrowUpRight />
          </a>
        </Button>
        <button
          type="button"
          aria-label="Copy email address"
          title="Copy email address"
          onClick={copyEmail}
          data-ph-capture-attribute-interaction="copy_email"
          className="grid size-12 place-items-center rounded-full border hover:bg-foreground/5"
        >
          {status === "Email copied" ? <Check size={19} /> : <Copy size={19} />}
        </button>
      </div>
      <p role="status" className="mt-3 text-sm text-muted-foreground">
        {status}
      </p>
    </div>
  );
}
