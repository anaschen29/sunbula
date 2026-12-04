import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { startVercelTracker } from './vercel-fixture.mjs';

const root = new URL('../', import.meta.url);

async function startTracker() {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('src/worker.ts', root))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['cloudflare:workers'],
  });
  const organizerKey = randomUUID();
  const runtime = new Miniflare({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-05-15',
    cf: false,
    d1Databases: ['DB'],
    bindings: { ORGANIZER_KEY: organizerKey },
  });
  return { runtime, organizerKey };
}

async function migrate(runtime) {
  const db = await runtime.getD1Database('DB');
  const directory = new URL('migrations/', root);
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
  for (const name of files) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    const statements = sql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean);
    await db.batch(statements.map(statement => db.prepare(statement)));
  }
}

async function checkSharedLedger(dispatchFetch, organizerKey) {
  function request(path, { method = 'GET', token, organizer = false, body } = {}) {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (organizer) headers.set('X-Organizer-Key', organizerKey);
    if (body) headers.set('Content-Type', 'application/json');
    return dispatchFetch('http://tracker.test' + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async function json(response) {
    const result = await response;
    const payload = await result.json();
    assert.ok(result.ok, `HTTP ${result.status}: ${payload.error || 'Unexpected response'}`);
    return payload;
  }

  assert.equal((await request('/api/events')).status, 401);
  assert.equal((await request('/api/events', { method: 'POST', body: {} })).status, 401);
  const room = await json(request('/api/events', {
    method: 'POST',
    organizer: true,
    body: { title: 'Rehearsal', startingCents: 250_000, goalCents: 1_000_000, sectionCount: 2, mode: 'practice' },
  }));
  const base = '/api/events/' + room.eventId;
  const [firstSection, secondSection] = room.sections;
  const lead = { leaderId: randomUUID(), name: 'Rehearsal Lead A' };
  const relief = { leaderId: randomUUID(), name: 'Rehearsal Lead B' };
  const submit = (token, body) => request(base + '/pledges', { method: 'POST', token, body });
  const state = token => json(request(base + '/state', { token }));
  const projector = options => json(request(base + '/projector', options));
  const join = body => json(request(base + '/join', { method: 'POST', token: firstSection.token, body }));
  const undo = id => json(request(`${base}/pledges/${id}/void`, { method: 'POST', token: firstSection.token }));

  await join(lead);
  await join(lead);
  await join(relief);
  assert.equal((await request(base + '/state')).status, 403);
  assert.deepEqual((await projector()).totals, { newCents: 0, pledgeCount: 0, totalCents: 250_000 });
  const batch = { id: randomUUID(), unitAmountCents: 50_000, quantity: 3, leaderId: lead.leaderId };
  assert.equal((await submit(undefined, batch)).status, 403);
  assert.equal((await request(base + '/export')).status, 403);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.ok([404, 405].includes((await request(base + '/projector', { method })).status));
  }
  // An older phone in the second section can submit while the first retries.
  const legacy = { id: randomUUID(), unitAmountCents: 5_000, quantity: 2 };
  const [original, retry] = await Promise.all([
    json(submit(firstSection.token, batch)),
    json(submit(firstSection.token, batch)),
    json(submit(secondSection.token, legacy)),
  ]);
  assert.equal(original.entry.id, retry.entry.id);
  assert.deepEqual([original.duplicate, retry.duplicate].sort(), [false, true]);
  assert.equal((await submit(secondSection.token, { ...batch, id: randomUUID() })).status, 403);

  assert.equal((await json(submit(secondSection.token, legacy))).duplicate, true);

  const [admin, section, display] = await Promise.all([
    state(room.adminToken), state(firstSection.token), state(room.displayToken),
  ]);
  assert.equal(admin.totals.totalCents, 410_000);
  assert.deepEqual(admin.sections.map(section => section.totalCents), [150_000, 10_000]);
  assert.equal(display.totals.pledgeCount, 5);
  assert.equal(display.totals.newCents, 160_000);
  // The same shareable screen must stay read-only even in an organizer's browser.
  for (const credentials of [undefined, { organizer: true }, { token: room.adminToken }, { token: firstSection.token }]) {
    const { event, serverTime, ...screen } = await projector(credentials);
    const { createdAt, updatedAt, ...shownEvent } = event;
    assert.ok(Number.isFinite(Date.parse(serverTime)));
    assert.equal(createdAt, display.event.createdAt);
    assert.equal(updatedAt, display.event.updatedAt);
    assert.deepEqual(shownEvent, {
      id: room.eventId, title: 'Rehearsal', mode: 'practice', status: 'live',
      startingCents: 250_000, goalCents: 1_000_000,
    });
    assert.deepEqual(screen, {
      role: 'display', entries: [], totals: { newCents: 160_000, pledgeCount: 5, totalCents: 410_000 },
    });
  }
  assert.deepEqual(admin.sections[0].leaders.map(person => person.name).sort(), [lead.name, relief.name]);
  assert.equal(admin.entries.find(row => row.id === batch.id).leaderName, lead.name);
  assert.equal(admin.entries.find(row => row.id === legacy.id).leaderName, null);
  for (const restricted of [section, display]) {
    assert.equal(restricted.sections, undefined);
    assert.equal(restricted.adminToken, undefined);
    assert.ok(!JSON.stringify(restricted).includes(lead.name));
    assert.ok(!JSON.stringify(restricted).includes(relief.name));
  }
  assert.deepEqual(display.entries, []);
  assert.equal((await submit(room.displayToken, batch)).status, 403);
  assert.equal((await request(base + '/export', { token: firstSection.token })).status, 403);
  const csv = await request(base + '/export', { token: room.adminToken });
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).includes(lead.name));

  await undo(batch.id);
  await undo(batch.id);
  const final = await state(room.displayToken);
  assert.equal(final.totals.newCents, 10_000);
  assert.equal(final.totals.totalCents, 260_000);
  assert.equal(final.totals.pledgeCount, 2);
  assert.deepEqual((await projector()).totals, final.totals);
  return { room, request, json, totals: final.totals };
}

