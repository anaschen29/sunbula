import type { TrackerEnvironment } from "./tracker-database.js";
import { requestOwnerId } from "./tracker-identity.js";

type Fields = Record<string, unknown>;
type EventRow = {
  id: string;
  owner_id: string;
  title: string;
  starting_cents: number;
  goal_cents: number;
  status: string;
  mode: string;
  online_pledges_enabled: number;
  admin_token: string;
  display_token: string;
  created_at: string;
  updated_at: string;
};
type SectionRow = { id: string; event_id: string; label: string; position: number; token: string; kind: "room" | "audience" };
type PledgeRow = {
  id: string;
  section_id: string;
  label: string;
  unit_amount_cents: number;
  quantity: number;
  total_cents: number;
  leader_id: string | null;
  leader_name?: string | null;
  donor_name: string | null;
  donor_email: string | null;
  donor_phone: string | null;
  section_kind: "room" | "audience";
  created_at: string;
  created_by: string;
  voided_at: string | null;
  voided_by: string | null;
};
type Access = {
  role: "admin" | "section" | "display";
  event: EventRow;
  section?: SectionRow;
  actor: string;
};

const responseHeaders = {
  "Cache-Control": "no-store, private",
  "Vary": "Authorization, Cookie",
  "X-Content-Type-Options": "nosniff",
};
const maxCents = 100_000_000_000;
const maxBodyBytes = 12_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

class Fault extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function fail(status: number, code: string, message: string): never {
  throw new Fault(status, code, message);
}

function db(env: TrackerEnvironment) {
  if (!env.DB) fail(503, "database_unavailable", "The shared database is temporarily unavailable.");
  return env.DB;
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: responseHeaders });
}

export async function endpoint(handle: () => Promise<Response>) {
  try {
    return await handle();
  } catch (error) {
    if (error instanceof Fault) return json({ error: error.message, code: error.code }, error.status);
    console.error("Pledge tracker request failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "The request could not be completed. Please try again.", code: "server_error" }, 500);
  }
}

function owner(request: Request, env: TrackerEnvironment) {
  return requestOwnerId(request, env.ORGANIZER_KEY) || fail(401, "sign_in_required", "Sign in to create or manage your events.");
}

async function body(request: Request, optional = false): Promise<Fields> {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    fail(403, "cross_site_request", "Open this event in its own app to make changes.");
  }
  if (Number(request.headers.get("content-length")) > maxBodyBytes) {
    fail(413, "body_too_large", "This request is too large.");
  }
  const raw = await request.text();
  if (!raw && optional) return {};
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    fail(415, "json_required", "Send this request as JSON.");
  }
  if (new TextEncoder().encode(raw).length > maxBodyBytes) fail(413, "body_too_large", "This request is too large.");

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    fail(400, "invalid_json", "The request could not be read.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) fail(400, "invalid_json", "Provide a JSON object.");
  return data as Fields;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(400, "invalid_value", label + " must be a whole number between " + min + " and " + max + ".");
  }
  return value;
}

function trimmed(value: unknown, label: string, max = 100): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail(400, "invalid_value", label + " must be between 1 and " + max + " characters.");
  }
  return value.trim();
}

function parseLeaderId(value: unknown) {
  if (typeof value !== "string" || !uuid.test(value)) fail(400, "invalid_leader", "Reopen the section and enter your name.");
  return value.toLowerCase();
}

