import { requestOwnerId } from "../lib/tracker-identity";
import {
  add,
  createEvent,
  csv,
  endpoint,
  join,
  listEvents,
  state,
  undo,
  update,
} from "../lib/tracker-server";

function error(status: number, code: string, message: string) {
  return Response.json(
    { code, error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function events(request: Request) {
  if (!requestOwnerId(request)) {
    return error(401, "organizer_key_required", "Enter the organizer key.");
  }
  if (request.method === "GET") return listEvents(request);
  if (request.method === "POST") return createEvent(request);
  return error(405, "method_not_allowed", "This action is unavailable.");
}

export function handleApi(request: Request): Promise<Response> {
  return endpoint(async () => {
    const path = new URL(request.url).pathname.split("/").slice(1);
    const [api, resource, eventId, action, pledgeId, command] = path;
    if (api === "api" && resource === "events") {
      if (path.length === 2) return events(request);
      if (eventId && path.length === 3 && request.method === "PATCH") {
        return update(request, eventId);
      }
      if (eventId && path.length === 4) {
        if (action === "state" && request.method === "GET") return state(request, eventId);
        if (action === "export" && request.method === "GET") return csv(request, eventId);
        if (action === "join" && request.method === "POST") return join(request, eventId);
        if (action === "pledges" && request.method === "POST") return add(request, eventId);
      }
      if (
        path.length === 6 && eventId && action === "pledges" &&
        pledgeId && command === "void" && request.method === "POST"
      ) {
        return undo(request, eventId, pledgeId);
      }
    }
    return error(404, "not_found", "This page could not be found.");
  });
}

export default {
  fetch(request: Request, env: Cloudflare.Env) {
    if (new URL(request.url).pathname.startsWith("/api/")) return handleApi(request);
    return env.ASSETS.fetch(request);
  },
};
