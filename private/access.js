// Checks the token Cloudflare Access adds to each request. Access already blocks
// strangers at the edge; this still refuses them if Access is ever switched off.

const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(b64(s)));

let certs = { at: 0, team: "", keys: [] };
async function keysFor(team, kid) {
  const fresh = certs.team === team && Date.now() - certs.at < 60 * 60 * 1000;
  const known = certs.keys.some((k) => k.kid === kid);
  // a new key id refetches, but not more than once a minute
  if (!fresh || (!known && Date.now() - certs.at > 60 * 1000)) {
    const res = await fetch(`${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error("certs " + res.status);
    certs = { at: Date.now(), team, keys: (await res.json()).keys };
  }
  return certs.keys;
}

export async function signedIn(req, env) {
  const team = String(env.ACCESS_TEAM_DOMAIN || "").replace(/\/+$/, "");
  const aud = env.ACCESS_AUD;
  const email = String(env.ALLOWED_EMAIL || "").trim().toLowerCase();
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !aud || !email) return false;
  try {
    const [h, p, sig] = (req.headers.get("Cf-Access-Jwt-Assertion") || "").split(".");
    if (!sig) return false;
    const head = part(h), claims = part(p);
    if (head.alg !== "RS256") return false;
    const jwk = (await keysFor(team, head.kid)).find((k) => k.kid === head.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64(sig), new TextEncoder().encode(`${h}.${p}`)))) return false;
    const now = Date.now() / 1000;
    return claims.iss === team
      && [].concat(claims.aud).includes(aud)
      && claims.exp > now
      && !(claims.nbf > now + 60)
      && String(claims.email || "").toLowerCase() === email;
  } catch (e) {
    console.error("access check failed", e.message);
    return false;
  }
}
