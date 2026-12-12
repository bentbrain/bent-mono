import { profile } from "@/lib/profile";

export const dynamic = "force-static";

export function GET() {
  return Response.json({ name: profile.name, skills: profile.skills });
}
