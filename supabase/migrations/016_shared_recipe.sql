-- ============================================================
-- 016: shared recipe links without a listable table
--
-- user_recipes had a public SELECT policy so a ?u=<id> link could open a
-- recipe for someone with no account. PostgREST lists a table without a
-- filter, so the same policy let anyone with the anon key read every recipe
-- of every non-private account. A link needs one row by id, so that is all
-- the public gets: a function that returns the row, or nothing.
--
-- Owners still read their own rows through "Users can manage own user_recipes".
--
-- Idempotent — safe to re-run.
-- ============================================================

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
