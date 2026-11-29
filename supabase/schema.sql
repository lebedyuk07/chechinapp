-- Daily Check-in: Supabase schema
-- Run in the Supabase SQL editor. Every table has row-level security on, so the
-- database itself decides who can read what. The app UI is not trusted.
--
-- Model (mirrors store.js paths so the adapter maps 1:1):
--   journals          <- settings/main     names, supporter message, meds
--   journal_members   <- members/{uid}     who is 'patient' / 'supporter'
--   entries           <- entries/{id}      what the supporter is allowed to see
--                                          (a stub for "Only me", no notes for "Hide my words")
--   private_entries   <- data/users/{uid}  the full entry, readable ONLY by its author
--   invites                                one-time codes to add a supporter

create extension if not exists pgcrypto with schema extensions;

create table public.journals (
  id             uuid primary key default gen_random_uuid(),
  created_by     uuid not null default auth.uid() references auth.users on delete cascade,
  patient_name   text not null check (char_length(patient_name) between 1 and 40),
  supporter_name text check (char_length(supporter_name) <= 40),
  message        text check (char_length(message) <= 1000),
  meds           jsonb not null default '[]'::jsonb,   -- [{id,name,start}]
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table public.journal_members (
  journal_id uuid not null references public.journals on delete cascade,
  user_id    uuid not null references auth.users on delete cascade,
  role       text not null check (role in ('patient', 'supporter')),
  joined_at  timestamptz not null default now(),
  primary key (journal_id, user_id)
);
-- one person checking in per journal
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

-- Helpers (security definer so policies don't recurse into journal_members' own policy)
create or replace function public.is_member(j uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from journal_members where journal_id = j and user_id = auth.uid())
$$;
create or replace function public.my_role(j uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from journal_members where journal_id = j and user_id = auth.uid()
$$;

alter table public.journals        enable row level security;
alter table public.journal_members enable row level security;
alter table public.entries         enable row level security;
alter table public.private_entries enable row level security;
alter table public.invites         enable row level security;

-- journals: members read and update; anyone signed in can create one (they become its patient via create_journal)
create policy "members read journal"   on public.journals for select using (public.is_member(id));
create policy "members update journal" on public.journals for update using (public.is_member(id));
create policy "patient deletes journal" on public.journals for delete using (public.my_role(id) = 'patient');

-- members: see who else is in your journal; leave it yourself
create policy "members see members" on public.journal_members for select using (public.is_member(journal_id));
create policy "leave journal"       on public.journal_members for delete using (user_id = auth.uid());

-- shared entries: every member reads; you write only your own rows, in your own role
create policy "members read entries" on public.entries for select using (public.is_member(journal_id));
create policy "write own entries"    on public.entries for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and role = public.my_role(journal_id));

-- private entries: author only. The supporter cannot read these, whatever the app does.
create policy "author only" on public.private_entries for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.my_role(journal_id) = 'patient');

-- invites: the patient creates and sees them; accepting goes through accept_invite()
create policy "patient manages invites" on public.invites for all
  using (public.my_role(journal_id) = 'patient')
  with check (public.my_role(journal_id) = 'patient');

-- Create a journal and join it as the person checking in, in one step
create or replace function public.create_journal(p_patient_name text, p_supporter_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare j uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into journals (created_by, patient_name, supporter_name) values (auth.uid(), p_patient_name, nullif(p_supporter_name, ''))
  returning id into j;
  insert into journal_members (journal_id, user_id, role) values (j, auth.uid(), 'patient');
  return j;
end $$;

-- Supporter joins with a code the patient shared (and fills in their name if the patient left it empty)
create or replace function public.accept_invite(p_code text, p_supporter_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare inv invites;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into inv from invites where code = upper(trim(p_code)) and used_by is null and expires_at > now() for update;
  if not found then raise exception 'invite not valid'; end if;
  if exists (select 1 from journal_members where journal_id = inv.journal_id and user_id = auth.uid()) then
    raise exception 'already in this journal';
  end if;
  insert into journal_members (journal_id, user_id, role) values (inv.journal_id, auth.uid(), inv.role);
  update invites set used_by = auth.uid(), used_at = now() where code = inv.code;
  if nullif(trim(p_supporter_name), '') is not null then
    update journals set supporter_name = coalesce(nullif(supporter_name, ''), left(trim(p_supporter_name), 40)) where id = inv.journal_id;
  end if;
  return inv.journal_id;
end $$;

-- Only signed-in users may call the functions
revoke execute on function public.create_journal(text, text) from public, anon;
revoke execute on function public.accept_invite(text, text) from public, anon;
grant execute on function public.create_journal(text, text) to authenticated;
grant execute on function public.accept_invite(text, text) to authenticated;

-- Realtime (live updates between the two phones)
alter publication supabase_realtime add table public.journals, public.entries, public.private_entries;
