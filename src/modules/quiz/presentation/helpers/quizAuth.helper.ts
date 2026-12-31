import { createHash, timingSafeEqual } from 'crypto';

/**
 * Constant-time `Authorization: Bearer <ADMIN_TOKEN>` check. Unset ADMIN_TOKEN never matches
 * (fail-closed): callers turn false into 403.
 */
export function isAdminAuthorized(authorization: string | undefined, adminToken: string | undefined): boolean {
  if (!adminToken) return false;
  const expected = createHash('sha256').update(`Bearer ${adminToken}`, 'utf-8').digest();
  const actual = createHash('sha256').update(authorization ?? '', 'utf-8').digest();
  return timingSafeEqual(actual, expected);
}
