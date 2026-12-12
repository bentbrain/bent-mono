import { profile } from "@/lib/profile";

export const dynamic = "force-static";

export function GET() {
  const { name, experience, projects } = profile;
  return Response.json({ name, experience, projects });
}
