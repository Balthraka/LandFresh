import { localParts, localDateKey, fmtClock12, zonedToUtc } from '../../engine/tz.js';

export const HOUR = 3600000;
export const DISCLAIMER = 'LandFresh gives general wellness guidance, not medical advice. The research behind it describes average people, so your body may behave differently, sometimes by hours. Ask a doctor or pharmacist before changing your sleep, light, caffeine or melatonin if you have a medical condition or a sleep disorder, take medicines, or are pregnant or breastfeeding. Take particular care with mood disorders such as bipolar disorder, epilepsy, and blood thinners (melatonin can interact with them). The plan assumes a regular routine, so it may not suit shift work or an irregular schedule. Do not drive or use machinery when drowsy. Dark sunglasses are for avoiding light, never for driving. Melatonin is prescription-only in Australia. LandFresh shows timing only and never a dose.';
export const DISCLAIMER_SHORT = 'General wellness guidance, not medical advice. Ask a doctor or pharmacist first if you have a medical condition, take medicines or are pregnant.';

const dayFmt = new Map();
export function fmtDay(tz, t) {
  let f = dayFmt.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }); dayFmt.set(tz, f); }
  return f.format(new Date(t));
}
export const fmtTime = (tz, t) => fmtClock12(tz, t);
export const dayKey = (tz, t) => localDateKey(tz, t);

// "YYYY-MM-DDTHH:mm" for a datetime-local input, shown in the airport's own zone
export function toInput(tz, utcMs) {
  if (!utcMs) return '';
  const p = localParts(tz, utcMs);
  const z = (n) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.mo)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}`;
}
export function fromInput(tz, str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(str || '');
  if (!m) return null;
  return zonedToUtc(tz, +m[1], +m[2], +m[3], +m[4], +m[5]);
}

export const DEFAULT_PROFILE = { bed: '23:00', wake: '07:00', chronotype: 'neutral', light: 'medium', caffeine: 'light', earliestAlarm: '05:30', latestBed: '01:30', workStart: '', workEnd: '', workWeekdays: true, maxAdvance: 1, maxDelay: null, melatonin: true, melatoninTiming: 'destination', homeAirport: '' };

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14);

export function tripRange(trip) {
  const legs = trip.legs || [];
  return { start: Math.min(...legs.map((l) => l.depart)), end: Math.max(...legs.map((l) => l.arrive)) };
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Plain-language text for every error code the Worker or core can send
export const ERROR_TEXT = {
  not_invited: 'This email has not been invited yet. Ask the person who runs LandFresh to add it.',
  email_not_verified: 'Google says this email is not verified, so it cannot be used.',
  account_already_linked: 'This email is already linked to a different Google account.',
  invalid_token: 'Sign-in did not work. Try again.',
  origin_not_allowed: 'This page is not allowed to talk to the LandFresh server.',
  unauthorized: 'Your session has ended. Sign in again.',
  conflict: 'This changed somewhere else. Reload to see the latest version, then try again.',
  invalid: 'Something in the form is not valid. Check the highlighted fields.',
  invalid_json: 'Something went wrong sending that. Try again.',
  invalid_nonce: 'Sign-in did not work. Try again.',
  provider_not_configured: 'Sign-in is not set up yet. Ask the person who runs LandFresh.',
  body_too_large: 'That is too much to save at once.',
  too_many_trips: 'You have reached the limit of 30 trips. Delete an old one first.',
  not_found: 'That item no longer exists.',
  network: 'Could not reach the server. Check your connection and try again.',
  server: 'Something went wrong on our side. Try again in a minute.',
  internal: 'Something went wrong on our side. Try again in a minute.',
  method_not_allowed: 'That action is not available.',
};
export const errText = (code) => ERROR_TEXT[code] || ERROR_TEXT.server;
