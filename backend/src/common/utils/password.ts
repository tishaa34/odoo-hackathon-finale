import bcrypt from 'bcryptjs';
import { env } from '../../config/env';

/**
 * Passwords are stored as bcrypt hashes only. The plaintext never leaves the
 * request handler and is never logged (see the logger redaction list).
 */
export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, env.BCRYPT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
