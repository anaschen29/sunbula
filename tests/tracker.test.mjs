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
      startingCents: 250_000, goalCents: 1_000_000, onlinePledgesEnabled: false,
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

async function checkAudienceLedger({ request, json }, firstValue) {
  const room = await json(request('/api/events', {
    method: 'POST', organizer: true,
    body: { title: 'Remote rehearsal', startingCents: 1_000, goalCents: 1_000_000, sectionCount: 2, mode: 'practice' },
  }));
  const base = '/api/events/' + room.eventId;
  const publicForm = base + '/audience';
  const submit = body => request(publicForm, { method: 'POST', body });
  const settings = body => json(request(base, { method: 'PATCH', token: room.adminToken, body }));
  const adminState = () => json(request(base + '/state', { token: room.adminToken }));
  const screen = () => json(request(base + '/projector'));
  const guest = {
    id: randomUUID(), name: '=Remote Guest', amountCents: 50_000,
    email: '+guest@example.org', phone: '+1 (415) 555-0123',
  };
  const secondGuest = {
    id: randomUUID(), name: 'Second Guest', amountCents: 25_100,
    email: 'second@example.org', phone: '+213 555 123 456',
  };

  async function expectError(response, status, code) {
    const result = await response;
    assert.equal(result.status, status);
    assert.equal((await result.json()).code, code);
  }

  assert.deepEqual(await json(request(publicForm)), {
    event: { id: room.eventId, title: 'Remote rehearsal', mode: 'practice', status: 'live', onlinePledgesEnabled: false },
    accepting: false,
  });
  await expectError(submit(guest), 409, 'online_pledges_disabled');
  for (const token of [undefined, room.displayToken, room.sections[0].token]) {
    assert.equal((await request(base, { method: 'PATCH', token, body: { onlinePledgesEnabled: true } })).status, 403);
  }
  await expectError(request(base, {
    method: 'PATCH', token: room.adminToken, body: { onlinePledgesEnabled: 'true' },
  }), 400, 'invalid_value');
  await Promise.all([
    settings({ onlinePledgesEnabled: true }),
    json(request(base, { method: 'PATCH', organizer: true, body: { onlinePledgesEnabled: true } })),
  ]);
  const enabled = await adminState();
  const audienceSections = enabled.sections.filter(section => section.kind === 'audience');
  assert.equal(audienceSections.length, 1, 'Concurrent enable requests create one audience section');
  const audienceSection = audienceSections[0];
  assert.equal(audienceSection.label, 'Audience');
  assert.equal(audienceSection.token, null);
  assert.equal((await json(request(publicForm))).accepting, true);
  assert.equal((await screen()).event.onlinePledgesEnabled, true);

  for (const invalid of [
    ...['name', 'email', 'phone'].flatMap(field =>
      [undefined, null, '', '   '].map(value => ({ [field]: value }))),
    { name: 'Line\nBreak' }, { name: 'a'.repeat(101) },
    { amountCents: undefined }, { amountCents: null }, { amountCents: 0 },
    { amountCents: -1 }, { amountCents: 1.5 }, { amountCents: '500' },
    { email: 'invalid-email' }, { email: 'guest\n@example.org' },
    { phone: '123456' }, { phone: '+1234567890123456' },
    { phone: '415-CALL-NOW' }, { phone: '415\n5550123' },
    { phone: '--- (...)' }, { phone: '+1 '.repeat(20) }, { id: 'short' },
  ]) {
    await expectError(submit({ ...guest, ...invalid }), 400, 'invalid_value');
  }
  assert.deepEqual((await screen()).totals, { newCents: 0, totalCents: 1_000, pledgeCount: 0 },
    'Incomplete or invalid contact details never affect the tally');

  const [original, retried, international] = await Promise.all([
    json(submit(guest)), json(submit(guest)), json(submit({
      ...secondGuest, name: '  ' + secondGuest.name + '  ',
      email: '  ' + secondGuest.email + '  ', phone: '  ' + secondGuest.phone + '  ',
    })),
    json(request(base + '/pledges', {
      method: 'POST', token: room.sections[0].token,
      body: { id: randomUUID(), unitAmountCents: 5_000, quantity: 2 },
    })),
  ]);
  assert.deepEqual([original.duplicate, retried.duplicate].sort(), [false, true]);
  assert.deepEqual(Object.keys(original).sort(), ['amountCents', 'duplicate', 'id']);
  assert.equal(original.id, guest.id);
  assert.equal(international.amountCents, 25_100);
  assert.equal((await json(submit(secondGuest))).duplicate, true, 'Trimmed contact details retry as the same pledge');
  for (const altered of [
    { amountCents: 51_000 }, { name: 'Different Guest' },
    { email: 'other@example.org' }, { phone: '+1 (415) 555-0199' },
  ]) {
    await expectError(submit({ ...guest, ...altered }), 409, 'submission_conflict');
  }
  const totals = { newCents: 85_100, totalCents: 86_100, pledgeCount: 4 };
  const state = await adminState();
  assert.deepEqual(state.totals, totals);
  assert.equal(state.sections.find(section => section.kind === 'audience').totalCents, 75_100);
  const saved = state.entries.find(entry => entry.id === guest.id);
  assert.equal(saved.donorName, guest.name);
  assert.equal(saved.donorEmail, guest.email);
  assert.equal(saved.donorPhone, guest.phone);
  assert.equal(saved.sectionKind, 'audience');
  const secondSaved = state.entries.find(entry => entry.id === secondGuest.id);
  assert.equal(secondSaved.donorName, secondGuest.name);
  assert.equal(secondSaved.donorEmail, secondGuest.email);
  assert.equal(secondSaved.donorPhone, secondGuest.phone);
  assert.equal(state.entries.find(entry => entry.sectionKind === 'room').donorPhone, null);
  assert.deepEqual((await screen()).totals, totals);

  for (const credentials of [{}, { organizer: true }, { token: room.adminToken }, { token: room.sections[0].token }]) {
    const info = await json(request(publicForm, credentials));
    assert.deepEqual(Object.keys(info).sort(), ['accepting', 'event']);
    assert.deepEqual(Object.keys(info.event).sort(), ['id', 'mode', 'onlinePledgesEnabled', 'status', 'title']);
  }
  for (const payload of [
    await screen(), await json(request(base + '/projector', { token: room.adminToken })),
    await json(request(base + '/state', { token: room.displayToken })),
    await json(request(base + '/state', { token: room.sections[0].token })),
  ]) {
    const serialized = JSON.stringify(payload);
    for (const privateValue of [
      guest.name, guest.email, guest.phone, secondGuest.name, secondGuest.email, secondGuest.phone, room.adminToken,
    ]) {
      assert.ok(!serialized.includes(privateValue), 'Public and room views keep donor details private');
    }
    assert.equal(payload.sections, undefined);
    assert.equal(payload.entries.some(entry => entry.id === guest.id), false);
  }
  const audienceToken = await firstValue("SELECT token FROM fundraiser_sections WHERE event_id = ?1 AND kind = 'audience'", room.eventId);
  assert.equal((await request(base + '/state', { token: audienceToken })).status, 403);
  const roomSubmission = { id: randomUUID(), sectionId: audienceSection.id, unitAmountCents: 500, quantity: 1 };
  assert.equal((await request(base + '/pledges', { method: 'POST', token: room.sections[0].token, body: roomSubmission })).status, 403);
  assert.equal((await request(base + '/pledges', { method: 'POST', token: room.adminToken, body: roomSubmission })).status, 400);
  assert.equal((await request(`${base}/pledges/${guest.id}/void`, { method: 'POST', token: room.sections[0].token })).status, 404);
  assert.equal((await request(base + '/export')).status, 403);
  const exported = await request(base + '/export', { token: room.adminToken });
  const csv = await exported.text();
  assert.equal(exported.status, 200);
  assert.ok(csv.includes('"Donor name","Donor email","Donor phone"'));
  assert.ok(csv.includes('"\'=Remote Guest","\'+guest@example.org","\'+1 (415) 555-0123"'),
    'Donor names, emails, and international phone prefixes are escaped for CSV spreadsheet formulas');
  assert.ok(csv.includes('"Second Guest","second@example.org","\'+213 555 123 456"'));

  await settings({ onlinePledgesEnabled: false });
  assert.equal((await json(request(publicForm))).accepting, false);
  assert.equal((await screen()).event.onlinePledgesEnabled, false);
  assert.deepEqual((await screen()).totals, totals);
  await expectError(submit({ ...guest, id: randomUUID() }), 409, 'online_pledges_disabled');
  assert.equal((await json(submit(guest))).duplicate, true, 'A lost success can still be confirmed after disabling');
  await settings({ onlinePledgesEnabled: true });
  assert.equal((await adminState()).sections.filter(section => section.kind === 'audience').length, 1);
  await settings({ status: 'closed' });
  assert.equal((await json(request(publicForm))).accepting, false);
  await expectError(submit({ ...guest, id: randomUUID() }), 409, 'event_closed');
  assert.equal((await json(submit(guest))).duplicate, true);
  await json(request(`${base}/pledges/${guest.id}/void`, { method: 'POST', token: room.adminToken }));
  await expectError(submit(guest), 409, 'pledge_removed');
  assert.deepEqual((await screen()).totals, { newCents: 35_100, totalCents: 36_100, pledgeCount: 3 });

  await json(request(base, { method: 'DELETE', token: room.adminToken }));
  assert.equal(await firstValue(sessionRowsSql, room.eventId), 0);
  await expectError(request(publicForm), 404, 'event_not_found');
  await expectError(submit(guest), 404, 'event_not_found');
}

