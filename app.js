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
    const url = `${cfg.url.replace(/\/+$/, '')}/functions/v1/availability?from=${from}&days=${nights.length}`;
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

// ---- Turer i närheten (Camptocamp, CC BY-SA 3.0) ----
const C2C = 'https://api.camptocamp.org/routes';
const TOUR_KM = 5;
const KINDS = [
  // [aktivitet, namn, grupp, graderingsfält]
  ['hiking', 'Vandring', 'Vandring', ['hiking_rating']],
  ['snow_ice_mixed', 'Alpin tur, snö och is', 'Alpint', ['global_rating']],
  ['mountain_climbing', 'Alpin klättring', 'Alpint', ['global_rating', 'rock_free_rating']],
  ['skitouring', 'Skidtur', 'Skidtur', ['ski_rating', 'labande_global_rating']],
  ['snowshoeing', 'Snöskotur', 'Snösko', ['snowshoe_rating']],
  ['via_ferrata', 'Via ferrata', 'Via ferrata', ['via_ferrata_rating']],
  ['rock_climbing', 'Klippklättring', 'Klättring', ['rock_free_rating']],
];
const WORDS = {
  T1: 'lätt vandring', T2: 'bergsvandring', T3: 'krävande bergsvandring',
  T4: 'alpin vandring', T5: 'krävande alpin vandring', T6: 'svår alpin vandring',
  F: 'lätt', PD: 'måttligt svår', AD: 'ganska svår', D: 'svår', TD: 'mycket svår', ED: 'extremt svår',
  K1: 'lätt', K2: 'måttlig', K3: 'ganska svår', K4: 'svår', K5: 'mycket svår', K6: 'extremt svår',
  R1: 'lätt', R2: 'måttlig', R3: 'krävande', R4: 'svår', R5: 'mycket svår',
  1: 'lätt', 2: 'måttlig', 3: 'krävande', 4: 'mycket brant', 5: 'extremt brant',
};
const tours = new Map();      // hytt-id -> löfte om turer
const openTours = new Set();  // hytter med listan utfälld

