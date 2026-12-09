import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

/**
 * Argon2id via Node's built-in implementation (node:crypto, Node ≥ 24.7), so no native addon is
 * needed. Parameters follow the OWASP Password Storage Cheat Sheet minimum for Argon2id:
 * 19 MiB memory, 2 iterations, 1 degree of parallelism. Hashes are stored as PHC strings so the
 * parameters can be raised later and old hashes still verify.
 */
const run = promisify(argon2);
export const ARGON2 = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");
const unb64 = (s: string) => Buffer.from(s, "base64");

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH)
    throw new RangeError(`Password must be ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} characters.`);
  const nonce = randomBytes(16);
  const tag = await run("argon2id", { message: password, nonce, ...ARGON2 });
  return `$argon2id$v=19$m=${ARGON2.memory},t=${ARGON2.passes},p=${ARGON2.parallelism}$${b64(nonce)}$${b64(tag)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** Constant-time comparison. Malformed or non-Argon2id hashes never verify. */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const m = stored ? PHC.exec(stored) : null;
  if (!m || password.length > MAX_PASSWORD_LENGTH) {
    // Spend comparable time so unknown accounts are not distinguishable by latency.
    await run("argon2id", { message: password.slice(0, MAX_PASSWORD_LENGTH), nonce: DUMMY_NONCE, ...ARGON2 });
    return false;
  }
  const [, memory, passes, parallelism, nonce, tag] = m;
  const expected = unb64(tag);
  const actual = await run("argon2id", {
    message: password,
    nonce: unb64(nonce),
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** True when a stored hash uses weaker parameters than the current policy. */
export function needsRehash(stored: string) {
  const m = PHC.exec(stored);
  return !m || Number(m[1]) < ARGON2.memory || Number(m[2]) < ARGON2.passes;
}

const DUMMY_NONCE = Buffer.alloc(16, 7);
