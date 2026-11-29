-- Privacy test for the Daily Check-in database.
-- Paste into the Supabase SQL editor and run. It creates throwaway users
-- (person checking in, two supporters, an outsider), acts as each, tries everything
-- they shouldn't be able to do, then raises an "error" holding the results, which
-- rolls the whole thing back. Nothing is saved. Every line should say PASS.
do $$
declare
  A uuid := gen_random_uuid();  -- person checking in
  B uuid := gen_random_uuid();  -- supporter 1
  D uuid := gen_random_uuid();  -- supporter 2 (gets removed)
  C uuid := gen_random_uuid();  -- outsider
  J uuid; v_code text; v_code2 text; n int; t text; res text := E'\n';
begin
  insert into auth.users (id, email, aud, role) values
    (A, 'rls-a@test.invalid', 'authenticated', 'authenticated'),
    (B, 'rls-b@test.invalid', 'authenticated', 'authenticated'),
    (D, 'rls-d@test.invalid', 'authenticated', 'authenticated'),
    (C, 'rls-c@test.invalid', 'authenticated', 'authenticated');

  -- ===== A: person checking in =====
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  J := public.create_journal('TestPatient');
  select display_name into t from public.journal_members where user_id = A;
  res := res || case when t = 'TestPatient' then 'PASS ' else 'FAIL ' end || 'patient created journal and is a named member' || E'\n';
  insert into public.invites (journal_id) values (J) returning code into v_code;
  insert into public.invites (journal_id) values (J) returning code into v_code2;
  res := res || case when v_code ~ '^[0-9A-F]{10}$' and v_code <> v_code2 then 'PASS ' else 'FAIL ' end || 'patient made two distinct invite codes' || E'\n';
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
  update public.journal_members set message = 'note to self' where user_id = A; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'patient can write own message' || E'\n';

  -- ===== C: outsider, before anyone joins =====
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  begin
    insert into public.invites (journal_id) values (J);
    res := res || 'FAIL outsider created an invite' || E'\n';
  exception when others then res := res || 'PASS outsider cannot create invites' || E'\n'; end;

  -- ===== B and D: supporters join =====
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  begin
    perform public.accept_invite(v_code, '  ');
    res := res || 'FAIL joined without a name' || E'\n';
  exception when others then res := res || 'PASS joining requires a name' || E'\n'; end;
  res := res || case when public.accept_invite(lower(v_code), 'Supporter One') = J then 'PASS ' else 'FAIL ' end || 'supporter 1 joined with lowercase code' || E'\n';
  perform set_config('request.jwt.claims', json_build_object('sub', D, 'role', 'authenticated')::text, true);
  res := res || case when public.accept_invite(v_code2, 'Supporter Two') = J then 'PASS ' else 'FAIL ' end || 'supporter 2 joined with a second code' || E'\n';

  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  select count(*) into n from public.journal_members where journal_id = J;
  res := res || case when n = 3 then 'PASS ' else 'FAIL ' end || 'supporter sees all 3 members (n=' || n || ')' || E'\n';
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
  update public.entries set data = '{"mood":1}' where user_id = A; get diagnostics n = row_count;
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
  res := res || 'PASS supporter 1 can write own entry' || E'\n';
  select count(*) into n from public.invites;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot see invites (n=' || n || ')' || E'\n';
  delete from public.journals where id = J; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot delete the journal' || E'\n';

  -- member-row rules
  update public.journal_members set display_name = 'Renamed One', message = 'hang in there' where user_id = B; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'supporter can set own name and message' || E'\n';
  update public.journal_members set display_name = 'Hacked' where user_id = D; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot rename another supporter (rows=' || n || ')' || E'\n';
  update public.journal_members set display_name = 'Hacked' where user_id = A; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot rename the patient''s member row (rows=' || n || ')' || E'\n';
  begin
    update public.journal_members set role = 'patient' where user_id = B;
    res := res || 'FAIL supporter changed own role' || E'\n';
  exception when others then res := res || 'PASS supporter cannot change own role' || E'\n'; end;
  begin
    update public.journals set patient_name = 'Hacked' where id = J;
    res := res || 'FAIL supporter renamed the patient' || E'\n';
  exception when others then res := res || 'PASS supporter cannot rename the patient' || E'\n'; end;
  update public.journals set meds = '[{"id":"m1","name":"Med","start":"2026-01-01"}]' where id = J; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'supporter can update the medication list' || E'\n';
  delete from public.journal_members where user_id = D; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot remove another supporter (rows=' || n || ')' || E'\n';
  delete from public.journal_members where user_id = A; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'supporter cannot remove the patient (rows=' || n || ')' || E'\n';

  -- ===== A removes supporter 2; renames self =====
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  update public.journals set patient_name = 'NewName' where id = J; get diagnostics n = row_count;
  select display_name into t from public.journal_members where user_id = A;
  res := res || case when n = 1 and t = 'NewName' then 'PASS ' else 'FAIL ' end || 'patient rename updates their member name too' || E'\n';
  delete from public.journal_members where user_id = D; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'patient can remove a supporter' || E'\n';
  delete from public.journal_members where user_id = A; get diagnostics n = row_count;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'patient cannot remove themself (rows=' || n || ')' || E'\n';

  -- ===== D after removal =====
  perform set_config('request.jwt.claims', json_build_object('sub', D, 'role', 'authenticated')::text, true);
  select (select count(*) from public.journals) + (select count(*) from public.journal_members) + (select count(*) from public.entries) into n;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'removed supporter can no longer read anything (n=' || n || ')' || E'\n';
  begin
    insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, D, 'supporter', '2026-01-09', '{}');
    res := res || 'FAIL removed supporter still wrote' || E'\n';
  exception when others then res := res || 'PASS removed supporter can no longer write' || E'\n'; end;

  -- ===== C: outsider =====
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  select (select count(*) from public.journals) + (select count(*) from public.journal_members) + (select count(*) from public.entries)
       + (select count(*) from public.private_entries) + (select count(*) from public.invites) into n;
  res := res || case when n = 0 then 'PASS ' else 'FAIL ' end || 'outsider reads nothing from any table (n=' || n || ')' || E'\n';
  begin
    perform public.accept_invite(v_code, 'Sneaky');
    res := res || 'FAIL outsider reused a used code' || E'\n';
  exception when others then res := res || 'PASS used invite code cannot be reused' || E'\n'; end;
  begin
    insert into public.entries (journal_id, user_id, role, entry_date, data) values (J, C, 'supporter', '2026-01-01', '{}');
    res := res || 'FAIL outsider wrote into the journal' || E'\n';
  exception when others then res := res || 'PASS outsider cannot write into the journal' || E'\n'; end;

  -- ===== supporter limit (5) =====
  execute 'reset role';
  insert into auth.users (id, email, aud, role)
    select gen_random_uuid(), 'rls-fill' || g || '@test.invalid', 'authenticated', 'authenticated' from generate_series(1, 4) g;
  insert into public.journal_members (journal_id, user_id, role, display_name)
    select J, id, 'supporter', 'Filler' from auth.users where email like 'rls-fill%@test.invalid';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  insert into public.invites (journal_id) values (J) returning code into v_code2;
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  begin
    perform public.accept_invite(v_code2, 'Sixth');
    res := res || 'FAIL a 6th supporter joined' || E'\n';
  exception when others then res := res || 'PASS 6th supporter is refused (limit 5)' || E'\n'; end;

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

  -- ===== B leaves; A cleans up =====
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  delete from public.journal_members where user_id = B; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'supporter can leave the journal' || E'\n';
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  select count(*) into n from public.private_entries;
  res := res || case when n = 2 then 'PASS ' else 'FAIL ' end || 'patient reads own private entries (n=' || n || ')' || E'\n';
  delete from public.journals where id = J; get diagnostics n = row_count;
  res := res || case when n = 1 then 'PASS ' else 'FAIL ' end || 'patient can delete the journal' || E'\n';

  raise exception 'TEST RESULTS (rolled back, nothing saved):%', res;
end $$;
