-- ============================================================
-- ate. — Supabase schema (current state, as of migration 007)
--
-- Run this ONCE in the SQL Editor of a fresh Supabase project. It already
-- includes every migration in supabase/migrations/, so you do not need to run
-- those as well.
--
-- For an EXISTING deployment, do NOT run this file — apply only the migrations
-- newer than what you already have.
-- ============================================================

-- Needs elevated rights; the trigram index below is skipped without it.
do $$
begin
  create extension if not exists pg_trgm;
exception when insufficient_privilege then
  raise notice 'skipping pg_trgm: username search will not be indexed';
end $$;

-- ── profiles ────────────────────────────────────────────────
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  username     text unique,
  username_set boolean default false,
  avatar_url   text,
  bio          text,
  -- When true, shared recipe links (?u=<uuid>) stop resolving for anyone but
  -- the owner. Only user_recipes still branches on is_public_profile();
  -- saves, lists and list items are owner-only regardless (migration 010).
  is_private   boolean not null default false,
  created_at   timestamptz default now(),
  constraint username_format check (username is null or username ~ '^[a-z0-9_]{3,20}$'),
  constraint profiles_bio_len check (bio is null or length(bio) <= 300)
);

alter table public.profiles enable row level security;

drop policy if exists "Anyone can view profiles" on public.profiles;
create policy "Anyone can view profiles"
  on public.profiles for select
  using (true);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile"
  on public.profiles for update
  using (auth.uid() = id);

drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_trgm') then
    create index if not exists profiles_username_trgm
      on public.profiles using gin (username gin_trgm_ops);
  end if;
end $$;

-- Auto-create a profile row when a new user signs up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- username intentionally left NULL so UsernameModal prompts the user to choose
  -- one. Inserting a raw full_name / email prefix would violate username_format
  -- for any name containing spaces, capitals or periods, which would roll back
  -- the entire signup transaction.
  insert into public.profiles (id, avatar_url)
  values (new.id, new.raw_user_meta_data->>'avatar_url')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Is this user's content publicly readable? SECURITY DEFINER so the policies
-- below can read profiles without recursing through profiles' own RLS.
create or replace function public.is_public_profile(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select not is_private from public.profiles where id = uid), false);
$$;

revoke all on function public.is_public_profile(uuid) from public;
grant execute on function public.is_public_profile(uuid) to anon, authenticated;


-- ── favorites ────────────────────────────────────────────────
-- recipe_key = catalog index as text ("5") OR "u_<uuid>" for a user recipe
create table if not exists public.favorites (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  recipe_key text not null,
  created_at timestamptz default now(),
  unique (user_id, recipe_key)
);

alter table public.favorites enable row level security;

drop policy if exists "Users can manage own favorites" on public.favorites;
create policy "Users can manage own favorites"
  on public.favorites for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);


create index if not exists favorites_user_idx on public.favorites (user_id);


-- ── ratings ──────────────────────────────────────────────────
-- Keyed by recipe_key so a user recipe never collides with a catalog recipe of
-- the same name. recipe_name is retained for display only.
create table if not exists public.ratings (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  recipe_key  text not null,
  recipe_name text,
  rating      smallint not null check (rating between 1 and 5),
  created_at  timestamptz default now(),
  unique (user_id, recipe_key)
);

alter table public.ratings enable row level security;

create index if not exists ratings_user_idx on public.ratings (user_id);

drop policy if exists "Users can manage own ratings" on public.ratings;
create policy "Users can manage own ratings"
  on public.ratings for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);


-- ── notes ────────────────────────────────────────────────────
-- Private, like everything else here except user_recipes: owner-only reads.
create table if not exists public.notes (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  recipe_key  text not null,
  recipe_name text,
  body        text not null default '',
  updated_at  timestamptz default now(),
  unique (user_id, recipe_key)
);

alter table public.notes enable row level security;

create index if not exists notes_user_idx on public.notes (user_id);

drop policy if exists "Users can manage own notes" on public.notes;
create policy "Users can manage own notes"
  on public.notes for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);


-- ── shopping_list ────────────────────────────────────────────
create table if not exists public.shopping_list (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  recipe_key text not null,
  -- Indices of ingredients ticked off for this recipe, so checkbox state
  -- follows the user across devices.
  checked    integer[] not null default '{}',
  created_at timestamptz default now(),
  unique (user_id, recipe_key)
);

alter table public.shopping_list enable row level security;

drop policy if exists "Users can manage own shopping list" on public.shopping_list;
create policy "Users can manage own shopping list"
  on public.shopping_list for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists shopping_list_user_idx on public.shopping_list (user_id);


-- ── user_recipes ─────────────────────────────────────────────
create table if not exists public.user_recipes (
  id           uuid default gen_random_uuid() primary key,
  user_id      uuid not null references auth.users(id) on delete cascade,
  name         text not null,
  category     text not null default 'My Recipes',
  dietary      text[] default '{}',
  ingredients  jsonb not null default '[]',
  steps        text[] not null default '{}',
  time_minutes integer,
  -- Hands-on part of time_minutes; null when not split. See migration 013.
  active_minutes integer,
  -- One photo link per step, null where a step has none. See migration 014.
  step_images  jsonb,
  servings     integer,
  -- Linked, not stored: an imported recipe's photo stays on the publisher's
  -- server, which costs no storage and keeps it where its owner put it.
  image_url    text,
  source_url   text,
  created_at   timestamptz default now(),
  updated_at   timestamptz default now(),
  constraint user_recipes_name_len check (length(name) between 1 and 200),
  constraint user_recipes_image_url_len  check (image_url  is null or length(image_url)  <= 2000),
  constraint user_recipes_source_url_len check (source_url is null or length(source_url) <= 2000)
);

