const $ = (id) => document.getElementById(id);
const cfg = window.HYTT_CONFIG ?? {};
const collator = new Intl.Collator('sv');
let huts = [], here = null, selected = null, map = null, layer = null;
const markers = new Map();

// Sparade hyttor ligger bara i besökarens egen webbläsare.
let saved = new Set();
try { saved = new Set(JSON.parse(localStorage.getItem('hyttor') ?? '[]')); } catch {}

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const fold = (s) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const num = (n) => n.toLocaleString('sv-SE');
const km = (h) => {
  const r = Math.PI / 180, a = here;
  const s = Math.sin((h.lat - a.lat) * r / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(h.lat * r) * Math.sin((h.lon - a.lon) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(s));
};
const safe = (u) => /^https?:\/\//i.test(u ?? '') ? u : null;

async function load() {
  if (!cfg.url || !cfg.key) throw new Error('Fyll i Supabase-uppgifterna i config.js.');
  const headers = { apikey: cfg.key };
  if (cfg.key.startsWith('eyJ')) headers.Authorization = `Bearer ${cfg.key}`;
  const out = [];
  for (;;) { // Supabase ger högst 1000 rader åt gången
    const res = await fetch(`${cfg.url.replace(/\/+$/, '')}/rest/v1/huts?select=*&order=id&limit=1000&offset=${out.length}`, { headers });
    if (!res.ok) throw new Error(`Hyttorna kunde inte hämtas (fel ${res.status}). Försök igen om en stund.`);
    const page = await res.json();
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

// ---- Lediga platser ----
const API = 'https://hub.wodore.com/v1/huts/availability';
const MAX_NIGHTS = 14;
let stay = null;            // { nights: ['2027-07-10', …], byHut: Map(hut.id -> feature.properties) }
let ask = 0;
const cache = new Map();
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const people = () => Math.max(1, parseInt($('ppl').value, 10) || 1);
const say = (text) => { $('note').textContent = text; $('note').hidden = !text; };
const bookingId = (h) => h.booking_url?.match(/book-hut\/(\d+)/)?.[1];
const metres = (h, [lon, lat]) => {
  const r = Math.PI / 180;
  return 6371000 * Math.hypot((lon - h.lon) * r * Math.cos(h.lat * r), (lat - h.lat) * r);
};

// Koppla ihop på boknings-id. Saknas det: närmaste hytt inom 250 m.
function match(features) {
  const byId = new Map(features.map((f) => [String(f.properties.source_id), f]));
  const out = new Map(), used = new Set();
  for (const h of huts) {
    const f = byId.get(bookingId(h));
    if (f) { out.set(h.id, f.properties); used.add(f); }
  }
  const pairs = [];
  for (const h of huts) {
    if (bookingId(h)) continue;
    for (const f of features) {
      const m = used.has(f) ? Infinity : metres(h, f.geometry.coordinates);
      if (m < 250) pairs.push([m, h, f]);
    }
  }
  for (const [, h, f] of pairs.sort((a, b) => a[0] - b[0])) {
    if (out.has(h.id) || used.has(f)) continue;
    out.set(h.id, f.properties);
    used.add(f);
  }
  return out;
}

// Lägsta antalet lediga platser under vistelsen avgör.
function availability(h) {
  const p = stay?.byHut.get(h.id);
  if (!p) return { state: 'none', text: 'Lediga platser visas inte online. Kontakta hytten.' };
  const days = stay.nights.map((n) => p.data.find((d) => d.date === n));
  if (days.some((d) => !d || d.reservation_status !== 'possible')) {
    return { state: 'closed', text: 'Går inte att boka online de här datumen.' };
  }
  const free = Math.min(...days.map((d) => d.free));
  const self = days.some((d) => /^(selfhut|bivouac)$/.test(d.hut_type)) ? ' · obemannad då' : '';
  if (free <= 0) return { state: 'full', text: 'Fullbokad' };
  if (free < people()) return { state: 'full', text: `Bara ${num(free)} ${free === 1 ? 'plats' : 'platser'} kvar` };
  return { state: 'free', text: `${num(free)} ${free === 1 ? 'ledig plats' : 'lediga platser'}${self}` };
}

async function checkDates(changed) {
  const mine = ++ask;
  const today = iso(new Date());
  $('from').min = today;
  if (changed === 'from' && $('from').value && !($('to').value > $('from').value)) $('to').value = plus($('from').value, 1);
  $('to').min = $('from').value ? plus($('from').value, 1) : plus(today, 1);
  const from = $('from').value, to = $('to').value;
  $('clear').hidden = !from && !to;
  stay = null;
  $('free').disabled = true;
  say('');
  const stop = (text) => { say(text); render(); };
  if (!from && !to) return render();
  if (!from || !to) return stop('Välj både incheckning och utcheckning.');
  if (from < today) return stop('Incheckningen har redan passerat. Välj ett senare datum.');
  if (to <= from) return stop('Utcheckningen måste vara efter incheckningen.');
  const nights = [];
  for (let d = from; d < to && nights.length <= MAX_NIGHTS; d = plus(d, 1)) nights.push(d);
  if (nights.length > MAX_NIGHTS) return stop(`Välj högst ${MAX_NIGHTS} nätter.`);
  render();
  say('Söker lediga platser…');
  try {
    const url = `${API}/${from}.geojson?days=${nights.length}&lang=en`;
    if (!cache.has(url)) {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(res.status);
      const { features } = await res.json();
      if (!features?.length) throw new Error('tomt svar');
      cache.set(url, features);
    }
    if (mine !== ask) return;
    stay = { nights, byHut: match(cache.get(url)) };
    $('free').disabled = false;
    say('');
  } catch {
    if (mine !== ask) return;
    say('Lediga platser kunde inte hämtas just nu. Alla hyttor visas. Försök igen eller kolla via Boka.');
  }
  render();
}

function visible() {
  const q = fold($('q').value.trim());
  const [lo, hi] = $('alt').value ? $('alt').value.split('-').map(Number) : [];
  const sort = $('sort').value;
  const byName = (a, b) => collator.compare(a.name, b.name);
  const byEle = (dir) => (a, b) =>
    (a.elevation == null) - (b.elevation == null) || dir * (a.elevation - b.elevation) || byName(a, b);
  return huts
    .filter((h) => $('all').checked || h.is_sac)
    .filter((h) => !$('fav').checked || saved.has(h.id))
    .filter((h) => !stay || !$('free').checked || availability(h).state === 'free')
    .filter((h) => !q || fold(`${h.name} ${h.region ?? ''} ${h.operator ?? ''}`).includes(q))
    .filter((h) => lo == null || (h.elevation != null && h.elevation >= lo && h.elevation < hi))
    .sort(sort === 'high' ? byEle(-1) : sort === 'low' ? byEle(1)
      : sort === 'near' && here ? (a, b) => km(a) - km(b) : byName);
}

const hrsLink = (h) => {
  const p = stay?.byHut.get(h.id);
  return p?.source === 'hrs' && /^\d+$/.test(p.source_id) ? `https://www.hut-reservation.org/reservation/book-hut/${p.source_id}/wizard` : null;
};
const status = (h) => {
  if (!stay) return null;
  const a = availability(h);
  return el('p', { className: `avail ${a.state}`, textContent: a.text });
};

function links(h) {
  const a = (text, href) => href && el('a', { href, textContent: text, target: /^http/.test(href) ? '_blank' : '', rel: 'noopener' });
  return el('div', { className: 'links' },
    a('Webbplats', safe(h.website)),
    a('Boka', safe(h.booking_url) ?? hrsLink(h)),
    h.phone ? a('Ring', `tel:${h.phone.split(';')[0].replace(/[^\d+]/g, '')}`) : null,
    h.email ? a('Mejla', `mailto:${h.email.split(';')[0].trim()}`) : null);
}

function row(h) {
  const on = saved.has(h.id);
  const meta = [
    h.kind === 'shelter' && 'Obemannad',
    h.beds != null && `${h.beds} platser`,
    h.winter_beds ? `${h.winter_beds} i vinterrum` : null,
    here && $('sort').value === 'near' && `${num(Math.round(km(h)))} km bort`,
    h.region,
  ].filter(Boolean).join(' · ');
  const star = el('button', { className: 'star', type: 'button', textContent: on ? '★' : '☆' });
  star.setAttribute('aria-pressed', on);
  star.setAttribute('aria-label', `Spara ${h.name}`);
  star.onclick = () => {
    saved.has(h.id) ? saved.delete(h.id) : saved.add(h.id);
    try { localStorage.setItem('hyttor', JSON.stringify([...saved])); } catch {}
    if ($('fav').checked) return render();
    const now = saved.has(h.id);
    star.textContent = now ? '★' : '☆';
    star.setAttribute('aria-pressed', now);
  };
  const li = el('li', { className: 'hut' + (h.id === selected ? ' on' : '') },
    el('div', { className: 'ele' }, h.elevation != null ? num(h.elevation) : '–', h.elevation != null ? el('small', { textContent: ' m' }) : null),
    el('div', {},
      el('button', { className: 'name', type: 'button', textContent: h.name, title: 'Visa på kartan', onclick: () => show(h) }),
      status(h),
      meta ? el('p', { className: 'meta', textContent: meta }) : null,
      links(h)),
    star);
  li.dataset.id = h.id;
  return li;
}

function mark(id) {
  selected = id;
  document.querySelectorAll('.hut').forEach((n) => n.classList.toggle('on', n.dataset.id === id));
}

function show(h) {
  mark(h.id);
  if (!map) return;
  setView('map');
  map.setView([h.lat, h.lon], Math.max(map.getZoom(), 12));
  markers.get(h.id)?.openPopup();
}

function setView(v) {
  document.body.dataset.view = v;
  $('toggle').textContent = v === 'map' ? 'Visa lista' : 'Visa karta';
  map?.invalidateSize();
}

function render() {
  const shown = visible();
  $('status').textContent = `${num(shown.length)} ${shown.length === 1 ? 'hytt' : 'hyttor'}${stay && $('free').checked ? ' med plats' : ''}`;
  $('list').replaceChildren(...(shown.length ? shown.map(row)
    : [el('li', { className: 'empty', textContent: huts.length
        ? (stay && $('free').checked ? 'Ingen hytt har plats. Prova andra datum, eller bocka ur "Bara med plats".'
          : 'Inga hyttor matchar. Ändra sökningen eller höjden.')
        : 'Databasen är tom. Kör "Hämta hyttor" under Actions på GitHub.' })]));
  if (!map) return;
  layer.clearLayers();
  markers.clear();
  for (const h of shown) {
    const m = L.circleMarker([h.lat, h.lon], { radius: 8, color: '#17363d', weight: 2, fillColor: (stay ? availability(h).state === 'free' : h.is_sac) ? '#ffd21f' : '#fff', fillOpacity: 1 });
    m.bindPopup(() => el('div', {}, el('strong', { textContent: h.name }),
      el('div', { textContent: h.elevation != null ? `${num(h.elevation)} m` : '' }), status(h) ?? '', links(h)));
    m.on('click', () => {
      mark(h.id);
      document.querySelector(`.hut[data-id="${CSS.escape(h.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    });
    markers.set(h.id, m.addTo(layer));
  }
}

$('filters').addEventListener('submit', (e) => e.preventDefault());
$('clear').onclick = () => { $('from').value = $('to').value = ''; checkDates(); };
$('filters').addEventListener('input', (e) => {
  if (e.target.id === 'from' || e.target.id === 'to') return checkDates(e.target.id);
  if (e.target.id !== 'sort' || $('sort').value !== 'near' || here) return render();
  $('status').textContent = 'Hämtar din position…';
  const fail = () => { $('sort').value = 'name'; render(); $('status').textContent += '. Din position kunde inte hämtas.'; };
  if (!navigator.geolocation) return fail();
  navigator.geolocation.getCurrentPosition(
    (p) => { here = { lat: p.coords.latitude, lon: p.coords.longitude }; render(); }, fail, { timeout: 10000 });
});
$('toggle').onclick = () => setView(document.body.dataset.view === 'map' ? 'list' : 'map');

if (window.L) {
  map = L.map('map').setView([46.75, 8.4], 8);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
}
load().then((h) => { huts = h; return checkDates(); }).catch((e) => {
  $('status').textContent = e instanceof TypeError ? 'Ingen kontakt med databasen. Kontrollera nätet och försök igen.' : e.message;
});
