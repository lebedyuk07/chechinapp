-- Privacy test for the Daily Check-in database.
-- Paste into the Supabase SQL editor and run. It creates three throwaway users
-- (person checking in, supporter, outsider), acts as each, tries everything they
-- shouldn't be able to do, then raises an "error" holding the results, which
-- rolls the whole thing back. Nothing is saved. Every line should say PASS.
do $$
declare
  A uuid := gen_random_uuid(); B uuid := gen_random_uuid(); C uuid := gen_random_uuid();
  J uuid; v_code text; n int; res text := E'\n';
begin
  insert into auth.users (id, email, aud, role) values
    (A, 'rls-a@test.invalid', 'authenticated', 'authenticated'),
    (B, 'rls-b@test.invalid', 'authenticated', 'authenticated'),
    (C, 'rls-c@test.invalid', 'authenticated', 'authenticated');

  -- ===== A: person checking in =====
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  J := public.create_journal('TestPatient', '');
  res := res || 'PASS patient created journal' || E'\n';
  insert into public.invites (journal_id) values (J) returning code into v_code;
  res := res || case when v_code ~ '^[0-9A-F]{10}$' then 'PASS ' else 'FAIL ' end || 'invite code format ' || v_code || E'\n';
  insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, A, 'patient', '2026-01-01', '{"mood":6,"notes":"shared words"}');
  insert into public.entries (journal_id, user_id, role, entry_date, is_private, data) values (J, A, 'patient', '2026-01-02', true, '{}');
  insert into public.entries (journal_id, user_id, role, entry_date, notes_hidden, data) values (J, A, 'patient', '2026-01-03', true, '{"mood":4,"notes":""}');
  insert into public.private_entries (journal_id, user_id, entry_date, visibility, data) values
    (J, A, '2026-01-02', 'private', '{"mood":2,"notes":"SECRET-ONLY-ME"}'),
    (J, A, '2026-01-03', 'nonotes', '{"mood":4,"notes":"SECRET-HIDDEN-WORDS"}');
  res := res || 'PASS patient wrote shared, private-stub, hidden-words and private rows' || E'\n';
  update public.entries set data = '{"mood":7,"notes":"edited"}' where user_id = A and entry_date = '2026-01-01';
  get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'patient can edit own entry' || E'\n';
  begin
    insert into public.entries (journal_id, user_id, role, entry_date, is_private, data) values (J, A, 'patient', '2026-01-04', true, '{"mood":1}');
    res := res || 'FAIL private stub with data was accepted' || E'\n';
  exception when others then res := res || 'PASS private stub carrying data is refused' || E'\n'; end;

  -- ===== C: outsider, before anyone joins =====
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  begin
    insert into public.invites (journal_id) values (J);
    res := res || 'FAIL outsider created an invite' || E'\n';
  exception when others then res := res || 'PASS outsider cannot create invites' || E'\n'; end;

  -- ===== B: supporter joins =====
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  res := res || case when public.accept_invite(lower(v_code), 'TestSupporter') = J then 'PASS ' else 'FAIL ' end || 'supporter joined with lowercase code' || E'\n';
  select count(*) into n from public.journals where id = J and supporter_name = 'TestSupporter';
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'supporter name filled in on join' || E'\n';
  select count(*) into n from public.private_entries;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter reads ZERO private entries (n=' || n || ')' || E'\n';
  select count(*) into n from public.entries where journal_id = J;
  res := res || case when n = 3 then 'PASS ' else 'FAIL ' end || 'supporter sees the 3 shared rows (n=' || n || ')' || E'\n';
  select count(*) into n from public.entries where data::text like '%SECRET%';
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'no secret text visible to supporter' || E'\n';
  select count(*) into n from public.entries where entry_date = '2026-01-02' and is_private and data = '{}';
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'private day appears only as an empty stub' || E'\n';
  begin
    insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, B, 'patient', '2026-01-05', '{"mood":1}');
    res := res || 'FAIL supporter wrote as patient' || E'\n';
  exception when others then res := res || 'PASS supporter cannot write as the patient' || E'\n'; end;
  begin
    insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, A, 'patient', '2026-01-06', '{"mood":1}');
    res := res || 'FAIL supporter wrote a row under the patient''s id' || E'\n';
  exception when others then res := res || 'PASS supporter cannot write under the patient''s id' || E'\n'; end;
  update public.entries set data = '{"mood":1}' where user_id = A;
  get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot edit patient entries (rows=' || n || ')' || E'\n';
  delete from public.entries where user_id = A; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot delete patient entries (rows=' || n || ')' || E'\n';
  delete from public.private_entries; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot delete private entries (rows=' || n || ')' || E'\n';
  begin
    insert into public.private_entries (journal_id, user_id, entry_date, visibility, data) values (J, B, '2026-01-01', 'private', '{}');
    res := res || 'FAIL supporter wrote a private entry' || E'\n';
  exception when others then res := res || 'PASS supporter cannot write private entries' || E'\n'; end;
  insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, B, 'supporter', '2026-01-01', '{"mood":5}');
  res := res || 'PASS supporter can write own entry' || E'\n';
  select count(*) into n from public.invites;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot see invites (n=' || n || ')' || E'\n';
  delete from public.journals where id = J; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot delete the journal' || E'\n';
  update public.journal_members set role = 'patient' where user_id = B; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot promote themself to patient' || E'\n';

  -- ===== C: outsider =====
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  select (select count(*) from public.journals) + (select count(*) from public.journal_members) + (select count(*) from public.entries)
       + (select count(*) from public.private_entries) + (select count(*) from public.invites) into n;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'outsider reads nothing from any table (n=' || n || ')' || E'\n';
  begin
    perform public.accept_invite(v_code);
    res := res || 'FAIL outsider reused a used code' || E'\n';
  exception when others then res := res || 'PASS used invite code cannot be reused' || E'\n'; end;
  begin
    insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, C, 'supporter', '2026-01-01', '{}');
    res := res || 'FAIL outsider wrote into the journal' || E'\n';
  exception when others then res := res || 'PASS outsider cannot write into the journal' || E'\n'; end;

  -- ===== not signed in =====
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  begin
    select count(*) into n from public.entries;
    res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'signed-out visitor reads 0 entries' || E'\n';
  exception when others then res := res || 'PASS signed-out visitor is refused' || E'\n'; end;
  begin
    perform public.create_journal('x');
    res := res || 'FAIL signed-out visitor created a journal' || E'\n';
  exception when others then res := res || 'PASS signed-out visitor cannot create journals' || E'\n'; end;
  begin
    perform private.is_member(J);
    res := res || 'FAIL anon can call private helper' || E'\n';
  exception when others then res := res || 'PASS private helpers not callable when signed out' || E'\n'; end;

  -- ===== A again =====
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  select count(*) into n from public.private_entries;
  res := res || case when n = 2 then 'PASS ' else 'FAIL ' end || 'patient reads own private entries (n=' || n || ')' || E'\n';
  delete from public.journals where id = J; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'patient can delete the journal' || E'\n';

  raise exception 'TEST RESULTS (rolled back, nothing saved):%', res;
end $$;
