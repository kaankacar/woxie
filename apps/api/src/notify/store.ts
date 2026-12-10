import { createHash } from "node:crypto";
import { db } from "../store/db.js";
import { type AlertSpec, alertLabel } from "./spec.js";

/** A device's Web Push subscription. */
export interface Device {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  failures: number;
}

export interface Routine {
  id: number;
  deviceId: string;
  spec: AlertSpec;
  label: string;
  active: boolean;
  nextAt: string | null;
  lastValue: number | null;
  lastFiredAt: string | null;
  /** The reminder time a queue message was sent for. */
  queuedFor: string | null;
}

/** Active alerts per device. Keeps one sentence from filling a phone with notifications. */
export const MAX_ACTIVE = 20;

type Row = Record<string, unknown>;

/** The device id is the hash of its token. The token itself is never stored. */
export const deviceId = (token: string) => createHash("sha256").update(`woxie:device:${token}`).digest("hex");

const toDevice = (row: Row): Device => ({
  id: String(row.id),
  endpoint: String(row.endpoint),
  p256dh: String(row.p256dh),
  auth: String(row.auth),
  failures: Number(row.failures ?? 0),
});

const toRoutine = (row: Row): Routine => ({
  id: Number(row.id),
  deviceId: String(row.device_id),
  spec: row.spec as AlertSpec,
  label: String(row.label),
  active: row.active === true,
  nextAt: row.next_at ? new Date(String(row.next_at)).toISOString() : null,
  lastValue: row.last_value === null || row.last_value === undefined ? null : Number(row.last_value),
  lastFiredAt: row.last_fired_at ? new Date(String(row.last_fired_at)).toISOString() : null,
  queuedFor: row.queued_for ? new Date(String(row.queued_for)).toISOString() : null,
});

/** Stores a device's subscription. The same browser subscribing again replaces its old entry. */
export async function saveDevice(id: string, endpoint: string, p256dh: string, auth: string): Promise<void> {
  const sql = await db();
  // A new token for a known endpoint means the browser lost its token. Its old alerts go with it.
  await sql`DELETE FROM push_devices WHERE endpoint = ${endpoint} AND id <> ${id}`;
  await sql`
    INSERT INTO push_devices (id, endpoint, p256dh, auth)
    VALUES (${id}, ${endpoint}, ${p256dh}, ${auth})
    ON CONFLICT (id) DO UPDATE SET endpoint = EXCLUDED.endpoint, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, failures = 0`;
}

export async function getDevice(id: string): Promise<Device | null> {
  const sql = await db();
  const rows = (await sql`SELECT * FROM push_devices WHERE id = ${id}`) as Row[];
  return rows[0] ? toDevice(rows[0]) : null;
}

/** Removes a device and all its alerts. */
export async function removeDevice(id: string): Promise<void> {
  const sql = await db();
  await sql`DELETE FROM push_devices WHERE id = ${id}`;
}

export async function markSent(id: string, ok: boolean): Promise<void> {
  const sql = await db();
  if (ok) await sql`UPDATE push_devices SET failures = 0, last_sent_at = now() WHERE id = ${id}`;
  else await sql`UPDATE push_devices SET failures = failures + 1 WHERE id = ${id}`;
}

/** The alerts of one device, newest first. Done alerts stay in the list for a week. */
export async function listRoutines(deviceIdValue: string): Promise<Routine[]> {
  const sql = await db();
  const rows = (await sql`
    SELECT * FROM routines
    WHERE device_id = ${deviceIdValue} AND (active OR last_fired_at > now() - interval '7 days')
    ORDER BY active DESC, created_at DESC LIMIT 50`) as Row[];
  return rows.map(toRoutine);
}

export async function addRoutine(deviceIdValue: string, spec: AlertSpec): Promise<Routine> {
  const sql = await db();
  const [{ count }] = (await sql`SELECT count(*)::int AS count FROM routines WHERE device_id = ${deviceIdValue} AND active`) as {
    count: number;
  }[];
  if (count >= MAX_ACTIVE) throw new Error(`This device has ${MAX_ACTIVE} active alerts. Remove one first.`);
  const nextAt = spec.kind === "reminder" || spec.kind === "summary" ? spec.at : null;
  const rows = (await sql`
    INSERT INTO routines (device_id, kind, spec, label, next_at)
    VALUES (${deviceIdValue}, ${spec.kind}, ${JSON.stringify(spec)}::jsonb, ${alertLabel(spec)}, ${nextAt})
    RETURNING *`) as Row[];
  return toRoutine(rows[0]);
}