async function checkLegacyAudienceRetries({ request, json }, firstValue) {
  const room = await json(request('/api/events', {
    method: 'POST', organizer: true,
    body: { title: 'Previous online pledges', startingCents: 0, goalCents: 100_000, sectionCount: 1, mode: 'practice' },
  }));
  const base = '/api/events/' + room.eventId;
  const submit = body => request(base + '/audience', { method: 'POST', body });
  const state = () => json(request(base + '/state', { token: room.adminToken }));
  await json(request(base, { method: 'PATCH', token: room.adminToken, body: { onlinePledgesEnabled: true } }));

  // These rows represent pledges saved before phone numbers became required.
  await firstValue(`INSERT INTO fundraiser_pledges
    (id, event_id, section_id, unit_amount_cents, quantity, total_cents, created_at, created_by, donor_name, donor_email)
    SELECT 'legacy-audience-no-email', ?1, id, 10000, 1, 10000, '2026-01-01', 'audience', 'Previous Guest', NULL
    FROM fundraiser_sections WHERE event_id = ?1 AND kind = 'audience' RETURNING id`, room.eventId);
  await firstValue(`INSERT INTO fundraiser_pledges
    (id, event_id, section_id, unit_amount_cents, quantity, total_cents, created_at, created_by, donor_name, donor_email)
    SELECT 'legacy-audience-with-email', ?1, id, 20000, 1, 20000, '2026-01-02', 'audience', 'Earlier Guest', 'earlier@example.org'
    FROM fundraiser_sections WHERE event_id = ?1 AND kind = 'audience' RETURNING id`, room.eventId);
  const original = await state();
  const withoutEmail = { id: 'legacy-audience-no-email', name: 'Previous Guest', amountCents: 10_000, email: '' };
  const withEmail = { id: 'legacy-audience-with-email', name: 'Earlier Guest', amountCents: 20_000, email: 'earlier@example.org' };
  for (const pledge of [withoutEmail, withEmail, { ...withoutEmail, email: undefined }]) {
    const retried = await json(submit(pledge));
    assert.deepEqual(retried, { id: pledge.id, amountCents: pledge.amountCents, duplicate: true },
      'An older pending request can confirm its saved pledge without adding another one');
  }
  for (const altered of [
    { name: 'Changed Guest' }, { amountCents: 11_000 }, { email: 'changed@example.org' },
    { email: 'previous@example.org', phone: '+1 415 555 0199' },
  ]) {
    const conflict = await submit({ ...withoutEmail, ...altered });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'submission_conflict');
  }
  const incompleteNew = await submit({ ...withoutEmail, id: randomUUID() });
  assert.equal(incompleteNew.status, 400, 'Legacy retry compatibility never admits a new incomplete pledge');
  const afterRetries = await state();
  assert.deepEqual(afterRetries.entries, original.entries, 'Legacy retry confirmation preserves the original records');
  assert.deepEqual(afterRetries.totals, { newCents: 30_000, totalCents: 30_000, pledgeCount: 2 });
  assert.equal(afterRetries.entries.every(entry => entry.donorPhone === null), true);

  await json(request(base, { method: 'PATCH', token: room.adminToken, body: { onlinePledgesEnabled: false, status: 'closed' } }));
  assert.equal((await json(submit(withoutEmail))).duplicate, true, 'An old saved success can still be confirmed after closing');
  await json(request(`${base}/pledges/${withoutEmail.id}/void`, { method: 'POST', token: room.adminToken }));
  const removed = await submit(withoutEmail);
  assert.equal(removed.status, 409);
  assert.equal((await removed.json()).code, 'pledge_removed');
  assert.deepEqual((await state()).totals, { newCents: 20_000, totalCents: 20_000, pledgeCount: 1 });
  await json(request(base, { method: 'DELETE', token: room.adminToken }));
  assert.equal(await firstValue(sessionRowsSql, room.eventId), 0);
}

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
  await checkAudienceLedger(ledger, (sql, id) => db.prepare(sql).bind(id).first().then(row => Object.values(row)[0]));
  await checkLegacyAudienceRetries(ledger, (sql, id) => db.prepare(sql).bind(id).first().then(row => Object.values(row)[0]));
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
  await checkAudienceLedger(ledger, firstValue);
  await checkLegacyAudienceRetries(ledger, firstValue);
  await checkSessionDeletion(ledger, id => firstValue(sessionRowsSql, id));
});