function key() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function sameToken(left: string, right: string) {
  if (left.length !== 64 || right.length !== 64) return false;
  let difference = 0;
  for (let index = 0; index < 64; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function eventNotFound(): never {
  return fail(404, "event_not_found", "This event could not be found.");
}

type PublicEventRow = Omit<EventRow, "owner_id" | "admin_token" | "display_token">;
function eventView(event: PublicEventRow) {
  return {
    id: event.id, title: event.title, startingCents: event.starting_cents, goalCents: event.goal_cents,
    mode: event.mode, status: event.status, createdAt: event.created_at, updatedAt: event.updated_at,
    onlinePledgesEnabled: event.online_pledges_enabled === 1,
  };
}

function entry(row: PledgeRow) {
  return {
    id: row.id, sectionId: row.section_id, sectionLabel: row.label, unitAmountCents: row.unit_amount_cents,
    quantity: row.quantity, totalCents: row.total_cents, createdAt: row.created_at, voidedAt: row.voided_at,
  };
}

async function auth(request: Request, env: TrackerEnvironment, eventId: string): Promise<Access> {
  const event = await db(env).prepare("SELECT * FROM fundraiser_events WHERE id = ?").bind(eventId).first<EventRow>();
  if (!event) eventNotFound();

  const header = request.headers.get("authorization");
  if (header !== null) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(header)?.[1];
    if (!token) fail(403, "invalid_link", "This private event link is invalid.");
    if (sameToken(token, event.admin_token)) return { event, role: "admin", actor: "organizer-link" };
    if (sameToken(token, event.display_token)) return { event, role: "display", actor: "projector-link" };
    const section = await db(env).prepare("SELECT * FROM fundraiser_sections WHERE event_id = ? AND token = ? AND kind = 'room'")
      .bind(eventId, token).first<SectionRow>();
    if (section) return { event, role: "section", section, actor: "section:" + section.id };
    fail(403, "invalid_link", "This private event link is invalid.");
  }

  const user = requestOwnerId(request, env.ORGANIZER_KEY);
  if (user && user === event.owner_id) return { event, role: "admin", actor: "owner:" + user };
  fail(403, "event_access_required", "Open the private event link provided by your organizer.");
}

function requireAdmin(access: Access) {
  if (access.role !== "admin") fail(403, "organizer_required", "Only organizers can do this.");
}

const sectionJoin = "JOIN fundraiser_sections s ON s.id = p.section_id AND s.event_id = p.event_id";
const entriesSql = "SELECT p.*, s.label, s.kind AS section_kind FROM fundraiser_pledges p " + sectionJoin;
const adminEntriesSql = `SELECT p.*, s.label, s.kind AS section_kind, l.display_name AS leader_name
  FROM fundraiser_pledges p ${sectionJoin}
  LEFT JOIN fundraiser_section_leaders l ON l.id = p.leader_id AND l.section_id = p.section_id AND l.event_id = p.event_id`;

export async function listEvents(request: Request, env: TrackerEnvironment) {
  const result = await db(env).prepare(`SELECT id, title, mode, status, created_at AS createdAt
    FROM fundraiser_events WHERE owner_id = ? ORDER BY created_at DESC LIMIT 100`)
    .bind(owner(request, env)).all();
  return json({ events: result.results, authenticated: true });
}

export async function createEvent(request: Request, env: TrackerEnvironment) {
  const user = owner(request, env);
  const input = await body(request);
  const title = trimmed(input.title, "Event name");
  const starting = integer(input.startingCents, "Starting amount", 0, maxCents);
  const goal = integer(input.goalCents, "Goal", 1, maxCents);
  const count = integer(input.sectionCount, "Number of sections", 1, 100);
  const mode = input.mode ?? "live";
  if (mode !== "practice" && mode !== "live") fail(400, "invalid_value", "Choose a practice or live event.");

  const eventId = crypto.randomUUID();
  const adminToken = key();
  const displayToken = key();
  const now = new Date().toISOString();
  const sections = Array.from({ length: count }, (_, i) => ({
    id: crypto.randomUUID(), label: "Section " + (i + 1), token: key(),
  }));
  const database = db(env);
  const statements = [database.prepare(`INSERT INTO fundraiser_events
    (id, owner_id, title, starting_cents, goal_cents, mode, status, admin_token, display_token, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?, ?, ?)`)
    .bind(eventId, user, title, starting, goal, mode, adminToken, displayToken, now, now)];
  // Each group fits D1's parameter limit. The event and all sections commit together.
  for (let index = 0; index < count; index += 15) {
    const group = sections.slice(index, index + 15);
    const placeholders = group.map(() => "(?, ?, ?, ?, ?)").join(", ");
    const values = group.flatMap((section, offset) => [section.id, eventId, section.label, index + offset, section.token]);
    statements.push(database.prepare("INSERT INTO fundraiser_sections (id, event_id, label, position, token) VALUES " + placeholders).bind(...values));
  }
  await database.batch(statements);
  return json({ eventId, adminToken, displayToken, sections }, 201);
}

export async function deleteEvent(request: Request, env: TrackerEnvironment, eventId: string) {
  requireAdmin(await auth(request, env, eventId));
  await body(request, true);
  const database = db(env);
  // The ledger references both leaders and sections. Remove children first in one transaction.
  const results = await database.batch([
    database.prepare("DELETE FROM fundraiser_pledges WHERE event_id = ?").bind(eventId),
    database.prepare("DELETE FROM fundraiser_section_leaders WHERE event_id = ?").bind(eventId),
    database.prepare("DELETE FROM fundraiser_sections WHERE event_id = ?").bind(eventId),
    database.prepare("DELETE FROM fundraiser_events WHERE id = ?").bind(eventId),
  ]);
  if (results[3].meta.changes === 0) eventNotFound();
  return json({ deleted: true });
}

export async function join(request: Request, env: TrackerEnvironment, eventId: string) {
  const access = await auth(request, env, eventId);
  if (access.role !== "section" || !access.section) fail(403, "section_required", "Open your assigned section link to join.");
  const input = await body(request);
  const leaderId = parseLeaderId(input.leaderId);
  const name = trimmed(input.name, "Name", 60);
  if (/[\x00-\x1f\x7f]/.test(name)) fail(400, "invalid_value", "Enter your name on one line.");

  const database = db(env);
  const sectionId = access.section.id;
  const result = await database.batch<Fields>([
    database.prepare(`INSERT INTO fundraiser_section_leaders (id, event_id, section_id, display_name, joined_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM fundraiser_events WHERE id = ? AND status = 'live')
      ON CONFLICT(id) DO NOTHING`)
      .bind(leaderId, eventId, sectionId, name, new Date().toISOString(), eventId),
    database.prepare("SELECT display_name FROM fundraiser_section_leaders WHERE id = ? AND event_id = ? AND section_id = ?")
      .bind(leaderId, eventId, sectionId),
  ]);
  const saved = result[1].results[0];
  if (!saved && access.event.status === "closed") fail(409, "event_closed", "This session is closed.");
  if (!saved || saved.display_name !== name) fail(409, "checkin_conflict", "Start a new check-in to use this name.");
  return json({ leaderId });
}

export async function state(request: Request, env: TrackerEnvironment, eventId: string) {
  const access = await auth(request, env, eventId);
  return readSnapshot(env, eventId, access);
}

export function projector(env: TrackerEnvironment, eventId: string) {
  return readSnapshot(env, eventId, { role: "display" });
}

export async function audience(env: TrackerEnvironment, eventId: string) {
  const event = await db(env).prepare(`SELECT id, title, mode, status, online_pledges_enabled
    FROM fundraiser_events WHERE id = ?`).bind(eventId).first<EventRow>();
  if (!event) eventNotFound();
  return json({
    event: {
      id: event.id, title: event.title, mode: event.mode, status: event.status,
      onlinePledgesEnabled: event.online_pledges_enabled === 1,
    },
    accepting: event.status === "live" && event.online_pledges_enabled === 1,
  });
}

export async function addAudiencePledge(request: Request, env: TrackerEnvironment, eventId: string) {
  const input = await body(request);
  const id = trimmed(input.id, "Submission ID", 128);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) fail(400, "invalid_value", "The submission ID is invalid.");
  const amount = integer(input.amountCents, "Pledge amount", 1, maxCents);
  const name = trimmed(input.name, "Full name");
  if (/[\x00-\x1f\x7f]/.test(name)) fail(400, "invalid_value", "Enter your full name on one line.");
  let email: string | null = null;
  if (input.email !== undefined && input.email !== null && input.email !== "") {
    email = trimmed(input.email, "Email", 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\x00-\x1f\x7f]/.test(email)) {
      fail(400, "invalid_value", "Enter a valid email address.");
    }
  }

  const database = db(env);
  const missingPhone = input.phone == null || (typeof input.phone === "string" && !input.phone.trim());
  if (missingPhone) {
    // Older forms may retry a pledge that was recorded before phone numbers were required.
    // Acknowledge only the unchanged saved pledge; this path never creates or updates a row.
    const previous = await database.prepare(entriesSql + " WHERE p.event_id = ? AND p.id = ?")
      .bind(eventId, id).first<PledgeRow>();
    if (previous && previous.donor_phone === null) {
      return audienceReceipt(previous, { amount, name, email, phone: null }, true);
    }
  }
  if (email === null) fail(400, "invalid_value", "Enter your email address.");
  const phone = trimmed(input.phone, "Phone number", 40);
  const phoneDigits = phone.replace(/\D/g, "");
  if (!/^\+?[0-9 ().-]+$/.test(phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
    fail(400, "invalid_value", "Enter a valid phone number with 7 to 15 digits.");
  }

  // Availability and the insert share one transaction, so closing the form wins over later writes.
  const result = await database.batch<Fields>([
    database.prepare(`INSERT INTO fundraiser_pledges
      (id, event_id, section_id, unit_amount_cents, quantity, total_cents, created_at, created_by, donor_name, donor_email, donor_phone)
      SELECT ?, e.id, s.id, ?, 1, ?, ?, 'audience', ?, ?, ?
      FROM fundraiser_events e JOIN fundraiser_sections s ON s.event_id = e.id AND s.kind = 'audience'
      WHERE e.id = ? AND e.status = 'live' AND e.online_pledges_enabled = 1
      ON CONFLICT(event_id, id) DO NOTHING`)
      .bind(id, amount, amount, new Date().toISOString(), name, email, phone, eventId),
    database.prepare(entriesSql + " WHERE p.event_id = ? AND p.id = ?").bind(eventId, id),
    database.prepare("SELECT status, online_pledges_enabled FROM fundraiser_events WHERE id = ?").bind(eventId),
  ]);
  const row = result[1].results[0] as unknown as PledgeRow | undefined;
  if (row) {
    return audienceReceipt(row, { amount, name, email, phone }, result[0].meta.changes === 0);
  }
  const event = result[2].results[0];
  if (!event) eventNotFound();
  if (event.status === "closed") fail(409, "event_closed", "This session has closed.");
  fail(409, "online_pledges_disabled", "Online pledging is currently turned off for this session.");
}

