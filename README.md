# Hut finder

Lista och karta över Schweiziska alpklubbens (SAC) hyttor. Inofficiell, inte knuten till SAC.

## Kom igång

1. **Supabase:** skapa ett projekt. Öppna SQL Editor, klistra in `supabase/schema.sql` och kör.
2. **config.js:** fyll i projektets URL och *publishable key* (Supabase: Settings > API Keys).
3. **GitHub-hemligheter:** Settings > Secrets and variables > Actions > New repository secret. Skapa två:
   - `SUPABASE_URL`: samma URL som ovan
   - `SUPABASE_SECRET_KEY`: projektets *secret key*. Den ska bara ligga här, aldrig i koden.
4. **Fyll databasen:** Actions > Hämta hyttor > Run workflow. Därefter körs den måndag och torsdag.
5. **Publicera:** Settings > Pages > Deploy from a branch > `main` / root. Dela länken som visas.

GitHub pausar schemalagda körningar i publika repon efter 60 dagar utan aktivitet. Slå då på den igen under Actions.

## Data

Hyttorna kommer från [OpenStreetMap](https://www.openstreetmap.org/copyright) (licens ODbL, källan måste anges).
Inget kopieras från sac-cas.ch, vars villkor kräver skriftligt tillstånd för återpublicering.
Saknas eller stämmer något inte: rätta i OpenStreetMap, så följer det med vid nästa körning.

## Lediga platser

När man väljer datum frågar appen Supabase-funktionen `availability`, som i sin tur hämtar från [Wodores öppna API](https://wodore.github.io/wodore-backend/api/), som läser av hut-reservation.org.
Uppgifterna kan vara fördröjda, och tjänsten är ett fristående projekt som kan ändras. Hyttor som inte bokas via hut-reservation.org saknar uppgifter.

Så lägger du upp funktionen: Supabase > Edge Functions > Deploy a new function > Via Editor. Döp den till `availability`,
klistra in `supabase/functions/availability/index.ts` och stäng av *Verify JWT* i funktionens inställningar.

## Skidturer i närheten

Varje hytt har en utfällbar lista med skidturer inom 5 km, hämtad från [Camptocamps](https://www.camptocamp.org) API av arbetsflödet *Hämta turer* två gånger i månaden och sparad i mappen `tours/`.
Innehållet är skrivet av användare och har licensen CC BY-SA 3.0. Märket "Glaciär" visas när turen anger att glaciärutrustning behövs.
