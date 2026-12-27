// A rough scheduled time for a direct flight, from the distance between two airports. Only used to pre-fill the
// arrival box; the person's ticket is always right. Eastbound is quicker (prevailing winds).
const RAD = Math.PI / 180;
const FIVE_MIN = 5 * 60000;

export function distanceKm(a, b) {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function estimateFlightMs(from, to) {
  if (!from || !to || from.code === to.code) return null;
  const east = ((to.lon - from.lon + 540) % 360) - 180 > 0;
  const hours = 0.5 + distanceKm(from, to) / (east ? 870 : 800);
  return Math.round((hours * 3600000) / FIVE_MIN) * FIVE_MIN;
}

export function estimateArrival(from, to, depart) {
  const ms = estimateFlightMs(from, to);
  return depart == null || ms == null ? null : depart + ms;
}

export function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} m`;
}
