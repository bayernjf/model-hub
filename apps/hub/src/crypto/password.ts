import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

// Parameters per docs/20-unified-identity.md §6.1. Node's default maxmem is
// 32 MiB and scrypt needs ~128*N*r bytes, which at these parameters is exactly
// 32 MiB plus bookkeeping — so the default rejects the call. Raise the ceiling
// explicitly instead of lowering the cost.
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const SALT_BYTES = 16;
const MAXMEM = 64 * 1024 * 1024;

// Wrapped by hand rather than promisify(): the promisified overloads drop the
// options argument, which is exactly the one that carries maxmem.
function scrypt(
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

// Stored form: scrypt$N$r$p$<salt_b64>$<hash_b64>. The parameters travel with
// the hash so raising the cost later does not invalidate existing passwords —
// verification reads them back instead of assuming today's constants.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scrypt(password, salt, KEYLEN, {
    N,
    r: R,
    p: P,
    maxmem: MAXMEM,
  });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) {
    return false;
  }
  // The parameters come from the database, so a tampered or corrupted row must
  // not be able to turn verification into a CPU/memory denial of service.
  if (n < 2 ** 12 || n > 2 ** 17 || r < 1 || r > 16 || p < 1 || p > 4) {
    return false;
  }

  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  if (salt.length === 0 || expected.length === 0) return false;

  let derived: Buffer;
  try {
    derived = await scrypt(password, salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: MAXMEM,
    });
  } catch {
    return false;
  }
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