alter table public.user_recipes enable row level security;

drop policy if exists "Users can manage own user_recipes" on public.user_recipes;
create policy "Users can manage own user_recipes"
  on public.user_recipes for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- No public SELECT policy: a shared link reads one row through shared_recipe()
-- (migration 016), so the table can't be listed with the anon key.
drop policy if exists "Public can view public user_recipes" on public.user_recipes;

create or replace function public.shared_recipe(rid uuid)
returns setof public.user_recipes
language sql stable security definer
set search_path = public
as $$
  select * from public.user_recipes
  where id = rid and public.is_public_profile(user_id);
$$;
revoke all on function public.shared_recipe(uuid) from public;
grant execute on function public.shared_recipe(uuid) to anon, authenticated;

create index if not exists user_recipes_user_created
  on public.user_recipes (user_id, created_at desc);

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists on_user_recipe_updated on public.user_recipes;
create trigger on_user_recipe_updated
  before update on public.user_recipes
  for each row execute procedure public.touch_updated_at();

-- recipe_key is plain text with no foreign key, so deleting a user recipe would
-- otherwise leave rows — belonging to any user — pointing at a recipe that no
-- longer exists.
create or replace function public.cleanup_user_recipe_refs()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  key text := 'u_' || old.id::text;
begin
  delete from public.favorites     where recipe_key = key;
  delete from public.shopping_list where recipe_key = key;
  delete from public.list_items    where recipe_key = key;
  delete from public.ratings       where recipe_key = key;
  delete from public.notes         where recipe_key = key;
  -- Plans go with the recipe; what was already cooked is history and stays.
  delete from public.meals         where recipe_key = key and not cooked;
  return old;
end;
$$;

drop trigger if exists on_user_recipe_deleted on public.user_recipes;
create trigger on_user_recipe_deleted
  after delete on public.user_recipes
  for each row execute procedure public.cleanup_user_recipe_refs();


-- ── lists ─────────────────────────────────────────────────────
create table if not exists public.lists (
  id         uuid default gen_random_uuid() primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  name       text not null,
  created_at timestamptz default now()
);

alter table public.lists enable row level security;

drop policy if exists "Users can manage own lists" on public.lists;
create policy "Users can manage own lists"
  on public.lists for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);


create index if not exists lists_user_idx on public.lists (user_id);


-- ── list_items ────────────────────────────────────────────────
create table if not exists public.list_items (
  id         bigint generated always as identity primary key,
  list_id    uuid not null references public.lists(id) on delete cascade,
  recipe_key text not null,
  added_at   timestamptz default now(),
  unique (list_id, recipe_key)
);

alter table public.list_items enable row level security;

drop policy if exists "Users can manage own list items" on public.list_items;
create policy "Users can manage own list items"
  on public.list_items for all
  using (exists (
    select 1 from public.lists l
    where l.id = list_items.list_id and l.user_id = auth.uid()
  ))
  with check (exists (
    select 1 from public.lists l
    where l.id = list_items.list_id and l.user_id = auth.uid()
  ));


create index if not exists list_items_list_idx on public.list_items (list_id);


-- ── pantry ───────────────────────────────────────────────────
-- One row per (user, ingredient), and only for ingredients the user has
-- actually answered for. Absence of a row means "unknown", which the client
-- reports as `have` for a staple (salt, oil, flour…) and as unknown otherwise
-- — so a full kitchen needs almost no rows.
--
-- `item` holds the output of canonicalItem() in src/utils/ingredients.js, not
-- the recipe's raw ingredient text: "Kosher salt", "coarse salt" and "salt,
-- to taste" all reduce to 'salt' so they share one pantry entry.
--
-- No quantity column, on purpose. 26% of catalog ingredient lines have no unit
-- at all, cross-unit conversion needs a per-ingredient density, and real
-- depletion is unknowable without the user re-measuring after every meal.
create table if not exists public.pantry (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  item       text not null,
  state      text not null check (state in ('have', 'low', 'out')),
  updated_at timestamptz default now(),
  unique (user_id, item),
  constraint pantry_item_len check (length(item) between 1 and 200)
);

alter table public.pantry enable row level security;

-- Unlike favorites and lists, a pantry has no public-view policy: what's in
-- someone's kitchen isn't part of their public profile, so there is no
-- is_public_profile() branch here by design.
drop policy if exists "Users can manage own pantry" on public.pantry;
create policy "Users can manage own pantry"
  on public.pantry for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists pantry_user_idx on public.pantry (user_id);


-- ── meals ─────────────────────────────────────────────────────
-- The plan and the diary: a recipe on a day, cooked or not yet. See
-- migrations/015_meals.sql for why it is shaped this way.
create table if not exists public.meals (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  day         date not null,
  recipe_key  text not null,
  recipe_name text not null default '',
  cooked      boolean not null default false,
  created_at  timestamptz default now(),
  -- Also the index every read uses: one user's rows over a range of days.
  unique (user_id, day, recipe_key),
  constraint meals_key_len  check (length(recipe_key) between 1 and 64),
  constraint meals_name_len check (length(recipe_name) <= 200)
);

alter table public.meals enable row level security;

-- Owner-only, like the pantry: what you ate is not part of a public profile.
drop policy if exists "Users can manage own meals" on public.meals;
create policy "Users can manage own meals"
  on public.meals for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
