/* Storage adapter.
   The app only ever talks to this small Firestore-style API, so the backend can be swapped:
     db.doc(path).get() / .set(obj) / .delete() / .onSnapshot(cb, onErr)
     db.collection(path).onSnapshot(cb, onErr)   cb({docs:[{id, exists, data()}]})
     db.collection(path).doc(id)
     user.id(), user.can(permission)
   Backends:
     'claude' : the claude.ai artifact runtime (claude.use('db'), claude.use('user'))
     'supabase': real accounts; privacy enforced by row-level security (supabase/schema.sql).
                 Used when config.js has a Supabase URL and key.
     'local'  : this browser only (localStorage). Nothing leaves the device. */
(function () {
  const KEY = 'ck:';
  const listeners = new Set();
  const emit = () => { for (const f of listeners) { try { f(); } catch (e) {} } };
  window.addEventListener('storage', e => { if (!e.key || e.key.startsWith(KEY)) emit(); });

  const read = p => { try { const v = localStorage.getItem(KEY + p); return v == null ? null : JSON.parse(v); } catch (e) { return null; } };
  const snap = p => { const v = read(p); return { id: p.split('/').pop(), exists: v != null, data: () => v }; };
  const watch = (f) => { listeners.add(f); setTimeout(f); return () => listeners.delete(f); };

  function localDoc(path) {
    return {
      get: async () => snap(path),
      set: async v => { localStorage.setItem(KEY + path, JSON.stringify(v)); emit(); },
      delete: async () => { localStorage.removeItem(KEY + path); emit(); },
      onSnapshot: cb => watch(() => cb(snap(path)))
    };
  }
  function localCollection(path) {
    const pre = KEY + path + '/';
    return {
      doc: id => localDoc(path + '/' + id),
      onSnapshot: cb => watch(() => {
        const docs = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(pre) && !k.slice(pre.length).includes('/')) docs.push(snap(k.slice(KEY.length)));
        }
        cb({ docs });
      })
    };
  }
  function localBackend() {
    let id;
    try { id = localStorage.getItem('ck-device-id'); if (!id) { id = 'dev-' + crypto.randomUUID(); localStorage.setItem('ck-device-id', id); } }
    catch (e) { id = 'dev-temp'; }
    return {
      backend: 'local',
      db: { doc: localDoc, collection: localCollection },
      user: { id: async () => id, can: async () => true }
    };
  }

  /* ---------- Supabase ---------- */
  function supabaseBackend(cfg) {
    const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    const auth = {
      client: sb,
      async session() { const { data } = await sb.auth.getSession(); return data.session; },
      async sendCode(email) {
        const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
      },
      async verifyCode(email, token) {
        const { error } = await sb.auth.verifyOtp({ email, token: token.trim(), type: 'email' });
        if (error) throw error;
      },
      async signOut() { await sb.auth.signOut(); },
      onSignIn(cb) { sb.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_IN' && s) setTimeout(() => cb(s)); }); }
    };
    const journal = {
      async create(patientName) {
        const { data, error } = await sb.rpc('create_journal', { p_patient_name: patientName });
        if (error) throw error; return data;
      },
      async join(code, name) {
        const { data, error } = await sb.rpc('accept_invite', { p_code: code, p_name: name });
        if (error) throw error; return data;
      },
      async invite(journalId) {
        const { data, error } = await sb.from('invites').insert({ journal_id: journalId }).select('code, expires_at').single();
        if (error) throw error; return data;
      }
    };
    return { sb, auth, journal };
  }

  /* Maps the app's document paths onto tables for one journal (J) and one user (U). */
  function supabaseDb(sb, J, U) {
    const META = ['date', 'uid', 'role', 'private', 'notesHidden', 'updatedAt', 'vis'];
    const strip = v => { const o = {}; for (const k in v) if (!META.includes(k)) o[k] = v[k]; return o; };
    const ok = r => { if (r.error) throw r.error; return r.data; };
    const ts = s => Date.parse(s) || 0;
    const docOf = (id, v) => ({ id, exists: v != null, data: () => v });

    const fetchSettings = async () => {
      const r = ok(await sb.from('journals').select('patient_name, meds').eq('id', J).maybeSingle());
      return docOf('main', r && { meds: r.meds || [], names: { patient: r.patient_name || '', supporter: '' }, message: '' });
    };
    const fetchMembers = async () => ok(await sb.from('journal_members').select('user_id, role, display_name, message, joined_at')
      .eq('journal_id', J).order('joined_at')).map(r =>
      docOf(r.user_id, { uid: r.user_id, role: r.role, name: r.display_name || '', message: r.message || '', joined: ts(r.joined_at) }));
    const fetchEntries = async () => ok(await sb.from('entries').select('*').eq('journal_id', J)).map(r =>
      docOf(r.entry_date + '_' + r.user_id + '_' + r.role, {
        ...(r.data || {}), date: r.entry_date, uid: r.user_id, role: r.role, updatedAt: ts(r.updated_at),
        ...(r.is_private ? { private: true } : {}), ...(r.notes_hidden ? { notesHidden: true } : {})
      }));
    const fetchMine = async () => ok(await sb.from('private_entries').select('*').eq('journal_id', J).eq('user_id', U)).map(r =>
      docOf('e_' + r.entry_date, { ...(r.data || {}), date: r.entry_date, vis: r.visibility, updatedAt: ts(r.updated_at) }));

    /* Live updates: any change to a table re-runs that table's listeners. */
    const subs = { journals: new Set(), journal_members: new Set(), entries: new Set(), private_entries: new Set() };
    const fire = t => { for (const f of subs[t]) f(); };
    sb.channel('journal-' + J)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'journals', filter: 'id=eq.' + J }, () => fire('journals'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'journal_members', filter: 'journal_id=eq.' + J }, () => fire('journal_members'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'entries', filter: 'journal_id=eq.' + J }, () => fire('entries'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'private_entries', filter: 'journal_id=eq.' + J }, () => fire('private_entries'))
      .subscribe();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const t in subs) fire(t); });
    const listen = (table, fetcher, wrap) => (cb, onErr) => {
      const f = () => fetcher().then(v => cb(wrap(v)), e => onErr && onErr(e));
      subs[table].add(f); f(); return () => subs[table].delete(f);
    };
    const now = () => new Date().toISOString();
    const upsertEntry = async v => { ok(await sb.from('entries').upsert({
      journal_id: J, user_id: U, role: v.role, entry_date: v.date,
      is_private: !!v.private, notes_hidden: !!v.notesHidden,
      data: v.private ? {} : strip(v), updated_at: now()
    }, { onConflict: 'journal_id,user_id,role,entry_date' })); fire('entries'); };
    const privateDoc = date => ({
      set: async v => { ok(await sb.from('private_entries').upsert({
        journal_id: J, user_id: U, entry_date: date, visibility: v.vis, data: strip(v), updated_at: now()
      }, { onConflict: 'journal_id,user_id,entry_date' })); fire('private_entries'); },
      delete: async () => { ok(await sb.from('private_entries').delete().eq('journal_id', J).eq('user_id', U).eq('entry_date', date)); fire('private_entries'); }
    });

    function doc(path) {
      const [col, id] = path.split('/');
      if (col === 'settings') return {
        get: fetchSettings,
        set: async v => { ok(await sb.from('journals').update({
          patient_name: v.names.patient, meds: v.meds || [], updated_at: now()
        }).eq('id', J)); fire('journals'); fire('journal_members'); },
        onSnapshot: listen('journals', fetchSettings, d => d)
      };
      if (col === 'members') return {
        get: async () => docOf(id, ok(await sb.from('journal_members').select('role').eq('journal_id', J).eq('user_id', id).maybeSingle())),
        /* your own name and message only (role is fixed when you create or join) */
        set: async v => {
          const patch = {};
          if (typeof v.name === 'string') patch.display_name = v.name;
          if (typeof v.message === 'string') patch.message = v.message || null;
          if (!Object.keys(patch).length) return;
          ok(await sb.from('journal_members').update(patch).eq('journal_id', J).eq('user_id', id)); fire('journal_members');
        },
        /* leave (yourself) or remove a supporter (person checking in only; enforced by the database) */
        delete: async () => {
          const r = ok(await sb.from('journal_members').delete().eq('journal_id', J).eq('user_id', id).select('user_id'));
          if (!r.length) throw new Error('not allowed');
          fire('journal_members');
        }
      };
      if (col === 'entries') return { set: upsertEntry };
      throw new Error('Unknown path ' + path);
    }
    function collection(path) {
      if (path === 'entries') return { onSnapshot: listen('entries', fetchEntries, docs => ({ docs })) };
      if (path === 'members') return { onSnapshot: listen('journal_members', fetchMembers, docs => ({ docs })) };
      if (path === 'data/users/' + U) return {
        doc: id => privateDoc(id.replace(/^e_/, '')),
        onSnapshot: listen('private_entries', fetchMine, docs => ({ docs }))
      };
      throw new Error('Unknown collection ' + path);
    }
    return { doc, collection };
  }

  async function connect() {
    if (typeof claude !== 'undefined' && claude && typeof claude.use === 'function') {
      try {
        const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
        if (db) return { backend: 'claude', db, user };
      } catch (e) {}
    }
    const cfg = window.CHECKIN_CONFIG || {};
    if (cfg.supabaseUrl && cfg.supabaseKey && window.supabase) {
      const { sb, auth, journal } = supabaseBackend(cfg);
      const base = { backend: 'supabase', auth, journal, db: null, user: null };
      let session;
      try { session = await auth.session(); } catch (e) { return { ...base, need: 'offline' }; }
      if (!session) return { ...base, need: 'signin' };
      const U = session.user.id, email = session.user.email || '';
      const { data: mem, error } = await sb.from('journal_members').select('journal_id, role').eq('user_id', U).order('joined_at').limit(1);
      if (error) return { ...base, need: 'offline', email };
      if (!mem.length) return { ...base, need: 'journal', email };
      return {
        ...base, email, journalId: mem[0].journal_id, role: mem[0].role,
        db: supabaseDb(sb, mem[0].journal_id, U),
        user: { id: async () => U, can: async () => true }
      };
    }
    try { localStorage.setItem('ck-test', '1'); localStorage.removeItem('ck-test'); } catch (e) { return { backend: 'none', db: null, user: null }; }
    return localBackend();
  }

  window.Store = { connect };
})();
