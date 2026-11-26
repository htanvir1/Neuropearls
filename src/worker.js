// NeuroPearls — Cloudflare Worker: API, D1 storage and the daily web push.
const TOPICS = ["Clinical", "Investigations", "Prescribing", "Procedures", "Emergencies", "Exams", "Wellbeing", "Other"];
const KINDS = ["Course", "Conference", "Meeting", "Teaching", "Deadline", "Other"];
const PUSH_HOSTS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SEED = [
  ["seed-polg-1", "POLG is a great mimic. One gene, very different pictures: a child with refractory seizures and liver failure (Alpers–Huttenlocher), an adult with sensory ataxic neuropathy, dysarthria and ophthalmoparesis (SANDO/MIRAS), myoclonic epilepsy with myopathy, or isolated ptosis + CPEO. Think POLG when ataxia, neuropathy and eye movement restriction turn up together.", "Clinical", 1795722180000],
  ["seed-polg-2", "New refractory focal seizures, especially occipital, epilepsia partialis continua or status, with no clear cause? Send POLG before reaching for valproate. Valproate is contraindicated in POLG disease and can trigger fatal liver failure, even in patients who seemed well before.", "Prescribing", 1795722240000],
  ["seed-westphal-3", "Westphal variant = juvenile-onset Huntington's (onset before 20). Here HD looks parkinsonian rather than choreiform: rigidity, bradykinesia and dystonia dominate, often with seizures and falling school performance, and chorea is minimal or absent. CAG repeats are usually large (often >60), mostly paternally inherited through anticipation. A young person with parkinsonism and a family history of HD has HD until proven otherwise, even without chorea.", "Clinical", 1795722300000],
];

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS pearls (id TEXT PRIMARY KEY, text TEXT NOT NULL, topic TEXT NOT NULL, created_at INTEGER NOT NULL, day TEXT NOT NULL, token_hash TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL, end_date TEXT, time TEXT, place TEXT, link TEXT, notes TEXT, created_at INTEGER NOT NULL, token_hash TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
  ]);
  const seeded = await db.prepare("SELECT v FROM kv WHERE k='seeded'").first();
  if (!seeded) {
    await db.batch([
      ...SEED.map(([id, text, topic, at]) => db.prepare("INSERT OR IGNORE INTO pearls (id,text,topic,created_at,day) VALUES (?,?,?,?,?)").bind(id, text, topic, at, "2026-11-26")),
      db.prepare("INSERT OR REPLACE INTO kv (k,v) VALUES ('seeded','1')"),
    ]);
  }
  schemaReady = true;
}

// ---------- helpers ----------
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const err = (msg, status = 400) => json({ error: msg }, status);
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const londonDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = new TextEncoder();

async function sha256(s) {
  const h = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const x = enc.encode(a), y = enc.encode(b);
  if (x.length !== y.length) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}
const newId = () => crypto.randomUUID();
const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(24)));

function hash32(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
// Fixed for the whole day: picked once, then remembered so new posts don't change it.
async function pearlOfDay(db, day = londonDay()) {
  const saved = await db.prepare("SELECT v FROM kv WHERE k='potd'").first();
  if (saved) {
    const [d, id] = saved.v.split("|");
    if (d === day) { const p = await db.prepare("SELECT id,text,topic,created_at,day FROM pearls WHERE id=?").bind(id).first(); if (p) return p; }
  }
  const { results } = await db.prepare("SELECT id,text,topic,created_at,day FROM pearls WHERE day<? ORDER BY created_at ASC").bind(day).all();
  const pool = results.length ? results : (await db.prepare("SELECT id,text,topic,created_at,day FROM pearls ORDER BY created_at ASC").all()).results;
  if (!pool.length) return null;
  const p = pool[hash32(day) % pool.length];
  await db.prepare("INSERT OR REPLACE INTO kv (k,v) VALUES ('potd',?)").bind(day + "|" + p.id).run();
  return p;
}

// ---------- VAPID / web push (no payload: the service worker fetches the text) ----------
async function vapidKeys(db) {
  const row = await db.prepare("SELECT v FROM kv WHERE k='vapid'").first();
  if (row) return JSON.parse(row.v);
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const keys = { priv: await crypto.subtle.exportKey("jwk", pair.privateKey), pub: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)) };
  await db.prepare("INSERT OR IGNORE INTO kv (k,v) VALUES ('vapid',?)").bind(JSON.stringify(keys)).run();
  const saved = await db.prepare("SELECT v FROM kv WHERE k='vapid'").first();
  return JSON.parse(saved.v);
}
async function vapidJwt(keys, audience, subject) {
  const head = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64url(enc.encode(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey("jwk", keys.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head + "." + body));
  return head + "." + body + "." + b64url(sig);
}
function allowedEndpoint(u) {
  try { const url = new URL(u); return url.protocol === "https:" && PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith("." + h)); }
  catch { return false; }
}
async function pushAll(env) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT endpoint FROM subs").all();
  if (!results.length) return { sent: 0, removed: 0 };
  const keys = await vapidKeys(db);
  const origin = (await db.prepare("SELECT v FROM kv WHERE k='origin'").first())?.v || "https://neuropearls.workers.dev";
  const jwts = new Map();
  let sent = 0, removed = 0;
  await Promise.all(results.map(async ({ endpoint }) => {
    const aud = new URL(endpoint).origin;
    if (!jwts.has(aud)) jwts.set(aud, await vapidJwt(keys, aud, origin));
    try {
      const r = await fetch(endpoint, { method: "POST", headers: { TTL: "43200", Urgency: "normal", "Content-Length": "0", Authorization: `vapid t=${jwts.get(aud)}, k=${keys.pub}` } });
      if (r.status === 404 || r.status === 410) { await db.prepare("DELETE FROM subs WHERE endpoint=?").bind(endpoint).run(); removed++; }
      else if (r.ok) sent++;
      else console.log("push failed", r.status, aud, await r.text());
    } catch (e) { console.log("push error", aud, String(e)); }
  }));
  return { sent, removed };
}

