-- Kör hela filen en gång i Supabase: SQL Editor > New query > Run
create table if not exists public.huts (
  id          text primary key,          -- t.ex. "way/295949651" i OpenStreetMap
  name        text not null,
  is_sac      boolean not null default false,
  kind        text not null default 'hut' check (kind in ('hut', 'shelter')),
  lat         double precision not null,
  lon         double precision not null,
  elevation   integer,
  beds        integer,
  winter_beds integer,
  operator    text,
  region      text,
  phone       text,
  email       text,
  website     text,
  booking_url text,
  imported_at timestamptz not null default now()
);

-- Alla får läsa. Ingen kan ändra via appen, bara importen med den hemliga nyckeln.
alter table public.huts enable row level security;
drop policy if exists "Alla kan läsa hyttor" on public.huts;
create policy "Alla kan läsa hyttor" on public.huts for select to anon, authenticated using (true);

revoke all on public.huts from anon, authenticated;
grant select on public.huts to anon, authenticated;
grant select, insert, update, delete on public.huts to service_role;
