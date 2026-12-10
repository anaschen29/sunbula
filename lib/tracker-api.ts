import type { TrackerEnvironment } from "./tracker-database.js";
import { requestOwnerId } from "./tracker-identity.js";
import {
  add,
  addAudiencePledge,
  audience,
  createEvent,
  csv,
  deleteEvent,
  endpoint,
  join,
  listEvents,
  projector,
  state,
  undo,
  update,
} from "./tracker-server.js";

function error(status: number, code: string, message: string) {
  return Response.json(
    { code, error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function events(request: Request, env: TrackerEnvironment) {
  if (!requestOwnerId(request, env.ORGANIZER_KEY)) {
    return error(401, "organizer_key_required", "Enter the organizer key.");
  }
  if (request.method === "GET") return listEvents(request, env);
  if (request.method === "POST") return createEvent(request, env);
  return error(405, "method_not_allowed", "This action is unavailable.");
}

export function handleApi(request: Request, env: TrackerEnvironment, pathname = new URL(request.url).pathname): Promise<Response> {
  return endpoint(async () => {
    const path = pathname.split("/").slice(1);
    const [api, resource, eventId, action, pledgeId, command] = path;
    if (api === "api" && resource === "events") {
      if (path.length === 2) return events(request, env);
      if (eventId && path.length === 3) {
        if (request.method === "PATCH") return update(request, env, eventId);
        if (request.method === "DELETE") return deleteEvent(request, env, eventId);
      }
      if (eventId && path.length === 4) {
        if (action === "audience" && request.method === "GET") return audience(env, eventId);
        if (action === "audience" && request.method === "POST") return addAudiencePledge(request, env, eventId);
        if (action === "projector" && request.method === "GET") return projector(env, eventId);
        if (action === "state" && request.method === "GET") return state(request, env, eventId);
        if (action === "export" && request.method === "GET") return csv(request, env, eventId);
        if (action === "join" && request.method === "POST") return join(request, env, eventId);
        if (action === "pledges" && request.method === "POST") return add(request, env, eventId);
      }
      if (
        path.length === 6 && eventId && action === "pledges" &&
        pledgeId && command === "void" && request.method === "POST"
      ) {
        return undo(request, env, eventId, pledgeId);
      }
    }
    return error(404, "not_found", "This page could not be found.");
  });
}