// ---------- API ----------
async function api(req, env, url) {
  const db = env.DB, path = url.pathname, m = req.method;
  if (!env.JOIN_CODE) return err("This app has no JOIN_CODE set yet. Add it in the Cloudflare dashboard.", 500);
  await ensureSchema(db);
  if (!same(req.headers.get("x-join-code") || "", env.JOIN_CODE)) return err("Wrong team code.", 401);
  const admin = !!env.ADMIN_CODE && same(req.headers.get("x-admin-code") || "", env.ADMIN_CODE);

  // remember our public origin for the VAPID "sub" claim
  const origin = url.origin;
  if (!api.originSaved && origin.startsWith("https://")) { api.originSaved = true; await db.prepare("INSERT OR REPLACE INTO kv (k,v) VALUES ('origin',?)").bind(origin).run(); }

  if (path === "/api/check" && m === "GET") return json({ ok: true, admin });

  if (path === "/api/state" && m === "GET") {
    const [p, e, potd] = await Promise.all([
      db.prepare("SELECT id,text,topic,created_at AS createdAt,day FROM pearls ORDER BY created_at DESC LIMIT 1000").all(),
      db.prepare("SELECT id,title,kind,date,end_date AS endDate,time,place,link,notes,created_at AS createdAt FROM events ORDER BY date ASC LIMIT 1000").all(),
      pearlOfDay(db),
    ]);
    return json({ pearls: p.results, events: e.results, potdId: potd?.id || null, today: londonDay() });
  }

  if (path === "/api/today" && m === "GET") {
    const p = await pearlOfDay(db);
    const in7 = londonDay(new Date(Date.now() + 7 * 864e5));
    const soon = await db.prepare("SELECT title,date FROM events WHERE date>=? AND date<=? ORDER BY date ASC LIMIT 1").bind(londonDay(), in7).first();
    return json({ title: p ? "Pearl of the day · " + p.topic : "NeuroPearls", body: p ? p.text : "Share today's learning point with the team.", soon: soon ? `${soon.title} on ${soon.date}` : "" });
  }

  if (path === "/api/pearls" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    const text = str(b.text, 500), topic = TOPICS.includes(b.topic) ? b.topic : "Other";
    if (text.length < 3) return err("Write a pearl first.");
    const id = newId(), token = newToken(), now = Date.now();
    await db.prepare("INSERT INTO pearls (id,text,topic,created_at,day,token_hash) VALUES (?,?,?,?,?,?)").bind(id, text, topic, now, londonDay(), await sha256(token)).run();
    return json({ id, token });
  }

  if (path === "/api/events" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    const title = str(b.title, 120), date = str(b.date, 10), endDate = str(b.endDate, 10);
    if (!title || !DATE_RE.test(date)) return err("An event needs a title and a start date.");
    if (endDate && (!DATE_RE.test(endDate) || endDate < date)) return err("The end date is before the start.");
    const link = str(b.link, 300);
    if (link && !/^https:\/\//i.test(link)) return err("Links must start with https://");
    const id = newId(), token = newToken();
    await db.prepare("INSERT INTO events (id,title,kind,date,end_date,time,place,link,notes,created_at,token_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, title, KINDS.includes(b.kind) ? b.kind : "Other", date, endDate || null, str(b.time, 40), str(b.place, 120), link, str(b.notes, 400), Date.now(), await sha256(token)).run();
    return json({ id, token });
  }

  const del = path.match(/^\/api\/(pearls|events)\/([\w-]{1,64})$/);
  if (del && m === "DELETE") {
    const [, table, id] = del;
    const row = await db.prepare(`SELECT token_hash FROM ${table} WHERE id=?`).bind(id).first();
    if (!row) return json({ ok: true });
    const tok = req.headers.get("x-delete-token") || "";
    if (!admin && !(row.token_hash && tok && same(await sha256(tok), row.token_hash))) return err("Only the person who posted this, or the moderator, can delete it.", 403);
    await db.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run();
    return json({ ok: true });
  }

  if (path === "/api/vapid" && m === "GET") return json({ key: (await vapidKeys(db)).pub });

  if (path === "/api/subscribe" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    const ep = str(b.endpoint, 1000);
    if (!allowedEndpoint(ep)) return err("That push service isn't supported.");
    const n = await db.prepare("SELECT COUNT(*) AS n FROM subs").first();
    if (n.n >= 1000) return err("Too many devices subscribed.", 429);
    await db.prepare("INSERT OR REPLACE INTO subs (endpoint,created_at) VALUES (?,?)").bind(ep, Date.now()).run();
    return json({ ok: true });
  }
  if (path === "/api/unsubscribe" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    await db.prepare("DELETE FROM subs WHERE endpoint=?").bind(str(b.endpoint, 1000)).run();
    return json({ ok: true });
  }
  if (path === "/api/test-push" && m === "POST") {
    if (!admin) return err("Moderator code needed.", 403);
    return json(await pushAll(env));
  }
  return err("Not found.", 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(req, env, url); }
      catch (e) { console.log("api error", String(e && e.stack || e)); return err("Something went wrong on the server. Try again.", 500); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_ev, env, ctx) {
    ctx.waitUntil((async () => { await ensureSchema(env.DB); console.log("daily push", JSON.stringify(await pushAll(env))); })());
  },
};
