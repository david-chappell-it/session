// Bill board API. Small on purpose: accounts are a username and password,
// no email, no 2FA. Voting needs an address: it's checked once, and up to 8
// voters (accounts or browsers) per address can vote on every bill. The address
// is not stored for voting, only a keyed hash of it. Nothing here proves a voter
// lives there, so this is not a verified count of real voters.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     username TEXT UNIQUE NOT NULL COLLATE NOCASE,
     pass_hash TEXT NOT NULL,
     salt TEXT NOT NULL,
     profile TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS votes (
     bill TEXT NOT NULL,
     voter TEXT NOT NULL,
     vote TEXT NOT NULL CHECK (vote IN ('yea','nay')),
     house INTEGER,
     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (bill, voter))`,
  `CREATE TABLE IF NOT EXISTS asks (
     ip TEXT NOT NULL,
     minute TEXT NOT NULL,
     n INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (ip, minute))`,
  `CREATE TABLE IF NOT EXISTS members (
     household TEXT NOT NULL,
     voter TEXT NOT NULL,
     PRIMARY KEY (household, voter))`,
  `CREATE TABLE IF NOT EXISTS open_homes (household TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];

let ready = null;
function setup(env) {
  if (!ready) ready = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
  return ready;
}

/* ---------- helpers ---------- */

function cors(req, env) {
  const origin = req.headers.get("Origin") || "";
  const allowed = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim());
  const ok = allowed.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0],
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

const json = (data, status, headers) =>
  new Response(JSON.stringify(data), { status: status || 200, headers: { "Content-Type": "application/json", ...headers } });

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}

// Only these profile fields are kept. Everything is optional.
function cleanProfile(p) {
  p = p || {};
  const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
  const num = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) < 100 ? Number(v) : null);
  return { name: str(p.name, 80), address: str(p.address, 160), city: str(p.city, 60), house: num(p.house), senate: num(p.senate) };
}

async function userFrom(req, env) {
  const m = /^Bearer\s+([a-f0-9]{64})$/.exec(req.headers.get("Authorization") || "");
  if (!m) return null;
  return env.DB.prepare("SELECT u.id, u.username, u.profile FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
    .bind(await sha256(m[1])).first();
}

async function newSession(env, userId) {
  const token = randomHex(32);
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)").bind(await sha256(token), userId).run();
  return token;
}

/* ---------- accounts ---------- */

async function signup(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) return json({ error: "Usernames are 3 to 30 letters, numbers, dots, dashes or underscores." }, 400);
  if (password.length < 6) return json({ error: "Use at least 6 characters for your password." }, 400);
  const salt = randomHex(16);
  const profile = cleanProfile(body.profile);
  try {
    const r = await env.DB.prepare("INSERT INTO users (username, pass_hash, salt, profile) VALUES (?, ?, ?, ?)")
      .bind(username, await hashPassword(password, salt), salt, JSON.stringify(profile)).run();
    return json({ token: await newSession(env, r.meta.last_row_id), username, profile });
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) return json({ error: "That username is taken." }, 409);
    throw e;
  }
}

async function login(req, env) {
  const body = await req.json().catch(() => ({}));
  const u = await env.DB.prepare("SELECT id, username, pass_hash, salt, profile FROM users WHERE username = ?")
    .bind(String(body.username || "").trim()).first();
  if (!u || (await hashPassword(String(body.password || ""), u.salt)) !== u.pass_hash) {
    return json({ error: "Wrong username or password." }, 401);
  }
  return json({ token: await newSession(env, u.id), username: u.username, profile: JSON.parse(u.profile) });
}

async function me(req, env) {
  const u = await userFrom(req, env);
  if (!u) return json({ error: "Not signed in." }, 401);
  if (req.method === "PUT") {
    const profile = cleanProfile((await req.json().catch(() => ({}))).profile);
    await env.DB.prepare("UPDATE users SET profile = ? WHERE id = ?").bind(JSON.stringify(profile), u.id).run();
    return json({ username: u.username, profile });
  }
  return json({ username: u.username, profile: JSON.parse(u.profile) });
}

