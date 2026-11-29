/* Storage adapter.
   The app only ever talks to this small Firestore-style API, so the backend can be swapped:
     db.doc(path).get() / .set(obj) / .delete() / .onSnapshot(cb, onErr)
     db.collection(path).onSnapshot(cb, onErr)   cb({docs:[{id, exists, data()}]})
     db.collection(path).doc(id)
     user.id(), user.can(permission)
   Backends:
     'claude' : the claude.ai artifact runtime (claude.use('db'), claude.use('user'))
     'local'  : this browser only (localStorage). Nothing leaves the device.
   Next: a 'supabase' backend with real accounts; see supabase/schema.sql. */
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

  async function connect() {
    if (typeof claude !== 'undefined' && claude && typeof claude.use === 'function') {
      try {
        const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
        if (db) return { backend: 'claude', db, user };
      } catch (e) {}
    }
    try { localStorage.setItem('ck-test', '1'); localStorage.removeItem('ck-test'); } catch (e) { return { backend: 'none', db: null, user: null }; }
    return localBackend();
  }

  window.Store = { connect };
})();
