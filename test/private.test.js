import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../private/worker.js";

const TEAM = "https://example.cloudflareaccess.com";
const ALGO = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const pair = await crypto.subtle.generateKey(ALGO, true, ["sign", "verify"]);
const stranger = await crypto.subtle.generateKey(ALGO, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };

const site = { "bills_2027GS.json": { bills: [] }, "legislators.json": { legislators: [] } };
globalThis.fetch = async (url) =>
  Response.json(String(url).endsWith("/certs") ? { keys: [jwk] } : site[String(url).split("/").pop()]);

function d1() {
  const db = new DatabaseSync(":memory:");
  const prepare = (q) => {
    let args = [];
    const st = db.prepare.bind(db, q);
    const wrap = {
      bind: (...a) => ((args = a), wrap),
      run: async () => st().run(...args),
      all: async () => ({ results: st().all(...args) }),
    };
    return wrap;
  };
  return { prepare, batch: async (list) => { for (const s of list) await s.run(); } };
}

const env = {
  ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: "aud1", ALLOWED_EMAIL: "me@example.com",
  SITE_DATA: "https://example.test/", DB: d1(),
  ASSETS: { fetch: async () => new Response("page") },
};

const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function token(claims = {}, key = pair.privateKey, alg = "RS256") {
  const body = enc({ alg, kid: "k1" }) + "." + enc({ iss: TEAM, aud: ["aud1"], email: "me@example.com", exp: Date.now() / 1000 + 600, ...claims });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  return body + "." + Buffer.from(sig).toString("base64url");
}

async function hit(path, { jwt, body, origin = "https://p.test", env: e = env } = {}) {
  const headers = {};
  if (jwt) headers["Cf-Access-Jwt-Assertion"] = jwt;
  if (body) Object.assign(headers, { "Content-Type": "application/json", Origin: origin });
  return worker.fetch(new Request("https://p.test" + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) }), e);
}

test("strangers get nothing, page or data", async () => {
  const bad = [
    undefined, "a.b.c",
    await token({}, stranger.privateKey),
    await token({ aud: ["other"] }),
    await token({ iss: "https://evil.cloudflareaccess.com" }),
    await token({ exp: 1 }),
    await token({ email: "other@example.com" }),
    await token({}, pair.privateKey, "none"),
  ];
  for (const jwt of bad) {
    for (const path of ["/", "/app.js", "/api/all"]) assert.equal((await hit(path, { jwt })).status, 403);
  }
});

test("a missing secret locks everyone out", async () => {
  const jwt = await token();
  for (const k of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ALLOWED_EMAIL"]) {
    assert.equal((await hit("/api/all", { jwt, env: { ...env, [k]: "" } })).status, 403);
  }
});

test("the owner can save and read back", async () => {
  const jwt = await token();
  assert.equal((await hit("/api/note", { jwt, body: { bill: "HB0001", text: "test note" } })).status, 200);
  assert.equal((await hit("/api/position", { jwt, body: { bill: "HB0001", seat: "H1", stance: "yes" } })).status, 200);
  const made = await (await hit("/api/bill", { jwt, body: { title: "Test bill" } })).json();
  const res = await hit("/api/all", { jwt });
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
  const all = await res.json();
  assert.equal(all.notes[0].text, "test note");
  assert.equal(all.positions[0].stance, "yes");
  assert.equal(all.own[0].id, made.id);
  await hit("/api/position", { jwt, body: { bill: "HB0001", seat: "H1", stance: "" } });
  assert.equal((await (await hit("/api/all", { jwt })).json()).positions.length, 0);
});

test("bad writes are refused", async () => {
  const jwt = await token();
  assert.equal((await hit("/api/note", { jwt, origin: "https://evil.test", body: { bill: "HB0001", text: "x" } })).status, 403);
  assert.equal((await hit("/api/note", { jwt, body: { bill: "x'; --", text: "x" } })).status, 400);
  assert.equal((await hit("/api/position", { jwt, body: { bill: "HB0001", seat: "H1", stance: "maybe" } })).status, 400);
});

test("page files never skip the sign-in check", () => {
  assert.match(readFileSync("private/wrangler.jsonc", "utf8"), /"run_worker_first": true/);
});
