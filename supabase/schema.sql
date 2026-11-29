-- Daily Check-in: Supabase schema
-- Run in the Supabase SQL editor on an empty project. Test with supabase/rls_test.sql.
-- Every table has row-level security on, so the database itself decides who can read what.
-- The app UI is not trusted.
--
-- Model (mirrors store.js paths):
--   journals          <- settings/main     the person's name, medications
--   journal_members   <- members/*         1 patient + up to 5 supporters, each with their own name and message
--   entries           <- entries/{id}      what supporters may see (a stub for "Only me", no notes for "Hide my words")
--   private_entries   <- data/users/{uid}  the full entry, readable ONLY by its author
--   invites                                one-time codes to add a supporter

create extension if not exists pgcrypto with schema extensions;

create table public.journals (
  id           uuid primary key default gen_random_uuid(),
  created_by   uuid not null default auth.uid() references auth.users on delete cascade,
  patient_name text not null check (char_length(patient_name) between 1 and 40),
  meds         jsonb not null default '[]'::jsonb,   -- [{id,name,start}]
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table public.journal_members (
  journal_id   uuid not null references public.journals on delete cascade,
  user_id      uuid not null references auth.users on delete cascade,
  role         text not null check (role in ('patient', 'supporter')),
  display_name text not null check (char_length(display_name) between 1 and 40),
  message      text check (char_length(message) <= 1000),   -- supporter: message to the patient; patient: note to self
  joined_at    timestamptz not null default now(),
  primary key (journal_id, user_id)
);
create unique index one_patient_per_journal on public.journal_members (journal_id) where role = 'patient';

create table public.entries (
  journal_id   uuid not null references public.journals on delete cascade,
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  role         text not null check (role in ('patient', 'supporter')),
  entry_date   date not null,
  is_private   boolean not null default false,   -- "Only me": row carries no data
  notes_hidden boolean not null default false,   -- "Hide my words"
  data         jsonb not null default '{}'::jsonb,  -- ratings, sleep, appetite, meds, checkboxes, notes
  updated_at   timestamptz not null default now(),
  primary key (journal_id, user_id, role, entry_date),
  check (not is_private or data = '{}'::jsonb),
  check (not notes_hidden or coalesce(data->>'notes', '') = '')
);

create table public.private_entries (
  journal_id uuid not null references public.journals on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  entry_date date not null,
  visibility text not null check (visibility in ('nonotes', 'private')),
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (journal_id, user_id, entry_date)
);

create table public.invites (
  code       text primary key default upper(encode(extensions.gen_random_bytes(5), 'hex')),  -- 10 chars, easy to type
  journal_id uuid not null references public.journals on delete cascade,
  role       text not null default 'supporter' check (role = 'supporter'),
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days',
  used_by    uuid references auth.users on delete set null,
  used_at    timestamptz
);

-- Helpers live in a private schema the API does not expose, so they can't be called over REST.
-- (security definer so policies don't recurse into journal_members' own policy)
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
create or replace function private.is_member(j uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.journal_members where journal_id = j and user_id = auth.uid())
$$;
create or replace function private.my_role(j uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.journal_members where journal_id = j and user_id = auth.uid()
$$;
revoke execute on function private.is_member(uuid) from public, anon;
revoke execute on function private.my_role(uuid) from public, anon;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.my_role(uuid) to authenticated;

alter table public.journals        enable row level security;
alter table public.journal_members enable row level security;
alter table public.entries         enable row level security;
alter table public.private_entries enable row level security;
alter table public.invites         enable row level security;

-- Column-level limits: what an update can ever change
revoke update on public.journals from anon, authenticated;
grant update (patient_name, meds, updated_at) on public.journals to authenticated;
revoke update on public.journal_members from anon, authenticated;
grant update (display_name, message) on public.journal_members to authenticated;

-- journals: members read and update (meds); creating one goes through create_journal(); only the patient deletes
create policy "members read journal"    on public.journals for select to authenticated using (private.is_member(id));
create policy "members update journal"  on public.journals for update to authenticated using (private.is_member(id)) with check (private.is_member(id));
create policy "patient deletes journal" on public.journals for delete to authenticated using (private.my_role(id) = 'patient');

-- Only the patient may change their own name; their member row follows
create or replace function private.guard_journal_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.patient_name is distinct from old.patient_name then
    if private.my_role(new.id) is distinct from 'patient' then
      raise exception 'only the person checking in can change their name';
    end if;
    update journal_members set display_name = new.patient_name where journal_id = new.id and role = 'patient';
  end if;
  return new;
end $$;
revoke execute on function private.guard_journal_update() from public, anon, authenticated;
create trigger guard_journal_update before update on public.journals
  for each row execute function private.guard_journal_update();

-- members: see everyone in your journal; edit only your own name/message;
-- supporters can leave, the patient can remove supporters, nobody removes the patient
create policy "members see members"       on public.journal_members for select to authenticated using (private.is_member(journal_id));
create policy "edit own member row"       on public.journal_members for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "leave or remove supporter" on public.journal_members for delete to authenticated
  using (role = 'supporter' and (user_id = (select auth.uid()) or private.my_role(journal_id) = 'patient'));

-- shared entries: every member reads; you write only your own rows, in your own role
create policy "members read entries" on public.entries for select to authenticated using (private.is_member(journal_id));
create policy "insert own entries"   on public.entries for insert to authenticated
  with check (user_id = (select auth.uid()) and role = private.my_role(journal_id));
create policy "update own entries"   on public.entries for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and role = private.my_role(journal_id));
create policy "delete own entries"   on public.entries for delete to authenticated
  using (user_id = (select auth.uid()));

-- private entries: author only. Supporters cannot read these, whatever the app does.
create policy "author only" on public.private_entries for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and private.my_role(journal_id) = 'patient');

-- invites: the patient creates and sees them; accepting goes through accept_invite()
create policy "patient manages invites" on public.invites for all to authenticated
  using (private.my_role(journal_id) = 'patient')
  with check (private.my_role(journal_id) = 'patient');

-- Create a journal and join it as the person checking in, in one step
create or replace function public.create_journal(p_patient_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare j uuid; n text := left(trim(p_patient_name), 40);
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(n, '') = '' then raise exception 'name required'; end if;
  insert into journals (created_by, patient_name) values (auth.uid(), n) returning id into j;
  insert into journal_members (journal_id, user_id, role, display_name) values (j, auth.uid(), 'patient', n);
  return j;
end $$;

-- A supporter joins with a one-time code (max 5 supporters per journal)
create or replace function public.accept_invite(p_code text, p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare inv invites; n text := left(trim(p_name), 40);
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(n, '') = '' then raise exception 'name required'; end if;
  select * into inv from invites where code = upper(trim(p_code)) and used_by is null and expires_at > now() for update;
  if not found then raise exception 'invite not valid'; end if;
  if exists (select 1 from journal_members where journal_id = inv.journal_id and user_id = auth.uid()) then
    raise exception 'already in this journal';
  end if;
  if (select count(*) from journal_members where journal_id = inv.journal_id and role = 'supporter') >= 5 then
    raise exception 'supporter limit reached';
  end if;
  insert into journal_members (journal_id, user_id, role, display_name) values (inv.journal_id, auth.uid(), 'supporter', n);
  update invites set used_by = auth.uid(), used_at = now() where code = inv.code;
  return inv.journal_id;
end $$;

-- Only signed-in users may call the functions
revoke execute on function public.create_journal(text) from public, anon;
revoke execute on function public.accept_invite(text, text) from public, anon;
grant execute on function public.create_journal(text) to authenticated;
grant execute on function public.accept_invite(text, text) to authenticated;

-- Indexes for foreign keys (fast cascades when an account or journal is deleted)
create index if not exists entries_user_id_idx         on public.entries (user_id);
create index if not exists invites_journal_id_idx      on public.invites (journal_id);
create index if not exists invites_created_by_idx      on public.invites (created_by);
create index if not exists invites_used_by_idx         on public.invites (used_by);
create index if not exists journal_members_user_id_idx on public.journal_members (user_id);
create index if not exists journals_created_by_idx     on public.journals (created_by);
create index if not exists private_entries_user_id_idx on public.private_entries (user_id);

-- Realtime (live updates between phones)
alter publication supabase_realtime add table public.journals, public.journal_members, public.entries, public.private_entries;
