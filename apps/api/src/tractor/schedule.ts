// The cloud tractor's scheduled function on Vercel (see vercel.json "schedules"). It also checks alerts.
// It has no public URL: only Vercel's scheduler can call it.
// Vercel Hobby runs it once every 15 minutes, at a random time in each window.
import { handleSchedule } from "@vercel/schedules";
import { topUpQueue } from "../notify/queue.js";
import { runRoutines } from "../notify/run.js";
import { runTractor } from "./run.js";

/** A run must end before the function's 300 s limit. */
const BUDGET_SECONDS = 270;

export const POST = handleSchedule(async (metadata) => {
  // After an outage every missed run is delivered. Only a recent one is worth farming.
  if (Date.now() - metadata.scheduledAt.getTime() > 20 * 60_000) return;
  // Alerts and reminders ride on the same schedule. They take a few seconds; the tractor takes the rest.
  // The queue sends reminders on time and checks prices every 5 minutes; this run is the fallback and tops it up.
  const [tractor, routines] = await Promise.allSettled([
    runTractor("mainnet", BUDGET_SECONDS),
    Promise.all([runRoutines(), topUpQueue()]).then(([run, queue]) => ({ ...run, queue })),
  ]);
  const text = (result: PromiseSettledResult<unknown>) =>
    result.status === "fulfilled" ? JSON.stringify(result.value) : `failed: ${String(result.reason)}`;
  console.log(`[tractor] run ${metadata.executionId}: ${text(tractor).slice(0, 3000)}`);
  console.log(`[routines] run ${metadata.executionId}: ${text(routines).slice(0, 2000)}`);
});
