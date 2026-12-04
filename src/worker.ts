import { handleApi } from "../lib/tracker-api.js";

export default {
  fetch(request: Request, env: Cloudflare.Env) {
    if (new URL(request.url).pathname.startsWith("/api/")) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
