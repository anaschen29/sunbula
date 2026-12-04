import { env } from "node:process";
import { createClient } from "@libsql/client/web";
import { handleApi } from "../lib/tracker-api.js";
import type { TrackerDatabase } from "../lib/tracker-database.js";
import { createTrackerDatabase } from "../lib/turso-database.js";

let database: TrackerDatabase | undefined;

export default {
  fetch(request: Request) {
    const url = new URL(request.url);
    const route = url.searchParams.get("__trackerRoute");
    const pathname = (url.pathname === "/api/index" || url.pathname === "/api") && route
      ? "/api/" + route
      : url.pathname;

    if (!database && env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) {
      const client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });
      database = createTrackerDatabase(client);
    }
    return handleApi(request, { DB: database, ORGANIZER_KEY: env.ORGANIZER_KEY }, pathname);
  },
};
