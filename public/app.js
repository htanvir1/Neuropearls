{
const TOPICS = ["Clinical", "Investigations", "Prescribing", "Procedures", "Emergencies", "Exams", "Wellbeing", "Other"];
const KINDS = ["Course", "Conference", "Meeting", "Teaching", "Deadline", "Other"];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const ymd = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const today = () => ymd(new Date());
const parseD = (s) => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const daysTo = (s) => Math.round((parseD(s) - parseD(today())) / 864e5);
const fmtDay = (s) => { const n = daysTo(s); if (n === 0) return "Today"; if (n === -1) return "Yesterday"; return parseD(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); };
const fmtTime = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

let code = ls.get("np_code", ""), adminCode = ls.get("np_admin", ""), isAdmin = false;
let pearls = [], events = [], potdId = null, topic = "All", kind = "All", loaded = false;
const tokens = ls.get("np_tokens", {});
const saveTokens = () => ls.set("np_tokens", tokens);

async function call(path, opts = {}) {
  const headers = { "x-join-code": code, ...(adminCode ? { "x-admin-code": adminCode } : {}), ...(opts.headers || {}) };
  if (opts.body) headers["content-type"] = "application/json";
  const r = await fetch(path, { ...opts, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { showJoin("That team code didn't work. Check it and try again."); throw new Error("auth"); }
  if (!r.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

/* ---------- join ---------- */
function showJoin(msg = "") { $("app").hidden = true; $("join").hidden = false; $("joinErr").textContent = msg; }
async function showApp() {
  $("join").hidden = true; $("app").hidden = false;
  try { const c = await call("/api/check"); isAdmin = !!c.admin; } catch { return; }
  storeCodeForWorker();
  await refresh(true);
  updateBell();
}
$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault(); code = $("joinCode").value.trim(); if (!code) return;
  try { await call("/api/check"); ls.set("np_code", code); showApp(); } catch (err) { if (err.message !== "auth") $("joinErr").textContent = err.message; }
});
async function storeCodeForWorker() {
  try { const c = await caches.open("np-cfg"); await c.put("/__code", new Response(code)); } catch {}
}

/* ---------- static UI ---------- */
$("pTopic").innerHTML = TOPICS.map((t) => `<option>${t}</option>`).join("");
$("eKind").innerHTML = KINDS.map((t) => `<option>${t}</option>`).join("");
$("filters").innerHTML = ["All", "Saved", ...TOPICS].map((t) => `<button type="button" data-t="${t}" aria-pressed="${t === "All"}">${t}</button>`).join("");
$("kinds").innerHTML = ["All", ...KINDS].map((t) => `<button type="button" data-k="${t}" aria-pressed="${t === "All"}">${t}</button>`).join("");
$("potdDate").textContent = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

const show = (t) => {
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-selected", b.dataset.tab === t);
  $("pearls").hidden = t !== "pearls"; $("events").hidden = t !== "events";
  if (location.hash !== "#" + t) history.replaceState(null, "", "#" + t);
};
document.querySelector(".seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show(b.dataset.tab); });
addEventListener("hashchange", () => show(location.hash === "#events" ? "events" : "pearls"));
show(location.hash === "#events" ? "events" : "pearls");

/* ---------- toast ---------- */
const queue = []; let toastBusy = false, toastTimer = 0, toastAct = null;
function toast(title, body, act) { queue.push({ title, body, act }); if (!toastBusy) nextToast(); }
function nextToast() {
  const t = queue.shift(); if (!t) { toastBusy = false; return; }
  toastBusy = true; $("tT").textContent = t.title; $("tB").textContent = t.body; toastAct = t.act;
  $("toast").classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, 7000);
}
function hideToast() { $("toast").classList.remove("on"); setTimeout(nextToast, 500); }
$("toast").addEventListener("click", () => { clearTimeout(toastTimer); if (toastAct) toastAct(); hideToast(); });

/* ---------- pearls ---------- */
const potd = () => pearls.find((p) => p.id === potdId) || null;
function renderPotd() {
  const p = potd();
  if (!p) { $("potd").textContent = "No pearls yet. Be the first to share one below."; $("potdMeta").innerHTML = ""; return; }
  $("potd").textContent = p.text;
  $("potdMeta").innerHTML = `<span class="chip">${esc(p.topic)}</span><span>Anonymous · ${esc(fmtDay(p.day))}</span>`;
}
function renderFeed() {
  const saved = new Set(ls.get("np_saved", [])), q = $("q").value.trim().toLowerCase();
  const list = pearls.filter((p) => (topic === "All" || (topic === "Saved" ? saved.has(p.id) : p.topic === topic)) && (!q || p.text.toLowerCase().includes(q)));
  if (!list.length) { $("feed").innerHTML = pearls.length ? `<div class="empty">No pearls match.</div>` : ""; return; }
  const asc = [...list].sort((a, b) => a.createdAt - b.createdAt); let last = "", out = "";
  for (const p of asc) {
    if (p.day !== last) { out += `<div class="day">${esc(fmtDay(p.day))}</div>`; last = p.day; }
    const me = !!tokens[p.id], canDel = me || isAdmin;
    out += `<div class="msg${me ? " me" : ""}"><div class="bub">${esc(p.text)}</div><div class="meta"><span class="chip">${esc(p.topic)}</span><span>${me ? "You (only you see this)" : "Anonymous"} · ${esc(fmtTime(p.createdAt))}</span>
<button class="link" data-save="${esc(p.id)}">${saved.has(p.id) ? "Saved ✓" : "Save"}</button><button class="link" data-copy="${esc(p.id)}">Copy</button>${canDel ? `<button class="link" data-del="${esc(p.id)}">Delete</button>` : ""}</div></div>`;
  }
  $("feed").innerHTML = out;
}
const renderPearls = () => { renderPotd(); renderFeed(); };

$("filters").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; topic = b.dataset.t; for (const x of $("filters").children) x.setAttribute("aria-pressed", x === b); renderFeed(); });
$("q").addEventListener("input", renderFeed);
$("pText").addEventListener("input", () => { $("pCount").textContent = $("pText").value.length; });

async function confirmDelete(b, path, id) {
  if (b.textContent !== "Tap again to delete") { b.textContent = "Tap again to delete"; return; }
  await call(path + id, { method: "DELETE", headers: tokens[id] ? { "x-delete-token": tokens[id] } : {} });
  delete tokens[id]; saveTokens(); refresh();
}
$("feed").addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.save) { const s = new Set(ls.get("np_saved", [])); s.has(b.dataset.save) ? s.delete(b.dataset.save) : s.add(b.dataset.save); ls.set("np_saved", [...s]); renderFeed(); }
    if (b.dataset.copy) { const p = pearls.find((x) => x.id === b.dataset.copy); await navigator.clipboard.writeText(p.text); b.textContent = "Copied"; }
    if (b.dataset.del) await confirmDelete(b, "/api/pearls/", b.dataset.del);
  } catch (err) { $("pStatus").textContent = err.message; }
});
$("pForm").addEventListener("submit", async (e) => {
  e.preventDefault(); const text = $("pText").value.trim(); if (!text) return;
  $("pSend").disabled = true;
  try {
    const r = await call("/api/pearls", { method: "POST", body: { text, topic: $("pTopic").value } });
    tokens[r.id] = r.token; saveTokens(); $("pText").value = ""; $("pCount").textContent = 0; $("pStatus").textContent = "Shared anonymously.";
    await refresh();
  } catch (err) { if (err.message !== "auth") $("pStatus").textContent = err.message; }
  $("pSend").disabled = false;
});

