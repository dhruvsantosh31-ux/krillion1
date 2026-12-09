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
const ADMIN_PIN = process.env.ADMIN_PIN || ''; // set in Render; the question editor is off without it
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
  if (!ADMIN_PIN) return 'off';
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

// The question editor's code box asks here, so the PIN never has to be in the page.
app.post('/api/pin', (req, res) => {
  const p = pinOk(req);
  res.status(p === 'ok' ? 200 : p === 'off' ? 503 : p === 'locked' ? 429 : 403).json({ ok: p === 'ok' });
});

app.get('/api/state', (req, res) => res.json(data));

app.put('/api/doc/:col/:id', (req, res) => {
  const { col, id } = req.params, b = req.body || {};
  if (id.length > 140) return res.status(400).end();
  if (col === 'questions') {
    const p = pinOk(req); if (p !== 'ok') return res.status(p === 'off' ? 503 : p === 'locked' ? 429 : 403).json({ error: 'wrong code' });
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
  const p = pinOk(req); if (p !== 'ok') return res.status(p === 'off' ? 503 : p === 'locked' ? 429 : 403).json({ error: 'wrong code' });
  delete data.questions[req.params.id]; save(); res.json({ ok: true });
});

// Download everything (copy "questions" into questions.json in the repo to keep them across redeploys).
app.get('/api/backup', (req, res) => {
  const p = pinOk(req); if (p !== 'ok') return res.status(403).end();
  res.json({ questions: Object.fromEntries(Object.entries(data.questions).map(([k, v]) => [k, v.qs])), all: data });
});

// ---------- answer checking: Claude (ANTHROPIC_API_KEY) or Google Gemini (GEMINI_API_KEY, has a free tier)
let client = null;
if (process.env.ANTHROPIC_API_KEY) {
  const Anthropic = require('@anthropic-ai/sdk');
  client = new Anthropic();
}
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com';
const GEMINI_MODELS = (process.env.GEMINI_MODEL || 'gemini-flash-lite-latest,gemini-flash-latest,gemini-2.5-flash-lite,gemini-2.5-flash,gemini-2.0-flash').split(',').map(s => s.trim()).filter(Boolean);
const geminiGone = new Set();   // model names Google says don't exist
const geminiBusyUntil = {};     // model -> time it may be tried again after "high demand"
let geminiLast = null;          // the last model that answered: tried first next time
// Ways to keep the model from "thinking" for long, newest style last; null = send no thinking setting.
// Models reject settings they don't know (400), so each model remembers the first one it accepted.
const THINK_VARIANTS = [{ thinkingBudget: 0 }, { thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
const geminiThink = {}; // model -> index into THINK_VARIANTS
async function askGemini(prompt) {
  const deadline = Date.now() + 17000; // the game waits 20 s
  const now = Date.now();
  let order = GEMINI_MODELS.filter(m => !geminiGone.has(m));
  if (geminiLast && order.includes(geminiLast)) order = [geminiLast, ...order.filter(m => m !== geminiLast)];
  order = [...order.filter(m => !(geminiBusyUntil[m] > now)), ...order.filter(m => geminiBusyUntil[m] > now)];
  let lastErr = null;
  for (const m of order) {
    for (let v = geminiThink[m] || 0; v < THINK_VARIANTS.length; v++) {
      const left = deadline - Date.now();
      if (left < 1500) throw lastErr || new Error('out of time');
      const gen = { responseMimeType: 'application/json', temperature: 0.2 };
      if (THINK_VARIANTS[v]) gen.thinkingConfig = THINK_VARIANTS[v];
      let r;
      try {
        r = await fetch(`${GEMINI_BASE}/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: gen }),
          signal: AbortSignal.timeout(Math.min(8000, left)),
        });
      } catch (e) { lastErr = new Error(`${m}: ${e.message}`); geminiBusyUntil[m] = Date.now() + 60e3; break; }
      if (r.status === 404) { geminiGone.add(m); lastErr = new Error(`model ${m} not found`); break; }
      if (!r.ok) {
        const t = await r.text();
        if (r.status === 400 && v < THINK_VARIANTS.length - 1) { lastErr = new Error(`Gemini ${m} 400 with ${JSON.stringify(THINK_VARIANTS[v])}`); continue; } // try the next setting
        lastErr = new Error(`Gemini ${m} ${r.status}: ${t.replace(/\s+/g, ' ').slice(0, 200)}`); lastErr.status = r.status;
        if (r.status === 503 || r.status === 429 || r.status >= 500) { geminiBusyUntil[m] = Date.now() + 60e3; break; } // busy: try the next model
        if (r.status === 401 || r.status === 403) throw lastErr; // a bad key won't work on another model either
        break; // anything else: try the next model
      }
      const j = await r.json();
      if (geminiLast !== m || geminiThink[m] !== v) console.log(`answers checked with ${m}, thinking setting ${JSON.stringify(THINK_VARIANTS[v])}`);
      geminiThink[m] = v;
      geminiLast = m;
      const text = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).filter(x => !x.thought).map(x => x.text || '').join('');
      if (text) return text;
      lastErr = new Error(`${m}: empty answer`); break;
    }
  }
  throw lastErr || new Error('no Gemini model worked');
}
async function askClaude(prompt) {
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: prompt }],
  });
  if (msg.stop_reason === 'refusal') return '{"valid":false,"canonical":"","pct":1,"interesting":false,"note":""}';
  return msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
}
const checker = client ? 'Claude' : GEMINI_KEY ? 'Gemini' : '';
const judgeHits = new Map();
app.post('/api/judge', async (req, res) => {
  if (!checker) return res.status(503).json({ error: 'answer checking is off' });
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
    const text = checker === 'Claude' ? await askClaude(prompt) : await askGemini(prompt);
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return res.status(502).end();
    const j = JSON.parse(m[0]);
    res.json({ valid: !!j.valid, canonical: str(j.canonical, 40), pct: num(j.pct, 0.01, 70, 1), interesting: j.interesting !== false, note: str(j.note, 90) });
  } catch (e) {
    console.error('judge failed:', e.status || '', e.message);
    res.status(502).end();
  }
});

app.listen(PORT, () => console.log(`Fathom on http://localhost:${PORT}` + (checker ? ` (answers checked by ${checker})` : ' (answer checking off: set GEMINI_API_KEY or ANTHROPIC_API_KEY)')));
