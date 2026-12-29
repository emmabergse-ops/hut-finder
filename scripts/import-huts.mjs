// Hämtar hyttor i Schweiz från OpenStreetMap och sparar dem i Supabase.
import { toHut, dedupe } from './huts.mjs';

const base = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
const key = process.env.SUPABASE_SECRET_KEY?.trim();
if (!base || !key) throw new Error('SUPABASE_URL eller SUPABASE_SECRET_KEY saknas under Settings > Secrets and variables > Actions.');

const OVERPASS = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const query = `[out:json][timeout:180];
area["ISO3166-1"="CH"][admin_level=2]->.ch;
nwr["tourism"~"^(alpine_hut|wilderness_hut)$"](area.ch);
out center tags;`;

async function fetchOsm() {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(OVERPASS, {
        method: 'POST',
        headers: { 'User-Agent': 'hut-finder/1.0 (GitHub Actions)', Accept: 'application/json' },
        body: new URLSearchParams({ data: query }),
      });
      if (!res.ok) throw new Error(`OpenStreetMap svarade ${res.status}`);
      const json = await res.json();
      if (json.remark) throw new Error(`Ofullständigt svar: ${json.remark}`);
      return json.elements;
    } catch (e) {
      if (i === 4) throw e;
      console.log(`${e.message}. Försöker igen om ${i * 30} s.`);
      await new Promise((r) => setTimeout(r, i * Number(process.env.RETRY_MS ?? 30000)));
    }
  }
}

async function db(path, init) {
  const headers = { apikey: key, 'Content-Type': 'application/json', ...init.headers };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // äldre service_role-nyckel
  const res = await fetch(`${base}/rest/v1/${path}`, { ...init, headers });
  if (!res.ok) throw new Error(`Supabase svarade ${res.status}: ${await res.text()}`);
}

const huts = dedupe((await fetchOsm()).map(toHut).filter(Boolean));
const sac = huts.filter((h) => h.is_sac).length;
console.log(`${huts.length} hyttor, varav ${sac} SAC-hyttor.`);

// Skydd: rör inte databasen om svaret ser trasigt ut.
const min = Number(process.env.MIN_SAC ?? 80);
if (sac < min) throw new Error(`Bara ${sac} SAC-hyttor hittades (minst ${min} väntat). Databasen är orörd.`);

const now = new Date().toISOString();
const rows = huts.map((h) => ({ ...h, imported_at: now }));
for (let i = 0; i < rows.length; i += 200) {
  await db('huts?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows.slice(i, i + 200)),
  });
}
await db(`huts?imported_at=lt.${encodeURIComponent(now)}`, { method: 'DELETE' });
console.log('Klart.');
