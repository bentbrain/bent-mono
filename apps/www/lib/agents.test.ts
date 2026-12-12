import assert from "node:assert/strict";
import { test } from "node:test";
import { GET as markdown } from "@/app/AGENTS.md/route";
import { GET as plain } from "@/app/llms.txt/route";
import { GET as full } from "@/app/api/profile/route";
import { GET as skills } from "@/app/api/skills/route";
import { GET as experience } from "@/app/api/experience/route";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { NextRequest } from "next/server";
import config from "../next.config";
import { middleware } from "../middleware";
import { descriptions, endpoints, linkHeader } from "./agents";
import { person } from "./person";
import { profile } from "./profile";

test("the agent guides describe the same public GET endpoints", async () => {
  const guide = await markdown().text();
  assert.equal(guide, await plain().text());
  for (const { path } of endpoints) {
    assert.ok(guide.includes(new URL(path, profile.portfolio).href));
  }
  assert.match(markdown().headers.get("content-type") ?? "", /^text\/markdown/);
  assert.match(plain().headers.get("content-type") ?? "", /^text\/plain/);
});

test("guides and JSON request noindex while the portfolio stays indexable", async () => {
  const rules = await config.headers?.();
  const noindex = rules
    ?.filter((rule) =>
      rule.headers.some(
        (header) => header.key === "X-Robots-Tag" && header.value === "noindex",
      ),
    )
    .map((rule) => rule.source);
  assert.deepEqual(
    noindex?.sort(),
    [
      "/agents",
      "/AGENTS.md",
      "/llms.txt",
      ...endpoints.map((item) => item.path),
    ].sort(),
  );
});

test("the smaller JSON responses match the professional profile", async () => {
  const data = await full().json();
  assert.deepEqual(
    Object.keys(data).sort(),
    [
      "name",
      "headline",
      "location",
      "email",
      "portfolio",
      "github",
      "skills",
      "experience",
      "projects",
      "education",
    ].sort(),
  );
  assert.deepEqual(await skills().json(), {
    name: data.name,
    skills: data.skills,
  });
  assert.deepEqual(await experience().json(), {
    name: data.name,
    experience: data.experience,
    projects: data.projects,
  });
  for (const role of profile.experience) {
    assert.match(role.start, /^\d{4}-(0[1-9]|1[012])$/);
    if (role.end) assert.ok(role.end >= role.start);
    assert.ok(role.work.length);
  }
  for (const project of profile.projects) {
    assert.equal(new URL(project.source).protocol, "https:");
    assert.ok(project.skills.length);
  }
});

test("the homepage serves the agent guide to clients that ask for Markdown", () => {
  const visit = (accept: string) =>
    middleware(
      new NextRequest("https://www.bent.build/", { headers: { accept } }),
    );
  const agent = visit("text/markdown, text/html;q=0.9");
  assert.equal(
    agent.headers.get("x-middleware-rewrite"),
    "https://www.bent.build/AGENTS.md",
  );
  assert.equal(agent.headers.get("vary"), "Accept");
  const browser = visit("text/html,application/xhtml+xml,*/*;q=0.8");
  assert.equal(browser.headers.get("x-middleware-rewrite"), null);
  assert.equal(browser.headers.get("vary"), "Accept");
});

test("the homepage links to the agent guide and profile", async () => {
  const rules = await config.headers?.();
  const home = rules?.find((rule) => rule.source === "/");
  assert.deepEqual(home?.headers, [
    { key: "Link", value: linkHeader },
    { key: "Vary", value: "Accept" },
  ]);
  for (const { href, type } of descriptions) {
    assert.ok(
      linkHeader.includes(`<${href}>; rel="describedby"; type="${type}"`),
    );
  }
});

test("crawlers find the sitemap, which lists only the portfolio", () => {
  assert.deepEqual(sitemap(), [{ url: profile.portfolio }]);
  assert.equal(robots().sitemap, "https://www.bent.build/sitemap.xml");
});

test("the Person data matches the professional profile", () => {
  const sameAs = ["https://github.com/bentbrain"];
  const data = person(sameAs);
  assert.equal(data.name, profile.name);
  assert.equal(data.email, `mailto:${profile.email}`);
  assert.equal(data.url, profile.portfolio);
  assert.deepEqual(data.sameAs, sameAs);
  assert.deepEqual(data.worksFor, [
    { "@type": "Organization", name: "Energy Queensland" },
  ]);
  assert.deepEqual(data.knowsAbout, Object.values(profile.skills).flat());
});
