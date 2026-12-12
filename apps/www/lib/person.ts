import { profile } from "./profile";

// schema.org Person data for the homepage, built from the same profile as
// /api/profile. `sameAs` takes the social profile URLs the page links to.
export function person(sameAs: string[]) {
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    name: profile.name,
    jobTitle: profile.headline,
    url: profile.portfolio,
    email: `mailto:${profile.email}`,
    homeLocation: { "@type": "Place", name: profile.location },
    sameAs,
    worksFor: profile.experience
      .filter((role) => role.end === null && role.employer !== "Self-employed")
      .map((role) => ({ "@type": "Organization", name: role.employer })),
    alumniOf: {
      "@type": "CollegeOrUniversity",
      name: profile.education.institution,
    },
    knowsAbout: Object.values(profile.skills).flat(),
  };
}
