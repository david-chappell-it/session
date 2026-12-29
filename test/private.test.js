import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../private/worker.js";

const site = { "bills_2027GS.json": { bills: [] }, "legislators.json": { legislators: [] } };
globalThis.fetch = async (url) => Response.json(site[String(url).split("/").pop()]);

function d1() {
  const db = new DatabaseSync(":memory:");
  const prepare = (q) => {
    let args = [];
    const wrap = {
      bind: (...a) => ((args = a), wrap),
      run: async () => db.prepare(q).run(...args),
      all: async () => ({ results: db.prepare(q).all(...args) }),
      first: async () => db.prepare(q).get(...args) || null,
    };
    return wrap;
  };
  return { prepare, batch: async (list) => { for (const s of list) await s.run(); } };
}

// stands in for the board Worker's sign-in
const calls = [];
const BOARD = {
  fetch: async (req) => {
    const path = new URL(req.url).pathname;
    calls.push(path);
    if (path !== "/api/login") return Response.json({ ok: true });
    const { username, password } = await req.json();
    if (password !== "right") return Response.json({ error: "Wrong username or password." }, { status: 401 });
    return Response.json({ token: "t", permissions: { notes: username === "owner" } });
  },
};
const env = { SITE_DATA: "https://example.test/", DB: d1(), BOARD, ASSETS: { fetch: async () => new Response("page") } };

function hit(path, { cookie, body, origin = "https://p.test" } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body) Object.assign(headers, { "Content-Type": "application/json", Origin: origin });
  return worker.fetch(new Request("https://p.test" + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) }), env);
}
const signIn = async (username = "owner", password = "right") => hit("/api/login", { body: { username, password } });
const session = async () => (await signIn()).headers.get("Set-Cookie").split(";")[0];

test("no data without a session", async () => {
  for (const cookie of [undefined, "__Host-notes=" + "0".repeat(64)]) {
    assert.equal((await hit("/api/all", { cookie })).status, 401);
    assert.equal((await hit("/api/note", { cookie, body: { bill: "HB0001", text: "x" } })).status, 401);
  }
});

test("only the granted account gets a session", async () => {
  assert.equal((await signIn("owner", "wrong")).status, 401);
  const other = await signIn("someone");
  assert.equal(other.status, 403);
  assert.equal(other.headers.get("Set-Cookie"), null);
  const ok = await signIn();
  assert.match(ok.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Strict/);
  assert.ok(calls.includes("/api/logout"));
});

test("sessions expire and sign-out ends them", async () => {
  const cookie = await session();
  assert.equal((await hit("/api/all", { cookie })).status, 200);
  await hit("/api/logout", { cookie, body: {} });
  assert.equal((await hit("/api/all", { cookie })).status, 401);
  const next = await session();
  await env.DB.prepare("UPDATE sessions SET expires = 1").run();
  assert.equal((await hit("/api/all", { cookie: next })).status, 401);
});

test("save, read back and refuse bad writes", async () => {
  const cookie = await session();
  assert.equal((await hit("/api/note", { cookie, body: { bill: "HB0001", text: "test note" } })).status, 200);
  assert.equal((await hit("/api/position", { cookie, body: { bill: "HB0001", seat: "H1", stance: "yes" } })).status, 200);
  const made = await (await hit("/api/bill", { cookie, body: { title: "Test bill" } })).json();
  const res = await hit("/api/all", { cookie });
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
  const all = await res.json();
  assert.equal(all.notes[0].text, "test note");
  assert.equal(all.positions[0].stance, "yes");
  assert.equal(all.own[0].id, made.id);
  assert.equal((await hit("/api/note", { cookie, origin: "https://evil.test", body: { bill: "HB0001", text: "x" } })).status, 403);
  assert.equal((await hit("/api/note", { cookie, body: { bill: "x'; --", text: "x" } })).status, 400);
  assert.equal((await hit("/api/position", { cookie, body: { bill: "HB0001", seat: "H1", stance: "maybe" } })).status, 400);
});

test("a password change ends every notes session", async () => {
  const cookie = await session();
  const res = await hit("/api/password", { cookie, body: { username: "owner", current: "right", next: "a much longer one" } });
  assert.equal(res.status, 200);
  assert.equal((await hit("/api/all", { cookie })).status, 401);
});
