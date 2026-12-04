# Sunbula

Sunbula is the live pledge tracker for the Muslim Center of San Francisco. Section leads record pledges on their phones, organizers manage the event, and a separate projector view shows progress toward the goal.

## Run an event

1. Create a practice or live session. Enter the starting amount, the overall goal, and the number of sections.
2. Give each section lead their own section link. They enter their name on first use, choose an amount and multiplier, and submit. A shared phone can switch leads.
3. Use **Open projector** to show the overall total, starting pledges, and pledges collected during the event. The horizontal thermometer moves from cool to warm colors. Organizer access is required to see the section breakdown and the names of leads.
4. Use the organizer view to correct entries and export the ledger. Undo reverses one complete batch. For example, undoing $500 × 3 removes $1,500.

A confirmed submission has reached the shared database. Pending batches stay on the sending device and retry with the same ID. Each session has distinct organizer, section, and projector links. Anyone who receives one of these links can use its role, so distribute each link to its intended recipient.

## Run locally

Use Node.js 22.13 or later and npm. Install the locked dependencies, generate a local organizer key, and start the app:

```sh
npm ci
node --input-type=module -e 'import {writeFileSync} from "node:fs"; import {randomBytes} from "node:crypto"; writeFileSync(".dev.vars", "ORGANIZER_KEY=" + randomBytes(32).toString("hex") + "\n", {flag:"wx",mode:0o600})'
npm run dev
```

Open Wrangler’s local URL. Enter the value of `ORGANIZER_KEY` from your own `.dev.vars` in the organizer form. This file is ignored by Git. Local development uses a local SQLite database maintained by Wrangler.

## Deploy your own copy

The app runs on one Cloudflare Worker with static assets and a D1 database. Its frontend uses React. The browser refreshes active views approximately once per second.

1. Sign in with `npx wrangler login`, then run `npx wrangler d1 create sunbula`.
2. Replace the placeholder `database_id` in `wrangler.jsonc` with the ID of your database.
3. Apply the schema with `npx wrangler d1 migrations apply DB --remote`.
4. Run `npx wrangler secret put ORGANIZER_KEY` and enter a long random key. Keep that key with the organizers. Section and projector links operate independently of the key.
5. Run `npm run deploy`. Share HTTPS role links from this deployment with volunteers.

Run `npm test` for the pledge ledger and role privacy tests, `npm run typecheck` for TypeScript, and `npm run build` to build the frontend assets.