async function logout(req, env) {
  const m = /^Bearer\s+([a-f0-9]{64})$/.exec(req.headers.get("Authorization") || "");
  if (m) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(m[1])).run();
  return json({ ok: true });
}

/* ---------- households ---------- */

const PER_HOUSEHOLD = 8;

async function sign(env, text) {
  await env.DB.prepare("INSERT OR IGNORE INTO secrets (name, value) VALUES ('household', ?)").bind(randomHex(32)).run();
  const { value } = await env.DB.prepare("SELECT value FROM secrets WHERE name = 'household'").first();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(value), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
}

// So "123 North 500 West Street" and "123 n 500 w" are the same home.
// City and ZIP are left out: the two districts pin down the area.
function normalStreet(street) {
  const short = { north: "n", south: "s", east: "e", west: "w" };
  return String(street).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
    .filter((w) => w && !/^(street|st|avenue|ave|road|rd|drive|dr|lane|ln|way|circle|cir|court|ct|boulevard|blvd|place|pl)$/.test(w))
    .map((w) => short[w] || w).join(" ");
}

// Addresses with no household limit. Kept in the OPEN_ADDRESSES secret, not in
// this public repo: "street, city, UT zip" entries separated by semicolons.
function isOpenAddress(env, street, city, zip) {
  return String(env.OPEN_ADDRESSES || "").split(/[;\n]+/).some((entry) => {
    const [s, c, rest] = entry.split(",").map((x) => (x || "").trim());
    if (!s || normalStreet(s) !== normalStreet(street)) return false;
    const z = (/\d{5}/.exec(rest || "") || [])[0];
    return (!!c && c.toLowerCase() === city.toLowerCase()) || (!!z && zip.startsWith(z));
  });
}

// Checks the address with the state's geocoder and hands back a signed voting pass.
async function household(req, env) {
  const body = await req.json().catch(() => ({}));
  const str = (v, n) => String(v || "").trim().slice(0, n);
  const street = str(body.street, 120), city = str(body.city, 60), zip = str(body.zip, 10);
  const unit = str(body.unit, 20).toLowerCase().replace(/^(apartment|apt|unit|suite|ste|bldg)\.?|[^a-z0-9]/g, "");
  if (!street || (!city && !zip)) return json({ error: "Add your street and your city or ZIP." }, 400);
  if (await tooMany(env, req, "home", 10)) return json({ error: "Too many tries. Wait a minute." }, 429);

  const res = await fetch(env.DISTRICT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action: "districts", street, city, zip }),
  });
  const found = await res.json();
  if (found.status === "not_found") return json({ status: "not_found" });
  const house = Number(found.house), senate = Number(found.senate);
  if (found.status !== "found" || !house || !senate) return json({ error: "The address lookup isn't working right now." }, 502);

  const id = (await sign(env, `home|${house}|${senate}|${normalStreet(street)}|${unit}`)).slice(0, 32);
  // Noted on the server only, so the pass looks like any other
  await env.DB.prepare(isOpenAddress(env, street, city, zip)
    ? "INSERT OR IGNORE INTO open_homes (household) VALUES (?)"
    : "DELETE FROM open_homes WHERE household = ?").bind(id).run();
  const claim = `${id}.${house}.${senate}`;
  return json({ status: "found", house, senate, pass: `${claim}.${await sign(env, claim)}` });
}

async function readPass(env, pass) {
  const m = /^([a-f0-9]{32})\.(\d{1,2})\.(\d{1,2})\.([a-f0-9]{64})$/.exec(String(pass || ""));
  if (!m || (await sign(env, `${m[1]}.${m[2]}.${m[3]}`)) !== m[4]) return null;
  return { household: m[1], house: Number(m[2]) };
}