/* ---------- events ---------- */
function renderEvents() {
  const past = $("showPast").checked, t = today();
  const up = events.filter((e) => (e.endDate || e.date) >= t).sort((a, b) => a.date.localeCompare(b.date));
  const soon = up.filter((e) => daysTo(e.date) <= 7).length; $("soonCount").textContent = soon ? `· ${soon} this week` : "";
  const n = up[0];
  $("nextUp").innerHTML = n ? `<div class="next"><div class="n">${daysTo(n.date) <= 0 ? "Now" : esc(daysTo(n.date))}<small>${daysTo(n.date) <= 0 ? "on" : daysTo(n.date) === 1 ? "day to go" : "days to go"}</small></div><div><span style="font-size:13px;color:var(--mute)">Next up · ${esc(n.kind)}</span><b>${esc(n.title)}</b><span style="font-size:14px">${esc(fmtDay(n.date))}${n.place ? " · " + esc(n.place) : ""}</span></div></div>` : `<div class="empty">No upcoming events yet. Add the next course or meeting below.</div>`;
  const list = (past ? events : up).filter((e) => kind === "All" || e.kind === kind).sort((a, b) => (past ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)));
  if (!list.length) { $("eList").innerHTML = events.length ? `<div class="empty">Nothing here.</div>` : ""; return; }
  let m = "", out = "";
  for (const e of list) {
    const d = parseD(e.date), mk = d.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    if (mk !== m) { out += `<div class="month">${esc(mk)}</div>`; m = mk; }
    const dt = daysTo(e.date), isPast = (e.endDate || e.date) < t, canDel = !!tokens[e.id] || isAdmin;
    const range = e.endDate && e.endDate !== e.date ? "Until " + parseD(e.endDate).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";
    const link = /^https:\/\//i.test(e.link || "") ? `<a class="link" href="${esc(e.link)}" target="_blank" rel="noopener">Register / info ↗</a>` : "";
    out += `<div class="ev${isPast ? " past" : ""}"><div class="d"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString("en-GB", { weekday: "short" }))}</span></div><div>
<div class="row" style="justify-content:space-between;gap:6px"><span class="chip" style="flex:0 0 auto">${esc(e.kind)}</span>${!isPast && dt >= 0 && dt <= 7 ? `<span class="soon">${dt === 0 ? "Today" : dt === 1 ? "Tomorrow" : "In " + dt + " days"}</span>` : ""}</div>
<h3>${esc(e.title)}</h3><div class="hint">${[range, e.time, e.place].filter(Boolean).map(esc).join(" · ")}</div>${e.notes ? `<p>${esc(e.notes)}</p>` : ""}
<div class="meta" style="margin-left:0">${link}<button class="link" data-ecopy="${esc(e.id)}">Copy details</button>${canDel ? `<button class="link" data-edel="${esc(e.id)}">Delete</button>` : ""}</div></div></div>`;
  }
  $("eList").innerHTML = out;
}
$("showPast").addEventListener("change", renderEvents);
$("kinds").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; kind = b.dataset.k; for (const x of $("kinds").children) x.setAttribute("aria-pressed", x === b); renderEvents(); });
$("eList").addEventListener("click", async (ev) => {
  const b = ev.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.ecopy) {
      const e = events.find((x) => x.id === b.dataset.ecopy);
      const txt = [e.title, `${e.kind} · ${fmtDay(e.date)}${e.endDate && e.endDate !== e.date ? " to " + fmtDay(e.endDate) : ""}${e.time ? " · " + e.time : ""}`, e.place, e.link, e.notes].filter(Boolean).join("\n");
      await navigator.clipboard.writeText(txt); b.textContent = "Copied";
    }
    if (b.dataset.edel) await confirmDelete(b, "/api/events/", b.dataset.edel);
  } catch (err) { $("eStatus").textContent = err.message; }
});
$("eForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("eSend").disabled = true;
  try {
    const r = await call("/api/events", { method: "POST", body: { title: $("eTitle").value, kind: $("eKind").value, date: $("eDate").value, endDate: $("eEnd").value, time: $("eTime").value, place: $("ePlace").value, link: $("eLink").value, notes: $("eNotes").value } });
    tokens[r.id] = r.token; saveTokens(); $("eForm").reset(); $("eMsg").textContent = "Added."; $("addBox").open = false; await refresh();
  } catch (err) { if (err.message !== "auth") $("eMsg").textContent = err.message; }
  $("eSend").disabled = false;
});

