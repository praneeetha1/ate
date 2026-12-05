-- ============================================================
-- 015: meals — the plan and the diary
--
-- One table for both, because they are one record at two moments: a recipe on
-- a day. Not yet cooked, it is a plan; ticked off, it is a diary entry.
--
-- `day` is the cook's own calendar day, sent by the client as YYYY-MM-DD. It
-- is deliberately a `date`, not a timestamp: a meal planned for Saturday is
-- Saturday in whatever timezone you open the app in.
--
-- There is no "cooked meals can't be in the future" check here for the same
-- reason. current_date is the server's day (UTC), which is still yesterday
-- for the first five and a half hours of an Indian morning, so the check
-- would reject ticking off breakfast. The client enforces it against the
-- device's own day instead.
--
-- One row per (user, day, recipe): adding the same recipe to the same day
-- twice is a double tap, not a second meal, and the constraint lets every
-- write be an idempotent upsert.
--
-- `recipe_name` is a snapshot. recipe_key has no foreign key (a catalog key
-- is an array index, a user recipe's is "u_<uuid>"), so the name is what lets
-- the diary still say what you cooked after the recipe itself is deleted.
--
-- Idempotent — safe to re-run.
-- ============================================================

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

-- Deleting a recipe takes its *plans* with it — you can't cook what's gone —
-- but leaves what was already cooked, which is history and keeps its name.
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
  delete from public.meals         where recipe_key = key and not cooked;
  return old;
end;
$$;
