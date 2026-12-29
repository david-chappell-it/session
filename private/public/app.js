const $ = (id) => document.getElementById(id);
const STANCES = [["yes", "Yes"], ["lean-yes", "Lean yes"], ["unsure", "Unsure"], ["lean-no", "Lean no"], ["no", "No"]];
// Utah Const. art. VI, sec. 22: a bill passes with a majority of all members elected
const NEEDED = { H: { half: 38, "two-thirds": 50 }, S: { half: 15, "two-thirds": 20 } };

let data, current, chamber = "H", needs = "half";
const notes = new Map(), spots = new Map();
// Edits not yet on the server, newest value per thing. Kept until a save works.
const waiting = new Map();
let timer, sending = false;

const el = (tag, props, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

function fail(text) {
  $("problem").textContent = text;
  $("problem").hidden = !text;
}

function askToSignIn() {
  $("signin").hidden = false;
  $("out").hidden = true;
  $("pick").hidden = true;
  $("bill").hidden = true;
  $("account").hidden = true;
}

async function call(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  // the session ran out: ask again, keeping anything not saved yet
  if (res.status === 401 && path !== "/api/login") askToSignIn();
  if (!res.ok) throw new Error(out.error || "That didn't save.");
  return out;
}

function status(text, bad) {
  $("saved").textContent = text;
  $("saved").classList.toggle("bad", !!bad);
}

// One request at a time, so an older value can't land after a newer one
async function flush() {
  clearTimeout(timer);
  if (sending) return;
  sending = true;
  try {
    while (waiting.size) {
      const [key, job] = waiting.entries().next().value;
      status("Saving");
      await call(job.path, job.body);
      if (waiting.get(key) === job) waiting.delete(key);
    }
    status("Saved");
    fail("");
  } catch (e) {
    status("Not saved yet. Trying again.", true);
    fail(e.message === "Failed to fetch" ? "No connection. Keep this page open." : e.message);
    timer = setTimeout(flush, 5000);
  } finally {
    sending = false;
  }
}

function queue(key, path, body, delay) {
  waiting.set(key, { path, body });
  clearTimeout(timer);
  status("Not saved yet");
  timer = setTimeout(flush, delay);
}

addEventListener("beforeunload", (e) => { if (waiting.size) e.preventDefault(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && waiting.size) flush(); });

const allBills = () => [
  ...data.own.map((b) => ({ id: b.id, label: "", title: b.title })),
  ...data.bills,
];
const hasWork = (id) => !!notes.get(id) || [...spots.keys()].some((k) => k.startsWith(id + "|"));

function listBills() {
  const q = $("find").value.trim().toLowerCase();
  const plain = q.replace(/[^a-z0-9]/g, "");
  const match = (b) => !q || b.title.toLowerCase().includes(q) || (plain && b.label.toLowerCase().replace(/[^a-z0-9]/g, "").includes(plain));
  const found = allBills().filter(match).sort((a, b) => hasWork(b.id) - hasWork(a.id));
  $("bills").replaceChildren(...found.slice(0, 40).map((b) => {
    const about = [b.label, hasWork(b.id) ? "has your notes or count" : ""].filter(Boolean).join(", ");
    return el("li", {}, el("button", { type: "button", onclick: () => { location.hash = b.id; } }, b.title, el("span", {}, about)));
  }));
  const typed = $("find").value.trim();
  $("add").hidden = !typed || allBills().some((b) => b.title.toLowerCase() === q);
  $("add").textContent = `Track "${typed}" as a bill with no number yet`;
}

function tally() {
  const members = data.legislators.filter((p) => p.chamber === chamber);
  const n = Object.fromEntries(STANCES.map(([v]) => [v, 0]));
  for (const p of members) {
    const s = (spots.get(`${current}|${p.seat}`) || {}).stance;
    if (s) n[s]++;
  }
  const need = NEEDED[chamber][needs];
  const total = NEEDED[chamber].half * 2 - 1;
  const short = need - n.yes;
  $("count").textContent = short > 0 ? `${n.yes} yes, ${short} short of ${need}` : `${n.yes} yes, ${need} needed`;
  $("split").textContent = `${n["lean-yes"]} lean yes, ${n.unsure} unsure, ${n["lean-no"]} lean no, ${n.no} no, ` +
    `${total - Object.values(n).reduce((a, b) => a + b, 0)} not asked`;
  // widths are set from script because the security policy blocks inline style attributes
  $("bar").children[0].style.width = (n.yes / total) * 100 + "%";
  $("bar").children[1].style.width = (n["lean-yes"] / total) * 100 + "%";
  $("bar").children[2].style.left = (need / total) * 100 + "%";
  for (const [group, value] of [["chamber", chamber], ["needs", needs]]) {
    for (const b of $(group).children) b.setAttribute("aria-pressed", b.dataset.v === value);
  }
}

function person(p) {
  const key = `${current}|${p.seat}`;
  const bill = current;
  const spot = () => spots.get(key) || { stance: "", note: "" };
  const save = (change, delay) => {
    const next = { ...spot(), ...change };
    if (next.stance || next.note) spots.set(key, next);
    else spots.delete(key);
    queue(key, "/api/position", { bill, seat: p.seat, ...next }, delay);
  };
  const note = el("input", { value: spot().note, maxLength: 500, placeholder: "What they said", hidden: !spot().note,
    oninput: () => save({ note: note.value }, 800) });
  note.setAttribute("aria-label", `Note on ${p.name}`);
  const open = el("button", { type: "button", hidden: !!spot().note, onclick: () => { note.hidden = false; open.hidden = true; note.focus(); } }, "Add note");
  const picks = el("div", { className: "stances" }, ...STANCES.map(([v, label]) => {
    const b = el("button", { type: "button", onclick: () => {
      save({ stance: spot().stance === v ? "" : v }, 0);
      for (const other of picks.children) other.setAttribute("aria-pressed", other.dataset.v === spot().stance);
      tally();
    } }, label);
    b.dataset.v = v;
    b.setAttribute("aria-pressed", spot().stance === v);
    return b;
  }));
  return el("li", {},
    el("div", { className: "name" }, el("div", {}, p.name, " ", el("span", {}, `${p.party} ${p.district}`)), open),
    picks, note);
}

function listPeople() {
  const q = $("who").value.trim().toLowerCase();
  $("people").replaceChildren(...data.legislators
    .filter((p) => p.chamber === chamber && (!q || p.name.toLowerCase().includes(q) || String(p.district) === q))
    .sort((a, b) => a.district - b.district)
    .map(person));
}

function show() {
  if (!data) return;
  const id = decodeURIComponent(location.hash.slice(1));
  const bill = allBills().find((b) => b.id === id);
  $("pick").hidden = !!bill;
  $("account").hidden = !!bill;
  $("bill").hidden = !bill;
  current = bill ? bill.id : null;
  if (!bill) return listBills();
  if (/^S/.test(bill.id)) chamber = "S";
  else if (/^H/.test(bill.id)) chamber = "H";
  $("title").textContent = [bill.label, bill.title].filter(Boolean).join(" ");
  $("notes").value = notes.get(bill.id) || "";
  $("who").value = "";
  status(waiting.size ? "Not saved yet" : "");
  tally();
  listPeople();
  scrollTo(0, 0);
}

$("find").oninput = listBills;
$("who").oninput = listPeople;
$("back").onclick = () => { location.hash = ""; };
$("notes").oninput = () => {
  notes.set(current, $("notes").value);
  queue("note|" + current, "/api/note", { bill: current, text: $("notes").value }, 800);
};
$("chamber").onclick = (e) => { if (e.target.dataset.v) { chamber = e.target.dataset.v; tally(); listPeople(); } };
$("needs").onclick = (e) => { if (e.target.dataset.v) { needs = e.target.dataset.v; tally(); } };
$("add").onclick = async () => {
  try {
    const made = await call("/api/bill", { title: $("find").value.trim() });
    data.own.push(made);
    $("find").value = "";
    location.hash = made.id;
  } catch (e) {
    fail(e.message);
  }
};
addEventListener("hashchange", show);

async function start() {
  const out = await call("/api/all");
  data = out;
  notes.clear();
  spots.clear();
  for (const n of out.notes) notes.set(n.bill, n.text);
  for (const p of out.positions) spots.set(`${p.bill}|${p.seat}`, { stance: p.stance, note: p.note });
  // edits made before signing in again are newer than the server's copy
  for (const { body } of waiting.values()) {
    if ("text" in body) notes.set(body.bill, body.text);
    else spots.set(`${body.bill}|${body.seat}`, { stance: body.stance, note: body.note });
  }
  $("signin").hidden = true;
  $("out").hidden = false;
  fail("");
  show();
  if (waiting.size) flush();
}

$("signin").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await call("/api/login", { username: $("user").value.trim(), password: $("pass").value });
    $("pass").value = "";
    await start();
  } catch (err) {
    fail(err.message);
  }
};
$("out").onclick = async () => {
  await flush();
  if (waiting.size) return fail("Something isn't saved yet. Try again in a moment.");
  try {
    await call("/api/logout", {});
    location.replace("/");
  } catch (err) {
    fail(err.message);
  }
};

$("change").onsubmit = async (e) => {
  e.preventDefault();
  await flush();
  if (waiting.size) return fail("Something isn't saved yet. Try again in a moment.");
  try {
    await call("/api/password", { username: $("change-user").value.trim(), current: $("change-old").value, next: $("change-new").value });
    $("change").reset();
    $("account").open = false;
    askToSignIn();
    fail("Password changed. Sign in with the new one.");
  } catch (err) {
    fail(err.message);
  }
};

start().catch((e) => { if ($("signin").hidden) fail(e.message); });
