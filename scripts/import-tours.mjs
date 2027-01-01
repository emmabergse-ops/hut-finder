// Hämtar turer från Camptocamp och sparar en liten fil per hytt i mappen tours/.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const API = process.env.C2C_URL || 'https://api.camptocamp.org/routes';
const PAUSE = Number(process.env.PAUSE_MS ?? 250); // var snäll mot Camptocamps server
const KM = 5;
const CELL = 0.2; // grader
const FIELDS = {
  hiking: ['hiking_rating'],
  snow_ice_mixed: ['global_rating'],
  mountain_climbing: ['global_rating', 'rock_free_rating'],
  skitouring: ['ski_rating', 'labande_global_rating'],
  snowshoeing: ['snowshoe_rating'],
  via_ferrata: ['via_ferrata_rating'],
  rock_climbing: ['rock_free_rating'],
  ice_climbing: ['ice_rating'],
};
const rad = Math.PI / 180, R = 6378137;
const toX = (lon) => lon * rad * R;
const toY = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * rad / 2)) * R;
const toLonLat = ([x, y]) => [x / R / rad, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / rad];
const km = (h, [lon, lat]) => 6371 * Math.hypot((lon - h.lon) * rad * Math.cos(h.lat * rad), (lat - h.lat) * rad);

let calls = 0;
async function getJson(url, init) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`${res.status} från ${new URL(url).host}`);
      return await res.json();
    } catch (e) {
      if (i === 4) throw e;
      await wait(i * 20 * PAUSE);
    }
  }
}

async function routes([x0, y0, x1, y1], filter) {
  const out = [];
  for (;;) {
    await wait(PAUSE);
    calls++;
    const box = [x0, y0, x1, y1].map(Math.round).join(',');
    const { documents, total } = await getJson(`${API}?bbox=${box}&${filter}&limit=100&offset=${out.length}&pl=en`,
      { headers: { 'User-Agent': 'hut-finder/1.0 (https://emmabergse-ops.github.io/hut-finder/)' } });
    if (total > 1000 && !out.length) { // för många: dela rutan i fyra
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      for (const b of [[x0, y0, mx, my], [mx, y0, x1, my], [x0, my, mx, y1], [mx, my, x1, y1]]) out.push(...await routes(b, filter));
      return out;
    }
    out.push(...documents);
    if (!documents.length || out.length >= total) return out;
  }
}

// Hytterna läses med samma publika nyckel som appen använder.
const config = await readFile('config.js', 'utf8');
const base = process.env.SUPABASE_URL || config.match(/url:\s*'([^']+)'/)[1];
const key = config.match(/key:\s*'([^']+)'/)[1];
const huts = await getJson(`${base.trim().replace(/\/+$/, '')}/rest/v1/huts?select=id,lat,lon&limit=1000`, { headers: { apikey: key } });
if (!huts.length) throw new Error('Inga hyttor i databasen.');

const cells = new Set();
for (const h of huts) {
  const dLat = KM / 111, dLon = dLat / Math.cos(h.lat * rad);
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    cells.add(`${Math.floor((h.lon + a * dLon) / CELL)},${Math.floor((h.lat + b * dLat) / CELL)}`);
  }
}
const docs = new Map(), icy = new Set();
for (const cell of cells) {
  const [i, j] = cell.split(',').map(Number);
  const box = [toX(i * CELL), toY(j * CELL), toX((i + 1) * CELL), toY((j + 1) * CELL)];
  for (const d of await routes(box, `act=${Object.keys(FIELDS).join(',')}`)) docs.set(d.document_id, d);
  for (const d of await routes(box, 'glac=glacier_safety_gear,glacier_crampons')) icy.add(d.document_id);
}
const all = [...docs.values()].flatMap((d) => {
  const at = JSON.parse(d.geometry?.geom ?? 'null')?.coordinates;
  const t = d.locales?.[0];
  if (!at || !t) return [];
  const acts = {};
  for (const [a, fields] of Object.entries(FIELDS)) {
    if (d.activities.includes(a)) acts[a] = fields.map((f) => d[f]).filter(Boolean);
  }
  return [{
    at: toLonLat(at),
    tour: {
      id: d.document_id, lang: t.lang, name: [t.title_prefix, t.title].filter(Boolean).join(': '),
      glacier: icy.has(d.document_id), top: d.elevation_max ?? null, up: d.height_diff_up ?? null, acts,
    },
  }];
});
console.log(`${all.length} turer, ${icy.size} med glaciärutrustning, ${calls} anrop.`);
const min = Number(process.env.MIN_TOURS ?? 1000);
if (all.length < min || !icy.size) throw new Error('För få turer. De gamla filerna är orörda.');

await rm('tours', { recursive: true, force: true });
await mkdir('tours');
let some = 0;
for (const h of huts) {
  const near = all.map(({ at, tour }) => ({ ...tour, dist: Math.round(km(h, at) * 10) / 10 }))
    .filter((t) => t.dist <= KM).sort((a, b) => a.dist - b.dist || a.id - b.id);
  if (near.length) some++;
  await writeFile(`tours/${h.id.replace('/', '-')}.json`, JSON.stringify(near));
}
console.log(`${some} av ${huts.length} hyttor har turer inom ${KM} km.`);