/* ---------- data + pop-ups ---------- */
async function refresh(first = false) {
  let s;
  try { s = await call("/api/state"); } catch (err) { if (err.message !== "auth") $("pStatus").textContent = "Can't reach NeuroPearls right now. It may be out of date."; return; }
  const before = new Set(pearls.map((p) => p.id));
  pearls = s.pearls; events = s.events; potdId = s.potdId;
  if ($("pStatus").textContent.startsWith("Can't reach")) $("pStatus").textContent = "";
  renderPearls(); renderEvents();
  if (first || !loaded) { loaded = true; welcomeToasts(); return; }
  const fresh = pearls.filter((p) => !before.has(p.id) && !tokens[p.id]);
  if (fresh.length) { toast("New pearl · " + fresh[0].topic, fresh[0].text, () => show("pearls")); ls.set("np_last", Date.now()); }
}
function welcomeToasts() {
  const last = ls.get("np_last", 0), goP = () => show("pearls");
  const fresh = pearls.filter((p) => p.createdAt > last && !tokens[p.id]).sort((a, b) => b.createdAt - a.createdAt);
  if (last && fresh.length) toast(fresh.length > 1 ? `${fresh.length} new pearls` : "New pearl · " + fresh[0].topic, fresh[0].text, goP);
  else if (ls.get("np_potd", "") !== today() && potd()) toast("Pearl of the day", potd().text, goP);
  ls.set("np_potd", today()); ls.set("np_last", Date.now());
  if (ls.get("np_evday", "") !== today()) {
    const soon = events.filter((e) => e.date >= today() && daysTo(e.date) <= 7).sort((a, b) => a.date.localeCompare(b.date));
    if (soon.length) { const e = soon[0], n = daysTo(e.date); toast("Coming up · " + e.kind, `${e.title} — ${n === 0 ? "today" : n === 1 ? "tomorrow" : "in " + n + " days"}`, () => show("events")); }
    ls.set("np_evday", today());
  }
}
setInterval(() => { if (code && !$("app").hidden && document.visibilityState === "visible") refresh(); }, 60000);
document.addEventListener("visibilitychange", () => { if (code && !$("app").hidden && document.visibilityState === "visible") refresh(); });