// Inspect storage directly to include voided pledges and private check-ins.
const sessionRowsSql = `SELECT
  (SELECT COUNT(*) FROM fundraiser_events WHERE id = ?1) +
  (SELECT COUNT(*) FROM fundraiser_sections WHERE event_id = ?1) +
  (SELECT COUNT(*) FROM fundraiser_section_leaders WHERE event_id = ?1) +
  (SELECT COUNT(*) FROM fundraiser_pledges WHERE event_id = ?1) AS records`;

async function checkSessionDeletion({ room, request, json, totals }, countRows) {
  const base = '/api/events/' + room.eventId;
  const other = await json(request('/api/events', {
    method: 'POST', organizer: true,
    body: { title: 'Live session', startingCents: 0, goalCents: 100_000, sectionCount: 1, mode: 'live' },
  }));
  const otherBase = '/api/events/' + other.eventId;
  const otherLead = { leaderId: randomUUID(), name: 'Live lead' };
  const otherSection = other.sections[0].token;
  await json(request(otherBase + '/join', { method: 'POST', token: otherSection, body: otherLead }));
  await json(request(otherBase + '/pledges', {
    method: 'POST', token: otherSection,
    body: { id: randomUUID(), leaderId: otherLead.leaderId, unitAmountCents: 500, quantity: 1 },
  }));
  for (const token of [undefined, room.displayToken, room.sections[0].token, other.adminToken]) {
    assert.equal((await request(base, { method: 'DELETE', token })).status, 403);
  }
  assert.deepEqual((await json(request(base + '/state', { token: room.displayToken }))).totals, totals);

  // Closing retains the ledger; deleting removes the event and its dependent rows together.
  await json(request(base, { method: 'PATCH', token: room.adminToken, body: { status: 'closed' } }));
  const closedScreen = await json(request(base + '/projector'));
  assert.equal(closedScreen.event.status, 'closed');
  assert.deepEqual(closedScreen.totals, totals);
  assert.equal(await countRows(room.eventId), 7);
  assert.deepEqual(await json(request(base, { method: 'DELETE', token: room.adminToken })), { deleted: true });
  assert.equal(await countRows(room.eventId), 0);
  const deletedScreen = await request(base + '/projector');
  assert.equal(deletedScreen.status, 404);
  assert.equal((await deletedScreen.json()).code, 'event_not_found');
  for (const token of [room.adminToken, room.displayToken, ...room.sections.map(section => section.token)]) {
    assert.equal((await request(base + '/state', { token })).status, 404);
  }
  assert.equal((await request(base, { method: 'DELETE', organizer: true })).status, 404);
  assert.equal((await request(base + '/pledges', {
    method: 'POST', token: room.sections[0].token, body: { id: randomUUID(), unitAmountCents: 500, quantity: 1 },
  })).status, 404);
  const listed = await json(request('/api/events', { organizer: true }));
  assert.deepEqual(listed.events.map(event => event.id), [other.eventId]);
  const stillOpen = await json(request(otherBase + '/state', { token: other.adminToken }));
  assert.equal(stillOpen.event.status, 'live');
  assert.equal(stillOpen.totals.totalCents, 500);
  assert.equal(stillOpen.entries[0].leaderName, otherLead.name);
  assert.equal(await countRows(other.eventId), 4);

  assert.deepEqual(await json(request(otherBase, { method: 'DELETE', organizer: true })), { deleted: true });
  assert.equal(await countRows(other.eventId), 0);
}

test('Cloudflare D1 shares pledges and restricts section details', async t => {
  const { runtime, organizerKey } = await startTracker();
  t.after(() => runtime.dispose());
  await migrate(runtime);
  const ledger = await checkSharedLedger(runtime.dispatchFetch.bind(runtime), organizerKey);
  const db = await runtime.getD1Database('DB');
  await checkSessionDeletion(ledger, id => db.prepare(sessionRowsSql).bind(id).first('records'));
});

test('Vercel routes share the migrated libSQL ledger across phones and the projector', async t => {
  const { dispatchFetch, organizerKey, migrate, firstValue } = await startVercelTracker(t);
  const ledger = await checkSharedLedger(dispatchFetch, organizerKey);
  await migrate();
  const state = await dispatchFetch('http://tracker.test/api/events/' + ledger.room.eventId + '/state?refresh=1', {
    headers: { Authorization: 'Bearer ' + ledger.room.displayToken },
  });
  assert.equal(state.status, 200);
  assert.deepEqual((await state.json()).totals, ledger.totals, 'Redeploying preserves the ledger');
  await checkSessionDeletion(ledger, id => firstValue(sessionRowsSql, id));
});
