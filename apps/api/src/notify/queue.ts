/**
 * Exact timing through Vercel Queues. A message can wait up to 7 days before it is delivered, so:
 *  - each reminder gets one message, delivered at its time;
 *  - price and balance alerts get a check every 5 minutes, a chain of messages that each queue the next.
 * The idempotency keys make a repeated send harmless, so the 15-minute schedule can top the queue up
 * without making doubles. Only on Vercel: local development uses the schedule and "Check now".
 */
import { send } from "@vercel/queue";
import { type Routine, activeRoutines, markQueued, unqueuedReminders } from "./store.js";

export const ALERTS_TOPIC = "woxie-alerts";

export type QueueMessage = { type: "reminder"; id: number; dueAt: string } | { type: "tick"; slot: number };

const TICK_MS = 5 * 60_000;
/** Reflector writes its 5-minute prices on the minute. The check runs 45 s later. */
const TICK_OFFSET_MS = 45_000;
const WEEK_S = 7 * 24 * 3600;
/** Reminders further out wait for the schedule to queue them. */
const MAX_DELAY_S = WEEK_S - 3600;

export const queueEnabled = () => Boolean(process.env.VERCEL) && process.env.ALERTS_QUEUE !== "off";

/** Queues a reminder for its time. False when it is too far out or the queue is off. */
export async function queueReminder(routine: Routine): Promise<boolean> {
  if (!queueEnabled() || routine.spec.kind !== "reminder" || !routine.active || !routine.nextAt) return false;
  const delaySeconds = Math.max(0, Math.ceil((new Date(routine.nextAt).getTime() - Date.now()) / 1000));
  if (delaySeconds > MAX_DELAY_S) return false;
  const message: QueueMessage = { type: "reminder", id: routine.id, dueAt: routine.nextAt };
  await send(ALERTS_TOPIC, message, {
    delaySeconds,
    retentionSeconds: Math.min(Math.max(delaySeconds + 3600, 60), WEEK_S),
    idempotencyKey: `reminder-${routine.id}-${routine.nextAt}`,
  });
  await markQueued(routine.id, routine.nextAt);
  return true;
}

/** The next 5-minute price and balance check after `after`. One message per slot, however often it is called. */
export async function queueTick(after = Date.now()): Promise<number | null> {
  if (!queueEnabled()) return null;
  const slot = Math.floor((after - TICK_OFFSET_MS) / TICK_MS) * TICK_MS + TICK_MS + TICK_OFFSET_MS;
  const message: QueueMessage = { type: "tick", slot };
  await send(ALERTS_TOPIC, message, {
    delaySeconds: Math.max(0, Math.ceil((slot - Date.now()) / 1000)),
    retentionSeconds: 3600,
    idempotencyKey: `tick-${slot}`,
  });
  return slot;
}

/** True while some device has a price or balance alert. With none, the 5-minute chain stops. */
export async function needsTicks(): Promise<boolean> {
  return (await activeRoutines()).some(({ routine }) => routine.spec.kind === "price" || routine.spec.kind === "balance");
}

/** For the 15-minute schedule: queue reminders that came within reach, and keep the check chain alive. */
export async function topUpQueue(): Promise<{ reminders: number; tick: number | null }> {
  if (!queueEnabled()) return { reminders: 0, tick: null };
  let reminders = 0;
  for (const routine of await unqueuedReminders(MAX_DELAY_S * 1000)) {
    if (await queueReminder(routine).catch(() => false)) reminders += 1;
  }
  const tick = (await needsTicks()) ? await queueTick() : null;
  return { reminders, tick };
}