/* ---------- daily reminder (web push) ---------- */
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const swReady = "serviceWorker" in navigator ? navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).catch(() => null) : Promise.resolve(null);
const b64ToBytes = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); const raw = atob(s + "=".repeat((4 - s.length % 4) % 4)); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };

async function currentSub() { const reg = await swReady; return reg && reg.pushManager ? reg.pushManager.getSubscription() : null; }
async function updateBell() {
  const sub = await currentSub().catch(() => null), on = !!sub && Notification.permission === "granted";
  $("bell").textContent = on ? "Reminder on" : "Daily reminder"; $("bell").classList.toggle("on", on);
}
$("bell").addEventListener("click", async () => {
  if (isIOS && !standalone) { $("iosHelp").showModal(); return; }
  const reg = await swReady;
  if (!reg || !reg.pushManager || !("Notification" in window)) { toast("Reminders not supported", "This browser can't show NeuroPearls reminders. Try Chrome, Edge, Firefox or Safari on iPhone (from the home screen).", null); return; }
  try {
    const existing = await reg.pushManager.getSubscription();
    if (existing) { await call("/api/unsubscribe", { method: "POST", body: { endpoint: existing.endpoint } }); await existing.unsubscribe(); toast("Reminder off", "You won't get the daily pearl notification on this device.", null); return updateBell(); }
    if ((await Notification.requestPermission()) !== "granted") { toast("Notifications are blocked", "Allow notifications for NeuroPearls in your phone or browser settings, then try again.", null); return; }
    const { key } = await call("/api/vapid");
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await call("/api/subscribe", { method: "POST", body: { endpoint: sub.endpoint } });
    await storeCodeForWorker();
    toast("Reminder on", "You'll get the pearl of the day every morning at 8am.", null);
  } catch (err) { if (err.message !== "auth") toast("Couldn't turn on reminders", err.message, null); }
  updateBell();
});

/* ---------- settings ---------- */
$("openSettings").addEventListener("click", () => { $("adminCode").value = adminCode; $("testPush").hidden = !isAdmin; $("adminMsg").textContent = isAdmin ? "Moderator mode is on." : ""; $("settings").showModal(); });
$("closeSettings").addEventListener("click", () => $("settings").close());
$("adminForm").addEventListener("submit", async (e) => {
  e.preventDefault(); adminCode = $("adminCode").value.trim();
  try { const c = await call("/api/check"); isAdmin = !!c.admin; } catch { return; }
  if (adminCode && !isAdmin) { $("adminMsg").textContent = "That moderator code isn't right."; adminCode = ""; ls.del("np_admin"); return; }
  adminCode ? ls.set("np_admin", adminCode) : ls.del("np_admin");
  $("adminMsg").textContent = isAdmin ? "Moderator mode is on." : "Moderator mode is off."; $("testPush").hidden = !isAdmin; renderPearls(); renderEvents();
});
$("testPush").addEventListener("click", async () => {
  try { const r = await call("/api/test-push", { method: "POST" }); $("adminMsg").textContent = `Sent to ${r.sent} device${r.sent === 1 ? "" : "s"}.`; } catch (err) { $("adminMsg").textContent = err.message; }
});
$("leave").addEventListener("click", () => { ls.del("np_code"); ls.del("np_admin"); code = ""; adminCode = ""; isAdmin = false; $("settings").close(); showJoin(); });

if (code) showApp(); else showJoin();
}