async function c2c(box, filter) {
  const out = [];
  for (;;) { // högst 100 åt gången, och högst 300 totalt
    const res = await fetch(`${C2C}?bbox=${box}&${filter}&limit=100&offset=${out.length}&pl=en`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(res.status);
    const { documents, total } = await res.json();
    out.push(...documents);
    if (!documents.length || out.length >= Math.min(total, 300)) return out;
  }
}

async function findTours(h) {
  const r = Math.PI / 180, R = 6378137;
  const x = h.lon * r * R, y = Math.log(Math.tan(Math.PI / 4 + h.lat * r / 2)) * R;
  const half = TOUR_KM * 1000 / Math.cos(h.lat * r);
  const box = [x - half, y - half, x + half, y + half].map(Math.round).join(',');
  const acts = KINDS.map(([a]) => a).filter((a) => a !== 'rock_climbing').join(',');
  const [main, climbs, ice] = await Promise.all([
    c2c(box, `act=${acts}`),
    c2c(box, 'act=rock_climbing'),
    c2c(box, 'glac=glacier_safety_gear,glacier_crampons'),
  ]);
  const icy = new Set(ice.map((d) => d.document_id));
  const all = new Map([...main, ...climbs].map((d) => [d.document_id, d]));
  return [...all.values()].flatMap((d) => {
    const at = JSON.parse(d.geometry?.geom ?? 'null')?.coordinates;
    const t = d.locales?.[0];
    if (!at || !t) return [];
    const dist = metres(h, [at[0] / R / r, (2 * Math.atan(Math.exp(at[1] / R)) - Math.PI / 2) / r]) / 1000;
    if (dist > TOUR_KM) return [];
    const kinds = KINDS.filter(([a]) => d.activities.includes(a));
    return [{
      dist, glacier: icy.has(d.document_id),
      name: [t.title_prefix, t.title].filter(Boolean).join(': '),
      url: `https://www.camptocamp.org/routes/${d.document_id}/${t.lang}`,
      top: d.elevation_max, up: d.height_diff_up,
      groups: new Set(kinds.map((k) => k[2])),
      grades: kinds.map(([, label, , fields]) => {
        const g = fields.map((f) => d[f]).filter(Boolean);
        const word = g[0] && (WORDS[g[0]] ?? WORDS[g[0].replace(/[+-]+$/, '')] ?? WORDS[g[0].split('.')[0]]);
        return { label, grade: g.join(' / ') || 'ej graderad', word: /^\d+[a-c]/.test(g[0] ?? '') ? null : word };
      }),
    }];
  }).sort((a, b) => a.dist - b.dist);
}

function tourList(list) {
  const box = el('div');
  const groups = ['Alla', 'Glaciär', ...new Set(KINDS.map((k) => k[2]))];
  const inGroup = (t, g) => g === 'Alla' || (g === 'Glaciär' ? t.glacier : t.groups.has(g));
  const draw = (g, all) => {
    const hits = list.filter((t) => inGroup(t, g));
    const shown = all ? hits : hits.slice(0, 8);
    box.replaceChildren(
      el('div', { className: 'chips' }, ...groups.map((name) => {
        const n = list.filter((t) => inGroup(t, name)).length;
        if (!n) return null;
        const b = el('button', { type: 'button', textContent: `${name} ${n}`, onclick: () => draw(name, false) });
        b.setAttribute('aria-pressed', name === g);
        return b;
      })),
      el('ul', { className: 'tours' }, ...shown.map((t) => el('li', {},
        el('a', { href: t.url, target: '_blank', rel: 'noopener', textContent: t.name }),
        t.glacier ? el('span', { className: 'ice', textContent: 'Glaciär' }) : null,
        ...t.grades.map((x) => el('p', {}, el('strong', { textContent: x.grade }), ` ${[x.label, x.word].filter(Boolean).join(', ')}`)),
        el('p', { className: 'meta', textContent: [
          t.top && `Högsta punkt ${num(t.top)} m`, t.up && `${num(t.up)} höjdmeter upp`,
          `${t.dist.toLocaleString('sv-SE', { maximumFractionDigits: 1 })} km bort`,
        ].filter(Boolean).join(' · ') })))),
      shown.length < hits.length ? el('button', { className: 'more', type: 'button', textContent: `Visa alla ${hits.length}`, onclick: () => draw(g, true) }) : '',
      el('p', { className: 'meta' }, 'Turer från ',
        el('a', { href: 'https://www.camptocamp.org', target: '_blank', rel: 'noopener', textContent: 'Camptocamp' }), ' (',
        el('a', { href: 'https://creativecommons.org/licenses/by-sa/3.0/', target: '_blank', rel: 'noopener', textContent: 'CC BY-SA 3.0' }),
        '), skrivna av användare. En tur utan märket Glaciär kan ändå gå över glaciär. Läs hela beskrivningen och kolla aktuella förhållanden.'));
  };
  draw('Alla', false);
  return box;
}

function tourPanel(h) {
  const body = el('div', { className: 'tourbody' });
  const panel = el('details', { className: 'near' }, el('summary', { textContent: 'Turer i närheten' }), body);
  const fill = async () => {
    body.replaceChildren(el('p', { className: 'meta', textContent: 'Hämtar turer…' }));
    try {
      if (!tours.has(h.id)) tours.set(h.id, findTours(h));
      const list = await tours.get(h.id);
      body.replaceChildren(list.length ? tourList(list)
        : el('p', { className: 'meta', textContent: `Inga turer registrerade inom ${TOUR_KM} km.` }));
    } catch {
      tours.delete(h.id);
      body.replaceChildren(el('p', { className: 'meta', textContent: 'Turerna kunde inte hämtas. ' }),
        el('button', { className: 'more', type: 'button', textContent: 'Försök igen', onclick: fill }));
    }
  };
  panel.addEventListener('toggle', () => {
    if (!panel.open) return openTours.delete(h.id);
    openTours.add(h.id);
    if (!body.hasChildNodes()) fill();
  });
  panel.open = openTours.has(h.id);
  return panel;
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
    star,
    tourPanel(h));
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
