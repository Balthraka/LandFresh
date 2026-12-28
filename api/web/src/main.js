import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { api as realApi, CONFIG, session, setUnauthorizedHandler, ApiError } from './api.js';
import { createSaver } from './saver.js';
import { html, TripEditor, TripView, TripList, ProfileForm, AccountPanel, Disclaimer, HowItWorks, planTrip, decisionsOf } from './views.js';
import { DEFAULT_PROFILE, newId, tripRange, download, errText } from './util.js';

/* global __MOCK__ */
let api = realApi;
const ready = (async () => { if (typeof __MOCK__ !== 'undefined' && __MOCK__) { api = (await import('./mockapi.js')).mockApi; } })();

function loadGsi() {
  return new Promise((res, rej) => {
    if (window.google && window.google.accounts && window.google.accounts.id) return res();
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('blocked')); document.head.appendChild(s);
  });
}

function SignIn({ message, onDone }) {
  const box = useRef(null); const [err, setErr] = useState(message || null); const [busy, setBusy] = useState(false);
  const mock = typeof __MOCK__ !== 'undefined' && __MOCK__;
  const handle = useCallback(async (credential) => {
    setBusy(true); setErr(null);
    try { const r = await api.signIn(credential); session.set({ token: r.token }); onDone(); }
    catch (e) { setErr(errText(e.code)); setBusy(false); }
  }, [onDone]);
  useEffect(() => {
    if (mock) return;
    let dead = false;
    loadGsi().then(() => {
      if (dead || !box.current) return;
      window.google.accounts.id.initialize({ client_id: CONFIG.googleClientId, callback: (r) => handle(r.credential), ux_mode: 'popup' });
      window.google.accounts.id.renderButton(box.current, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', width: 280 });
    }).catch(() => setErr('Google sign-in could not load. A content blocker may be stopping it. Allow accounts.google.com and reload.'));
    return () => { dead = true; };
  }, [handle, mock]);
  return html`<main className="signin">
    <${Mark} full=${true} className="signmark" />
    <h1>LandFresh</h1>
    <p className="lede">Arrive fresh. A jet lag plan for your sleep, light and caffeine, built around your flights.</p>
    <div className="signbox">
      ${mock ? html`<button className="primary" onClick=${() => handle('dev')}>Continue (development build)</button>` : html`<div ref=${box} aria-label="Sign in with Google"></div>`}
      ${busy ? html`<p className="hint">Signing in…</p>` : null}
      ${err ? html`<p className="err" role="alert">${err}</p>` : null}
      <p className="hint">LandFresh is invite-only. Sign in with the Google account that was invited.</p>
    </div>
    <${Disclaimer} full=${true} />
    <p className="legal"><a href=${CONFIG.legalUrl} target="_blank" rel="noopener noreferrer">About and privacy</a></p>
  </main>`;
}

// The logo. Same geometry as web/icons: the contrail shows at 40px and up, and is left off below that.
// LINE from the asset files is currentColor here, so the mark follows the text colour in light and dark.
const MARK_DISC = 'M 102 240 A 154 154 0 1 0 410 240 A 154 154 0 1 0 102 240 Z';
const MARK_BAR = 'M 100 348 H 412';
const MARK_TRAIL = 'M 74.1 199.0 L 80.4 201.8 L 86.9 204.5 L 93.6 207.0 L 100.4 209.4 L 107.4 211.7 L 114.5 213.8 L 121.7 215.9 L 128.9 217.8 L 136.3 219.6 L 143.7 221.4 L 151.1 223.0 L 158.6 224.6 L 166.0 226.0 L 173.5 227.4 L 180.9 228.7 L 188.3 229.9 L 189.9 222.1 L 182.8 220.2 L 175.6 218.1 L 168.4 216.1 L 161.3 213.9 L 154.1 211.7 L 147.0 209.3 L 140.0 206.9 L 133.1 204.4 L 126.3 201.9 L 119.6 199.2 L 113.1 196.4 L 106.7 193.6 L 100.6 190.7 L 94.6 187.6 L 88.9 184.5 L 83.5 181.3 Z';
const MARK_PLANE = 'M 393.9 269.5 L 378.4 273.1 L 354.3 270.9 L 326.0 265.9 L 270.9 317.0 L 257.8 314.2 L 285.4 258.2 L 252.9 249.4 L 231.3 263.4 L 221.0 261.2 L 229.7 243.4 L 217.8 239.0 L 214.5 231.4 L 220.6 225.8 L 233.2 226.5 L 232.5 206.8 L 242.9 209.0 L 256.9 230.6 L 290.2 235.7 L 287.7 173.4 L 300.9 176.1 L 330.4 245.2 L 358.3 252.2 L 381.2 260.0 Z';
const Mark = ({ full = false, className = 'mark' }) => html`<span className=${className} aria-hidden="true"><svg viewBox="0 0 512 512" focusable="false"><path d=${MARK_DISC} fill="#f2a600" /><path d=${MARK_BAR} fill="none" stroke="currentColor" stroke-width="30" stroke-linecap="round" />${full ? html`<path d=${MARK_TRAIL} fill="currentColor" />` : null}<path d=${MARK_PLANE} fill="currentColor" /></svg></span>`;

function useSaver(putFn, onState) { const ref = useRef(null); if (!ref.current) ref.current = createSaver(putFn, onState); return ref.current; }

function App() {
  const [phase, setPhase] = useState('boot'); const [msg, setMsg] = useState(null);
  const [view, setView] = useState({ name: 'trips' });
  const [profile, setProfile] = useState(null); const [profileVersion, setProfileVersion] = useState(0);
  const [trips, setTrips] = useState([]); const [tripsState, setTripsState] = useState({ loading: true, error: null });
  const [trip, setTrip] = useState(null); const [busy, setBusy] = useState(false); const [formErr, setFormErr] = useState(null);
  const [saveState, setSaveState] = useState(''); const [profState, setProfState] = useState('');
  const draftRef = useRef({});   // unsaved trip-editor forms, by view; a ref so typing does not re-render the app
  const tripSaver = useRef(null);

  const signOut = useCallback((why) => { session.clear(); setTrip(null); setProfile(null); setPhase('signin'); setMsg(why || null); }, []);
  useEffect(() => { setUnauthorizedHandler(() => signOut('Your session has ended. Sign in again.')); }, [signOut]);

  const loadAll = useCallback(async () => {
    setTripsState({ loading: true, error: null });
    try {
      const [p, t] = await Promise.all([api.getProfile(), api.listTrips()]);
      setProfile(p.profile ? { ...DEFAULT_PROFILE, ...p.profile } : null); setProfileVersion(p.version || 0);
      setTrips(t); setTripsState({ loading: false, error: null });
      if (!p.profile) setView({ name: 'profile' });
    } catch (e) { if (e.code !== 'unauthorized') setTripsState({ loading: false, error: errText(e.code) }); }
  }, []);

  useEffect(() => {
    (async () => {
      await ready;
      if (!session.get()) return setPhase('signin');
      try { await api.me(); setPhase('app'); loadAll(); } catch (e) { if (e.code === 'network' || e.code === 'server') { setPhase('app'); loadAll(); } else { signOut(e.code === 'unauthorized' ? 'Your session has ended. Sign in again.' : null); } }
    })();
  }, [loadAll, signOut]);

  const openTrip = useCallback(async (id) => {
    setBusy(true); setFormErr(null);
    try {
      const r = await api.getTrip(id);
      const tr = { id: r.id, name: r.name, ...r.data, version: r.version };
      tripSaver.current = createSaver((body, v) => api.putTrip(tr.id, body.name, body.data, v ?? tr.version), (s) => setSaveState(s.status));
      tripSaver.current.setVersion(r.version); setTrip(tr); setView({ name: 'trip', id });
    } catch (e) { setTripsState((s) => ({ ...s, error: errText(e.code) })); }
    setBusy(false);
  }, []);

  const dataOf = (t) => ({ legs: t.legs, startEarlyDays: t.startEarlyDays, shortTrip: t.shortTrip, holiday: !!t.holiday, decisions: t.decisions || [], missed: t.missed || [], done: t.done || [] });
  const saveTrip = useCallback((t) => { setTrip(t); return tripSaver.current.save({ name: t.name, data: dataOf(t) }); }, []);

  const createTrip = async (t) => {
    setBusy(true); setFormErr(null);
    try {
      const { plan } = planTrip({ ...t }, profile, Date.now(), true);
      const id = newId(); const full = { ...t, id, decisions: decisionsOf(plan), missed: [], done: [] };
      const r = await api.putTrip(id, full.name, dataOf(full), 0);
      const { start, end } = tripRange(full);
      setTrips((l) => [...l, { id, name: full.name, startUtc: start, endUtc: end, version: r.version }]);
      tripSaver.current = createSaver((body, v) => api.putTrip(id, body.name, body.data, v ?? r.version), (s) => setSaveState(s.status));
      tripSaver.current.setVersion(r.version); draftRef.current.new = null; setTrip({ ...full, version: r.version }); setView({ name: 'trip', id });
    } catch (e) { setFormErr(e.message && !e.code ? `This trip could not be planned: ${e.message}` : errText(e.code)); }
    setBusy(false);
  };
  const updateTrip = async (t) => {
    setBusy(true); setFormErr(null);
    try {
      const next = { ...trip, ...t, missed: [], done: trip.done || [] };
      const { plan } = planTrip(next, profile, Date.now(), false);
      next.decisions = decisionsOf(plan);
      await saveTrip(next); draftRef.current['e:' + next.id] = null; setTrips((l) => l.map((x) => (x.id === next.id ? { ...x, name: next.name, ...(() => { const r = tripRange(next); return { startUtc: r.start, endUtc: r.end }; })() } : x)));
      setView({ name: 'trip', id: next.id });
    } catch (e) { setFormErr(e.message && !e.code ? `This trip could not be planned: ${e.message}` : errText(e.code)); }
    setBusy(false);
  };
  const onChangeTrip = useCallback((next, recompute) => {
    let out = next;
    if (recompute) { try { const { plan } = planTrip(next, profile, Date.now(), false); out = { ...next, decisions: decisionsOf(plan) }; } catch { /* keep the old decisions */ } }
    saveTrip(out).catch(() => {});
  }, [profile, saveTrip]);
  const deleteTrip = async () => {
    try { await api.deleteTrip(trip.id); setTrips((l) => l.filter((x) => x.id !== trip.id)); setTrip(null); setView({ name: 'trips' }); }
    catch (e) { setFormErr(errText(e.code)); }
  };

  const saveProfile = async (p) => {
    setProfState('saving'); setFormErr(null);
    try { const r = await api.putProfile(p, profileVersion); setProfile(p); setProfileVersion(r.version); setProfState('saved'); if (view.name === 'profile' && trips.length === 0 && !profile) setView({ name: 'trips' }); }
    catch (e) { setProfState(''); setFormErr(errText(e.code)); }
  };
  const doExport = async () => { try { const d = await api.exportAll(); download('landfresh-my-data.json', JSON.stringify(d, null, 2), 'application/json'); } catch (e) { setFormErr(errText(e.code)); } };
  const doDelete = async () => { setBusy(true); setFormErr(null); try { await api.deleteMe(); signOut('Your data has been deleted.'); } catch (e) { setFormErr(errText(e.code)); } setBusy(false); };

  if (phase === 'boot') return html`<main className="signin"><h1>LandFresh</h1><p className="hint">Loading…</p></main>`;
  if (phase === 'signin') return html`<${SignIn} message=${msg} onDone=${() => { setMsg(null); setPhase('app'); loadAll(); }} />`;

  const now = Date.now();
  const active = [...trips].filter((t) => t.endUtc > now - 3 * 864e5).sort((a, b) => a.startUtc - b.startUtc)[0];
  const tab = view.name === 'how' ? 'how' : view.name === 'profile' ? 'profile' : view.name === 'now' || (view.name === 'trip' && active && view.id === active.id) ? 'now' : 'trips';
  let body;
  if (view.name === 'how') body = html`<${HowItWorks} />`;
  else if (view.name === 'profile') body = html`<div><${ProfileForm} profile=${profile || DEFAULT_PROFILE} isNew=${!profile} onSave=${saveProfile} saveState=${profState} error=${formErr} />${profile ? html`<${AccountPanel} onExport=${doExport} onDelete=${doDelete} onSignOut=${() => signOut()} busy=${busy} error=${formErr} />` : null}<${Disclaimer} /></div>`;
  else if (view.name === 'new') body = profile ? html`<${TripEditor} initial=${draftRef.current.new || undefined} profile=${profile} busy=${busy} error=${formErr} onDraft=${(d) => { draftRef.current.new = d; }} onCancel=${() => { draftRef.current.new = null; setView({ name: 'trips' }); }} onSave=${createTrip} />` : null;
  else if (view.name === 'edit') body = html`<${TripEditor} initial=${draftRef.current['e:' + trip.id] || trip} profile=${profile} busy=${busy} error=${formErr} onDraft=${(d) => { draftRef.current['e:' + trip.id] = d; }} onCancel=${() => { draftRef.current['e:' + trip.id] = null; setView({ name: 'trip', id: trip.id }); }} onSave=${updateTrip} />`;
  else if (view.name === 'trip' && trip) body = html`<${TripView} trip=${trip} profile=${profile} saveState=${saveState} onBack=${() => { setTrip(null); setView({ name: 'trips' }); }} onEdit=${() => setView({ name: 'edit' })} onDelete=${deleteTrip} onChangeTrip=${onChangeTrip} />`;
  else if (view.name === 'now') body = active ? html`<div className="empty"><p>${active.name}</p><button className="primary" onClick=${() => openTrip(active.id)}>Open ${active.name}</button></div>` : html`<div className="empty"><p><b>Nothing planned right now.</b></p><p className="hint">Add a trip to see what to do now.</p><button className="primary" onClick=${() => setView({ name: 'new' })}>New trip</button></div>`;
  else body = html`<${TripList} trips=${trips} loading=${tripsState.loading} loadError=${tripsState.error} onRetry=${loadAll} onOpen=${openTrip} onNew=${() => { setFormErr(null); setView({ name: profile ? 'new' : 'profile' }); }} />`;
  return html`<div className="app">
    <header><span className="brandrow"><${Mark} full=${true} /><span className="brand">LandFresh</span></span></header>
    <main id="main">${busy && view.name === 'trips' ? html`<p className="hint">Opening…</p>` : body}</main>
    <nav className="tabs" aria-label="Main">
      <button className=${tab === 'now' ? 'on' : ''} onClick=${() => { if (active) openTrip(active.id); else setView({ name: 'now' }); }}>Now</button>
      <button className=${tab === 'trips' ? 'on' : ''} onClick=${() => { setTrip(null); setView({ name: 'trips' }); }}>Trips</button>
      <button className=${tab === 'profile' ? 'on' : ''} onClick=${() => { setFormErr(null); setView({ name: 'profile' }); }}>Profile</button>
      <button className=${tab === 'how' ? 'on' : ''} onClick=${() => setView({ name: 'how' })}>How</button>
    </nav>
  </div>`;
}

createRoot(document.getElementById('root')).render(React.createElement(App));
