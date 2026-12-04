// An independent deployment has one organizer workspace. The server validates
// the server secret directly and never trusts user-supplied identity headers.
export function requestOwnerId(request: Request, secret?: string): string | null {
  const provided = request.headers.get("X-Organizer-Key");
  if (!secret || !provided || secret.length !== provided.length) return null;

  let difference = 0;
  for (let i = 0; i < secret.length; i++) {
    difference |= secret.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  // Preserve the workspace ID used by existing events.
  return difference === 0 ? "sunbula-organizer" : null;
}