/** Removes one alert of this device. False when the device has no such alert. */
export async function removeRoutine(deviceIdValue: string, id: number): Promise<boolean> {
  const sql = await db();
  const rows = (await sql`DELETE FROM routines WHERE id = ${id} AND device_id = ${deviceIdValue} RETURNING id`) as Row[];
  return rows.length > 0;
}

/** One alert with its device. */
export async function getRoutine(id: number): Promise<{ routine: Routine; device: Device } | null> {
  const sql = await db();
  const rows = (await sql`
    SELECT r.*, d.endpoint, d.p256dh, d.auth, d.failures FROM routines r JOIN push_devices d ON d.id = r.device_id
    WHERE r.id = ${id}`) as Row[];
  return rows[0] ? { routine: toRoutine(rows[0]), device: toDevice({ ...rows[0], id: rows[0].device_id }) } : null;
}

/**
 * Takes a due reminder for sending, once. The queue and the scheduled run can both reach it;
 * only the one that moves `next_at` on sends it. `nextAt` null ends a one-time reminder.
 */
export async function claimReminder(id: number, dueAt: string, nextAt: string | null): Promise<boolean> {
  const sql = await db();
  const rows = (await sql`
    UPDATE routines SET next_at = ${nextAt}::timestamptz, active = ${nextAt !== null}, last_fired_at = now()
    WHERE id = ${id} AND active AND next_at = ${dueAt}::timestamptz
    RETURNING id`) as Row[];
  return rows.length > 0;
}

/** Puts a reminder back when its notification did not go out. */
export async function unclaimReminder(id: number, dueAt: string): Promise<void> {
  const sql = await db();
  await sql`UPDATE routines SET next_at = ${dueAt}::timestamptz, active = TRUE WHERE id = ${id}`;
}

/** Reminders due within `withinMs` that have no queue message for their time yet. */
export async function unqueuedReminders(withinMs: number): Promise<Routine[]> {
  const sql = await db();
  const rows = (await sql`
    SELECT * FROM routines
    WHERE active AND kind = 'reminder' AND next_at < now() + ${`${Math.floor(withinMs / 1000)} seconds`}::interval
      AND (queued_for IS NULL OR queued_for <> next_at)
    LIMIT 500`) as Row[];
  return rows.map(toRoutine);
}

export async function markQueued(id: number, dueAt: string): Promise<void> {
  const sql = await db();
  await sql`UPDATE routines SET queued_for = ${dueAt}::timestamptz WHERE id = ${id}`;
}

/** Every active alert with its device, or those of one device. */
export async function activeRoutines(deviceIdValue?: string): Promise<{ routine: Routine; device: Device }[]> {
  const sql = await db();
  const rows = (
    deviceIdValue
      ? await sql`
          SELECT r.*, d.endpoint, d.p256dh, d.auth, d.failures FROM routines r JOIN push_devices d ON d.id = r.device_id
          WHERE r.active AND r.device_id = ${deviceIdValue}`
      : await sql`
          SELECT r.*, d.endpoint, d.p256dh, d.auth, d.failures FROM routines r JOIN push_devices d ON d.id = r.device_id
          WHERE r.active ORDER BY r.id LIMIT 5000`
  ) as Row[];
  return rows.map((row) => ({ routine: toRoutine(row), device: toDevice({ ...row, id: row.device_id }) }));
}

/** After a check: the price seen, and, when it fired, what comes next. */
export async function updateRoutine(
  id: number,
  change: { lastValue?: number; fired?: boolean; active?: boolean; nextAt?: string | null },
): Promise<void> {
  const sql = await db();
  await sql`
    UPDATE routines SET
      last_value = COALESCE(${change.lastValue ?? null}, last_value),
      last_fired_at = CASE WHEN ${change.fired === true} THEN now() ELSE last_fired_at END,
      active = COALESCE(${change.active ?? null}, active),
      next_at = CASE WHEN ${change.nextAt !== undefined} THEN ${change.nextAt ?? null}::timestamptz ELSE next_at END
    WHERE id = ${id}`;
}
