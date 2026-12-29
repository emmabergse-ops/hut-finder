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
    .filter((h) => !q || fold(`${h.name} ${h.region ?? ''} ${h.operator ?? ''}`).includes(q))
    .filter((h) => lo == null || (h.elevation != null && h.elevation >= lo && h.elevation < hi))
    .sort(sort === 'high' ? byEle(-1) : sort === 'low' ? byEle(1)
      : sort === 'near' && here ? (a, b) => km(a) - km(b) : byName);
}

function links(h) {
  const a = (text, href) => href && el('a', { href, textContent: text, target: /^http/.test(href) ? '_blank' : '', rel: 'noopener' });
  return el('div', { className: 'links' },
    a('Webbplats', safe(h.website)),
    a('Boka', safe(h.booking_url)),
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
  $('status').textContent = `${num(shown.length)} ${shown.length === 1 ? 'hytt' : 'hyttor'}`;
  $('list').replaceChildren(...(shown.length ? shown.map(row)
    : [el('li', { className: 'empty', textContent: huts.length
        ? 'Inga hyttor matchar. Ändra sökningen eller höjden.'
        : 'Databasen är tom. Kör "Hämta hyttor" under Actions på GitHub.' })]));
  if (!map) return;
  layer.clearLayers();
  markers.clear();
  for (const h of shown) {
    const m = L.circleMarker([h.lat, h.lon], { radius: 8, color: '#17363d', weight: 2, fillColor: h.is_sac ? '#ffd21f' : '#fff', fillOpacity: 1 });
    m.bindPopup(() => el('div', {}, el('strong', { textContent: h.name }),
      el('div', { textContent: h.elevation != null ? `${num(h.elevation)} m` : '' }), links(h)));
    m.on('click', () => {
      mark(h.id);
      document.querySelector(`.hut[data-id="${CSS.escape(h.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    });
    markers.set(h.id, m.addTo(layer));
  }
}

$('filters').addEventListener('submit', (e) => e.preventDefault());
$('filters').addEventListener('input', (e) => {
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
load().then((h) => { huts = h; render(); }).catch((e) => {
  $('status').textContent = e instanceof TypeError ? 'Ingen kontakt med databasen. Kontrollera nätet och försök igen.' : e.message;
});
