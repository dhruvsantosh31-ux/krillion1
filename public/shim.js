// Fathom: when the page is not running inside Claude, provide the same
// db / user / sample interface backed by this site's own server.
(function () {
  if (window.claude && window.claude.use) return;
  const LSK = 'fathom:uid';
  let uid = localStorage.getItem(LSK);
  if (!uid) { uid = 'u' + Math.random().toString(36).slice(2, 12); localStorage.setItem(LSK, uid); }
  const myName = () => { try { return (JSON.parse(localStorage.getItem('fathom3:set') || '{}').name || '').slice(0, 20); } catch (e) { return ''; } };
  const pin = () => { try { return sessionStorage.getItem('fathom2:pin') || ''; } catch (e) { return ''; } };
  const hdr = () => ({ 'content-type': 'application/json', 'x-user': uid, 'x-name': encodeURIComponent(myName()), 'x-admin-pin': pin() });

  let state = { picks: {}, questions: {}, judged: {}, names: {} };
  const subs = { picks: [], questions: [], judged: [] };
  const snap = col => ({ metadata: { fromCache: false }, docs: Object.entries(state[col] || {}).map(([id, v]) => ({ id, data: () => v })) });
  async function pull() {
    try {
      const r = await fetch('/api/state', { headers: hdr() });
      if (!r.ok) throw new Error(r.status);
      state = await r.json();
      for (const col in subs) subs[col].forEach(([cb]) => { try { cb(snap(col)); } catch (e) { console.error(e); } });
    } catch (e) { for (const col in subs) subs[col].forEach(([, err]) => err && err(e)); }
  }
  let timer = null;
  const start = () => { if (!timer) { pull(); timer = setInterval(pull, 8000); } };
  async function send(method, col, id, body) {
    const r = await fetch(`/api/doc/${col}/${encodeURIComponent(id)}`, { method, headers: hdr(), body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (method === 'DELETE') delete state[col][id]; else state[col][id] = body;
    setTimeout(pull, 300);
  }
  const db = {
    doc(path) {
      const [col, id] = path.split('/');
      return {
        async get() { const v = (state[col] || {})[id]; return { exists: v != null, data: () => v }; },
        set: body => send('PUT', col, id, body),
        delete: () => send('DELETE', col, id),
      };
    },
    collection(col) {
      return { onSnapshot(cb, err) { subs[col].push([cb, err]); start(); return () => {}; } };
    },
  };
  const user = {
    id: async () => uid,
    isOwner: async () => null,
    me: async () => ({ name: myName() }),
    profiles: async ids => Object.fromEntries(ids.map(id => [id, { name: state.names[id] || 'Someone' }])),
  };
  const sample = {
    async json(prompt) {
      const m = /Question: "([\s\S]*?)"\nPlayer's answer: (.*)\n/.exec(prompt);
      if (!m) throw new Error('bad prompt');
      let answer; try { answer = JSON.parse(m[2]); } catch (e) { answer = m[2]; }
      const r = await fetch('/api/judge', { method: 'POST', headers: hdr(), body: JSON.stringify({ question: m[1], answer }) });
      if (!r.ok) throw new Error('judge ' + r.status);
      return r.json();
    },
  };
  window.claude = { use: async what => ({ db, user, sample })[what] || null };
})();