// True if this voter has (or can take) one of the household's places.
async function joinHousehold(env, home, voter, device) {
  // Someone who voted before signing in keeps the same place and votes
  if (voter.startsWith("user:") && device) {
    const was = `dev:${device}`;
    const moved = await env.DB.prepare("UPDATE OR IGNORE members SET voter = ? WHERE household = ? AND voter = ?").bind(voter, home, was).run();
    if (moved.meta.changes) await env.DB.prepare("UPDATE OR IGNORE votes SET voter = ? WHERE voter = ?").bind(voter, was).run();
  }
  // One statement, so two people arriving together can't both take the last place
  await env.DB.prepare(
    `INSERT OR IGNORE INTO members (household, voter)
     SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM members WHERE household = ?1) < ${PER_HOUSEHOLD}
       OR EXISTS (SELECT 1 FROM open_homes WHERE household = ?1)`).bind(home, voter).run();
  return !!(await env.DB.prepare("SELECT 1 AS ok FROM members WHERE household = ? AND voter = ?").bind(home, voter).first());
}

// Counts requests per internet address per minute.
async function tooMany(env, req, what, limit) {
  const ip = `${what}:${req.headers.get("CF-Connecting-IP") || "unknown"}`;
  const row = await env.DB.prepare(
    `INSERT INTO asks (ip, minute, n) VALUES (?, ?, 1) ON CONFLICT (ip, minute) DO UPDATE SET n = n + 1 RETURNING n`)
    .bind(ip, new Date().toISOString().slice(0, 16)).first();
  return row.n > limit;
}

/* ---------- votes ---------- */

async function tallies(env) {
  const { results } = await env.DB.prepare(
    "SELECT bill, SUM(vote = 'yea') AS yea, SUM(vote = 'nay') AS nay, SUM(house = 62) AS hd62 FROM votes GROUP BY bill").all();
  const out = {};
  for (const r of results) out[r.bill] = { yea: r.yea, nay: r.nay, hd62: r.hd62 };
  return out;
}

async function vote(req, env) {
  const body = await req.json().catch(() => ({}));
  const bill = String(body.bill || "");
  if (!/^[A-Z]{2,4}\d{4}$/.test(bill)) return json({ error: "Bad bill id." }, 400);
  const u = await userFrom(req, env);
  const device = String(body.device || "");
  if (!u && !/^[a-f0-9]{32}$/.test(device)) return json({ error: "Missing device id." }, 400);
  const voter = u ? `user:${u.id}` : `dev:${device}`;
  if (body.vote === "yea" || body.vote === "nay") {
    const home = await readPass(env, body.pass);
    if (!home) return json({ error: "Add your voting address to vote." }, 403);
    if (!(await joinHousehold(env, home.household, voter, /^[a-f0-9]{32}$/.test(device) ? device : ""))) {
      return json({ error: `${PER_HOUSEHOLD} people from this address are already voting. That's the limit.` }, 403);
    }
    const house = home.house;
    await env.DB.prepare(
      `INSERT INTO votes (bill, voter, vote, house) VALUES (?, ?, ?, ?)
       ON CONFLICT (bill, voter) DO UPDATE SET vote = excluded.vote, house = excluded.house, updated_at = datetime('now')`)
      .bind(bill, voter, body.vote, house).run();
  } else {
    await env.DB.prepare("DELETE FROM votes WHERE bill = ? AND voter = ?").bind(bill, voter).run();
  }
  const t = await env.DB.prepare(
    "SELECT SUM(vote = 'yea') AS yea, SUM(vote = 'nay') AS nay, SUM(house = 62) AS hd62 FROM votes WHERE bill = ?").bind(bill).first();
  return json({ bill, yea: t.yea || 0, nay: t.nay || 0, hd62: t.hd62 || 0 });
}

/* ---------- AI search ---------- */

const MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const EMBED = "@cf/baai/bge-small-en-v1.5";
let siteCache = { at: 0, bills: null, vecs: null };

async function siteData(env) {
  if (siteCache.bills && Date.now() - siteCache.at < 10 * 60 * 1000) return siteCache;
  const get = (f) => fetch(env.SITE_DATA + f, { cf: { cacheTtl: 600 } }).then((r) => r.json());
  const [b, v] = await Promise.all([get("bills_2027GS.json"), get("embeddings_2027GS.json").catch(() => ({ bills: {} }))]);
  siteCache = { at: Date.now(), bills: b.bills, vecs: v.bills || {} };
  return siteCache;
}

function cosine(a, b) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / (Math.sqrt(na * nb) || 1);
}

