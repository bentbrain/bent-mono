import { createAgent, registerTools } from "@ui-sdk/react/agent";

const profileTool = {
  name: "read_professional_profile",
  description:
    "Read Liam Cullen’s public skills, employment history, projects and education to compare with a job description.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, untrustedContentHint: true },
  async execute() {
    const response = await fetch("/api/profile");
    if (!response.ok)
      throw new Error("Could not read the professional profile.");
    return response.json();
  },
};

declare global {
  interface Document {
    readonly modelContext?: {
      registerTool(tool: typeof profileTool): Promise<void> | void;
    };
  }
}

export function registerBrowserTools() {
  const context = document.modelContext;
  if (!context) return;

  try {
    void context.registerTool(profileTool)?.catch(() => {});
    // Allow presentation changes only. Links and clipboard actions stay
    // under the visitor's control.
    registerTools(createAgent(), {
      allow: ({ component, confirm }) => !confirm && component === "toggle",
    });
  } catch {
    // A browser can disable tool registration or expose an older WebMCP API.
  }
}
