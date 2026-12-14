/**
 * Monotonic server version helpers for visits.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */

const MAX_SQL_BIGINT = 9_223_372_036_854_775_807n;
const versionPattern = /^(0|[1-9][0-9]*)$/;

export function parseVersion(value: string | null): bigint | null {
  if (value === null) return null;
  if (!versionPattern.test(value)) return null;
  const version = BigInt(value);
  return version <= MAX_SQL_BIGINT ? version : null;
}

export function nextVersion(current: bigint | null): string {
  const next = (current ?? 0n) + 1n;
  if (next > MAX_SQL_BIGINT) throw new RangeError("Version capacity exceeded");
  return next.toString();
}
