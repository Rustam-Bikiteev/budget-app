import { createHash, randomBytes } from 'node:crypto';

const grantKey = token => createHash('sha256').update(token).digest('hex');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Single-process staging grants. A restart revokes all access.
export function createAssistantAccess({ now = Date.now } = {}) {
  const grants = new Map();
  return {
    issue({ householdId, db, purchase = false, amounts = false, ttlMs = 900_000 }) {
      if (!UUID.test(householdId) || !db || typeof purchase !== 'boolean' || typeof amounts !== 'boolean' ||
          !Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > 900_000)
        throw new TypeError('invalid assistant grant');
      const token = randomBytes(32).toString('base64url');
      const key = grantKey(token);
      const time = now();
      for (const [digest, grant] of grants)
        if (time >= grant.expires) grants.delete(digest);
      const scopes = ['read'];
      if (purchase) scopes.push('purchase');
      if (amounts) scopes.push('amounts');
      grants.set(key, { householdId, db, scopes, expires: time + ttlMs });
      return { token, revoke: () => grants.delete(key) };
    },
    authenticate(request) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get('authorization') ?? '');
      if (!match) return null;
      const key = grantKey(match[1]);
      const grant = grants.get(key);
      if (!grant) return null;
      const { expires, db, householdId, scopes } = grant;
      if (now() >= expires) {
        grants.delete(key);
        return null;
      }
      return { db, householdId, scopes: [...scopes] };
    },
  };
}
