import { env } from "cloudflare:workers";

// An independent deployment has one organizer workspace. The worker validates
// the server secret directly and never trusts user-supplied identity headers.
export function requestOwnerId(request: Request): string | null {
  const secret = env.ORGANIZER_KEY;
  const provided = request.headers.get("X-Organizer-Key");
  if (!secret || !provided || secret.length !== provided.length) return null;

  let difference = 0;
  for (let i = 0; i < secret.length; i++) {
    difference |= secret.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return difference === 0 ? "sunbula-organizer" : null;
}
