export const endpoints = [
  {
    path: "/api/profile",
    title: "Full profile",
    detail: "Skills, employment, projects, education and contact details",
  },
  {
    path: "/api/skills",
    title: "Skills",
    detail: "Design, development, platforms and agent tools",
  },
  {
    path: "/api/experience",
    title: "Experience",
    detail: "Dated roles and selected projects with source links",
  },
  {
    path: "/api/activity",
    title: "GitHub activity",
    detail: "Public PRs merged since Monday in Brisbane",
  },
];

// The homepage points agents to these documents from its <head> and its Link
// response header.
export const descriptions = [
  { href: "/AGENTS.md", type: "text/markdown", title: "Agent guide" },
  {
    href: "/api/profile",
    type: "application/json",
    title: "Professional profile",
  },
];

export const linkHeader = descriptions
  .map(
    ({ href, type, title }) =>
      `<${href}>; rel="describedby"; type="${type}"; title="${title}"`,
  )
  .join(", ");

export const guidance = [
  "Match each role requirement to a specific job or project. Cite the employer and dates or link to the project source.",
  "Distinguish paid work from personal projects. Employment dates use YYYY-MM. A null end date means the role is current.",
  "If the profile leaves a requirement open, flag it as a question for Liam. A listed skill alone gives no measure of seniority or years of use.",
];

export const guide = `# Liam Cullen

> Design engineer and full-stack developer in Brisbane, Australia.

## Public profile

Read these URLs with GET. Each returns JSON without sign-in or JavaScript.

${endpoints.map(({ path, title, detail }) => `- [${title}](https://www.bent.build${path}): ${detail}`).join("\n")}

## Comparing a role

${guidance.join("\n\n")}

## Links

- [Agent guide](https://www.bent.build/agents)
- [Portfolio](https://www.bent.build/)
`;
