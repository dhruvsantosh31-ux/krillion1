(() => {
  const $ = (id) => document.getElementById(id);
  let pin = sessionStorage.getItem("ballpark-pin") || "";

  async function api(method, url, body) {
    const r = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json", "X-Admin-Pin": pin },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { status: r.status });
    return data;
  }
  const msg = (text, bad) => { $("edMsg").textContent = text; $("edMsg").className = "edmsg" + (bad ? " bad" : " ok"); };

  // ----- Unlock / lock -----
  async function unlock() {
    try {
      const info = await api("POST", "/api/admin/login");
      sessionStorage.setItem("ballpark-pin", pin);
      $("pinForm").hidden = true;
      $("pinOpen").hidden = false;
      $("editor").hidden = false;
      $("persistWarn").hidden = info.persistent;
      $("edDate").value = info.today;
      loadDay();
    } catch (e) {
      pin = "";
      sessionStorage.removeItem("ballpark-pin");
      $("pinMsg").textContent = e.message;
    }
  }
  $("pinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    pin = $("pin").value.trim();
    $("pin").value = "";
    $("pinMsg").textContent = "";
    unlock();
  });
  $("lock").addEventListener("click", () => {
    pin = "";
    sessionStorage.removeItem("ballpark-pin");
    $("editor").hidden = true;
    $("pinOpen").hidden = true;
    $("pinForm").hidden = false;
  });

  // ----- Question rows -----
  function row(q = { q: "", a: "", unit: "" }) {
    const d = document.createElement("div");
    d.className = "qrow";
    d.innerHTML = `
      <span class="num"></span>
      <input class="q" placeholder="Question" maxlength="300">
      <input class="a" placeholder="Answer (number)" inputmode="decimal">
      <input class="u" placeholder="Unit" maxlength="40">
      <button class="ghost del" title="Remove">✕</button>`;
    d.querySelector(".q").value = q.q;
    d.querySelector(".a").value = q.a;
    d.querySelector(".u").value = q.unit || "";
    d.querySelector(".del").onclick = () => { const p = d.parentNode; d.remove(); renumber(p); };
    return d;
  }
  function renumber(container) {
    [...container.children].forEach((r, i) => (r.querySelector(".num").textContent = i + 1 + "."));
  }
  function fill(container, list) {
    container.innerHTML = "";
    list.forEach((q) => container.appendChild(row(q)));
    renumber(container);
  }
  function add(container) {
    const r = row();
    container.appendChild(r);
    renumber(container);
    r.querySelector(".q").focus();
  }
  function collect(container) {
    return [...container.children].map((r) => ({
      q: r.querySelector(".q").value,
      a: Number(r.querySelector(".a").value.replace(/,/g, "")),
      unit: r.querySelector(".u").value,
    }));
  }

  // ----- Tabs -----
  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
      $("tab-day").hidden = t.dataset.tab !== "day";
      $("tab-bank").hidden = t.dataset.tab !== "bank";
      msg("");
      if (t.dataset.tab === "bank") loadBank();
    })
  );

  // ----- By date -----
  async function loadDay() {
    msg("");
    try {
      const d = await api("GET", "/api/admin/day?date=" + $("edDate").value);
      fill($("dayRows"), d.questions);
      $("edStatus").textContent = d.custom ? "Your own questions" : "From the bank";
      $("edStatus").className = "pill " + (d.custom ? "custom" : "");
      $("dayReset").hidden = !d.custom;
    } catch (e) { msg(e.message, true); }
  }
  $("edDate").addEventListener("change", loadDay);
  $("dayAdd").onclick = () => add($("dayRows"));
  $("daySave").onclick = async () => {
    try {
      await api("PUT", "/api/admin/day", { date: $("edDate").value, questions: collect($("dayRows")) });
      await loadDay();
      msg("Saved. Players will see these on " + $("edDate").value + ". Reload the page to see the change in the game below.");
    } catch (e) { msg(e.message, true); }
  };
  $("dayReset").onclick = async () => {
    if (!confirm("Remove your questions for this date and go back to the bank's questions?")) return;
    try { await api("DELETE", "/api/admin/day?date=" + $("edDate").value); await loadDay(); msg("This date now uses bank questions."); }
    catch (e) { msg(e.message, true); }
  };

  // ----- Bank -----
  async function loadBank() {
    try { fill($("bankRows"), (await api("GET", "/api/admin/bank")).questions); }
    catch (e) { msg(e.message, true); }
  }
  $("bankAdd").onclick = () => add($("bankRows"));
  $("bankSave").onclick = async () => {
    try { await api("PUT", "/api/admin/bank", { questions: collect($("bankRows")) }); msg("Bank saved."); }
    catch (e) { msg(e.message, true); }
  };

  // ----- Backup -----
  $("backup").onclick = async () => {
    try {
      const data = await api("GET", "/api/admin/backup");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      a.download = "ballpark-backup-" + new Date().toISOString().slice(0, 10) + ".json";
      a.click();
    } catch (e) { msg(e.message, true); }
  };

  if (pin) unlock();
})();