async function ask(req, env) {
  const body = await req.json().catch(() => ({}));
  const q = String(body.q || "").trim().slice(0, 300);
  if (q.length < 3) return json({ error: "Ask a longer question." }, 400);

  // 10 questions a minute per address keeps the free AI allowance safe.
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const minute = new Date().toISOString().slice(0, 16);
  const row = await env.DB.prepare(
    `INSERT INTO asks (ip, minute, n) VALUES (?, ?, 1) ON CONFLICT (ip, minute) DO UPDATE SET n = n + 1 RETURNING n`)
    .bind(ip, minute).first();
  if (row.n > 10) return json({ error: "Too many questions. Try again in a minute." }, 429);

  const { bills, vecs } = await siteData(env);
  let ranked, top;
  if (Object.keys(vecs).length) {
    const qv = (await env.AI.run(EMBED, { text: [q] })).data[0];
    ranked = bills
      .filter((b) => vecs[b.id])
      .map((b) => ({ b, s: cosine(qv, vecs[b.id]) }))
      .sort((x, y) => y.s - x.s);
    top = ranked.filter((r) => r.s > 0.55).slice(0, 12);
  } else {
    // No vectors yet (embed.py hasn't run), so fall back to plain word matches.
    const skip = /^(bill|bills|what|which|about|doing|there|their|would|does|have|that|this|with|from|utah|legislature|session|laws?)$/;
    const words = (q.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !skip.test(w));
    ranked = bills
      .map((b) => {
        const text = [b.title, b.summary, b.description, (b.subjects || []).join(" ")].join(" ").toLowerCase();
        const hits = words.filter((w) => text.includes(w.replace(/s$/, ""))).length;
        return { b, s: words.length ? hits / words.length : 0 };
      })
      .filter((r) => r.s > 0)
      .sort((x, y) => y.s - x.s);
    top = ranked.filter((r) => r.s >= 0.5).slice(0, 12);
  }
  if (!top.length) return json({ answer: "No bill filed so far clearly covers that. Try other words, or check back as more bills are numbered.", bills: [] });
  const context = top.slice(0, 8).map(({ b }) =>
    `${b.label} "${b.title}" (sponsor ${b.sponsor}; status: ${(b.stage || {}).status || "unknown"}): ` +
    (b.summary || b.description || "") + " Provisions: " + (b.provisions || []).join("; ")).join("\n");

  const out = await env.AI.run(MODEL, {
    messages: [
      { role: "system", content:
        "You answer questions about bills in the 2027 Utah General Session using only the bill list given. " +
        "Answer in under 90 words, plain language, neutral, no opinions on whether bills are good. " +
        "Name bills by number (like H.B. 13). Point out the one or two that matter most for the question. " +
        "If none of the bills fit, say no current bill covers it." },
      { role: "user", content: `Question: ${q}\n\nBills:\n${context}` },
    ],
    max_tokens: 220,
    temperature: 0.2,
  });
  return json({ answer: String(out.response || "").trim(), bills: top.map(({ b, s }) => ({ id: b.id, score: Math.round(s * 100) / 100 })) });
}

/* ---------- router ---------- */

export default {
  async fetch(req, env) {
    const headers = cors(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const { pathname } = new URL(req.url);
    let res;
    try {
      await setup(env);
      if (pathname === "/api/signup" && req.method === "POST") res = await signup(req, env);
      else if (pathname === "/api/login" && req.method === "POST") res = await login(req, env);
      else if (pathname === "/api/logout" && req.method === "POST") res = await logout(req, env);
      else if (pathname === "/api/me") res = await me(req, env);
      else if (pathname === "/api/tallies" && req.method === "GET") res = json(await tallies(env));
      else if (pathname === "/api/vote" && req.method === "POST") res = await vote(req, env);
      else if (pathname === "/api/household" && req.method === "POST") res = await household(req, env);
      else if (pathname === "/api/ask" && req.method === "POST") res = await ask(req, env);
      else if (pathname === "/") res = json({ ok: true, service: "bill board api" });
      else res = json({ error: "Not found." }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      res = json({ error: "Something broke on our end." }, 500);
    }
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  },
};
