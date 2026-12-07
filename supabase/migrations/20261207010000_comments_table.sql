-- =====================================================================
-- BreedLink: move post comments from posts.comments (jsonb) to the
-- public.comments table.
--
-- * public.comments is now the source of truth. RLS lets users add,
--   edit and delete only their own comments.
-- * Comment likes live in public.comment_likes (one row per user).
-- * posts.comments is kept as a READ-ONLY copy, rebuilt by triggers in
--   the same nested shape the frontend already renders
--   ({id, text, user_id, author, authorImg, created_at, likes, likedBy,
--     edited, editedAt, editHistory, replies:[...]}).
--   Direct writes to posts.comments from clients are ignored.
--
-- Run AFTER 20261207000000_security_hardening.sql.
-- Ship together with the updated breeder-profile.js and profile.js.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------
alter table public.comments
  add column if not exists edited_at    timestamptz,
  add column if not exists edit_history jsonb not null default '[]'::jsonb;

alter table public.comments alter column post_id set not null;
alter table public.comments alter column user_id set not null;
alter table public.comments alter column text    set not null;
alter table public.comments alter column likes   set default 0;

alter table public.comments drop constraint if exists comments_text_length;
alter table public.comments add constraint comments_text_length
  check (char_length(btrim(text)) between 1 and 2000);

create index if not exists comments_post_id_idx   on public.comments (post_id);
create index if not exists comments_parent_id_idx on public.comments (parent_id);

create table if not exists public.comment_likes (
  comment_id bigint not null references public.comments(id) on delete cascade,
  user_id    uuid   not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
alter table public.comment_likes enable row level security;

-- ---------------------------------------------------------------------
-- 2. RLS
-- ---------------------------------------------------------------------
drop policy if exists "Users can manage own comments" on public.comments;
drop policy if exists "Anyone can view comments"      on public.comments;
drop policy if exists "Users can add comments"         on public.comments;
drop policy if exists "Users can edit own comments"    on public.comments;
drop policy if exists "Users can delete own comments"  on public.comments;

create policy "Anyone can view comments" on public.comments
  for select using (true);
create policy "Users can add comments" on public.comments
  for insert to authenticated with check (auth.uid() = user_id);
create policy "Users can edit own comments" on public.comments
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users can delete own comments" on public.comments
  for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "Anyone can view comment likes"   on public.comment_likes;
drop policy if exists "Users can like comments"         on public.comment_likes;
drop policy if exists "Users can remove own comment likes" on public.comment_likes;

create policy "Anyone can view comment likes" on public.comment_likes
  for select using (true);
create policy "Users can like comments" on public.comment_likes
  for insert to authenticated with check (auth.uid() = user_id);
create policy "Users can remove own comment likes" on public.comment_likes
  for delete to authenticated using (auth.uid() = user_id);

-- ---------------------------------------------------------------------
-- 3. Comment integrity
--    - a reply must belong to the same post as its parent
--    - post_id / user_id / parent_id / created_at / likes cannot be set
--      or changed by clients; editing text records the edit history
-- ---------------------------------------------------------------------
create or replace function public.comments_before_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.text := btrim(new.text);
    new.likes := 0;
    new.edited_at := null;
    new.edit_history := '[]'::jsonb;
    if coalesce(current_setting('app.rpc', true), '') <> '1' then
      new.created_at := now();
    end if;
    new.updated_at := new.created_at;
    if new.parent_id is not null
       and not exists (select 1 from comments where id = new.parent_id and post_id = new.post_id) then
      raise exception 'Reply must belong to the same post as its parent';
    end if;
    return new;
  end if;

  -- UPDATE
  if coalesce(current_setting('app.rpc', true), '') = '1' then
    return new;  -- server-side maintenance (like counts)
  end if;
  if new.post_id   is distinct from old.post_id
  or new.user_id   is distinct from old.user_id
  or new.parent_id is distinct from old.parent_id
  or new.created_at is distinct from old.created_at then
    raise exception 'Only the comment text can be changed';
  end if;
  new.likes := old.likes;
  new.text := btrim(new.text);
  if new.text is distinct from old.text then
    new.edit_history := old.edit_history
      || jsonb_build_array(jsonb_build_object('text', old.text, 'editedAt', now()));
    new.edited_at := now();
  else
    new.edit_history := old.edit_history;
    new.edited_at := old.edited_at;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists comments_before_write_trg on public.comments;
create trigger comments_before_write_trg
  before insert or update on public.comments
  for each row execute function public.comments_before_write();

-- Keep comments.likes equal to the number of comment_likes rows.
create or replace function public.sync_comment_like_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _cid bigint := coalesce(new.comment_id, old.comment_id);
  _prev text := coalesce(current_setting('app.rpc', true), '');
begin
  perform set_config('app.rpc', '1', true);
  update comments set likes = (select count(*) from comment_likes where comment_id = _cid)
  where id = _cid;
  perform set_config('app.rpc', _prev, true);
  return null;
end $$;

drop trigger if exists comment_likes_sync_count on public.comment_likes;
create trigger comment_likes_sync_count
  after insert or delete on public.comment_likes
  for each row execute function public.sync_comment_like_count();

-- ---------------------------------------------------------------------
-- 4. posts.comments read-only copy
-- ---------------------------------------------------------------------
create or replace function public.comment_tree(_post bigint, _parent bigint)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
begin
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id',          c.id,
        'text',        c.text,
        'user_id',     c.user_id,
        'author',      coalesce(p.name, 'User'),
        'authorImg',   coalesce(p.profile_picture, ''),
        'created_at',  c.created_at,
        'time',        c.created_at,
        'likes',       c.likes,
        'likedBy',     coalesce((select jsonb_agg(l.user_id order by l.created_at)
                                 from comment_likes l where l.comment_id = c.id), '[]'::jsonb),
        'edited',      c.edited_at is not null,
        'editedAt',    c.edited_at,
        'editHistory', c.edit_history,
        'replies',     public.comment_tree(_post, c.id)
      ) order by c.created_at, c.id)
    from comments c
    left join profiles p on p.id = c.user_id
    where c.post_id = _post
      and c.parent_id is not distinct from _parent
  ), '[]'::jsonb);
