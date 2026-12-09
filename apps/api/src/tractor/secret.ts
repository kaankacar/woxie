import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * The cloud tractor's keys are stored encrypted (AES-256-GCM) with a key made from TRACTOR_SECRET.
 * A leaked key can still only plant on the KALE farm for its wallet: the account's rule allows nothing else.
 */
function key(): Buffer {
  const secret = process.env.TRACTOR_SECRET;
  if (!secret || secret.length < 32) throw new Error("TRACTOR_SECRET is not set (at least 32 characters).");
  return createHash("sha256").update(`woxie-tractor:${secret}`).digest();
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64")).join(".");
}

export function open(sealed: string): string {
  const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

export const tractorConfigured = () => (process.env.TRACTOR_SECRET ?? "").length >= 32;
