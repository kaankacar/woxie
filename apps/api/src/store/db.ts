import { neon } from "@neondatabase/serverless";

/** Postgres on Neon, through its HTTP driver. Works in a serverless function with no pool to manage. */
type Sql = ReturnType<typeof neon>;

let client: Sql | null = null;
let ready: Promise<void> | null = null;

export const databaseConfigured = () => Boolean(process.env.DATABASE_URL);

function sql(): Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  client ??= neon(url);
  return client;
}

/** Creates the tables on first use. Safe to run again. */
async function migrate(): Promise<void> {
  const db = sql();
  await db`
    CREATE TABLE IF NOT EXISTS tractor_farmers (
      account      TEXT PRIMARY KEY,
      network      TEXT NOT NULL,
      public_key   TEXT NOT NULL,
      secret_enc   TEXT NOT NULL,
      enabled      BOOLEAN NOT NULL DEFAULT FALSE,
      locked_until TIMESTAMPTZ,
      rounds       INTEGER NOT NULL DEFAULT 0,
      harvested    NUMERIC NOT NULL DEFAULT 0,
      last_run     TIMESTAMPTZ,
      last_note    TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
  await db`
    CREATE TABLE IF NOT EXISTS tractor_pails (
      account      TEXT NOT NULL,
      block        INTEGER NOT NULL,
      planted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      worked_at    TIMESTAMPTZ,
      zeros        INTEGER,
      gap          INTEGER,
      harvested_at TIMESTAMPTZ,
      reward       NUMERIC,
      PRIMARY KEY (account, block)
    )`;
  // A phone or browser that gets notifications. `id` is the sha256 of a random token that only
  // that device holds, so a device can manage only its own alerts.
  await db`
    CREATE TABLE IF NOT EXISTS push_devices (
      id           TEXT PRIMARY KEY,
      endpoint     TEXT NOT NULL UNIQUE,
      p256dh       TEXT NOT NULL,
      auth         TEXT NOT NULL,
      failures     INTEGER NOT NULL DEFAULT 0,
      last_sent_at TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
  // Alerts and reminders. The scheduled run checks the active ones.
  await db`
    CREATE TABLE IF NOT EXISTS routines (
      id            BIGSERIAL PRIMARY KEY,
      device_id     TEXT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
      kind          TEXT NOT NULL,
      spec          JSONB NOT NULL,
      label         TEXT NOT NULL,
      active        BOOLEAN NOT NULL DEFAULT TRUE,
      next_at       TIMESTAMPTZ,
      last_value    DOUBLE PRECISION,
      last_fired_at TIMESTAMPTZ,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
  await db`CREATE INDEX IF NOT EXISTS routines_active ON routines (active, device_id)`;
  // The reminder time a queue message was sent for, so it is queued once.
  await db`ALTER TABLE routines ADD COLUMN IF NOT EXISTS queued_for TIMESTAMPTZ`;
}

/** The database, with its tables in place. */
export async function db(): Promise<Sql> {
  ready ??= migrate().catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return sql();
}