end $$;

create or replace function public.rebuild_post_comments(_post bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  _prev text := coalesce(current_setting('app.rpc', true), '');
begin
  perform set_config('app.rpc', '1', true);
  update posts set comments = public.comment_tree(_post, null) where id = _post;
  perform set_config('app.rpc', _prev, true);
end $$;

create or replace function public.comments_refresh_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _post bigint;
begin
  if tg_table_name = 'comments' then
    _post := coalesce(new.post_id, old.post_id);
  else
    select post_id into _post from comments where id = coalesce(new.comment_id, old.comment_id);
  end if;
  if _post is not null then
    perform public.rebuild_post_comments(_post);
  end if;
  return null;
end $$;

drop trigger if exists comments_refresh_post_trg on public.comments;
create trigger comments_refresh_post_trg
  after insert or update or delete on public.comments
  for each row execute function public.comments_refresh_post();

drop trigger if exists comment_likes_refresh_post_trg on public.comment_likes;
create trigger comment_likes_refresh_post_trg
  after insert or delete on public.comment_likes
  for each row execute function public.comments_refresh_post();

-- A profile's new name / picture shows on their existing comments.
create or replace function public.profiles_refresh_comment_authors()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  _post bigint;
begin
  if new.name is distinct from old.name
  or new.profile_picture is distinct from old.profile_picture then
    for _post in select distinct post_id from comments where user_id = new.id loop
      perform public.rebuild_post_comments(_post);
    end loop;
  end if;
  return null;
end $$;

drop trigger if exists profiles_refresh_comment_authors_trg on public.profiles;
create trigger profiles_refresh_comment_authors_trg
  after update on public.profiles
  for each row execute function public.profiles_refresh_comment_authors();

-- ---------------------------------------------------------------------
-- 5. posts.comments can no longer be written by clients
--    (writes from older app versions are silently ignored)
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

  new.comments := old.comments;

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

-- New posts start with no comments, whatever the client sends.
create or replace function public.posts_reset_comments()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('app.rpc', true), '') <> '1' then
    new.comments := '[]'::jsonb;
  end if;
  return new;
