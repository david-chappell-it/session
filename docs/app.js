// Runs both pages. index.html has #bill-list, discussion.html has #discussion.
//
// Squarespace sets links before the script loads:
//   window.BILL_BOARD = { boardUrl: "/session", discussionUrl: "/session-discussion" };

(function () {
  const here = document.currentScript.src;
  // Bump with every style change. The Squarespace loader only copies the page body,
  // so the stylesheet is added here with a version to get past browser caches.
  const VERSION = "6";
  if (!document.querySelector('link[data-bb-css="' + VERSION + '"]')) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = new URL("styles.css?v=" + VERSION, here).href;
    css.dataset.bbCss = VERSION;
    document.head.appendChild(css);
  }

  const DATA = (f) => new URL(`data/${f}`, here).href;
  const cfg = Object.assign(
    {
      boardUrl: new URL("index.html", here).href,
      discussionUrl: new URL("discussion.html", here).href,
      // The Cloudflare Worker in worker/. Empty means accounts, shared vote
      // counts and AI answers are off, and the page still works without them.
      api: "https://session.damp-hat-d9f0.workers.dev",
    },
    window.BILL_BOARD || {}
  );
  // Same Apps Script the Get Help form uses. action "districts" geocodes with UGRC
  // and returns House and Senate district numbers. It saves nothing.
  const DISTRICT_URL = "https://script.google.com/macros/s/AKfycbxzOfcYK_dvjrSphJiinHaRZdBfNVB8OqwIZEauPKOn8eiJQjumYSPSXMQjQvgt2VZJ2Q/exec";
  // From the footers of house.utleg.gov and senate.utah.gov.
  const MAIN_LINE = { H: "801-538-1408", S: "801-538-1035" };
  const GOVERNOR = { id: "GOV", name: "Gov. Spencer Cox", phone: "801-538-1000", url: "https://governor.utah.gov/contact/" };

  const $ = (id) => document.getElementById(id);

  function store(key) {
    return {
      get(fallback) {
        try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
      },
      set(v) { localStorage.setItem(key, JSON.stringify(v)); },
    };
  }
  const comments = store("bill-comments-v0");
  const votes = store("bill-votes-v0");
  const me = store("bill-board-me-v2"); // { name, city, house, senate, skipped }
  const auth = store("bill-board-auth-v1"); // { token, username }
  const deviceStore = store("bill-board-device");
  let device = deviceStore.get("");
  if (!device) {
    device = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    deviceStore.set(device);
  }

  let people = [];
  let committees = [];
  let tallies = {};

  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function link(text, href, cls, external) {
    const a = make("a", cls, text);
    a.href = href;
    if (external) { a.target = "_blank"; a.rel = "noopener"; }
    return a;
  }

  async function api(path, opts) {
    if (!cfg.api) throw new Error("no api");
    opts = opts || {};
    const headers = { "Content-Type": "application/json" };
    const a = auth.get({});
    if (a.token) headers.Authorization = `Bearer ${a.token}`;
    const res = await fetch(cfg.api.replace(/\/$/, "") + path, {
      method: opts.method || "GET",
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || res.status), { status: res.status });
    return out;
  }

  const chamberWord = (c) => (c === "S" ? "Senate" : "House");
  const memberTitle = (c) => (c === "S" ? "Senator" : "Representative");

  function myLegislator(chamber) {
    const m = me.get({});
    const d = chamber === "S" ? m.senate : m.house;
    return d ? people.find((p) => p.chamber === chamber && p.district === d) : null;
  }

  function niceDate(s) {
    const d = new Date(s.replace(" ", "T"));
    if (isNaN(d)) return s;
    return d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function shortDate(s) {
    const d = new Date(s + "T12:00");
    return isNaN(d) ? s : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  /* ---------- where the bill is ---------- */

  // Seven arrows. The second chamber's Rules step is folded into its committee step.
  function stepNames(origin) {
    const o = chamberWord(origin), x = chamberWord(origin === "S" ? "H" : "S");
    return ["Numbered", `${o} Rules`, `${o} committee`, `${o} floor`, `${x} committee`, `${x} floor`, "Governor"];
  }

  function stageOf(bill) {
    const st = bill.stage || {};
    const origin = st.origin || bill.id[0];
    const out = {
      kind: st.kind || "committee",
      chamber: st.chamber || origin,
      origin,
      step: st.step || 0,
      status: st.status || "Not yet numbered",
      statusDate: st.status_date || "",
      hearing: st.hearing,
      place: st.place || `${chamberWord(origin)} Rules Committee`,
    };
    switch (out.kind) {
      case "committee":
        out.next = out.place.endsWith("Rules Committee")
          ? `Next: the ${out.place} decides which committee hears it, or holds it.`
          : `Next vote: the ${out.place}.`;
        break;
      case "floor": out.next = `Next vote: the full ${chamberWord(out.chamber)}.`; break;
      case "governor": out.next = "Next: the governor signs or vetoes it."; break;
      case "law": out.next = "Passed and filed. No more votes."; break;
      default: out.next = "This bill stopped. No more votes this session.";
    }
    return out;
  }

  function stepsBar(bill) {
    const st = stageOf(bill);
    const names = stepNames(st.origin);
    const ol = make("ol", "bb-steps");
    ol.setAttribute("aria-label", "Where this bill is");
    const cur = st.kind === "law" ? 7 : st.step;
    names.forEach((n, i) => {
      const li = make("li", i < cur ? "is-done" : i === cur ? "is-now" : "", n);
      if (i === cur) li.setAttribute("aria-current", "step");
      ol.append(li);
    });
    if (st.kind === "dead") ol.classList.add("is-dead");
    return ol;
  }

  function committeeFor(st) {
    if (st.kind !== "committee") return null;
    const id = st.hearing && st.hearing.committee_id;
    return committees.find((c) => c.id === id) || committees.find((c) => c.name === st.place) || null;
  }

  function sponsorOf(bill) {
    const m = /^(Rep|Sen)\.\s+([^,]+),\s*(\S)?/.exec(bill.sponsor || "");
    if (!m) return null;
    const chamber = m[1] === "Sen" ? "S" : "H";
    const last = m[2].trim().split(" ").pop().toLowerCase();
    const init = (m[3] || "").toLowerCase();
    const hits = people.filter((p) => p.chamber === chamber && p.name.split(" ").pop().toLowerCase() === last &&
      (!init || p.name[0].toLowerCase() === init));
    return hits.length === 1 ? hits[0] : null;
  }

  /* ---------- people and calling ---------- */

  function contactButtons(p) {
    const act = make("div", "bb-act");
    const phone = p.phone || (p.chamber && MAIN_LINE[p.chamber]) || "";
    const digits = phone.replace(/[^\d+]/g, "");
    if (p.phone && p.can_text) act.append(link("Text", `sms:${digits}`, "bb-cbtn"));
    if (p.email) act.append(link("Email", `mailto:${p.email}`, "bb-cbtn"));
    if (phone) act.append(link("Call", `tel:${digits}`, "bb-cbtn"));
    if (p.url) act.append(link("Contact page", p.url, "bb-cbtn", true));
    if (phone) act.append(make("span", "bb-phone", p.phone ? phone : `${phone} (${chamberWord(p.chamber)} main line)`));
    return act;
  }

  function personRow(p, role) {
    const li = make("li", "bb-person");
    if (p.image) {
      const img = make("img", "bb-face");
      img.src = p.image;
      img.alt = "";
      img.loading = "lazy";
      li.append(img);
    } else {
      li.append(make("span", "bb-face"));
    }
    const who = make("div", "bb-who");
    if (role) who.append(make("span", "bb-role", role));
    const nm = make("span", "bb-name", p.name);
    if (p.party) nm.append(make("span", "bb-party", ` ${p.party}${p.district ? `, ${p.chamber === "S" ? "SD" : "HD"} ${p.district}` : ""}`));
    who.append(nm);
    li.append(who, contactButtons(p));
    return li;
  }

  const posRank = { chair: 0, "vice chair": 1 };
  const partyRank = { R: 0, D: 1, I: 2 };

  function committeeMembers(com) {
    return com.members
      .map((m) => ({ m, p: people.find((p) => p.id === m.id) }))
      .filter((x) => x.p)
      .sort((a, b) =>
        (posRank[a.m.position] ?? 2) - (posRank[b.m.position] ?? 2) ||
        (partyRank[a.p.party] ?? 3) - (partyRank[b.p.party] ?? 3) ||
        a.p.name.split(" ").pop().localeCompare(b.p.name.split(" ").pop()));
  }

  function scriptFor(bill, target) {
    const m = me.get({});
    const v = votes.get({})[bill.id];
    const ask = v === "yea" ? "vote yes" : v === "nay" ? "vote no" : "vote [yes or no]";
    const name = m.name || "[your name]";
    const where = m.city ? `${m.city}${m.house ? ` in House District ${m.house}` : ""}` : m.house ? `House District ${m.house}` : "[your city]";
    return `Hi, my name is ${name} and I live in ${where}. I'm calling about ${bill.label}, ${bill.title}. ` +
      `I'd like ${target} to ${ask} on it because [one sentence on why it matters to you]. Thank you.`;
  }

  function callBlock(bill) {
    const st = stageOf(bill);
    const box = make("div", "bb-calls");
    box.append(make("h3", "bb-sub", "Who to call, in this order"));
    if (st.kind === "law" || st.kind === "dead") {
      box.append(make("p", "bb-hint", "No more votes on this bill this session."));
      return box;
    }
    let n = 0;
    const step = (title) => { n += 1; const h = make("p", "bb-callstep"); h.append(make("span", "bb-n", String(n)), title); box.append(h); };

    if (st.kind === "governor") {
      step("The governor's office");
      const ul = make("ul", "bb-people");
      ul.append(personRow(GOVERNOR, "Governor"));
      box.append(ul);
    }

    const com = committeeFor(st);
    if (com) {
      const list = committeeMembers(com);
      step(`The ${com.name}`);
      if (st.hearing) box.append(make("p", "bb-hint", `Hearing ${niceDate(st.hearing.date)}, ${st.hearing.place}.`));
      const d = make("details", "bb-com");
      d.append(make("summary", null, `See all ${list.length} members`));
      const ul = make("ul", "bb-people");
      list.forEach(({ m, p }) => ul.append(personRow(p, m.position === "member" ? "" : m.position === "chair" ? "Chair" : "Vice chair")));
      d.append(ul);
      box.append(d);
    } else if (st.kind === "floor") {
      step(`Every ${memberTitle(st.chamber).toLowerCase()} votes next. Start with yours.`);
    }

    const mine = myLegislator(st.chamber);
    step(`Your ${memberTitle(st.chamber).toLowerCase()}`);
    if (mine) {
      const ul = make("ul", "bb-people");
      ul.append(personRow(mine, ""));
      box.append(ul);
    } else {
      box.append(make("p", "bb-hint", "Add your address at the top to see who represents you."));
    }

    const sp = sponsorOf(bill);
    if (sp && (!mine || sp.id !== mine.id)) {
      step("The sponsor");
      const ul = make("ul", "bb-people");
      ul.append(personRow(sp, ""));
      box.append(ul);
    }

    const d = make("details", "bb-script");
    d.append(make("summary", null, "What to say"));
    const target = mine ? mine.name : "them";
    const p = make("p", null, scriptFor(bill, target));
    d.append(p);
    d.addEventListener("toggle", () => { p.textContent = scriptFor(bill, target); });
    box.append(d);
    return box;
  }

  /* ---------- bill pieces ---------- */

  function provisionsBlock(bill) {
    const box = make("div", "bb-does");
    box.append(make("h3", "bb-sub", "What the bill says it does"));
    if (bill.provisions && bill.provisions.length) {
      const ul = make("ul", "bb-dots");
      bill.provisions.forEach((p) => ul.append(make("li", null, p)));
      box.append(ul);
    } else if (bill.description) {
      box.append(make("p", null, bill.description));
    } else {
      box.append(make("p", "bb-hint", "The Legislature hasn't posted a description yet."));
    }
    if (bill.appropriations && bill.appropriations !== "None") {
      box.append(make("p", "bb-fine", `Money appropriated: ${bill.appropriations}`));
    }
    if (bill.summary) {
      const d = make("details", "bb-plain");
      d.append(make("summary", null, "Plain-language summary"));
      d.append(make("p", null, bill.summary));
      d.append(make("p", "bb-fine", "Written by AI from the Legislature's description. It can get things wrong."));
      box.append(d);
    }
    return box;
  }

  function tallyText(t) {
    const total = (t.yea || 0) + (t.nay || 0);
    if (!total) return "No votes yet";
    let s = `Yea ${t.yea || 0} \u00b7 Nay ${t.nay || 0}`;
    if (t.hd62) s += ` \u00b7 ${t.hd62} from House District 62`;
    return s;
  }

  function voteBlock(bill) {
    const wrap = make("div", "bb-vote");
    wrap.append(make("h3", "bb-sub", "Where do you stand?"));
    const row = make("div", "bb-row");
    const result = make("div", "bb-result");
    const btns = ["yea", "nay"].map((v) => {
      const b = make("button", `bb-vote-btn is-${v}`, v === "yea" ? "Yea" : "Nay");
      b.type = "button";
      b.dataset.v = v;
      return b;
    });
    const showResult = () => {
      const mineV = votes.get({})[bill.id];
      btns.forEach((b) => b.setAttribute("aria-pressed", String(mineV === b.dataset.v)));
      result.replaceChildren();
      if (!mineV) return;
      const t = tallies[bill.id];
      if (!cfg.api || !t) {
        result.append(make("p", "bb-hint", cfg.api ? "Saved." : "Saved in this browser. Shared counts are coming soon."));
        return;
      }
      const total = (t.yea || 0) + (t.nay || 0) || 1;
      const bar = make("div", "bb-bar");
      const y = make("span", "bb-bar-yea");
      y.style.width = `${Math.round(((t.yea || 0) / total) * 100)}%`;
      bar.append(y);
      result.append(bar, make("p", "bb-hint", tallyText(t) + ". Tap the other button to change your vote."));
    };
    btns.forEach((b) => b.addEventListener("click", async () => {
      const all = votes.get({});
      const next = all[bill.id] === b.dataset.v ? null : b.dataset.v;
      if (next) all[bill.id] = next; else delete all[bill.id];
      votes.set(all);
      showResult();
      if (cfg.api) {
        try {
          const t = await api("/api/vote", { method: "POST", body: { bill: bill.id, vote: next, device, house: me.get({}).house } });
          tallies[bill.id] = t;
          showResult();
        } catch { /* keep the local vote */ }
      }
    }));
    row.append(...btns);
    wrap.append(row, result);
    wrap.refresh = showResult;
    showResult();
    return wrap;
  }

  function commentItem(c) {
    const li = make("li", "bb-comment");
    const when = new Date(c.at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    li.append(make("span", "bb-hint", `${c.author} \u00b7 ${when}`), make("p", null, c.text));
    return li;
  }

  function discussionHref(id) {
    const u = new URL(cfg.discussionUrl, location.href);
    u.searchParams.set("bill", id);
    return u.href;
  }

  function sponsorLine(bill) {
    let s = bill.sponsor || "No sponsor listed";
    if (bill.sponsor_party) s += ` (${bill.sponsor_party})`;
    if (bill.floor_sponsor) s += ` \u00b7 Floor sponsor: ${bill.floor_sponsor}`;
    return s;
  }

  function statusLine(bill) {
    const st = stageOf(bill);
    const p = make("p", "bb-status");
    p.append(make("span", "bb-status-now", st.status), st.statusDate ? ` \u00b7 ${shortDate(st.statusDate)}` : "");
    return p;
  }

  /* ---------- your info and account ---------- */

  function splitAddress(raw) {
    let t = " " + raw.replace(/\s+/g, " ").trim() + " ";
    let zip = "", city = "";
    const z = t.match(/^(.*\S)\s+(\d{5})(?:-\d{4})?\s*$/);
    if (z) { zip = z[2]; t = z[1]; }
    t = t.replace(/[,\s]+(UT|Utah)\.?[,\s]*$/i, "").trim();
    const u = t.match(/[,\s]+((?:apt|apartment|unit|ste|suite|bldg|#)\.?\s*#?\s*[\w-]+)/i);
    if (u) t = (t.slice(0, u.index) + t.slice(u.index + u[0].length)).trim();
    const parts = t.split(",").map((x) => x.trim()).filter(Boolean);
    let street = parts[0] || "";
    if (parts.length > 1) city = parts.slice(1).join(" ");
    else {
      const m = street.match(/^(.*\b(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|cir|circle|ct|court|blvd|boulevard|pkwy|parkway|pl|place|ter|terrace|hwy|highway|loop|trl|trail|cv|cove|row|\d+\s+[NSEW]|[NSEW]))\.?\s+([A-Za-z][A-Za-z .'-]*)$/i);
      if (m && !/\b(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|blvd|cir|ct|pkwy|pl)\.?$/i.test(m[2])) { street = m[1]; city = m[2].trim(); }
    }
    return { street, city, zip };
  }

  const titleCase = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  function initYou(onChange) {
    const form = $("bb-you-form");
    const done = $("bb-you-done");
    const msg = $("bb-you-msg");
    const btn = $("bb-find");
    const skip = $("bb-skip");
    const acct = $("bb-acct");
    let lastAddress = "";

    const ready = () => { const m = me.get({}); return !!(m.house || m.senate || m.skipped); };

    function show() {
      const m = me.get({});
      const reps = [myLegislator("H"), myLegislator("S")].filter(Boolean);
      $("bb-main").hidden = !ready();
      $("bb-you-h").textContent = reps.length ? "Your legislators" : "Start here";
      if (!reps.length) {
        form.hidden = false;
        done.hidden = true;
        if (m.name) $("bb-name").value = m.name;
      } else {
        form.hidden = true;
        done.hidden = false;
        const ul = make("ul", "bb-people");
        reps.forEach((p) => ul.append(personRow(p, `Your ${memberTitle(p.chamber)}`)));
        const change = make("button", "bb-linkbtn", "Change");
        change.type = "button";
        change.addEventListener("click", () => {
          me.set({ name: m.name });
          show();
          onChange();
        });
        const note = make("p", "bb-hint");
        note.append(`${m.name ? m.name + " \u00b7 " : ""}${m.city ? m.city + " \u00b7 " : ""}House District ${m.house || "?"} \u00b7 Senate District ${m.senate || "?"} `, change);
        done.replaceChildren(ul, note);
      }
      showAccount();
    }

    async function find() {
      const raw = $("bb-addr").value.trim();
      const name = $("bb-name").value.trim().slice(0, 40);
      const a = splitAddress(raw);
      if (!a.street || (!a.zip && !a.city)) {
        msg.textContent = 'Add your city or ZIP, like "123 N 500 W, Provo 84601".';
        return;
      }
      btn.disabled = true;
      btn.textContent = "Looking\u2026";
      msg.textContent = "";
      try {
        const res = await fetch(DISTRICT_URL, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "districts", street: a.street, zip: a.zip, city: a.city }),
        });
        const out = await res.json();
        if (out.status === "found" && (out.house || out.senate)) {
          lastAddress = raw;
          me.set({ name, city: a.city ? titleCase(a.city) : "", house: out.house, senate: out.senate });
          $("bb-addr").value = "";
          await saveProfile();
          show();
          onChange();
        } else if (out.status === "not_found") {
          msg.textContent = "Couldn't find that address. Check the N/S/E/W and ZIP.";
        } else {
          throw new Error("unavailable");
        }
      } catch {
        msg.textContent = "The address lookup isn't working right now. You can still look at the bills.";
        skip.hidden = false;
      }
      btn.disabled = false;
      btn.textContent = "Find my legislators";
    }

    skip.addEventListener("click", () => {
      me.set(Object.assign(me.get({}), { skipped: true, name: $("bb-name").value.trim().slice(0, 40) }));
      show();
      onChange();
    });
    btn.addEventListener("click", find);
    $("bb-addr").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });

    /* account: optional, only when the API is set up */
    let mode = "signin";
    async function saveProfile() {
      const a = auth.get({});
      if (!cfg.api || !a.token) return;
      const m = me.get({});
      try { await api("/api/me", { method: "PUT", body: { profile: { name: m.name, city: m.city, address: lastAddress, house: m.house, senate: m.senate } } }); } catch { /* fine */ }
    }
    function useProfile(p) {
      if (p && (p.house || p.senate)) me.set({ name: p.name || "", city: p.city || "", house: p.house, senate: p.senate });
    }
    function showAccount() {
      if (!cfg.api) return;
      acct.hidden = false;
      const line = $("bb-acct-line");
      const a = auth.get({});
      line.replaceChildren();
      if (a.token) {
        const out = make("button", "bb-linkbtn", "Sign out");
        out.type = "button";
        out.addEventListener("click", async () => {
          try { await api("/api/logout", { method: "POST" }); } catch { /* fine */ }
          auth.set({});
          showAccount();
        });
        line.append(`Signed in as ${a.username}. Your info is saved. `, out);
        return;
      }
      const signIn = make("button", "bb-linkbtn", "Sign in");
      const create = make("button", "bb-linkbtn", "make a free account");
      signIn.type = create.type = "button";
      signIn.addEventListener("click", () => openForm("signin"));
      create.addEventListener("click", () => openForm("signup"));
      line.append("Optional: ", signIn, " or ", create, " to save your name and address for next time. No email needed.");
    }
    function openForm(m) {
      mode = m;
      $("bb-acct-form").hidden = false;
      $("bb-acct-go").textContent = m === "signin" ? "Sign in" : "Create account";
      $("bb-pass").autocomplete = m === "signin" ? "current-password" : "new-password";
      $("bb-acct-msg").textContent = m === "signup" ? "Pick any username. Passwords need 6 or more characters." : "";
      $("bb-user").focus();
    }
    $("bb-acct-cancel").addEventListener("click", () => { $("bb-acct-form").hidden = true; });
    $("bb-acct-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const username = $("bb-user").value.trim();
      const password = $("bb-pass").value;
      const m = me.get({});
      try {
        const out = mode === "signin"
          ? await api("/api/login", { method: "POST", body: { username, password } })
          : await api("/api/signup", { method: "POST", body: { username, password, profile: { name: m.name || $("bb-name").value.trim(), city: m.city, address: lastAddress, house: m.house, senate: m.senate } } });
        auth.set({ token: out.token, username: out.username });
        $("bb-pass").value = "";
        $("bb-acct-form").hidden = true;
        useProfile(out.profile);
        show();
        onChange();
      } catch (err) {
        $("bb-acct-msg").textContent = err.message === "no api" ? "Accounts aren't on yet." : err.message;
      }
    });

    // Signed in on this browser already: pull the saved info.
    if (cfg.api && auth.get({}).token) {
      api("/api/me").then((out) => { useProfile(out.profile); show(); onChange(); }).catch((err) => {
        if (err.status === 401) { auth.set({}); show(); }
      });
    }
    show();
  }

  /* ---------- search ---------- */

  // A few common swaps so plain words find legal ones. The AI answer covers the rest.
  const SYNONYMS = {
    gun: ["firearm", "weapon"], guns: ["firearm", "weapon"], abortion: ["pregnancy", "unborn"],
    trans: ["transgender", "gender identity", "sex designation"], lgbtq: ["transgender", "gender identity", "sexual orientation"],
    school: ["education", "student"], schools: ["education", "student"], teacher: ["educator", "education"],
    tax: ["taxation", "revenue"], taxes: ["taxation", "revenue"], housing: ["dwelling", "residential", "rent", "landlord"],
    "data center": ["data center", "datacenter", "large load"], "data centers": ["data center", "datacenter", "large load"],
    water: ["water rights", "great salt lake", "irrigation"], police: ["law enforcement", "peace officer"],
    immigration: ["immigrant", "alien", "citizenship"], voting: ["election", "ballot", "voter"], elections: ["election", "ballot"],
    energy: ["electric", "utility", "power"], healthcare: ["health care", "medical", "medicaid"], drugs: ["controlled substance"],
    kids: ["child", "minor"], children: ["child", "minor"], ai: ["artificial intelligence"],
  };
  const STOP = new Set(["the", "and", "for", "are", "what", "bills", "bill", "about", "doing", "with", "that", "any", "is", "on", "of", "to", "in", "a", "how", "do", "does", "there"]);

  function haystack(b) {
    return [b.label, b.id, b.title, b.sponsor, b.description, b.summary, (b.provisions || []).join(" "), (b.subjects || []).join(" ")]
      .join(" ").toLowerCase();
  }

  function keywordScore(b, q) {
    const hay = b._hay || (b._hay = haystack(b));
    const lq = q.toLowerCase().trim();
    const terms = lq.split(/[^a-z0-9.]+/).filter((t) => t.length > 1 && !STOP.has(t));
    if (!terms.length) return 0;
    let score = hay.includes(lq) ? 5 : 0;
    terms.forEach((t) => {
      const alts = [t].concat(SYNONYMS[t] || []);
      if (alts.some((a) => hay.includes(a))) score += b.title.toLowerCase().includes(t) ? 3 : 1;
    });
    Object.keys(SYNONYMS).forEach((k) => {
      if (k.includes(" ") && lq.includes(k) && SYNONYMS[k].some((a) => hay.includes(a))) score += 3;
    });
    return score;
  }

  /* ---------- board ---------- */

  function initBoard() {
    const list = $("bill-list");
    const status = $("status");
    const count = $("count");
    let bills = [];
    let aiRank = null; // { q, ids } from the last AI search

    function panel(bill) {
      const p = make("div", "bb-body");
      p.append(stepsBar(bill), make("p", "bb-next", stageOf(bill).next));
      p.append(provisionsBlock(bill));
      p.append(voteBlock(bill));
      p.append(callBlock(bill));
      const thread = comments.get({})[bill.id] || [];
      if (thread.length) {
        const ul = make("ul", "bb-comments is-compact");
        thread.slice(-2).reverse().forEach((c) => ul.append(commentItem(c)));
        p.append(ul);
      }
      if (bill.subjects && bill.subjects.length) p.append(make("p", "bb-fine", `Topics: ${bill.subjects.join(", ")}`));
      const links = make("div", "bb-links");
      links.append(link(thread.length ? `See full discussion (${thread.length})` : "Start the discussion", discussionHref(bill.id), "bb-go"));
      p.append(links);
      return p;
    }

    function card(bill) {
      const li = make("li", "bb-bill");
      li.id = `bill-${bill.id}`;
      const head = make("div", "bb-head");
      const toggle = make("button", "bb-toggle");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", `Open ${bill.label}`);
      const text = make("div", "bb-head-text");
      text.append(
        make("span", "bb-num", bill.label),
        make("span", "bb-name-line", bill.title),
        link("Read the bill on le.utah.gov", bill.url, "bb-billlink", true),
        make("span", "bb-meta", sponsorLine(bill)),
        statusLine(bill)
      );
      head.append(text, toggle);
      const flip = () => {
        const open = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!open));
        const body = li.querySelector(".bb-body");
        if (open) { if (body) body.remove(); return; }
        li.append(panel(bill));
      };
      head.addEventListener("click", (e) => { if (!e.target.closest("a")) flip(); });
      li.append(head);
      return li;
    }

    function matchesCommittee(b, id) {
      if (!id) return true;
      const com = committeeFor(stageOf(b));
      if (com && !com.id.endsWith("RUL")) return com.id === id;
      if (b.likely_committees && b.likely_committees.length) return b.likely_committees.includes(id);
      return guessCommittee(b, id);
    }

    // Until the AI picks likely committees, match the bill's topics to committee names.
    const COM_SKIP = /^(house|senate|standing|committee|and|the|of)$/;
    function guessCommittee(b, id) {
      const c = committees.find((x) => x.id === id);
      if (!c || !b.subjects) return false;
      const words = c.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !COM_SKIP.test(w));
      const topics = b.subjects.join(" ").toLowerCase();
      return words.some((w) => topics.includes(w.slice(0, 6)));
    }

    function debateScore(b) {
      const t = tallies[b.id] || {};
      const total = (t.yea || 0) + (t.nay || 0);
      const split = total ? 1 - Math.abs((t.yea || 0) - (t.nay || 0)) / total : 0;
      return total * split * 2 + (b.contention || 1);
    }
    const voteCount = (b) => ((tallies[b.id] || {}).yea || 0) + ((tallies[b.id] || {}).nay || 0);

    const sorters = {
      debate: (a, b) => debateScore(b) - debateScore(a),
      number: () => 0,
      votes: (a, b) => voteCount(b) - voteCount(a),
      long: (a, b) => (b.words || 0) - (a.words || 0),
      short: (a, b) => (a.words || 1e9) - (b.words || 1e9),
      sections: (a, b) => (b.sections || 0) - (a.sections || 0),
      recent: (a, b) => String((b.stage || {}).status_date || "").localeCompare(String((a.stage || {}).status_date || "")),
    };

    function render() {
      const q = $("filter").value.trim();
      const fStatus = $("f-status").value;
      const fCom = $("f-com").value;
      const fParty = $("f-party").value;
      const sort = $("f-sort").value;

      let shown = bills.filter((b) => {
        const st = stageOf(b);
        const key = st.kind === "dead" ? "dead" : String(st.kind === "law" ? 7 : st.step);
        if (fStatus && key !== fStatus) return false;
        if (fParty && b.sponsor_party !== fParty) return false;
        return matchesCommittee(b, fCom);
      });

      const order = new Map(bills.map((b, i) => [b.id, i]));
      const by = (a, b) => sorters[sort](a, b) || order.get(a.id) - order.get(b.id);
      if (q) {
        const ai = aiRank && aiRank.q === q ? new Map(aiRank.ids.map((id, i) => [id, aiRank.ids.length - i])) : null;
        shown = shown
          .map((b) => ({ b, s: keywordScore(b, q) + (ai && ai.has(b.id) ? 10 + ai.get(b.id) : 0) }))
          .filter((x) => x.s > 0)
          .sort((x, y) => y.s - x.s || by(x.b, y.b))
          .map((x) => x.b);
      } else {
        shown = shown.slice().sort(by);
      }
      list.replaceChildren(...shown.map(card));
      count.textContent = `${shown.length} of ${bills.length} bills`;
      status.hidden = shown.length > 0;
      status.textContent = shown.length ? "" : "No bills match. Try fewer filters or other words.";
    }

    function fillFilters() {
      const fs = $("f-status");
      fs.append(new Option("Any status", ""));
      ["Numbered, waiting for Rules", "In Rules", "In committee, first chamber", "On the floor, first chamber",
        "In committee, second chamber", "On the floor, second chamber", "Governor's desk", "Passed"]
        .forEach((t, i) => fs.append(new Option(t, String(i))));
      fs.append(new Option("Didn't pass", "dead"));
      const fc = $("f-com");
      fc.append(new Option("Any committee", ""));
      committees.filter((c) => !c.id.endsWith("RUL")).forEach((c) => fc.append(new Option(c.name.replace(/ Committee$/, ""), c.id)));
      ["f-status", "f-com", "f-party", "f-sort"].forEach((id) => $(id).addEventListener("change", render));
    }

    function showAnswer(text, wait) {
      const box = $("bb-answer");
      box.hidden = !text;
      box.replaceChildren();
      if (!text) return;
      box.append(make("p", wait ? "bb-hint" : null, text));
      if (!wait) box.append(make("p", "bb-fine", "AI answer from the bill list. Related bills are pulled to the top. Check the bills themselves before you act on it."));
    }

    let typing;
    $("filter").addEventListener("input", () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        if (!$("filter").value.trim()) { aiRank = null; showAnswer(""); }
        render();
      }, 150);
    });
    $("bb-search").addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = $("filter").value.trim();
      render();
      if (!cfg.api || q.split(/\s+/).length < 2) return;
      showAnswer("Reading the bills\u2026", true);
      try {
        const out = await api("/api/ask", { method: "POST", body: { q } });
        aiRank = { q, ids: out.bills.map((b) => b.id) };
        showAnswer(out.answer);
        render();
      } catch (err) {
        showAnswer(err.status === 429 ? err.message : "");
      }
    });

    load((data) => {
      bills = data.bills;
      fillFilters();
      initYou(render);
      render();
      if (cfg.api) api("/api/tallies").then((t) => { tallies = t; render(); }).catch(() => {});
      const want = decodeURIComponent(location.hash.slice(1));
      const target = want && document.getElementById(`bill-${want}`);
      if (target) {
        target.querySelector(".bb-toggle").click();
        target.scrollIntoView({ block: "start" });
      }
    }, status);
  }

  /* ---------- discussion page ---------- */

  function initDiscussion() {
    const status = $("status");
    const body = $("bill-body");
    const list = $("comment-list");
    const form = $("comment-form");
    const id = new URLSearchParams(location.search).get("bill") || decodeURIComponent(location.hash.slice(1));

    function renderComments() {
      const items = (comments.get({})[id] || []).slice().reverse().map(commentItem);
      list.replaceChildren(...items);
      if (!items.length) list.append(make("li", "bb-comment bb-hint", "No comments yet. Be the first."));
    }

    load((data) => {
      const bill = data.bills.find((b) => b.id === id);
      if (!bill) {
        status.hidden = false;
        status.textContent = "We couldn't find that bill.";
        form.hidden = true;
        return;
      }
      const u = new URL(cfg.boardUrl, location.href);
      u.hash = bill.id;
      $("back").href = u.href;
      document.title = `${bill.label}: ${bill.title}`;
      if (cfg.api) api("/api/tallies").then((t) => {
        tallies = t;
        document.querySelectorAll(".bb-vote").forEach((w) => w.refresh && w.refresh());
      }).catch(() => {});
      body.replaceChildren(
        make("h1", "bb-title", `${bill.label}: ${bill.title}`),
        link("Read the bill on le.utah.gov", bill.url, "bb-billlink", true),
        make("p", "bb-meta", sponsorLine(bill)),
        statusLine(bill),
        stepsBar(bill),
        make("p", "bb-next", stageOf(bill).next),
        provisionsBlock(bill),
        voteBlock(bill),
        callBlock(bill)
      );
      renderComments();
    }, status);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = $("comment-text").value.trim();
      if (!id || !text) return;
      const all = comments.get({});
      (all[id] = all[id] || []).push({
        text,
        author: $("comment-anon").checked ? "Anonymous" : (me.get({}).name || "Named (not verified)"),
        at: new Date().toISOString(),
      });
      comments.set(all);
      $("comment-text").value = "";
      renderComments();
    });
  }

  function load(done, status) {
    const get = (f) => fetch(DATA(f), { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    Promise.all([get("bills_2027GS.json"), get("legislators.json").catch(() => null)])
      .then(([bills, roster]) => {
        if (roster) { people = roster.legislators; committees = roster.committees; }
        done(bills);
      })
      .catch(() => {
        status.hidden = false;
        status.textContent = "Bill list did not load. Try again in a bit.";
      });
  }

  if ($("bill-list")) initBoard();
  else if ($("discussion")) initDiscussion();
})();
