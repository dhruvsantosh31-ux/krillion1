const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const PER_DAY = 5;
const LAUNCH = Date.UTC(2026, 11, 7); // puzzle #1
const ADMIN_PIN = process.env.ADMIN_PIN || "";

// Where edits are saved. Point DATA_DIR at a persistent disk in production;
// otherwise edits live next to the code and are lost when the host resets it.
const DATA_DIR = process.env.DATA_DIR || __dirname;
const BANK_FILE = path.join(DATA_DIR, "questions.json");
const DAILY_FILE = path.join(DATA_DIR, "daily.json");

// First run on a fresh disk: start from the copies shipped with the code.
fs.mkdirSync(DATA_DIR, { recursive: true });
for (const f of ["questions.json", "daily.json"]) {
  const target = path.join(DATA_DIR, f);
  if (!fs.existsSync(target)) fs.copyFileSync(path.join(__dirname, f), target);
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { console.error(`Could not read ${file}:`, e.message); return fallback; }
}
function writeJSON(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file); // atomic replace, so a crash never leaves half a file
}

let BANK = readJSON(BANK_FILE, []);
let DAILY = readJSON(DAILY_FILE, {});

// Deterministic PRNG so every player gets the same puzzle on the same day.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(n, seed) {
  const rand = mulberry32(seed);
  const arr = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
// Walk through a fresh shuffle of the bank, PER_DAY at a time, so no question
// repeats until the bank is used up.
function bankQuestionsFor(dayNumber) {
  if (BANK.length === 0) return [];
  const perDay = Math.min(PER_DAY, BANK.length);
  const perCycle = Math.floor(BANK.length / perDay);
  const cycle = Math.floor(dayNumber / perCycle);
  const slot = ((dayNumber % perCycle) + perCycle) % perCycle;
  const order = shuffled(BANK.length, 1000 + cycle);
  return order.slice(slot * perDay, slot * perDay + perDay).map((i) => BANK[i]);
}

const dateFor = (day) => new Date(LAUNCH + day * 86400000).toISOString().slice(0, 10);
const dayFor = (date) => Math.round((Date.parse(date + "T00:00:00Z") - LAUNCH) / 86400000);
function todayNumber() {
  const n = new Date();
  return Math.round((Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - LAUNCH) / 86400000);
}
function questionsFor(day) {
  const custom = DAILY[dateFor(day)];
  return Array.isArray(custom) && custom.length ? custom : bankQuestionsFor(day);
}

// Accept only well-formed questions; returns a cleaned list or an error string.
function cleanQuestions(list, { allowEmpty }) {
  if (!Array.isArray(list)) return "Expected a list of questions.";
  if (!allowEmpty && list.length === 0) return "Add at least one question.";
  if (list.length > 500) return "Too many questions.";
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i] || {};
    const q = String(x.q || "").trim();
    const a = Number(x.a);
    const unit = String(x.unit || "").trim();
    if (!q) return `Question ${i + 1} has no text.`;
    if (q.length > 300 || unit.length > 40) return `Question ${i + 1} is too long.`;
    if (!(isFinite(a) && a > 0)) return `Question ${i + 1} needs an answer greater than 0.`;
    out.push({ q, a, unit });
  }
  return out;
}

const app = express();
app.set("trust proxy", 1); // Render sits behind one proxy; use the real visitor IP for PIN lockouts
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------- Player API ----------
app.get("/api/today", (req, res) => {
  const day = todayNumber();
  res.set("Cache-Control", "no-store");
  res.json({
    puzzle: day + 1,
    date: dateFor(day),
    questions: questionsFor(day).map((x) => ({ q: x.q, unit: x.unit || "" })),
  });
});

app.post("/api/answer", (req, res) => {
  const { puzzle, index } = req.body || {};
  const day = Number(puzzle) - 1;
  const list = day === todayNumber() ? questionsFor(day) : null;
  if (!list || !(index >= 0 && index < list.length)) {
    return res.status(400).json({ error: "Invalid puzzle or question." });
  }
  res.json({ answer: Number(list[index].a) });
});

// ---------- Admin API (PIN-protected) ----------
const attempts = new Map(); // ip -> { count, until }
function requirePin(req, res, next) {
  if (!ADMIN_PIN) return res.status(503).json({ error: "Editing is off: set ADMIN_PIN on the server." });
  const ip = req.ip;
  const a = attempts.get(ip) || { count: 0, until: 0 };
  if (a.until > Date.now()) {
    return res.status(429).json({ error: "Too many wrong PINs. Try again in a few minutes." });
  }
  const given = Buffer.from(String(req.get("x-admin-pin") || ""));
  const want = Buffer.from(ADMIN_PIN);
  const ok = given.length === want.length && crypto.timingSafeEqual(given, want);
  if (!ok) {
    a.count++;
    if (a.count >= 5) { a.count = 0; a.until = Date.now() + 5 * 60 * 1000; }
    attempts.set(ip, a);
    return res.status(401).json({ error: "Wrong PIN." });
  }
  attempts.delete(ip);
  next();
}
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && !isNaN(Date.parse(d + "T00:00:00Z"));

app.post("/api/admin/login", requirePin, (req, res) => {
  res.json({ ok: true, today: dateFor(todayNumber()), persistent: !!process.env.DATA_DIR });
});

app.get("/api/admin/day", requirePin, (req, res) => {
  const date = req.query.date;
  if (!validDate(date)) return res.status(400).json({ error: "Bad date." });
  const custom = Array.isArray(DAILY[date]) && DAILY[date].length > 0;
  res.json({ date, custom, questions: custom ? DAILY[date] : bankQuestionsFor(dayFor(date)) });
});

app.put("/api/admin/day", requirePin, (req, res) => {
  const { date, questions } = req.body || {};
  if (!validDate(date)) return res.status(400).json({ error: "Bad date." });
  const clean = cleanQuestions(questions, { allowEmpty: false });
  if (typeof clean === "string") return res.status(400).json({ error: clean });
  DAILY = { ...DAILY, [date]: clean };
  writeJSON(DAILY_FILE, DAILY);
  res.json({ ok: true });
});

app.delete("/api/admin/day", requirePin, (req, res) => {
  const date = req.query.date;
  if (!validDate(date)) return res.status(400).json({ error: "Bad date." });
  const { [date]: _, ...rest } = DAILY;
  DAILY = rest;
  writeJSON(DAILY_FILE, DAILY);
  res.json({ ok: true });
});

app.get("/api/admin/bank", requirePin, (req, res) => res.json({ questions: BANK }));

app.put("/api/admin/bank", requirePin, (req, res) => {
  const clean = cleanQuestions((req.body || {}).questions, { allowEmpty: false });
  if (typeof clean === "string") return res.status(400).json({ error: clean });
  BANK = clean;
  writeJSON(BANK_FILE, BANK);
  res.json({ ok: true });
});

app.get("/api/admin/backup", requirePin, (req, res) => {
  res.json({ bank: BANK, daily: DAILY });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Ballpark running on port ${port}`);
  if (!ADMIN_PIN) console.log("ADMIN_PIN not set: the question editor is disabled.");
});
