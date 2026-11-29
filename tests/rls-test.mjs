// Privacy test against the real Supabase project: proves the database (not the app)
// keeps private entries away from the supporter and keeps outsiders out entirely.
// Needs "Allow anonymous sign-ins" turned ON temporarily (Authentication → Sign In / Providers).
// Run:  node tests/rls-test.mjs
// Cleans up its test journal at the end. The throwaway anonymous users stay under
// Authentication → Users; delete them there if you like.
import fs from 'node:fs';

const cfgText = fs.readFileSync(new URL('../config.js', import.meta.url), 'utf8');
const URL_ = cfgText.match(/supabaseUrl:\s*'([^']+)'/)[1];
const KEY = cfgText.match(/supabaseKey:\s*'([^']+)'/)[1];

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  → ' + extra : '')); };

async function signUpAnon() {
  const r = await fetch(URL_ + '/auth/v1/signup', { method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' }, body: '{}' });
  const j = await r.json();
  if (!j.access_token) throw new Error('Anonymous sign-in failed (is it enabled?): ' + JSON.stringify(j));
  return { token: j.access_token, id: j.user.id };
}
const api = u => async (method, path, body, prefer) => {
  const r = await fetch(URL_ + '/rest/v1/' + path, {
    method, headers: { apikey: KEY, authorization: 'Bearer ' + u.token, 'content-type': 'application/json', ...(prefer ? { prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const t = await r.text(); let data; try { data = t ? JSON.parse(t) : null; } catch { data = t; }
  return { ok: r.ok, status: r.status, data };
};

const A = await signUpAnon(), B = await signUpAnon(), C = await signUpAnon();
const a = api(A), b = api(B), c = api(C);
const today = new Date().toISOString().slice(0, 10);

// patient creates journal and an invite
const cj = await a('POST', 'rpc/create_journal', { p_patient_name: 'TestPatient', p_supporter_name: '' });
check('patient can create a journal', cj.ok, JSON.stringify(cj.data));
const J = cj.data;
const inv = await a('POST', 'invites', { journal_id: J }, 'return=representation');
check('patient can create an invite', inv.ok && inv.data[0]?.code, JSON.stringify(inv.data));
const code = inv.data[0].code;

// outsider cannot create invites for someone else's journal
const badInv = await c('POST', 'invites', { journal_id: J }, 'return=representation');
check('outsider cannot create an invite', !badInv.ok);

// supporter joins
const jn = await b('POST', 'rpc/accept_invite', { p_code: code.toLowerCase(), p_supporter_name: 'TestSupporter' });
check('supporter can join with the code (case-insensitive)', jn.ok && jn.data === J, JSON.stringify(jn.data));
const reuse = await c('POST', 'rpc/accept_invite', { p_code: code });
check('used code cannot be reused', !reuse.ok);
const jr = await b('GET', `journals?id=eq.${J}&select=supporter_name`);
check('supporter name filled in on join', jr.data?.[0]?.supporter_name === 'TestSupporter', JSON.stringify(jr.data));

// patient writes: one shared day, one "Only me" day, one "Hide my words" day
const d1 = '2026-01-01', d2 = '2026-01-02', d3 = '2026-01-03';
const up = (u, rows) => u('POST', 'entries?on_conflict=journal_id,user_id,role,entry_date', rows, 'resolution=merge-duplicates');
check('patient writes shared entry', (await up(a, { journal_id: J, user_id: A.id, role: 'patient', entry_date: d1, data: { mood: 6, notes: 'shared words' } })).ok);
check('patient writes private stub', (await up(a, { journal_id: J, user_id: A.id, role: 'patient', entry_date: d2, is_private: true, data: {} })).ok);
check('patient writes hidden-words entry', (await up(a, { journal_id: J, user_id: A.id, role: 'patient', entry_date: d3, notes_hidden: true, data: { mood: 4, notes: '' } })).ok);
const stubWithData = await up(a, { journal_id: J, user_id: A.id, role: 'patient', entry_date: '2026-01-04', is_private: true, data: { mood: 1 } });
check('database refuses a "private" stub that carries data', !stubWithData.ok);
const pe = await a('POST', 'private_entries', [
  { journal_id: J, user_id: A.id, entry_date: d2, visibility: 'private', data: { mood: 2, notes: 'SECRET-ONLY-ME' } },
  { journal_id: J, user_id: A.id, entry_date: d3, visibility: 'nonotes', data: { mood: 4, notes: 'SECRET-HIDDEN-WORDS' } }]);
check('patient writes private entries', pe.ok, JSON.stringify(pe.data));

// supporter view
const bPriv = await b('GET', `private_entries?journal_id=eq.${J}&select=*`);
check('supporter reads ZERO private entries', bPriv.ok && bPriv.data.length === 0, JSON.stringify(bPriv.data));
const bEnt = await b('GET', `entries?journal_id=eq.${J}&select=*`);
const txt = JSON.stringify(bEnt.data);
check('supporter sees the 3 shared rows', bEnt.ok && bEnt.data.length === 3, txt);
check('no secret text reaches the supporter', !txt.includes('SECRET'));
check('supporter sees the private day only as a stub', bEnt.data.find(r => r.entry_date === d2)?.is_private === true && JSON.stringify(bEnt.data.find(r => r.entry_date === d2).data) === '{}');

// supporter tries to cheat
check('supporter cannot write as the patient', !(await up(b, { journal_id: J, user_id: B.id, role: 'patient', entry_date: d1, data: { mood: 1 } })).ok);
check('supporter cannot write into the patient\'s rows', !(await up(b, { journal_id: J, user_id: A.id, role: 'patient', entry_date: d1, data: { mood: 1 } })).ok);
const patchA = await b('PATCH', `entries?journal_id=eq.${J}&user_id=eq.${A.id}`, { data: { mood: 1 } }, 'return=representation');
check('supporter cannot edit the patient\'s entries', !patchA.ok || patchA.data.length === 0);
check('supporter cannot write private entries', !(await b('POST', 'private_entries', { journal_id: J, user_id: B.id, entry_date: d1, visibility: 'private', data: {} })).ok);
check('supporter can write their own entry', (await up(b, { journal_id: J, user_id: B.id, role: 'supporter', entry_date: d1, data: { mood: 5 } })).ok);
const bDel = await b('DELETE', `journals?id=eq.${J}`, undefined, 'return=representation');
check('supporter cannot delete the journal', !bDel.ok || bDel.data.length === 0);

// outsider sees nothing
for (const t of ['journals', 'journal_members', 'entries', 'private_entries', 'invites']) {
  const r = await c('GET', `${t}?select=*`);
  check(`outsider reads nothing from ${t}`, r.ok && r.data.length === 0, JSON.stringify(r.data));
}
check('outsider cannot write into the journal', !(await up(c, { journal_id: J, user_id: C.id, role: 'supporter', entry_date: d1, data: {} })).ok);

// patient still sees everything of their own
const aPriv = await a('GET', `private_entries?journal_id=eq.${J}&select=*`);
check('patient reads own private entries', aPriv.data?.length === 2);

// cleanup
const del = await a('DELETE', `journals?id=eq.${J}`, undefined, 'return=representation');
check('patient can delete the journal (cleanup)', del.ok && del.data.length === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
