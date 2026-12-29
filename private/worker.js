import { signedIn } from "./access.js";

export const STANCES = ["yes", "lean-yes", "unsure", "lean-no", "no"];

const SCHEMA = [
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

const json = (data, status) =>
  new Response(JSON.stringify(data), { status: status || 200, headers: { "Content-Type": "application/json" } });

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
  const id = "own-" + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT INTO own_bills (id, title) VALUES (?1, ?2)").bind(id, title).run();
  return json({ id, title });
}

const WRITES = { "/api/note": saveNote, "/api/position": savePosition, "/api/bill": addBill };

let ready = null;
function setup(env) {
  if (!ready) ready = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
  return ready;
}

async function route(req, env) {
  if (!(await signedIn(req, env))) return new Response("Not allowed.", { status: 403 });
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
  await setup(env);
  if (url.pathname === "/api/all" && req.method === "GET") return json(await load(env));
  const write = req.method === "POST" && Object.hasOwn(WRITES, url.pathname) && WRITES[url.pathname];
  if (!write) return json({ error: "Not found." }, 404);
  // Another site can't make your browser save things here
  if (req.headers.get("Origin") !== url.origin || !(req.headers.get("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "Not allowed." }, 403);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "Bad request." }, 400);
  return write(env, body);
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
