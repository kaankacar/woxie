import type { NetworkId } from "@agent-wallet/core";
import { db } from "../store/db.js";

/** One wallet that lets the cloud tractor farm KALE for it. */
export interface Farmer {
  account: string;
  network: NetworkId;
  /** The cloud key, as a G address. Its rule on the account allows plant on the KALE farm only. */
  publicKey: string;
  secretEnc: string;
  enabled: boolean;
  rounds: number;
  /** KALE harvested by the tractor, in stroops. */
  harvested: bigint;
  lastRun: string | null;
  lastNote: string | null;
}

type Row = Record<string, unknown>;

const toFarmer = (row: Row): Farmer => ({
  account: String(row.account),
  network: row.network as NetworkId,
  publicKey: String(row.public_key),
  secretEnc: String(row.secret_enc),
  enabled: row.enabled === true,
  rounds: Number(row.rounds ?? 0),
  harvested: BigInt(String(row.harvested ?? "0").split(".")[0]),
  lastRun: row.last_run ? new Date(String(row.last_run)).toISOString() : null,
  lastNote: row.last_note ? String(row.last_note) : null,
});

export async function getFarmer(account: string): Promise<Farmer | null> {
  const sql = await db();
  const rows = (await sql`SELECT * FROM tractor_farmers WHERE account = ${account}`) as Row[];
  return rows[0] ? toFarmer(rows[0]) : null;
}

/** Stores a new cloud key for a wallet. An existing key is kept. */
export async function addFarmer(account: string, network: NetworkId, publicKey: string, secretEnc: string): Promise<Farmer> {
  const sql = await db();
  await sql`
    INSERT INTO tractor_farmers (account, network, public_key, secret_enc)
    VALUES (${account}, ${network}, ${publicKey}, ${secretEnc})
    ON CONFLICT (account) DO NOTHING`;
  return (await getFarmer(account))!;
}

export async function setEnabled(account: string, enabled: boolean, note: string | null = null): Promise<void> {
  const sql = await db();
  await sql`UPDATE tractor_farmers SET enabled = ${enabled}, last_note = COALESCE(${note}, last_note), updated_at = now() WHERE account = ${account}`;
}

export async function listEnabled(network: NetworkId): Promise<Farmer[]> {
  const sql = await db();
  const rows = (await sql`SELECT * FROM tractor_farmers WHERE enabled AND network = ${network} ORDER BY last_run NULLS FIRST LIMIT 50`) as Row[];
  return rows.map(toFarmer);
}

/** Takes the farmer for one run. False when another run has it. */
export async function lock(account: string, seconds: number): Promise<boolean> {
  const sql = await db();
  const rows = (await sql`
    UPDATE tractor_farmers SET locked_until = now() + make_interval(secs => ${seconds})
    WHERE account = ${account} AND (locked_until IS NULL OR locked_until < now())
    RETURNING account`) as Row[];
  return rows.length > 0;
}

export async function finishRun(account: string, note: string): Promise<void> {
  const sql = await db();
  await sql`UPDATE tractor_farmers SET locked_until = NULL, last_run = now(), last_note = ${note.slice(0, 500)}, updated_at = now() WHERE account = ${account}`;
}

/** Ends a run that did nothing. The last run and its note stay as they are. */
export async function release(account: string): Promise<void> {
  const sql = await db();
  await sql`UPDATE tractor_farmers SET locked_until = NULL WHERE account = ${account}`;
}

/** When the tractor last started a round for this wallet. Null before the first one. */
export async function lastRoundAt(account: string): Promise<Date | null> {
  const sql = await db();
  const rows = (await sql`SELECT max(planted_at) AS at FROM tractor_pails WHERE account = ${account}`) as Row[];
  return rows[0]?.at ? new Date(String(rows[0].at)) : null;
}

export async function recordPlant(account: string, block: number): Promise<void> {
  const sql = await db();
  await sql`INSERT INTO tractor_pails (account, block) VALUES (${account}, ${block}) ON CONFLICT (account, block) DO NOTHING`;
}

export async function recordWork(account: string, block: number, zeros: number, gap: number | null): Promise<void> {
  const sql = await db();
  await sql`
    INSERT INTO tractor_pails (account, block, worked_at, zeros, gap) VALUES (${account}, ${block}, now(), ${zeros}, ${gap})
    ON CONFLICT (account, block) DO UPDATE SET worked_at = now(), zeros = ${zeros}, gap = ${gap}`;
  await sql`UPDATE tractor_farmers SET rounds = rounds + 1 WHERE account = ${account}`;
}

/** Blocks worked and not harvested yet. */
export async function unharvested(account: string): Promise<number[]> {
  const sql = await db();
  const rows = (await sql`
    SELECT block FROM tractor_pails
    WHERE account = ${account} AND worked_at IS NOT NULL AND harvested_at IS NULL
    ORDER BY block`) as Row[];
  return rows.map((row) => Number(row.block));
}

/** `reward` null means the block could not be harvested (gone or already harvested). */
export async function recordHarvest(account: string, block: number, reward: bigint | null): Promise<void> {
  const sql = await db();
  const value = reward === null ? null : reward.toString();
  await sql`UPDATE tractor_pails SET harvested_at = now(), reward = ${value} WHERE account = ${account} AND block = ${block}`;
  if (reward !== null && reward > 0n) {
    await sql`UPDATE tractor_farmers SET harvested = harvested + ${value} WHERE account = ${account}`;
  }
}

/** What the tractor did for a wallet since a time: blocks worked, and KALE harvested in stroops. */
export async function farmedSince(account: string, since: Date): Promise<{ worked: number; harvested: bigint }> {
  const sql = await db();
  const rows = (await sql`
    SELECT
      count(*) FILTER (WHERE worked_at > ${since.toISOString()}::timestamptz)::int AS worked,
      COALESCE(sum(reward) FILTER (WHERE harvested_at > ${since.toISOString()}::timestamptz AND reward > 0), 0)::text AS harvested
    FROM tractor_pails WHERE account = ${account}`) as Row[];
  return { worked: Number(rows[0]?.worked ?? 0), harvested: BigInt(String(rows[0]?.harvested ?? "0").split(".")[0]) };
}

export interface PailRow {
  block: number;
  zeros: number | null;
  gap: number | null;
  reward: string | null;
  workedAt: string | null;
  harvestedAt: string | null;
}

export async function recentPails(account: string, limit = 10): Promise<PailRow[]> {
  const sql = await db();
  const rows = (await sql`
    SELECT block, zeros, gap, reward, worked_at, harvested_at FROM tractor_pails
    WHERE account = ${account} ORDER BY block DESC LIMIT ${limit}`) as Row[];
  return rows.map((row) => ({
    block: Number(row.block),
    zeros: row.zeros == null ? null : Number(row.zeros),
    gap: row.gap == null ? null : Number(row.gap),
    reward: row.reward == null ? null : String(row.reward).split(".")[0],
    workedAt: row.worked_at ? new Date(String(row.worked_at)).toISOString() : null,
    harvestedAt: row.harvested_at ? new Date(String(row.harvested_at)).toISOString() : null,
  }));
}