function audienceReceipt(row: PledgeRow, expected: { amount: number; name: string; email: string | null; phone: string | null }, duplicate: boolean) {
  if (row.section_kind !== "audience" || row.created_by !== "audience" || row.total_cents !== expected.amount ||
      row.quantity !== 1 || row.donor_name !== expected.name || row.donor_email !== expected.email || row.donor_phone !== expected.phone) {
    fail(409, "submission_conflict", "This submission ID belongs to another pledge.");
  }
  if (row.voided_at) fail(409, "pledge_removed", "The organizer has removed this pledge from the total.");
  return json({ id: row.id, amountCents: row.total_cents, duplicate }, duplicate ? 200 : 201);
}

async function readSnapshot(env: TrackerEnvironment, eventId: string, access: Access | { role: "display"; section?: never }) {
  const database = db(env);
  const queries = [
    database.prepare(`SELECT id, title, starting_cents, goal_cents, status, mode, created_at, updated_at, online_pledges_enabled
      FROM fundraiser_events WHERE id = ?`).bind(eventId),
    database.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS newCents, COALESCE(SUM(quantity), 0) AS pledgeCount
      FROM fundraiser_pledges WHERE event_id = ? AND voided_at IS NULL`).bind(eventId),
  ];
  if (access.role === "admin") {
    queries.push(
      database.prepare(adminEntriesSql + " WHERE p.event_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT 500").bind(eventId),
      database.prepare(`SELECT s.id, s.label, s.kind, CASE WHEN s.kind = 'room' THEN s.token END AS token,
        COALESCE(SUM(p.total_cents), 0) AS totalCents,
        COALESCE(SUM(p.quantity), 0) AS pledgeCount
        FROM fundraiser_sections s
        LEFT JOIN fundraiser_pledges p ON p.section_id = s.id AND p.event_id = s.event_id AND p.voided_at IS NULL
        WHERE s.event_id = ? GROUP BY s.id ORDER BY s.position`).bind(eventId),
      database.prepare(`SELECT section_id, display_name FROM fundraiser_section_leaders
        WHERE event_id = ? ORDER BY joined_at, id`).bind(eventId),
    );
  } else if (access.section) {
    queries.push(database.prepare(entriesSql + " WHERE p.event_id = ? AND p.section_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT 50")
      .bind(eventId, access.section.id));
  }

  const result = await database.batch<Fields>(queries, "read");
  const event = result[0].results[0] as unknown as PublicEventRow | undefined;
  if (!event) eventNotFound();
  const totals = result[1].results[0] as { newCents: number; pledgeCount: number };
  const data: Fields = {
    role: access.role, event: eventView(event),
    totals: { ...totals, totalCents: event.starting_cents + totals.newCents },
    entries: [], serverTime: new Date().toISOString(),
  };
  if (access.role === "admin") {
    const leadersBySection = new Map<string, { name: string }[]>();
    for (const row of result[4].results) {
      const sectionId = String(row.section_id);
      const leaders = leadersBySection.get(sectionId) ?? [];
      leaders.push({ name: String(row.display_name) });
      leadersBySection.set(sectionId, leaders);
    }
    data.entries = (result[2].results as unknown as PledgeRow[]).map(row => ({
      ...entry(row), leaderName: row.leader_name ?? null, sectionKind: row.section_kind,
      donorName: row.donor_name, donorEmail: row.donor_email, donorPhone: row.donor_phone,
    }));
    data.sections = result[3].results.map(row => ({ ...row, leaders: leadersBySection.get(String(row.id)) ?? [] }));
    data.adminToken = access.event.admin_token;
    data.displayToken = access.event.display_token;
  } else if (access.section) {
    data.section = { id: access.section.id, label: access.section.label };
    data.entries = (result[2].results as unknown as PledgeRow[]).map(entry);
  }
  return json(data);
}

export async function add(request: Request, env: TrackerEnvironment, eventId: string) {
  const access = await auth(request, env, eventId);
  if (access.role === "display") fail(403, "read_only", "The projector is read-only.");
  const input = await body(request);
  const id = trimmed(input.id, "Submission ID", 128);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) fail(400, "invalid_value", "The submission ID is invalid.");
  const unit = integer(input.unitAmountCents, "Pledge amount", 1, maxCents);
  const quantity = integer(input.quantity, "Multiplier", 1, 1000);
  const total = unit * quantity;
  if (!Number.isSafeInteger(total) || total > maxCents) fail(400, "invalid_value", "The combined pledge amount is too large.");
  const sectionId = access.section?.id ?? trimmed(input.sectionId, "Section", 128);
  if (input.sectionId !== undefined && input.sectionId !== sectionId) {
    fail(403, "wrong_section", "This link can only submit pledges for its assigned section.");
  }
  const database = db(env);
  const section = await database.prepare("SELECT id FROM fundraiser_sections WHERE id = ? AND event_id = ? AND kind = 'room'").bind(sectionId, eventId).first();
  if (!section) fail(400, "invalid_section", "Choose a section belonging to this event.");
  // Existing clients may still have unidentified entries waiting for confirmation.
  const leaderId = input.leaderId == null ? null : parseLeaderId(input.leaderId);
  if (leaderId !== null) {
    const leader = await database.prepare("SELECT id FROM fundraiser_section_leaders WHERE id = ? AND event_id = ? AND section_id = ?")
      .bind(leaderId, eventId, sectionId).first();
    if (!leader) fail(403, "checkin_required", "Check in to this section before submitting a pledge.");
  }
  const result = await database.batch([
    database.prepare(`INSERT INTO fundraiser_pledges
      (id, event_id, section_id, unit_amount_cents, quantity, total_cents, created_at, created_by, leader_id)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM fundraiser_events WHERE id = ? AND status = 'live')
      ON CONFLICT(event_id, id) DO NOTHING`)
      .bind(id, eventId, sectionId, unit, quantity, total, new Date().toISOString(), access.actor, leaderId, eventId),
    database.prepare(entriesSql + " WHERE p.event_id = ? AND p.id = ?").bind(eventId, id),
  ]);
  const row = result[1].results[0] as unknown as PledgeRow | undefined;
  if (!row) fail(409, "event_closed", "The organizer has closed this event. This pledge was not recorded.");
  if (row.section_id !== sectionId || row.unit_amount_cents !== unit || row.quantity !== quantity || row.leader_id !== leaderId) {
    fail(409, "submission_conflict", "This submission ID belongs to another pledge. Nothing was changed.");
  }
  const duplicate = result[0].meta.changes === 0;
  return json({ entry: entry(row), duplicate }, duplicate ? 200 : 201);
}

export async function undo(request: Request, env: TrackerEnvironment, eventId: string, pledgeId: string) {
  const access = await auth(request, env, eventId);
  if (access.role === "display") fail(403, "read_only", "The projector is read-only.");
  await body(request, true);
  const sectionGuard = access.section
    ? " AND section_id = ? AND EXISTS (SELECT 1 FROM fundraiser_events e WHERE e.id = fundraiser_pledges.event_id AND e.status = 'live')"
    : "";
  const values = [new Date().toISOString(), access.actor, eventId, pledgeId];
  if (access.section) values.push(access.section.id);
  const database = db(env);
  const result = await database.batch([
    database.prepare("UPDATE fundraiser_pledges SET voided_at = ?, voided_by = ? WHERE event_id = ? AND id = ? AND voided_at IS NULL" + sectionGuard)
      .bind(...values),
    database.prepare(entriesSql + " WHERE p.event_id = ? AND p.id = ?").bind(eventId, pledgeId),
  ]);
  const row = result[1].results[0] as unknown as PledgeRow | undefined;
  if (!row || (access.section && row.section_id !== access.section.id)) fail(404, "pledge_not_found", "This pledge could not be found in your section.");
  if (!row.voided_at) fail(409, "event_closed", "The event is closed. An organizer can correct this pledge.");
  return json({ entry: entry(row), duplicate: result[0].meta.changes === 0 });
}

export async function update(request: Request, env: TrackerEnvironment, eventId: string) {
  requireAdmin(await auth(request, env, eventId));
  const input = await body(request);
  const columns: string[] = [];
  const values: (string | number)[] = [];
  function set(column: string, value: string | number) {
    columns.push(column + " = ?");
    values.push(value);
  }
  if (input.title !== undefined) set("title", trimmed(input.title, "Event name"));
  if (input.startingCents !== undefined) set("starting_cents", integer(input.startingCents, "Starting amount", 0, maxCents));
  if (input.goalCents !== undefined) set("goal_cents", integer(input.goalCents, "Goal", 1, maxCents));
  if (input.status !== undefined) {
    if (input.status !== "live" && input.status !== "closed") fail(400, "invalid_value", "Choose a live or closed event.");
    set("status", input.status);
  }
  if (input.onlinePledgesEnabled !== undefined) {
    if (typeof input.onlinePledgesEnabled !== "boolean") fail(400, "invalid_value", "Choose whether online pledging is enabled.");
    set("online_pledges_enabled", input.onlinePledgesEnabled ? 1 : 0);
  }
  if (!columns.length) fail(400, "no_changes", "There are no changes to save.");
  set("updated_at", new Date().toISOString());
  const database = db(env);
  const statements = [
    database.prepare("UPDATE fundraiser_events SET " + columns.join(", ") + " WHERE id = ?").bind(...values, eventId),
  ];
  if (input.onlinePledgesEnabled === true) {
    statements.push(database.prepare(`INSERT INTO fundraiser_sections (id, event_id, label, position, token, kind)
      SELECT ?, e.id, 'Audience',
        (SELECT COALESCE(MAX(position), -1) + 1 FROM fundraiser_sections WHERE event_id = e.id), ?, 'audience'
      FROM fundraiser_events e WHERE e.id = ?
        AND NOT EXISTS (SELECT 1 FROM fundraiser_sections WHERE event_id = e.id AND kind = 'audience')
      ON CONFLICT DO NOTHING`).bind(crypto.randomUUID(), key(), eventId));
  }
  statements.push(database.prepare("SELECT * FROM fundraiser_events WHERE id = ?").bind(eventId));
  const result = await database.batch<EventRow>(statements);
  const event = result[result.length - 1].results[0];
  if (!event) eventNotFound();
  return json({ event: eventView(event) });
}

function csvCell(value: unknown) {
  let text = value == null ? "" : String(value);
  if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export async function csv(request: Request, env: TrackerEnvironment, eventId: string) {
  requireAdmin(await auth(request, env, eventId));
  const result = await db(env).prepare(adminEntriesSql + " WHERE p.event_id = ? ORDER BY p.created_at, p.id").bind(eventId).all<PledgeRow>();
  const header = ["Submission ID", "Section", "Unit amount (USD)", "Multiplier", "Total (USD)", "Recorded at (UTC)", "Recorded by", "Status", "Voided at (UTC)", "Voided by", "Donor name", "Donor email", "Donor phone"];
  const rows = result.results.map(row => [
    row.id, row.label, (row.unit_amount_cents / 100).toFixed(2), row.quantity,
    (row.total_cents / 100).toFixed(2), row.created_at, row.leader_name ?? row.created_by,
    row.voided_at ? "Voided" : "Recorded", row.voided_at, row.voided_by, row.donor_name, row.donor_email, row.donor_phone,
  ]);
  return new Response("\uFEFF" + [header, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n", {
    headers: {
      ...responseHeaders, "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="mcsf-pledges-' + eventId + '.csv"',
    },
  });
}
