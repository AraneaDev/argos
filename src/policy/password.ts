import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface Verifier {
  salt: string;
  digest: string;
}

/** Different random salts and domains even if a human reuses a password. */
export async function derive(
  domain: 'management' | 'vault' | 'storage',
  password: unknown,
  salt: string
) {
  if (
    typeof password !== 'string' ||
    !password.length ||
    password.length > 1024 ||
    /[\uD800-\uDFFF]/u.test(password) ||
    !/^[a-f0-9]{32}$/.test(salt)
  )
    throw Error('Invalid challenge');
  const bytes = Buffer.from(password);
  try {
    return await new Promise<Buffer>((resolve, reject) =>
      scrypt(
        bytes,
        'argos:' + domain + ':' + salt,
        32,
        { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
        (error, result) => (error ? reject(error) : resolve(result))
      )
    );
  } finally {
    bytes.fill(0);
  }
}

/** Persist only the salted verifier. */
export async function enroll(password: unknown): Promise<Verifier> {
  const salt = randomBytes(16).toString('hex');
  const key = await derive('management', password, salt);
  try {
    return { salt, digest: key.toString('hex') };
  } finally {
    key.fill(0);
  }
}

/** Compare fixed-size derived keys without short-circuiting. */
export async function verify(password: unknown, verifier: Verifier) {
  const key = await derive('management', password, verifier.salt);
  try {
    if (!timingSafeEqual(key, Buffer.from(verifier.digest, 'hex')))
      throw Error('Authentication failed');
  } finally {
    key.fill(0);
  }
}
