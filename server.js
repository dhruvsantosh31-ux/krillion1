// Fathom server: serves the game and keeps the shared data
// (daily questions, everyone's picks, checked answers) in one JSON file.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const SEED_FILE = path.join(__dirname, 'questions.json'); // optional, committed backup of daily questions
const ADMIN_PIN = process.env.ADMIN_PIN || '0920';
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';

// ---------- storage
function load() {
  let d = {};
  try { d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
  d.picks = d.picks || {}; d.questions = d.questions || {}; d.judged = d.judged || {}; d.names = d.names || {};
  try {
    const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
    for (const [k, v] of Object.entries(seed)) if (!d.questions[k] && /^D\d+$/.test(k) && Array.isArray(v)) d.questions[k] = { qs: v };
  } catch (e) {}
  return d;
}
let data = load();
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DATA_FILE + '.tmp';
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, DATA_FILE); }
    catch (e) { console.error('save failed', e.message); }
  }, 500);
}

// ---------- PIN check with lockout
const tries = new Map();
function pinOk(req) {
  const ip = req.ip, t = tries.get(ip) || { n: 0, until: 0 };
  if (t.until > Date.now()) return 'locked';
  const a = Buffer.from(String(req.get('x-admin-pin') || '')), b = Buffer.from(ADMIN_PIN);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (ok) { tries.delete(ip); return 'ok'; }
  t.n++; if (t.n >= 5) { t.n = 0; t.until = Date.now() + 5 * 60e3; }
  tries.set(ip, t); return 'bad';
}

// ---------- validation
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
const num = (v, lo, hi, d) => { const x = +v; return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const cleanAns = x => x && typeof x === 'object' ? {
  a: str(x.a, 40), k: str(x.k, 60), l: str(x.l || x.a, 40), p: num(x.p, 0.01, 80, 1.5), v: [0, 1, 2].includes(x.v) ? x.v : 2,
  z: x.z !== false, t: !!x.t, q: typeof x.q === 'string' ? x.q.slice(0, 120) : num(x.q, 0, 1e6, 0), n: str(x.n, 90), w: num(x.w, 0, 1e6, 0),
} : null;
function cleanPicks(b) {
  const out = {}, dives = (b && b.dives) || {};
  Object.keys(dives).filter(k => /^D\d+$/.test(k) && Array.isArray(dives[k])).slice(-60)
    .forEach(k => { out[k] = dives[k].slice(0, 7).map(cleanAns); });
  return { dives: out };
}
const cleanJudged = b => ({ qid: str(b.qid, 60), k: str(b.k, 60), l: str(b.l, 40), p: num(b.p, 0.01, 70, 1), v: b.v === 1 ? 1 : 0, z: b.z !== false, n: str(b.n, 90) });

// ---------- app
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/state', (req, res) => res.json(data));

app.put('/api/doc/:col/:id', (req, res) => {
  const { col, id } = req.params, b = req.body || {};
  if (id.length > 140) return res.status(400).end();
  if (col === 'questions') {
    const p = pinOk(req); if (p !== 'ok') return res.status(p === 'locked' ? 429 : 403).json({ error: 'wrong code' });
    if (!/^D\d+$/.test(id) || !Array.isArray(b.qs) || b.qs.length !== 7) return res.status(400).end();
    data.questions[id] = { qs: b.qs.map(t => str(t, 120)) };
  } else if (col === 'picks') {
    const who = req.get('x-user');
    if (!who || who !== id || !/^u[a-z0-9]{4,20}$/.test(id)) return res.status(403).end();
    data.picks[id] = cleanPicks(b);
    const name = str(decodeURIComponent(req.get('x-name') || ''), 20).trim();
    if (name) data.names[id] = name;
  } else if (col === 'judged') {
    data.judged[id] = cleanJudged(b);
  } else return res.status(404).end();
  save(); res.json({ ok: true });
});

app.delete('/api/doc/questions/:id', (req, res) => {
  const p = pinOk(req); if (p !== 'ok') return res.status(p === 'locked' ? 429 : 403).json({ error: 'wrong code' });
  delete data.questions[req.params.id]; save(); res.json({ ok: true });
});

// Download everything (copy "questions" into questions.json in the repo to keep them across redeploys).
app.get('/api/backup', (req, res) => {
  const p = pinOk(req); if (p !== 'ok') return res.status(403).end();
  res.json({ questions: Object.fromEntries(Object.entries(data.questions).map(([k, v]) => [k, v.qs])), all: data });
});

// ---------- answer checking with Claude (only when ANTHROPIC_API_KEY is set)
let client = null;
if (process.env.ANTHROPIC_API_KEY) {
  const Anthropic = require('@anthropic-ai/sdk');
  client = new Anthropic();
}
const judgeHits = new Map();
app.post('/api/judge', async (req, res) => {
  if (!client) return res.status(503).json({ error: 'answer checking is off' });
  const now = Date.now(), h = (judgeHits.get(req.ip) || []).filter(t => now - t < 3600e3);
  if (h.length >= 120) return res.status(429).end();
  h.push(now); judgeHits.set(req.ip, h);
  const question = str(req.body && req.body.question, 120), answer = str(req.body && req.body.answer, 60);
  if (!question || !answer) return res.status(400).end();
  const prompt = `You judge answers in a party trivia game where rare but correct answers score more points.
Question: "${question}"
Player's answer: ${JSON.stringify(answer)}
There are often thousands of correct answers. Be generous: accept ANY answer that genuinely fits, however obscure, and accept misspellings, typos, plurals, nicknames, brand names and alternate or foreign names when the intended thing is clear.
Decide:
- valid: does it correctly fit the question? Reject only gibberish, jokes, things that clearly don't fit, made-up items and answers far too vague to count.
- canonical: the correctly spelled standard short name for the answer.
- pct: estimated percent (0.01 to 70) of ordinary adults asked this question who would give this same answer first.
- interesting: true if it's a satisfying, clever pick a crowd would applaud, false if it only fits on a technicality.
- note: one fun fact or reason, under 14 words.
Reply with JSON only: {"valid":true,"canonical":"","pct":1,"interesting":true,"note":""}`;
  try {
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 2000,
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: prompt }],
    });
    if (msg.stop_reason === 'refusal') return res.json({ valid: false, canonical: answer, pct: 1, interesting: false, note: '' });
    const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return res.status(502).end();
    const j = JSON.parse(m[0]);
    res.json({ valid: !!j.valid, canonical: str(j.canonical, 40), pct: num(j.pct, 0.01, 70, 1), interesting: j.interesting !== false, note: str(j.note, 90) });
  } catch (e) {
    console.error('judge failed:', e.status || '', e.message);
    res.status(502).end();
  }
});

app.listen(PORT, () => console.log(`Fathom on http://localhost:${PORT}` + (client ? '' : ' (answer checking off: set ANTHROPIC_API_KEY)')));
