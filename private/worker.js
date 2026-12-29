// Sign-in uses the board's own accounts, checked by the board Worker over a
// private binding. Only an account holding private.notes gets in, and this Worker
// keeps its own short session, so a token from the public site opens nothing here.

export const STANCES = ["yes", "lean-yes", "unsure", "lean-no", "no"];

const HOURS = 12;
const COOKIE = "__Host-notes";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS notes (bill TEXT PRIMARY KEY, text TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS positions (
     bill TEXT NOT NULL, seat TEXT NOT NULL, stance TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL, PRIMARY KEY (bill, seat))`,
  // bills with no number yet, typed in by hand
  `CREATE TABLE IF NOT EXISTS own_bills (id TEXT PRIMARY KEY, title TEXT NOT NULL)`,
];

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "font-src https://static1.squarespace.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
};

const json = (data, status, headers) =>
  new Response(JSON.stringify(data), { status: status || 200, headers: { "Content-Type": "application/json", ...headers } });

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const tokenIn = (req) => (new RegExp(`(?:^|; )${COOKIE}=([a-f0-9]{64})(?:;|$)`).exec(req.headers.get("Cookie") || "") || [])[1];
const cookie = (value, age) => ({ "Set-Cookie": `${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict` });

const BILL = /^([A-Z]{2,4}\d{4}|own-[a-f0-9]{16})$/;
const SEAT = /^[HS]\d{1,2}$/;
const clean = (v, n) => String(v == null ? "" : v).slice(0, n);
const stamp = () => new Date().toISOString();

async function publicData(env) {
  const get = async (f) => {
    const res = await fetch(env.SITE_DATA + f, { cf: { cacheTtl: 300 } });
    if (!res.ok) throw new Error(f + " " + res.status);
    return res.json();
  };
  const [b, l] = await Promise.all([get("bills_2027GS.json"), get("legislators.json")]);
  return {
    bills: b.bills.map((x) => ({ id: x.id, label: x.label, title: x.title, sponsor: x.sponsor })),
    legislators: l.legislators.map((x) => ({ seat: x.chamber + x.district, chamber: x.chamber, district: x.district, name: x.name, party: x.party })),
  };
}

async function load(env) {
  const rows = async (q) => (await env.DB.prepare(q).all()).results;
  const [notes, positions, own] = await Promise.all([
    rows("SELECT bill, text FROM notes"),
    rows("SELECT bill, seat, stance, note FROM positions"),
    rows("SELECT id, title FROM own_bills ORDER BY title"),
  ]);
  return { ...(await publicData(env)), notes, positions, own };
}

async function saveNote(env, body) {
  if (!BILL.test(body.bill) || typeof body.text !== "string") return json({ error: "Bad request." }, 400);
  if (body.text.length > 20000) return json({ error: "Notes are limited to 20,000 characters." }, 400);
  if (body.text) {
    await env.DB.prepare(`INSERT INTO notes (bill, text, updated_at) VALUES (?1, ?2, ?3)
      ON CONFLICT (bill) DO UPDATE SET text = ?2, updated_at = ?3`).bind(body.bill, body.text, stamp()).run();
  } else {
    await env.DB.prepare("DELETE FROM notes WHERE bill = ?1").bind(body.bill).run();
  }
  return json({ ok: true });
}

async function savePosition(env, body) {
  const stance = body.stance || "";
  const note = clean(body.note, 500);
  if (!BILL.test(body.bill) || !SEAT.test(body.seat) || (stance && !STANCES.includes(stance))) return json({ error: "Bad request." }, 400);
  if (stance || note) {
    await env.DB.prepare(`INSERT INTO positions (bill, seat, stance, note, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT (bill, seat) DO UPDATE SET stance = ?3, note = ?4, updated_at = ?5`)
      .bind(body.bill, body.seat, stance, note, stamp()).run();
  } else {
    await env.DB.prepare("DELETE FROM positions WHERE bill = ?1 AND seat = ?2").bind(body.bill, body.seat).run();
  }
  return json({ ok: true });
}

async function addBill(env, body) {
  const title = clean(body.title, 120).trim();
  if (!title) return json({ error: "Give the bill a name." }, 400);
  const id = "own-" + hex(crypto.getRandomValues(new Uint8Array(8)));
  await env.DB.prepare("INSERT INTO own_bills (id, title) VALUES (?1, ?2)").bind(id, title).run();
  return json({ id, title });
}

const WRITES = { "/api/note": saveNote, "/api/position": savePosition, "/api/bill": addBill };

let ready = null;
function setup(env) {
  if (!ready) ready = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
  return ready;
}

const board = (env, req, path, headers, body) => env.BOARD.fetch(new Request("https://board" + path, {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": req.headers.get("CF-Connecting-IP") || "unknown", ...headers },
  body,
}));

async function signIn(req, env, body) {
  const res = await board(env, req, "/api/login", {},
    JSON.stringify({ username: clean(body.username, 30), password: clean(body.password, 200) }));
  const found = await res.json().catch(() => ({}));
  if (!res.ok) return json({ error: found.error || "Sign-in isn't working right now." }, res.status);
  // the board's session was only needed to check the password
  await board(env, req, "/api/logout", { Authorization: "Bearer " + found.token });
  if (!found.permissions || found.permissions.notes !== true) return json({ error: "That account can't open this page." }, 403);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (token_hash, expires) VALUES (?1, ?2)").bind(await sha256(token), Date.now() + HOURS * 3600000),
  ]);
  return json({ ok: true }, 200, cookie(token, HOURS * 3600));
}

// Changes the board password, then ends every notes session
async function changePassword(req, env, body) {
  const current = clean(body.current, 200), next = clean(body.next, 200);
  const res = await board(env, req, "/api/login", {}, JSON.stringify({ username: clean(body.username, 30), password: current }));
  const found = await res.json().catch(() => ({}));
  if (!res.ok) return json({ error: found.error || "That didn't save." }, res.status === 401 ? 403 : res.status);
  const bearer = { Authorization: "Bearer " + found.token };
  if (!found.permissions || found.permissions.notes !== true) {
    await board(env, req, "/api/logout", bearer);
    return json({ error: "That account can't open this page." }, 403);
  }
  const done = await board(env, req, "/api/password", bearer, JSON.stringify({ current, password: next }));
  if (!done.ok) {
    await board(env, req, "/api/logout", bearer);
    return json({ error: (await done.json().catch(() => ({}))).error || "That didn't save." }, done.status);
  }
  await env.DB.prepare("DELETE FROM sessions").run();
  return json({ ok: true }, 200, cookie("", 0));
}

async function signedIn(req, env) {
  const token = tokenIn(req);
  if (!token) return false;
  return !!(await env.DB.prepare("SELECT 1 FROM sessions WHERE token_hash = ?1 AND expires > ?2")
    .bind(await sha256(token), Date.now()).first());
}

async function route(req, env) {
  const url = new URL(req.url);
  // the page files hold no data; everything saved is behind /api/
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
  // Another site can't make your browser sign in or save things here
  if (req.method === "POST" && (req.headers.get("Origin") !== url.origin || !(req.headers.get("Content-Type") || "").startsWith("application/json"))) {
    return json({ error: "Not allowed." }, 403);
  }
  await setup(env);
  const body = req.method === "POST" ? await req.json().catch(() => null) : null;
  if (req.method === "POST" && (!body || typeof body !== "object")) return json({ error: "Bad request." }, 400);
  if (url.pathname === "/api/login" && body) return signIn(req, env, body);
  if (!(await signedIn(req, env))) return json({ error: "Sign in first." }, 401);
  if (url.pathname === "/api/logout" && body) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(await sha256(tokenIn(req))).run();
    return json({ ok: true }, 200, cookie("", 0));
  }
  if (url.pathname === "/api/password" && body) return changePassword(req, env, body);
  if (url.pathname === "/api/all" && req.method === "GET") return json(await load(env));
  const write = body && Object.hasOwn(WRITES, url.pathname) && WRITES[url.pathname];
  return write ? write(env, body) : json({ error: "Not found." }, 404);
}

export default {
  async fetch(req, env) {
    let res;
    try {
      res = await route(req, env);
    } catch (e) {
      console.error(e && e.stack || e);
      res = json({ error: "Something broke. Nothing was saved." }, 500);
    }
    res = new Response(res.body, res);
    for (const [k, v] of Object.entries(HEADERS)) res.headers.set(k, v);
    return res;
  },
};
