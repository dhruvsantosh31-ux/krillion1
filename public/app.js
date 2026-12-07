const $ = (id) => document.getElementById(id);
const MULT = { k:1e3, thousand:1e3, m:1e6, mil:1e6, million:1e6, b:1e9, bn:1e9, billion:1e9, t:1e12, trillion:1e12, quadrillion:1e15 };

function parseGuess(str) {
  const s = str.trim().toLowerCase().replace(/,/g, "").replace(/\s+/g, " ");
  const m = s.match(/^([0-9]*\.?[0-9]+(?:e[+-]?\d+)?)\s*([a-z]*)$/);
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  if (!m[2]) return n;
  return MULT[m[2]] ? n * MULT[m[2]] : NaN;
}

function fmt(n) {
  if (n >= 1e15 || (n > 0 && n < 0.001)) return n.toExponential(2).replace("e+", " × 10^");
  const units = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"]];
  for (const [v, w] of units) if (n >= v) return +(n / v).toPrecision(4) + " " + w;
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function scoreFor(guess, answer) {
  const err = Math.abs(Math.log10(guess / answer)); // orders of magnitude off
  return Math.max(0, Math.round(100 * (1 - err / 2)));
}
const tier = (s) => (s >= 80 ? "g" : s >= 50 ? "m" : "b");
const EMOJI = { g: "🟩", m: "🟨", b: "🟥" };

let puzzle, state;
// Tie saved progress to the exact questions, so edits to today's puzzle start fresh.
function hash(str) { let h = 0; for (const c of str) h = (Math.imul(31, h) + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }
const storeKey = () => "ballpark-" + puzzle.puzzle + "-" + hash(puzzle.questions.map((x) => x.q).join("|"));

function save() { localStorage.setItem(storeKey(), JSON.stringify(state)); }

function renderProgress() {
  $("progress").innerHTML = puzzle.questions.map((_, i) => {
    const r = state.results[i];
    return `<span class="${r ? tier(r.score) : i === state.results.length ? "cur" : ""}"></span>`;
  }).join("");
}

function showQuestion() {
  const i = state.results.length;
  if (i >= puzzle.questions.length) return finish();
  renderProgress();
  $("game").hidden = false;
  $("result").hidden = true;
  $("form").hidden = false;
  $("question").textContent = `${i + 1}. ${puzzle.questions[i].q}`;
  $("unit").textContent = puzzle.questions[i].unit;
  $("guess").value = "";
  $("parsed").textContent = "";
  $("guess").focus();
}

$("guess").addEventListener("input", () => {
  const v = parseGuess($("guess").value);
  $("parsed").textContent = isFinite(v) && v > 0 ? "= " + fmt(v) : $("guess").value ? "Enter a positive number" : "";
});

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const guess = parseGuess($("guess").value);
  if (!(isFinite(guess) && guess > 0)) return;
  const i = state.results.length;
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const r = await fetch("/api/answer", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ puzzle: puzzle.puzzle, index: i }),
    });
    if (!r.ok) { location.reload(); return; }
    const { answer } = await r.json();
    const score = scoreFor(guess, answer);
    state.results.push({ guess, answer, score });
    save();
    renderProgress();
    $("form").hidden = true;
    $("result").hidden = false;
    const ratio = guess / answer;
    const off = ratio >= 1 ? `${fmt(ratio)}× too high` : `${fmt(1 / ratio)}× too low`;
    $("answer").innerHTML = `Answer: <b>${fmt(answer)}</b> ${puzzle.questions[i].unit}<br>You said ${fmt(guess)} (${Math.abs(ratio - 1) < 0.005 ? "spot on!" : off})`;
    $("qscore").textContent = `+${score} points`;
    $("next").textContent = i === puzzle.questions.length - 1 ? "See results" : "Next";
    $("next").focus();
  } finally { if (btn) btn.disabled = false; }
});
$("next").addEventListener("click", showQuestion);

function finish() {
  $("game").hidden = true;
  $("done").hidden = false;
  const total = state.results.reduce((a, r) => a + r.score, 0);
  $("total").textContent = `${total} / ${puzzle.questions.length * 100}`;
  const grid = state.results.map((r) => EMOJI[tier(r.score)]).join("");
  $("grid").textContent = grid;

  const stats = JSON.parse(localStorage.getItem("ballpark-stats") || '{"played":0,"best":0,"streak":0,"last":0,"sum":0}');
  if (stats.last !== puzzle.puzzle) {
    stats.streak = stats.last === puzzle.puzzle - 1 ? stats.streak + 1 : 1;
    stats.played++; stats.sum += total; stats.best = Math.max(stats.best, total); stats.last = puzzle.puzzle;
    localStorage.setItem("ballpark-stats", JSON.stringify(stats));
  }
  $("stats").textContent = `Played ${stats.played} · Streak ${stats.streak} · Best ${stats.best} · Avg ${Math.round(stats.sum / stats.played)}`;
  $("share").onclick = async () => {
    const text = `Ballpark #${puzzle.puzzle} — ${total}/${puzzle.questions.length * 100}\n${grid}\n${location.origin}`;
    try { await navigator.clipboard.writeText(text); $("share").textContent = "Copied!"; }
    catch { prompt("Copy your results:", text); }
  };
}

(async function init() {
  puzzle = await (await fetch("/api/today")).json();
  $("meta").textContent = `Puzzle #${puzzle.puzzle} · ${puzzle.date}`;
  state = JSON.parse(localStorage.getItem(storeKey()) || '{"results":[]}');
  showQuestion();
})();
