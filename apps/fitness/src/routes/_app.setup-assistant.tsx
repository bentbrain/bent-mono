import { createFileRoute, Link, useLoaderData } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import { setupCopy } from "@bent/fitness-contracts/onboarding";
import { useState } from "react";
import { chatGptSetup, claudeSetup } from "../assistant-clients";
import { useAccount } from "../components/account-context";
import { ChoiceField } from "../components/fields";

export const Route = createFileRoute("/_app/setup-assistant")({
  head: () => ({
    meta: [{ title: "Set up with an assistant · bent Fitness" }],
  }),
  component: AssistantSetup,
});

const clients = [
  { value: "claude", label: "Claude", instructions: claudeSetup },
  { value: "chatgpt", label: "ChatGPT", instructions: chatGptSetup },
  { value: "other", label: "Other MCP client", instructions: null },
];

function AssistantSetup() {
  const { assistantEndpoint } = useLoaderData({ from: "__root__" });
  const { sync } = useAccount();
  const [client, setClient] = useState("claude");
  const [status, setStatus] = useState("");
  const selected = clients.find((item) => item.value === client);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied.");
    } catch {
      setStatus("Select the text and copy it.");
    }
  }

  const prompt =
    "Help me set up my training in Fitness. Read my profile first. Ask me about my goal, experience, available days, session length, equipment and any movements I choose to avoid. Propose a repeating week and routines, and give me the link to review the plan in Fitness.";

  return (
    <section className="welcome card">
      <h1>{setupCopy.assistant}</h1>
      {assistantEndpoint ? (
        <>
          <p>{setupCopy.assistantDescription}</p>

          <ChoiceField
            label="AI assistant"
            value={client}
            items={clients}
            onValueChange={(value) => {
              if (value) setClient(value);
            }}
          />
          <ol className="setup-steps">
            <li>
              <h2>Connect Fitness</h2>
              <p>
                Add the Fitness URL as a remote MCP connector. Sign in with your
                Fitness account and review the access requested before you
                approve it.
              </p>
              {selected?.instructions && (
                <p>
                  <a href={selected.instructions}>
                    Connector instructions for {selected.label}
                  </a>
                </p>
              )}
              <p className="setup-address">
                <code>{assistantEndpoint}</code>
              </p>
              <Button
                appearance="outline"
                onClick={() => void copy(assistantEndpoint)}
              >
                Copy connector URL
              </Button>
              <p className="muted">
                Plan access lets the assistant read your planning profile,
                including any limitation notes you have shared with Fitness, and
                propose a plan.
              </p>
            </li>
            <li>
              <h2>Start the conversation</h2>
              {sync.profilePending ? (
                <p role="status">{setupCopy.sync}</p>
              ) : (
                <>
                  <p>
                    Paste this prompt in your assistant after connecting. Share
                    only the details you want your assistant to use.
                  </p>
                  <blockquote>{prompt}</blockquote>
                  <Button
                    appearance="outline"
                    onClick={() => void copy(prompt)}
                  >
                    Copy setup prompt
                  </Button>
                </>
              )}
            </li>
            <li>
              <h2>Review your plan</h2>
              <p>
                Open the proposal after your assistant sends it. Your current
                plan stays in place until you accept a proposal.
              </p>
              <Button
                appearance="primary"
                render={<Link to="/proposal" search={{}} />}
              >
                Review plan proposal
              </Button>
            </li>
          </ol>
          <p role="status">{status}</p>
        </>
      ) : (
        <p>
          Assistant setup is currently unavailable. You can edit your profile
          and training week in Settings.
        </p>
      )}
      <Button className="text-link" render={<Link to="/" search={{}} />}>
        Back to week
      </Button>
    </section>
  );
}
