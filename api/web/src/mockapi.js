// Development-only stand-in for the Worker (same contract, in memory). Never in the production build.
import { ApiError, fireUnauthorized } from './api.js';
const db = { users: {}, trips: {}, profile: null };
const wait = (v) => new Promise((r) => setTimeout(() => r(structuredClone(v)), 20));
const base = {
  signIn: async () => wait({ token: 'mock-token', expiresAt: Date.now() + 7 * 864e5 }),
  me: async () => wait({ id: 'u1', name: 'Test User' }),
  getProfile: async () => wait(db.profile || { profile: null, version: 0 }),
  putProfile: async (profile, version) => {
    const cur = db.profile ? db.profile.version : 0;
    if (version !== cur) throw new ApiError('conflict', 409);
    db.profile = { profile, version: cur + 1 }; return wait({ version: cur + 1 });
  },
  listTrips: async () => wait(Object.values(db.trips).map((t) => ({ id: t.id, name: t.name, startUtc: t.startUtc, endUtc: t.endUtc, version: t.version }))),
  getTrip: async (id) => { if (!db.trips[id]) throw new ApiError('not_found', 404); return wait(db.trips[id]); },
  putTrip: async (id, name, data, version) => {
    const cur = db.trips[id] ? db.trips[id].version : 0;
    if (version !== cur) throw new ApiError('conflict', 409);
    const legs = data.legs || [];
    db.trips[id] = { id, name, data, version: cur + 1, startUtc: Math.min(...legs.map((l) => l.depart)), endUtc: Math.max(...legs.map((l) => l.arrive)) };
    return wait({ version: cur + 1 });
  },
  deleteTrip: async (id) => { delete db.trips[id]; return wait({ ok: true }); },
  exportAll: async () => wait({ profile: db.profile, trips: Object.values(db.trips) }),
  deleteMe: async () => { db.trips = {}; db.profile = null; return wait({ ok: true }); },
};

// Test hooks (development build only): window.__mock = { fail:{fn:code}, delay:ms, calls:{fn:n} }
const hooks = () => (window.__mock = window.__mock || { fail: {}, delay: 0, calls: {} });
export const mockApi = new Proxy(base, {
  get: (t, name) => async (...a) => {
    const h = hooks(); h.calls[name] = (h.calls[name] || 0) + 1;
    if (h.delay) await new Promise((r) => setTimeout(r, h.delay));
    const code = h.fail[name];
    if (code) { if (!h.keep) delete h.fail[name]; if (code === 'unauthorized') fireUnauthorized(); throw new ApiError(code, code === 'unauthorized' ? 401 : code === 'conflict' ? 409 : code === 'network' ? 0 : 500); }
    return t[name](...a);
  },
});
