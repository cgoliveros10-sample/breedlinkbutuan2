-- =====================================================================
-- BreedLink security hardening
-- Fixes findings from the 2026-12-07 RLS / trigger review.
-- Written to stay compatible with the current frontend (scripts/**).
-- Safe to re-run: every object is created with OR REPLACE / IF EXISTS.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. CRITICAL: profiles privilege escalation
--    protect_profile_flags only ran on UPDATE, so a user could delete
--    their profile and re-INSERT it with is_admin = true.
--    Now: flags are forced to safe defaults on INSERT, and the unused
--    profile DELETE policy is removed (account deletion goes through
--    deletion_requested_at).
-- ---------------------------------------------------------------------
create or replace function public.protect_profile_flags()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null and coalesce(current_setting('app.rpc', true), '') <> '1' then
    if tg_op = 'INSERT' then
      new.is_verified := false;
      new.vet_status  := 'none';
      new.clinic_name := null;
      new.license_no  := null;
      new.is_admin    := false;
    else
      new.is_verified := old.is_verified;
      new.vet_status  := old.vet_status;
      new.clinic_name := old.clinic_name;
      new.license_no  := old.license_no;
      new.is_admin    := old.is_admin;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists protect_profile_flags_trg on public.profiles;
create trigger protect_profile_flags_trg
  before insert or update on public.profiles
  for each row execute function public.protect_profile_flags();

drop policy if exists "Users can delete own profile" on public.profiles;

-- ---------------------------------------------------------------------
-- 2. profiles.stats is computed by the server, not trusted from clients
--    (users could set their own rating / follower counts).
--    'connections' and any other keys the app stores are kept.
-- ---------------------------------------------------------------------
create or replace function public.compute_profile_stats(_uid uuid, _base jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(_base, '{}'::jsonb) || jsonb_build_object(
    'followers',   (select count(*) from follows where following_id = _uid and status = 'accepted'),
    'following',   (select count(*) from follows where follower_id  = _uid and status = 'accepted'),
    'rating',      coalesce((select round(avg(rating)::numeric, 1) from ratings where rated_user_id = _uid), 0),
    'reviewCount', (select count(*) from ratings where rated_user_id = _uid),
    'litters',     (select count(*) from animals where user_id = _uid)
  )
$$;

create or replace function public.profiles_compute_stats()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.stats := public.compute_profile_stats(new.id, new.stats);
  return new;
end $$;

drop trigger if exists profiles_compute_stats_trg on public.profiles;
create trigger profiles_compute_stats_trg
  before insert or update on public.profiles
  for each row execute function public.profiles_compute_stats();

-- Refreshes the stats of the profiles touched by a follows/ratings/animals change.
-- SECURITY DEFINER because the acting user may not own the profile being refreshed.
create or replace function public.refresh_related_profile_stats()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _ids uuid[];
  _r record;
begin
  if tg_op = 'DELETE' then _r := old; else _r := new; end if;
  _ids := case tg_table_name
    when 'follows' then array[(to_jsonb(_r)->>'follower_id')::uuid, (to_jsonb(_r)->>'following_id')::uuid]
    when 'ratings' then array[(to_jsonb(_r)->>'rated_user_id')::uuid]
    when 'animals' then array[(to_jsonb(_r)->>'user_id')::uuid]
  end;
  update profiles set stats = stats where id = any(_ids);
  return null;
end $$;

drop trigger if exists follows_refresh_stats on public.follows;
create trigger follows_refresh_stats
  after insert or update or delete on public.follows
  for each row execute function public.refresh_related_profile_stats();

drop trigger if exists ratings_refresh_stats on public.ratings;
create trigger ratings_refresh_stats
  after insert or update or delete on public.ratings
  for each row execute function public.refresh_related_profile_stats();

drop trigger if exists animals_refresh_stats on public.animals;
create trigger animals_refresh_stats
  after insert or delete on public.animals
  for each row execute function public.refresh_related_profile_stats();

-- Bring existing rows in line.
update public.profiles
set stats = stats
where stats is distinct from public.compute_profile_stats(id, stats);

-- ---------------------------------------------------------------------
-- 3. Auto-follow owner: pin to a fixed id.
--    auto_follow_owner looked the owner up by contact->>'email', which any
--    user can edit. handle_profile_verified pointed at a profile id that
--    does not exist (df24127b-...), so verifying a profile would fail on
--    the follows foreign key. Both now use the real owner account.
-- ---------------------------------------------------------------------
create or replace function public.auto_follow_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _owner constant uuid := 'df49f672-0dae-4125-be6f-40f1ee7bc833';
begin
  if new.id = _owner or not exists (select 1 from profiles where id = _owner) then
    return new;
  end if;
  insert into follows (follower_id, following_id, status)
  values (new.id, _owner, 'accepted')
  on conflict (follower_id, following_id) do nothing;
  return new;
end $$;

create or replace function public.handle_profile_verified()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _owner constant uuid := 'df49f672-0dae-4125-be6f-40f1ee7bc833';
begin
  if new.is_verified = true and old.is_verified is distinct from true
     and new.id <> _owner and exists (select 1 from profiles where id = _owner) then
    insert into follows (follower_id, following_id, status, created_at)
    values (new.id, _owner, 'accepted', now())
    on conflict (follower_id, following_id) do nothing;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------
-- 4. Messages: a receiver could rewrite a message's text or sender_id.
--    Receivers may now only change is_read / read_at; nobody may change
--    sender_id, receiver_id or created_at.
-- ---------------------------------------------------------------------
create or replace function public.protect_message_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;

  if new.sender_id   is distinct from old.sender_id
  or new.receiver_id is distinct from old.receiver_id
  or new.created_at  is distinct from old.created_at then
    raise exception 'Message participants and timestamp cannot be changed';
  end if;

  if auth.uid() is distinct from old.sender_id
     and (to_jsonb(new) - 'is_read' - 'read_at') is distinct from (to_jsonb(old) - 'is_read' - 'read_at') then
    raise exception 'Recipients can only mark messages as read';
  end if;
  return new;
end $$;

drop trigger if exists protect_message_fields_trg on public.messages;
create trigger protect_message_fields_trg
  before update on public.messages
  for each row execute function public.protect_message_fields();

-- ---------------------------------------------------------------------
-- 5. Posts
--    a) Vets/admins no longer bypass the post protection trigger (they
--       only need the verification RPCs, which set app.rpc).
--    b) posts.likes is always the real number of rows in public.likes,
--       whatever the client sends.
--    c) Unused SECURITY DEFINER like counters can no longer be called.
--    NOTE: posts.comments (jsonb) can still be rewritten by any signed-in
--    user; fixing that needs the app to use the public.comments table.
-- ---------------------------------------------------------------------
create or replace function public.protect_post_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.likes is distinct from old.likes then
    new.likes := (select count(*) from likes where post_id = new.id);
  end if;

  if auth.uid() is null or coalesce(current_setting('app.rpc', true), '') = '1' then
    return new;
  end if;

  if auth.uid() = old.user_id then
    if new.user_id is distinct from old.user_id then
      raise exception 'Owners cannot change the owner of a post';
    end if;
    return new;
  end if;

  if (to_jsonb(new) - 'likes' - 'comments' - 'shares' - 'updated_at')
     is distinct from
     (to_jsonb(old) - 'likes' - 'comments' - 'shares' - 'updated_at') then
    raise exception 'Only counters can be changed on posts you do not own';
  end if;
  return new;
end $$;

create or replace function public.sync_post_like_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _pid bigint := coalesce(new.post_id, old.post_id);
begin
  update posts set likes = (select count(*) from likes where post_id = _pid) where id = _pid;
  return null;
end $$;

drop trigger if exists likes_sync_post_count on public.likes;
create trigger likes_sync_post_count
  after insert or delete on public.likes
  for each row execute function public.sync_post_like_count();

-- Bring existing counts in line.
update public.posts p
set likes = (select count(*) from public.likes l where l.post_id = p.id)
where p.likes is distinct from (select count(*) from public.likes l where l.post_id = p.id);

alter function public.increment_post_likes(bigint) set search_path = public;
alter function public.decrement_post_likes(bigint) set search_path = public;
revoke execute on function public.increment_post_likes(bigint) from public, anon, authenticated;
revoke execute on function public.decrement_post_likes(bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. Ratings: rater_id / rated_user_id cannot change after insert
--    (blocked self-rating via UPDATE).
-- ---------------------------------------------------------------------
create or replace function public.protect_rating_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.rater_id is distinct from old.rater_id
  or new.rated_user_id is distinct from old.rated_user_id then
    raise exception 'A rating cannot be moved to another user';
  end if;
  return new;
end $$;

drop trigger if exists protect_rating_fields_trg on public.ratings;
create trigger protect_rating_fields_trg
  before update on public.ratings
  for each row execute function public.protect_rating_fields();

-- ---------------------------------------------------------------------
-- 7. Follows: the followed user can remove a follower.
-- ---------------------------------------------------------------------
drop policy if exists "Users can remove their followers" on public.follows;
create policy "Users can remove their followers" on public.follows
  for delete to authenticated
  using (auth.uid() = following_id);

-- ---------------------------------------------------------------------
-- 8. Notifications
--    a) The app inserts like/follow/match/message notifications for other
--       users; that was silently rejected. Signed-in users may now notify
--       others, but not with 'system' or 'verification' types.
--    b) 'verification' was missing from the type check, so the
--       notifications sent by review_verification / admin_review_vet were
--       silently dropped.
-- ---------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type = any (array['like','comment','follow','match','message','system','verification']));

drop policy if exists "Users can insert own notifications" on public.notifications;
drop policy if exists "Users can create notifications" on public.notifications;
create policy "Users can create notifications" on public.notifications
  for insert to authenticated
  with check (
    auth.uid() = user_id
    or type in ('like','comment','follow','match','message')
  );

-- ---------------------------------------------------------------------
-- 9. Reports: admins can read and resolve them.
-- ---------------------------------------------------------------------
drop policy if exists "Admins can view reports" on public.reports;
create policy "Admins can view reports" on public.reports
  for select to authenticated
  using (public.is_admin());

drop policy if exists "Admins can update reports" on public.reports;
create policy "Admins can update reports" on public.reports
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ---------------------------------------------------------------------
-- 10. Function hardening
--     a) Fixed search_path on the remaining functions (advisor 0011).
--     b) Trigger functions are not callable over /rest/v1/rpc.
--     c) Action RPCs need a signed-in user.
--     is_admin() / is_approved_vet() stay callable: RLS policies use them.
-- ---------------------------------------------------------------------
alter function public.protect_verification_cols() set search_path = public;
alter function public.force_unverified()          set search_path = public;
alter function public.update_updated_at_column()  set search_path = public;

revoke execute on function
  public.auto_follow_owner(),
  public.auto_queue_animal(),
  public.drop_pending_requests(),
  public.force_unverified(),
  public.handle_deletion_scheduled(),
  public.handle_new_user(),
  public.handle_profile_verified(),
  public.protect_post_fields(),
  public.protect_profile_flags(),
  public.protect_verification_cols(),
  public.protect_message_fields(),
  public.protect_rating_fields(),
  public.profiles_compute_stats(),
  public.refresh_related_profile_stats(),
  public.sync_post_like_count(),
  public.update_updated_at_column(),
  public.rls_auto_enable()
from public, anon, authenticated;

revoke execute on function
  public.admin_review_vet(uuid, boolean),
  public.apply_as_vet(text, text),
  public.request_verification(text, text),
  public.review_verification(uuid, boolean, text)
from public, anon;
grant execute on function
  public.admin_review_vet(uuid, boolean),
  public.apply_as_vet(text, text),
  public.request_verification(text, text),
  public.review_verification(uuid, boolean, text)
to authenticated;

-- ---------------------------------------------------------------------
-- 11. Contact details (email / phone) and license_no are hidden from
--     logged-out visitors. Signed-in users still see them.
--     signup-inline.js now uses email_taken() instead of reading
--     profiles.contact, and breeder-profile.js selects only the allowed
--     columns when nobody is signed in.
--     Ship those two frontend changes together with this migration.
-- ---------------------------------------------------------------------
create or replace function public.email_taken(_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from profiles where lower(contact->>'email') = lower(trim(_email)))
$$;
revoke execute on function public.email_taken(text) from public;
grant execute on function public.email_taken(text) to anon, authenticated;

revoke select on public.profiles from anon;
grant select (id, name, username, bio, tags, stats, profile_picture, cover_photo,
              account_type, location, website, social_links, is_verified,
              last_active, created_at, updated_at, deletion_requested_at,
              deletion_deadline, is_deleted, vet_status, clinic_name, is_admin)
  on public.profiles to anon;

commit;

-- Not covered by SQL: turn on "Leaked password protection" in
-- Dashboard > Authentication > Providers > Email (advisor warning).
