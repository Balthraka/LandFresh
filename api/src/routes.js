import { login, logout } from '../core/index.js';
import { bad, json, readJson, nowMs } from './util.js';
import { isTripId, normaliseProfile, normaliseTrip, normaliseVersion } from './validate.js';
import { deleteAccountStatements, deleteTrip, exportAll, listTrips, readProfile, readTrip, writeProfile, writeTrip } from './store.js';
import { HttpError } from './util.js';

const notFound = () => new HttpError(404, 'not_found');

// ── Account ─────────────────────────────────────────────────────────────────────────
// Sign-in (/auth/*) and /me/logout are the core's handlers; they are wired up in the route table below.
const getMe = async ({ session, naming }) => json({ user: { id: session.userId, email: session.email, [naming.field]: session.name } });

async function deleteMe({ env, session }) {
  await env.DB.batch(deleteAccountStatements(env.DB, session.userId));
  return json({ deleted: true });
}

// ── Profile ─────────────────────────────────────────────────────────────────────────
const getProfile = async ({ env, session }) => json(await readProfile(env.DB, session.userId));

async function putProfile({ req, env, session }) {
  const body = await readJson(req, 4_000);
  const profile = normaliseProfile(body.profile);
  const version = normaliseVersion(body.version);
  return json({ version: await writeProfile(env.DB, session.userId, profile, version, nowMs()) });
}

// ── Trips ───────────────────────────────────────────────────────────────────────────
const getTrips = async ({ env, session }) => json(await listTrips(env.DB, session.userId));

async function getTrip({ env, session, params }) {
  if (!isTripId(params.id)) throw notFound();
  const t = await readTrip(env.DB, session.userId, params.id);
  if (!t) throw notFound();
  return json(t);
}

async function putTrip({ req, env, session, params }) {
  if (!isTripId(params.id)) throw bad('invalid', 'id');
  const body = await readJson(req, 60_000);
  const trip = normaliseTrip(body);
  const version = normaliseVersion(body.version);
  return json({ version: await writeTrip(env.DB, session.userId, params.id, trip, version, nowMs()) });
}

async function removeTrip({ env, session, params, url }) {
  if (!isTripId(params.id)) throw notFound();
  const raw = url.searchParams.get('version');
  await deleteTrip(env.DB, session.userId, params.id, raw == null ? null : normaliseVersion(Number(raw)));
  return json({ deleted: true });
}

const getExport = async ({ env, session }) => json({ exportedAt: new Date().toISOString(), user: { email: session.email, name: session.name }, ...(await exportAll(env.DB, session.userId)) });

// ── The route table ─────────────────────────────────────────────────────────────────
// A route's `guard` is a name: `public` (no token) is allowed only for /auth/* (a test enforces it); every other route
// uses `user`, the core's sign-in check. createApp refuses to start if a route names a guard that does not exist.
// LandFresh is Google sign-in only, so there is no /auth/microsoft route.
export const routes = [
  { method: 'POST', path: '/auth/google', guard: 'public', handler: c => login('google', c) },

  { method: 'GET', path: '/me', guard: 'user', handler: getMe },
  { method: 'DELETE', path: '/me', guard: 'user', handler: deleteMe },
  { method: 'POST', path: '/me/logout', guard: 'user', handler: logout },

  { method: 'GET', path: '/profile', guard: 'user', handler: getProfile },
  { method: 'PUT', path: '/profile', guard: 'user', handler: putProfile },

  { method: 'GET', path: '/trips', guard: 'user', handler: getTrips },
  { method: 'GET', path: '/trips/:id', guard: 'user', handler: getTrip },
  { method: 'PUT', path: '/trips/:id', guard: 'user', handler: putTrip },
  { method: 'DELETE', path: '/trips/:id', guard: 'user', handler: removeTrip },

  { method: 'GET', path: '/export', guard: 'user', handler: getExport },
];
