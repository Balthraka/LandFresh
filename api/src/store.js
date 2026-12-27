// All D1 statements for LandFresh data. Every statement filters by user_id first, and the user id only ever comes from
// the verified session, never from the request.
import { bad, conflict } from './util.js';
import { MAX_TRIPS } from './validate.js';

const isClash = e => /UNIQUE constraint failed|PRIMARY KEY/i.test(String(e && e.message));

// ── Profile (one row per user) ──────────────────────────────────────────────────────
export async function readProfile(db, userId) {
  const r = await db.prepare('SELECT data, version FROM profiles WHERE user_id = ?1').bind(userId).first();
  return r ? { profile: JSON.parse(r.data), version: r.version } : { profile: null, version: 0 };
}

// version 0 = first save (an insert; a row that already exists is a stale edit); otherwise the stored version must match.
export async function writeProfile(db, userId, profile, version, t) {
  const data = JSON.stringify(profile);
  if (version === 0) {
    try { await db.prepare('INSERT INTO profiles (user_id, data, version, updated_at) VALUES (?1, ?2, 1, ?3)').bind(userId, data, t).run(); }
    catch (e) { if (isClash(e)) throw conflict('conflict'); throw e; }
    return 1;
  }
  const r = await db.prepare('UPDATE profiles SET data = ?2, version = version + 1, updated_at = ?3 WHERE user_id = ?1 AND version = ?4')
    .bind(userId, data, t, version).run();
  if (!r.meta.changes) throw conflict('conflict');
  return version + 1;
}

// ── Trips ───────────────────────────────────────────────────────────────────────────
export async function listTrips(db, userId) {
  const r = await db.prepare('SELECT id, name, start_utc, end_utc, version FROM trips WHERE user_id = ?1 ORDER BY start_utc, id').bind(userId).all();
  return r.results.map(x => ({ id: x.id, name: x.name, startUtc: x.start_utc, endUtc: x.end_utc, version: x.version }));
}

export async function readTrip(db, userId, id) {
  const r = await db.prepare('SELECT id, name, data, version, start_utc, end_utc FROM trips WHERE user_id = ?1 AND id = ?2').bind(userId, id).first();
  if (!r) return null;
  return { id: r.id, name: r.name, data: JSON.parse(r.data), version: r.version, startUtc: r.start_utc, endUtc: r.end_utc };
}

// version 0 = a new trip (refused once the user holds MAX_TRIPS); otherwise the stored version must match.
export async function writeTrip(db, userId, id, trip, version, t) {
  const data = JSON.stringify(trip.data);
  if (version === 0) {
    let r;
    try {
      r = await db.prepare(`INSERT INTO trips (user_id, id, name, start_utc, end_utc, data, version, created_at, updated_at)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7 WHERE (SELECT count(*) FROM trips WHERE user_id = ?1) < ?8`)
        .bind(userId, id, trip.name, trip.startUtc, trip.endUtc, data, t, MAX_TRIPS).run();
    } catch (e) { if (isClash(e)) throw conflict('conflict'); throw e; }
    if (!r.meta.changes) throw bad('too_many_trips');
    return 1;
  }
  const r = await db.prepare(`UPDATE trips SET name = ?3, start_utc = ?4, end_utc = ?5, data = ?6, version = version + 1, updated_at = ?7
      WHERE user_id = ?1 AND id = ?2 AND version = ?8`)
    .bind(userId, id, trip.name, trip.startUtc, trip.endUtc, data, t, version).run();
  if (!r.meta.changes) throw conflict('conflict');
  return version + 1;
}

export async function deleteTrip(db, userId, id, version) {
  const r = await db.prepare('DELETE FROM trips WHERE user_id = ?1 AND id = ?2 AND (?3 IS NULL OR version = ?3)').bind(userId, id, version).run();
  if (!r.meta.changes && version !== null) throw conflict('conflict');
}

// ── Export and delete-my-data ───────────────────────────────────────────────────────
export async function exportAll(db, userId) {
  const [p, t] = await db.batch([
    db.prepare('SELECT data, version, updated_at FROM profiles WHERE user_id = ?1').bind(userId),
    db.prepare('SELECT id, name, data, version, start_utc, end_utc, created_at, updated_at FROM trips WHERE user_id = ?1 ORDER BY start_utc, id').bind(userId),
  ]);
  const row = p.results[0];
  return {
    profile: row ? { ...JSON.parse(row.data), version: row.version } : null,
    trips: t.results.map(x => ({ id: x.id, name: x.name, ...JSON.parse(x.data), version: x.version, createdAt: x.created_at, updatedAt: x.updated_at })),
  };
}

// One atomic batch: every row this app holds for the user, then the user. Nothing in any other app is touched.
export function deleteAccountStatements(db, userId) {
  return [
    db.prepare('DELETE FROM trips WHERE user_id = ?1').bind(userId),
    db.prepare('DELETE FROM profiles WHERE user_id = ?1').bind(userId),
    db.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(userId),
    db.prepare('DELETE FROM identities WHERE user_id = ?1').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?1').bind(userId),
  ];
}