end $$;

drop trigger if exists posts_reset_comments_trg on public.posts;
create trigger posts_reset_comments_trg
  before insert on public.posts
  for each row execute function public.posts_reset_comments();

-- ---------------------------------------------------------------------
-- 6. Move existing jsonb comments into the table (any nesting depth).
--    Entries without a valid, existing user_id are skipped.
-- ---------------------------------------------------------------------
create or replace function pg_temp.import_comment_nodes(_post bigint, _nodes jsonb, _parent bigint)
returns void
language plpgsql
as $$
declare
  _n jsonb;
  _uid uuid;
  _new_id bigint;
  _liker text;
begin
  if _nodes is null or jsonb_typeof(_nodes) <> 'array' then return; end if;
  for _n in select value from jsonb_array_elements(_nodes) loop
    begin
      _uid := (_n->>'user_id')::uuid;
    exception when others then
      _uid := null;
    end;
    continue when _uid is null
               or not exists (select 1 from profiles where id = _uid)
               or coalesce(btrim(_n->>'text'), '') = '';

    insert into comments (post_id, user_id, parent_id, text, created_at)
    values (
      _post, _uid, _parent, left(btrim(_n->>'text'), 2000),
      coalesce(nullif(_n->>'created_at', '')::timestamptz, nullif(_n->>'time', '')::timestamptz, now())
    )
    returning id into _new_id;

    if _n ? 'editHistory' and jsonb_typeof(_n->'editHistory') = 'array'
       and jsonb_array_length(_n->'editHistory') > 0 then
      update comments
      set edit_history = _n->'editHistory',
          edited_at = coalesce(nullif(_n->>'editedAt', '')::timestamptz, now())
      where id = _new_id;
    end if;

    if jsonb_typeof(_n->'likedBy') = 'array' then
      for _liker in select value from jsonb_array_elements_text(_n->'likedBy') loop
        begin
          insert into comment_likes (comment_id, user_id)
          select _new_id, p.id from profiles p where p.id = _liker::uuid
          on conflict do nothing;
        exception when others then null;
        end;
      end loop;
    end if;

    perform pg_temp.import_comment_nodes(_post, _n->'replies', _new_id);
  end loop;
end $$;

do $$
declare
  _p record;
begin
  -- app.rpc lets the import keep original timestamps and update counts
  perform set_config('app.rpc', '1', true);
  for _p in
    select id, comments from posts
    where jsonb_typeof(comments) = 'array' and jsonb_array_length(comments) > 0
      and not exists (select 1 from comments c where c.post_id = posts.id)
  loop
    perform pg_temp.import_comment_nodes(_p.id, _p.comments, null);
  end loop;
  perform set_config('app.rpc', '', true);
end $$;

-- Rebuild every post's copy from the table.
do $$
declare
  _id bigint;
begin
  for _id in select id from posts loop
    perform public.rebuild_post_comments(_id);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7. Function permissions (trigger / internal functions are not RPCs)
-- ---------------------------------------------------------------------
revoke execute on function
  public.comments_before_write(),
  public.sync_comment_like_count(),
  public.comments_refresh_post(),
  public.profiles_refresh_comment_authors(),
  public.posts_reset_comments(),
  public.rebuild_post_comments(bigint),
  public.comment_tree(bigint, bigint)
from public, anon, authenticated;

commit;
