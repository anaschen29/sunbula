import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createClient } from '@libsql/client';

test('The online pledge migration preserves an existing event and ledger', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mcsf-migration-'));
  const url = pathToFileURL(join(directory, 'tracker.db')).href;
  let db = createClient({ url });
  t.after(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const root = new URL('../', import.meta.url);
  const previous = ['0001_pledge_ledger.sql', '0002_section_leaders.sql'];
  await db.execute('CREATE TABLE mcsf_migrations (name TEXT PRIMARY KEY)');
  for (const name of previous) {
    const source = await readFile(new URL('migrations/' + name, root), 'utf8');
    const statements = source.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean);
    await db.batch([
      ...statements,
      { sql: 'INSERT INTO mcsf_migrations(name) VALUES (?)', args: [name] },
    ], 'write');
  }
  const event = randomUUID();
  const section = randomUUID();
  const lead = randomUUID();
  const pledge = randomUUID();
  await db.batch([
    {
      sql: `INSERT INTO fundraiser_events
        (id,owner_id,title,starting_cents,goal_cents,mode,status,admin_token,display_token,created_at,updated_at)
        VALUES (?,'sunbula-organizer','Existing event',20000,100000,'practice','live',?,?,?,?)`,
      args: [event, 'a'.repeat(64), 'b'.repeat(64), '2026-01-01', '2026-01-01'],
    },
    {
      sql: 'INSERT INTO fundraiser_sections(id,event_id,label,position,token) VALUES (?, ?, ?, 0, ?)',
      args: [section, event, 'Section 1', 'c'.repeat(64)],
    },
    {
      sql: 'INSERT INTO fundraiser_section_leaders(id,event_id,section_id,display_name,joined_at) VALUES (?, ?, ?, ?, ?)',
      args: [lead, event, section, 'Original lead', '2026-01-01'],
    },
    {
      sql: `INSERT INTO fundraiser_pledges
        (id,event_id,section_id,unit_amount_cents,quantity,total_cents,created_at,created_by,leader_id)
        VALUES (?, ?, ?, 5000, 3, 15000, '2026-01-01', 'section', ?)`,
      args: [pledge, event, section, lead],
    },
  ], 'write');
  const migrate = () => promisify(execFile)(process.execPath, ['scripts/migrate.mjs'], {
    cwd: root,
    env: { ...process.env, TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'local-test' },
  });
  db.close();
  await migrate();
  await migrate();
  db = createClient({ url });
  const eventRow = (await db.execute({ sql: 'SELECT * FROM fundraiser_events WHERE id = ?', args: [event] })).rows[0];
  assert.equal(eventRow.title, 'Existing event');
  assert.equal(eventRow.starting_cents, 20_000);
  assert.equal(eventRow.online_pledges_enabled, 0);
  assert.equal(eventRow.admin_token, 'a'.repeat(64));
  const sectionRow = (await db.execute({ sql: 'SELECT * FROM fundraiser_sections WHERE id = ?', args: [section] })).rows[0];
  assert.equal(sectionRow.kind, 'room');
  assert.equal(sectionRow.token, 'c'.repeat(64));
  const pledgeRow = (await db.execute({ sql: 'SELECT * FROM fundraiser_pledges WHERE id = ?', args: [pledge] })).rows[0];
  assert.equal(pledgeRow.total_cents, 15_000);
  assert.equal(pledgeRow.leader_id, lead);
  assert.equal(pledgeRow.donor_name, null);
  assert.equal(pledgeRow.donor_email, null);
  assert.equal(pledgeRow.donor_phone, null);
  assert.equal((await db.execute('SELECT COUNT(*) AS count FROM fundraiser_section_leaders')).rows[0].count, 1);
  assert.equal((await db.execute('SELECT COUNT(*) AS count FROM fundraiser_sections')).rows[0].count, 1);
});

test('Requiring contact information preserves historical online pledges and voids', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mcsf-contact-migration-'));
  const url = pathToFileURL(join(directory, 'tracker.db')).href;
  let db = createClient({ url });
  t.after(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const root = new URL('../', import.meta.url);
  const previous = ['0001_pledge_ledger.sql', '0002_section_leaders.sql', '0003_online_pledges.sql'];
  await db.execute('CREATE TABLE mcsf_migrations (name TEXT PRIMARY KEY)');
  for (const name of previous) {
    const source = await readFile(new URL('migrations/' + name, root), 'utf8');
    const statements = source.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean);
    await db.batch([
      ...statements,
      { sql: 'INSERT INTO mcsf_migrations(name) VALUES (?)', args: [name] },
    ], 'write');
  }
  const event = randomUUID();
  const section = randomUUID();
  await db.batch([
    {
      sql: `INSERT INTO fundraiser_events
        (id,owner_id,title,starting_cents,goal_cents,mode,status,admin_token,display_token,created_at,updated_at,online_pledges_enabled)
        VALUES (?,'sunbula-organizer','Existing online event',20000,100000,'live','closed',?,?,?, ?,1)`,
      args: [event, 'a'.repeat(64), 'b'.repeat(64), '2026-01-01', '2026-01-02'],
    },
    {
      sql: `INSERT INTO fundraiser_sections(id,event_id,label,position,token,kind)
        VALUES (?,?,'Audience',0,?,'audience')`,
      args: [section, event, 'c'.repeat(64)],
    },
    {
      sql: `INSERT INTO fundraiser_pledges
        (id,event_id,section_id,unit_amount_cents,quantity,total_cents,created_at,created_by,donor_name,donor_email)
        VALUES (?,?,?,25000,1,25000,'2026-01-01','audience','Previous Guest',NULL)`,
      args: [randomUUID(), event, section],
    },
    {
      sql: `INSERT INTO fundraiser_pledges
        (id,event_id,section_id,unit_amount_cents,quantity,total_cents,created_at,created_by,donor_name,donor_email,voided_at,voided_by)
        VALUES (?,?,?,5000,1,5000,'2026-01-01','audience','Removed Guest','previous@example.org','2026-01-02','organizer')`,
      args: [randomUUID(), event, section],
    },
  ], 'write');
  const tables = ['fundraiser_events', 'fundraiser_sections', 'fundraiser_pledges'];
  const before = {};
  for (const table of tables) {
    const { rows } = await db.execute(`SELECT * FROM ${table} ORDER BY id`);
    before[table] = rows.map(row => ({ ...row }));
  }
  db.close();
  const migrate = () => promisify(execFile)(process.execPath, ['scripts/migrate.mjs'], {
    cwd: root,
    env: { ...process.env, TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'local-test' },
  });
  await migrate();
  await migrate();
  db = createClient({ url });
  for (const table of tables) {
    const { rows } = await db.execute(`SELECT * FROM ${table} ORDER BY id`);
    const originalFields = Object.keys(before[table][0]);
    assert.deepEqual(rows.map(row => Object.fromEntries(originalFields.map(key => [key, row[key]]))), before[table],
      `Migration and repeated deployment preserve every original ${table} field`);
    if (table === 'fundraiser_pledges') assert.ok(rows.every(row => row.donor_phone === null));
  }
  assert.equal((await db.execute('SELECT SUM(total_cents) AS total FROM fundraiser_pledges WHERE voided_at IS NULL')).rows[0].total, 25_000);
  assert.equal((await db.execute('SELECT COUNT(*) AS count FROM mcsf_migrations')).rows[0].count, 4);
  assert.equal((await db.execute('PRAGMA integrity_check')).rows[0][0], 'ok');
  assert.equal((await db.execute('PRAGMA foreign_key_check')).rows.length, 0);
});
