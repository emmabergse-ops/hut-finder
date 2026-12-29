// Hämtar lediga platser från Wodores öppna API åt appen.
// Behövs eftersom API:et inte tar emot anrop direkt från en webbsida.
const SITE = 'https://emmabergse-ops.github.io';
const KEEP_MS = 15 * 60 * 1000; // samma sökning frågar Wodore högst en gång per kvart
const cache = new Map();

const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': SITE,
      'Cache-Control': status === 200 ? 'public, max-age=900' : 'no-store',
    },
  });

Deno.serve(async (req) => {
  if (req.method !== 'GET') return reply(405, { error: 'Bara GET' });
  const params = new URL(req.url).searchParams;
  const from = params.get('from') ?? '';
  const days = Number(params.get('days'));
  const start = /^\d{4}-\d{2}-\d{2}$/.test(from) ? Date.parse(from) : NaN;
  const ahead = (start - Date.now()) / 86400000;
  if (!(ahead > -2 && ahead < 550) || !Number.isInteger(days) || days < 1 || days > 14) {
    return reply(400, { error: 'Ogiltigt datum' });
  }

  const id = `${from}/${days}`;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < KEEP_MS) return reply(200, hit.body);
  try {
    const res = await fetch(
      `https://hub.wodore.com/v1/huts/availability/${from}.geojson?days=${days}&lang=en`,
      { headers: { 'User-Agent': `hut-finder/1.0 (${SITE}/hut-finder/)` }, signal: AbortSignal.timeout(25000) },
    );
    if (!res.ok) throw new Error(`Wodore svarade ${res.status}`);
    const { features } = await res.json();
    const body = { features };
    if (cache.size > 100) cache.clear();
    cache.set(id, { at: Date.now(), body });
    return reply(200, body);
  } catch (e) {
    console.error(e);
    return reply(502, { error: 'Lediga platser kunde inte hämtas' });
  }
});
