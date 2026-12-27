// Talks to the LandFresh Worker. The sign-in call and token handling follow core v2.
const STORE = 'landfresh.session.v1';           // per-app key: every app on github.io shares one origin
export const CONFIG = { api: '__API_BASE__', googleClientId: '__GOOGLE_CLIENT_ID__', legalUrl: '__LEGAL_URL__' };   // the three placeholders are filled by scripts/set-page-config.mjs

export class ApiError extends Error { constructor(code, status) { super(code); this.code = code; this.status = status; } }

export const session = {
  get() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; } },
  set(s) { try { localStorage.setItem(STORE, JSON.stringify(s)); } catch { /* storage may be blocked */ } },
  clear() { try { localStorage.removeItem(STORE); } catch { /* ignore */ } },
};

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };
export const fireUnauthorized = () => onUnauthorized();

async function request(method, path, body, opts = {}) {
  const s = session.get();
  let res;
  try {
    res = await fetch(CONFIG.api + path, {
      method, keepalive: !!opts.keepalive,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(s && s.token ? { authorization: `Bearer ${s.token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError('network', 0); }
  let json = null; try { json = await res.json(); } catch { /* empty body */ }
  if (res.status === 401 && path !== '/auth/google') { onUnauthorized(); throw new ApiError('unauthorized', 401); }
  if (!res.ok) throw new ApiError((json && json.error) || (res.status >= 500 ? 'server' : 'invalid'), res.status);
  return json;
}

export const api = {
  signIn: (idToken, nonce) => request('POST', '/auth/google', { idToken, ...(nonce ? { nonce } : {}) }),
  me: () => request('GET', '/me'),
  getProfile: () => request('GET', '/profile'),
  putProfile: (profile, version) => request('PUT', '/profile', { profile, version }),
  listTrips: () => request('GET', '/trips'),
  getTrip: (id) => request('GET', `/trips/${encodeURIComponent(id)}`),
  putTrip: (id, name, data, version) => request('PUT', `/trips/${encodeURIComponent(id)}`, { name, data, version }),
  deleteTrip: (id) => request('DELETE', `/trips/${encodeURIComponent(id)}`),
  exportAll: () => request('GET', '/export'),
  deleteMe: () => request('DELETE', '/me'),
};
