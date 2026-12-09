// The alert queue's consumer on Vercel (see vercel.json: a queue trigger on the "woxie-alerts" topic).
// It has no public URL: only Vercel Queues calls it.
import { handleCallback } from "@vercel/queue";
import { type QueueMessage, needsTicks, queueReminder, queueTick } from "./queue.js";
import { fireReminder, runRoutines } from "./run.js";
import { getRoutine } from "./store.js";

export const POST = handleCallback<QueueMessage>(
  async (message) => {
    if (message.type === "reminder") {
      const found = await getRoutine(message.id);
      // Removed, or moved to another time since it was queued: nothing to do.
      if (!found?.routine.active || found.routine.nextAt !== message.dueAt) return;
      const late = Date.now() - new Date(message.dueAt).getTime();
      const sent = await fireReminder(found.routine, found.device, message.dueAt);
      console.log(`[alerts] reminder #${message.id} ${sent ? "sent" : "not sent"}, ${Math.round(late / 1000)} s after its time`);
      // A daily reminder: queue tomorrow's.
      const next = await getRoutine(message.id);
      if (next?.routine.active && next.routine.nextAt) await queueReminder(next.routine);
      return;
    }
    // The next check goes first, so a slow or failed check does not end the chain.
    if (await needsTicks()) await queueTick(message.slot + 1_000);
    const result = await runRoutines({ kinds: ["price", "balance"] });
    if (result.checked > 0) console.log(`[alerts] tick ${new Date(message.slot).toISOString()}: ${JSON.stringify(result).slice(0, 1500)}`);
  },
  {
    // A message that keeps failing is dropped after a few tries. The 15-minute schedule is the fallback.
    retry: (_error, metadata) => (metadata.deliveryCount >= 3 ? { acknowledge: true } : { afterSeconds: 20 }),
  },
);
