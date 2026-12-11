# Muslim Center of San Francisco

A live pledge tracker for the Muslim Center of San Francisco. Section leads enter pledges on their phones. The projector shows the room’s progress on a horizontal thermometer against the Golden Gate Bridge. One shared database keeps the totals in sync.

## Host on Vercel

1. Import [this GitHub repository](https://github.com/anaschen29/sunbula) into [a new Vercel project](https://vercel.com/new) and select `main`. Choose a project name such as `mcsf-pledge-room` if available. The repository supplies the build command, output folder, and API routes.
2. Add [Turso from the Vercel Marketplace](https://vercel.com/marketplace/tursocloud/database). Create a database and connect it to the project’s **Production** environment. Leave **Create database branch for deployment** off for Production so every production deployment uses the same ledger. The integration supplies `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. An existing database can also be connected with these two variables set manually; keep that production connection fixed across deployments.
3. In **Settings → Environment Variables**, add a private `ORGANIZER_KEY` for **Production**. Generate one locally with `openssl rand -hex 32` and save it for the organizers.
4. Deploy or redeploy `main` with those three variables in place. The production build creates the database tables and applies future migrations. Open the project’s production URL, enter the organizer key, and create a practice session. Use this same production URL to create the live session and share its links.

If the first import starts a build before the database is connected, complete steps 2 and 3 and redeploy. A fresh database starts with an empty session list. A preview that needs a working backend should use a separate database and organizer key. Run `npm run db:migrate` against that database once before using the preview.

## Run an event

1. Set the session’s starting amount, goal, and number of sections.
2. Send each lead their section link. They enter their name once on that phone, tap a preset or enter a custom amount, choose the multiplier, and submit. The link assigns the section automatically. A shared phone can switch leads.
3. Choose **Copy projector link** and send it to the person running the slides. Anyone with that session link can open or bookmark the read-only thermometer without signing in. Choose **Open projector** to show it on the same computer. It shows the starting amount, pledges added tonight, total raised, and goal. Active screens refresh about once a second. Only the organizer view shows the section breakdown and lead names.
4. Use the organizer view to correct entries or export the ledger. Undo reverses one complete submission. Undoing $500 × 3 removes $1,500.
5. To permanently remove a session, open **Session settings → Delete session** and confirm. This removes its pledges, sections, and lead check-ins from the tracker and disables its shared links. Use **Close session** to stop entries and keep the ledger.

A confirmed submission has reached the database. Pending submissions stay on the sending phone and retry using their original IDs. Share each organizer, section, or projector link with its intended recipient.

## Online pledges

Online pledges start turned off for each session. In the organizer view, open **Session settings → Allow online pledges** to enable them. The projector displays a **Scan to pledge** QR code, and **Copy pledge link** lets you share the same form with people watching remotely. Guests do not need the organizer key.

The mobile form requires a full name, email address, phone number, and positive pledge amount. Phone numbers accept international formats. Each confirmed pledge immediately joins the session’s shared ledger under **Audience** and appears in the total on the next screen refresh. Contact details are visible only in the organizer view and its CSV export. The form reminds online pledgers not to raise their hand or submit a written pledge for the same donation, so it is counted once. The form records a pledge; it does not collect payment.

Turn **Allow online pledges** off to stop new submissions and hide the QR code. Previously recorded pledges stay in the total. Closing the session also stops online pledges. In **Recent entries**, choose **Remove pledge** and confirm to subtract an audience pledge from the total. The private ledger retains it as **Removed**; deleting the entire session permanently removes its audience data too.

The form saves the current submission on that browser tab. If the connection fails after submitting, **Retry pledge** checks the same submission without counting it twice. After confirmation, **Make another pledge** starts a separate pledge.

## Local development

Use Node.js 24 and npm. The local server uses Wrangler and SQLite and can run without hosted accounts.

```sh
npm ci
node --input-type=module -e 'import {writeFileSync} from "node:fs"; import {randomBytes} from "node:crypto"; writeFileSync(".dev.vars", "ORGANIZER_KEY=" + randomBytes(32).toString("hex") + "\n", {flag:"wx",mode:0o600})'
npm run dev
```

Open the local URL printed by Wrangler. Use the organizer key saved in your private `.dev.vars` file. Run `npm test` to exercise the ledger and access controls, `npm run typecheck` to check TypeScript, and `npm run build` to compile the frontend.

### Existing Cloudflare deployments

The Worker and D1 database remain supported. Set your D1 identifier in `wrangler.jsonc`, apply the schema with `npx wrangler d1 migrations apply DB --remote`, set the organizer secret with `npx wrangler secret put ORGANIZER_KEY`, then run `npm run deploy`.
