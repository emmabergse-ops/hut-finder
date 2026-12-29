// Gör om OpenStreetMap-objekt till rader i tabellen huts.
const int = (v) => {
  const m = String(v ?? '').match(/^\s*(\d+)/);
  return m ? Number(m[1]) : null;
};
const link = (v) => {
  if (!v) return null;
  let s = v.split(';')[0].trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
};

export function isSac(t) {
  const who = [t.operator, t.owner, t.name, t.alt_name, t.official_name].filter(Boolean).join(' | ');
  return /(^|[^\p{L}])(SAC|CAS)([^\p{L}]|$)/u.test(who)
    || /schweizer(ischer)? alpen-?\s?club|club alpin suisse|club alpino svizzero|swiss alpine club/i.test(who);
}

export function toHut(el) {
  const t = el.tags ?? {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (!t.name || lat == null || lon == null) return null;
  return {
    id: `${el.type}/${el.id}`,
    name: t.name,
    is_sac: isSac(t),
    kind: t.tourism === 'wilderness_hut' ? 'shelter' : 'hut',
    lat, lon,
    elevation: int(t.ele),
    beds: int(t.capacity) ?? int(t.beds),
    winter_beds: int(t['capacity:winter_room']),
    operator: t.operator ?? null,
    region: t.reg_name ?? null,
    phone: t.phone ?? t['contact:phone'] ?? null,
    email: t.email ?? t['contact:email'] ?? null,
    website: link(t.website ?? t['contact:website'] ?? t.url),
    booking_url: link(t['reservation:website']),
  };
}

const metres = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  return Math.hypot(x, (b.lat - a.lat) * r) * 6371000;
};
const plain = (s) => s.toLowerCase().replace(/\b(sac|cas)\b/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const filled = (h) => Object.values(h).filter((v) => v != null).length;

// Samma hytt kan finnas både som punkt och byggnad. Behåll den med mest information.
export function dedupe(huts) {
  const out = [];
  for (const h of [...huts].sort((a, b) => filled(b) - filled(a))) {
    const twin = out.find((o) => plain(o.name) === plain(h.name) && metres(o, h) < 300);
    if (!twin) { out.push({ ...h }); continue; }
    for (const k of Object.keys(h)) twin[k] ??= h[k];
    twin.is_sac ||= h.is_sac;
  }
  return out;
}
