// Runs both pages. index.html has #bill-list, discussion.html has #discussion.
// Votes and comments sit in localStorage until the API exists (api/README.md).
//
// On Squarespace, set links before the script loads:
//   window.BILL_BOARD = { boardUrl: "/session", discussionUrl: "/session-discussion" };

(function () {
  const here = document.currentScript.src;
  // Bump with every style change. The Squarespace loader only copies the page body,
  // so the stylesheet is added here with a version to get past browser caches.
  const VERSION = "4";
  if (!document.querySelector('link[data-bb-css="' + VERSION + '"]')) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = new URL("styles.css?v=" + VERSION, here).href;
    css.dataset.bbCss = VERSION;
    document.head.appendChild(css);
  }
  const DATA = (f) => new URL(`data/${f}`, here).href;
  const cfg = Object.assign(
    { boardUrl: new URL("index.html", here).href, discussionUrl: new URL("discussion.html", here).href },
    window.BILL_BOARD || {}
  );
  // Same Apps Script the Get Help form uses. action "districts" geocodes with UGRC
  // and returns House and Senate district numbers. It saves nothing.
  const DISTRICT_URL = "https://script.google.com/macros/s/AKfycbxzOfcYK_dvjrSphJiinHaRZdBfNVB8OqwIZEauPKOn8eiJQjumYSPSXMQjQvgt2VZJ2Q/exec";
  // From the footers of house.utleg.gov and senate.utah.gov.
  const MAIN_LINE = { H: "801-538-1408", S: "801-538-1035" };
  const GOVERNOR = { name: "Gov. Spencer Cox", role: "Governor's office", phone: "801-538-1000", url: "https://governor.utah.gov/contact/" };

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
  const mine = store("bill-board-mine-v1"); // { house: 62, senate: 16 }

  let people = [];
  let committees = [];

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

  const chamberWord = (c) => (c === "S" ? "Senate" : "House");
  const memberTitle = (c) => (c === "S" ? "Senator" : "Representative");

  function myLegislator(chamber) {
    const m = mine.get({});
    const d = chamber === "S" ? m.senate : m.house;
    return d ? people.find((p) => p.chamber === chamber && p.district === d) : null;
  }

  function shortCommittee(name) {
    return name.replace(/^(House|Senate)\s+/, "").replace(/\s+Committee$/, "");
  }

  function niceDate(s) {
    const d = new Date(s.replace(" ", "T"));
    if (isNaN(d)) return s;
    return d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  /* ---------- where the bill is, and who votes next ---------- */

  function stageOf(bill) {
    const st = bill.stage || { kind: "drafting" };
    const chamber = st.chamber || bill.id[0];
    const out = { kind: st.kind, chamber, hearing: st.hearing, place: st.place || "" };
    switch (st.kind) {
      case "committee":
        out.short = st.hearing ? `Hearing ${niceDate(st.hearing.date).split(",").slice(0, 2).join(",")}` : `In ${shortCommittee(out.place)}`;
        out.next = `Next vote: the ${out.place}.`;
        break;
      case "floor":
        out.short = `${chamberWord(chamber)} floor`;
        out.next = `Next vote: the full ${chamberWord(chamber)}.`;
        break;
      case "introduced":
        out.short = `In the ${chamberWord(chamber)}`;
        out.next = `Read in, waiting to be sent to a ${chamberWord(chamber)} committee.`;
        break;
      case "governor":
        out.short = "Governor's desk";
        out.next = "Passed both chambers. The governor signs or vetoes it next.";
        break;
      case "law":
        out.short = "Passed";
        out.next = "Passed and filed. No more votes.";
        break;
      case "dead":
        out.short = "Didn't pass";
        out.next = "This bill stopped. No more votes this session.";
        break;
      default:
        out.short = "Not introduced yet";
        out.next = `Not read in yet. It starts in the ${chamberWord(chamber)}.`;
    }
    return out;
  }

  function sponsorOf(bill) {
    const m = /^(Rep|Sen)\.\s+([^,]+),/.exec(bill.sponsor || "");
    if (!m) return null;
    const chamber = m[1] === "Sen" ? "S" : "H";
    const hits = people.filter((p) => p.chamber === chamber && p.name.split(" ").pop() === m[2].split(" ").pop());
    return hits.length === 1 ? hits[0] : null;
  }

  // Ordered list of {person, role, mine, onCommittee}. Your own legislator goes first.
  function callList(bill, st) {
    if (st.kind === "governor") return [{ person: GOVERNOR, role: GOVERNOR.role }];
    if (st.kind === "law" || st.kind === "dead") return [];

    const list = [];
    const seen = new Set();
    const add = (person, role, extra) => {
      if (!person || seen.has(person.id)) return;
      seen.add(person.id);
      list.push(Object.assign({ person, role }, extra));
    };

    let members = [];
    if (st.kind === "committee") {
      const com = committees.find((c) => c.id === (st.hearing && st.hearing.committee_id) || c.name === st.place);
      if (com) {
        const rank = { chair: 0, "vice chair": 1 };
        members = com.members
          .slice()
          .sort((a, b) => (rank[a.position] ?? 2) - (rank[b.position] ?? 2))
          .map((m) => ({ m, p: people.find((p) => p.id === m.id) }))
          .filter((x) => x.p);
      }
    }

    const me = myLegislator(st.chamber);
    if (me) {
      const onCom = members.some((x) => x.p.id === me.id);
      add(me, `Your ${memberTitle(st.chamber)}`, { mine: true, onCommittee: onCom });
    }
    if (st.kind === "drafting") add(sponsorOf(bill), "Sponsor");
    members.forEach((x) => {
      const pos = x.m.position === "member" ? "Committee member" : `Committee ${x.m.position}`;
      add(x.p, pos);
    });
    return list;
  }

  function personRow(item) {
    const p = item.person;
    const li = make("li", "bb-person" + (item.mine ? " is-mine" : ""));
    if (p.image) {
      const img = make("img", "bb-face");
      img.src = p.image;
      img.alt = "";
      img.loading = "lazy";
      li.append(img);
    } else {
      li.append(make("span", "bb-face bb-face-blank"));
    }
    const who = make("div", "bb-who");
    let role = item.role;
    if (item.mine && item.onCommittee) role += " \u00b7 on this committee";
    who.append(make("span", "bb-role", role));
    const nm = make("span", "bb-name", p.name);
    if (p.party) nm.append(make("span", "bb-party", ` (${p.party}${p.district ? `, ${p.chamber === "S" ? "SD" : "HD"} ${p.district}` : ""})`));
    who.append(nm);
    li.append(who);

    const act = make("div", "bb-act");
    // New members have no direct line posted yet; send people to the chamber's front desk.
    const phone = p.phone || (p.chamber && MAIN_LINE[p.chamber]) || "";
    if (phone) act.append(link("Call", `tel:${phone.replace(/[^\d+]/g, "")}`, "bb-call"), make("span", "bb-phone", p.phone ? phone : `${phone} (${chamberWord(p.chamber)} main line)`));
    if (p.email) act.append(link("Email", `mailto:${p.email}`, "bb-mail"));
    if (p.url) act.append(link("Contact page", p.url, "bb-mail", true));
    li.append(act);
    return li;
  }

  function scriptFor(bill, item) {
    const v = votes.get({})[bill.id];
    const ask = v === "yea" ? "vote yes" : v === "nay" ? "vote no" : "vote [yes / no]";
    const m = mine.get({});
    const where = m.house ? `House District ${m.house}` : "[your city]";
    const target = item ? item.person.name : "them";
    return `Hi, my name is [your name] and I live in ${where}. I'm calling about ${bill.label}, ${bill.title}. ` +
      `I'd like ${target} to ${ask} on it because [one sentence on why it matters to you]. Thank you.`;
  }

  function callBlock(bill) {
    const st = stageOf(bill);
    const box = make("div", "bb-call-box");
    box.append(make("h3", "bb-sub", "Who to call"));
    box.append(make("p", "bb-next", st.next));
    if (st.hearing) {
      box.append(make("p", "bb-hint", `Hearing: ${niceDate(st.hearing.date)}, ${st.hearing.place}.`));
    }
    const list = callList(bill, st);
    if (!myLegislator(st.chamber) && st.kind !== "governor" && st.kind !== "law" && st.kind !== "dead") {
      const nudge = make("p", "bb-nudge");
      nudge.append("Add your address at the top to put your own ");
      nudge.append(memberTitle(st.chamber).toLowerCase());
      nudge.append(" first. Legislators listen most to the people they represent.");
      box.append(nudge);
    }
    if (list.length) {
      // Your legislator, sponsor, chair and vice chair up front; the rest fold away.
      const top = list.filter((it) => it.role !== "Committee member");
      const rest = list.filter((it) => it.role === "Committee member");
      const ul = make("ul", "bb-callees");
      top.forEach((it) => ul.append(personRow(it)));
      box.append(ul);
      if (rest.length) {
        const more = make("details", "bb-more");
        more.append(make("summary", null, `All committee members (${rest.length} more)`));
        const ul2 = make("ul", "bb-callees");
        rest.forEach((it) => ul2.append(personRow(it)));
        more.append(ul2);
        box.append(more);
      }
      const d = make("details", "bb-script");
      d.append(make("summary", null, "What to say"));
      const p = make("p", null, scriptFor(bill, list[0]));
      d.append(p);
      d.addEventListener("toggle", () => { p.textContent = scriptFor(bill, list[0]); });
      box.append(d);
    }
    return box;
  }

  /* ---------- shared bill pieces ---------- */

  function summaryBlock(bill) {
    const box = make("div", "bb-summary");
    if (bill.summary) {
      box.append(make("p", null, bill.summary));
      box.append(make("p", "bb-fine", "AI summary of the Legislature's description. It can get things wrong, so check the bill text."));
    } else if (bill.description) {
      box.append(make("p", null, bill.description));
      box.append(make("p", "bb-fine", "The Legislature's description. A plain-language summary is coming."));
    } else {
      box.append(make("p", null, "No description yet. Read the bill on le.utah.gov."));
    }
    return box;
  }

  function provisionsBlock(bill) {
    if (!bill.provisions || !bill.provisions.length) return null;
    const d = make("details", "bb-provisions");
    d.append(make("summary", null, "What the bill says it does"));
    const ul = make("ul");
    bill.provisions.forEach((p) => ul.append(make("li", null, p)));
    d.append(ul);
    if (bill.appropriations && bill.appropriations !== "None") {
      d.append(make("p", "bb-fine", `Money appropriated: ${bill.appropriations}`));
    }
    return d;
  }

  function voteButtons(bill, onChange) {
    const wrap = make("div", "bb-vote");
    wrap.append(make("span", "bb-label", "Where you stand"));
    const btns = ["yea", "nay"].map((v) => {
      const b = make("button", `bb-vote-btn is-${v}`, v === "yea" ? "Yea" : "Nay");
      b.type = "button";
      b.dataset.v = v;
      return b;
    });
    const sync = () => btns.forEach((b) => b.setAttribute("aria-pressed", String(votes.get({})[bill.id] === b.dataset.v)));
    btns.forEach((b) => b.addEventListener("click", () => {
      const all = votes.get({});
      if (all[bill.id] === b.dataset.v) delete all[bill.id]; else all[bill.id] = b.dataset.v;
      votes.set(all);
      sync();
      if (onChange) onChange();
    }));
    sync();
    wrap.append(...btns);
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
    if (bill.floor_sponsor) s += ` \u00b7 Floor sponsor: ${bill.floor_sponsor}`;
    return s;
  }

  /* ---------- your legislators box ---------- */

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

  function initYou(onChange) {
    const form = $("bb-you-form");
    const list = $("bb-you-list");
    const msg = $("bb-you-msg");
    const btn = $("bb-find");

    function show() {
      const m = mine.get({});
      const reps = [myLegislator("H"), myLegislator("S")].filter(Boolean);
      if (!reps.length) { form.hidden = false; list.hidden = true; return; }
      form.hidden = true;
      list.hidden = false;
      const ul = make("ul", "bb-callees");
      reps.forEach((p) => ul.append(personRow({ person: p, role: `Your ${memberTitle(p.chamber)}`, mine: true })));
      const change = make("button", "bb-linkbtn", "Change address");
      change.type = "button";
      change.addEventListener("click", () => { mine.set({}); show(); onChange(); });
      const note = make("p", "bb-hint", `House District ${m.house || "?"} \u00b7 Senate District ${m.senate || "?"}. `);
      note.append(change);
      list.replaceChildren(ul, note);
    }

    async function find() {
      const raw = $("bb-addr").value.trim();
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
          mine.set({ house: out.house, senate: out.senate });
          $("bb-addr").value = "";
          show();
          onChange();
        } else if (out.status === "not_found") {
          msg.textContent = "Couldn't find that address. Check the N/S/E/W and ZIP.";
        } else {
          msg.textContent = "The lookup isn't working right now. Try again later.";
        }
      } catch {
        msg.textContent = "The lookup isn't working right now. Try again later.";
      }
      btn.disabled = false;
      btn.textContent = "Find them";
    }

    btn.addEventListener("click", find);
    $("bb-addr").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });
    show();
  }

  /* ---------- board ---------- */

  function initBoard() {
    const list = $("bill-list");
    const status = $("status");
    const count = $("count");
    let bills = [];

    function panel(bill) {
      const p = make("div", "bb-body");
      p.append(summaryBlock(bill));
      const prov = provisionsBlock(bill);
      if (prov) p.append(prov);
      p.append(voteButtons(bill));
      p.append(callBlock(bill));

      const thread = comments.get({})[bill.id] || [];
      if (thread.length) {
        const ul = make("ul", "bb-comments is-compact");
        thread.slice(-2).reverse().forEach((c) => ul.append(commentItem(c)));
        p.append(ul);
      }
      const links = make("div", "bb-links");
      links.append(
        link(thread.length ? `See full discussion (${thread.length})` : "Start the discussion", discussionHref(bill.id), "bb-go"),
        link("Bill text on le.utah.gov", bill.url, null, true)
      );
      if (bill.subjects && bill.subjects.length) p.append(make("p", "bb-fine", `Topics: ${bill.subjects.join(", ")}`));
      p.append(links);
      return p;
    }

    function card(bill) {
      const li = make("li", "bb-bill");
      li.id = `bill-${bill.id}`;
      const st = stageOf(bill);
      const head = make("button", "bb-head");
      head.type = "button";
      head.setAttribute("aria-expanded", "false");
      head.append(
        make("span", "bb-num", bill.label),
        make("span", "bb-name-line", bill.title),
        make("span", "bb-meta", sponsorLine(bill)),
        make("span", `bb-stage is-${st.kind}`, st.short)
      );
      head.addEventListener("click", () => {
        const open = head.getAttribute("aria-expanded") === "true";
        head.setAttribute("aria-expanded", String(!open));
        const body = li.querySelector(".bb-body");
        if (open) { if (body) body.remove(); return; }
        li.append(panel(bill));
      });
      li.append(head);
      return li;
    }

    function render(q) {
      q = (q || "").trim().toLowerCase();
      const shown = bills.filter((b) =>
        !q || [b.label, b.id, b.title, b.sponsor, (b.subjects || []).join(" ")].join(" ").toLowerCase().includes(q)
      );
      list.replaceChildren(...shown.map(card));
      count.textContent = `${shown.length} of ${bills.length} bills`;
      status.hidden = shown.length > 0;
      status.textContent = shown.length ? "" : "No bills match that search.";
    }

    // Re-draw any open bills when the person's legislators change.
    function refreshOpen() {
      list.querySelectorAll(".bb-bill").forEach((li) => {
        const body = li.querySelector(".bb-body");
        if (!body) return;
        const bill = bills.find((b) => `bill-${b.id}` === li.id);
        body.replaceWith(panel(bill));
      });
    }

    $("filter").addEventListener("input", (e) => render(e.target.value));

    load((data) => {
      bills = data.bills;
      initYou(refreshOpen);
      render("");
      const want = decodeURIComponent(location.hash.slice(1));
      const target = want && document.getElementById(`bill-${want}`);
      if (target) {
        target.querySelector(".bb-head").click();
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
      const st = stageOf(bill);
      const parts = [
        make("p", `bb-stage is-${st.kind}`, st.short),
        make("h1", "bb-title", `${bill.label}: ${bill.title}`),
        make("p", "bb-meta", sponsorLine(bill)),
        summaryBlock(bill),
      ];
      const prov = provisionsBlock(bill);
      if (prov) parts.push(prov);
      parts.push(voteButtons(bill), callBlock(bill), link("Bill text on le.utah.gov", bill.url, "bb-go", true));
      body.replaceChildren(...parts);
      renderComments();
    }, status);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = $("comment-text").value.trim();
      if (!id || !text) return;
      const all = comments.get({});
      (all[id] = all[id] || []).push({
        text,
        author: $("comment-anon").checked ? "Anonymous" : "Named (not verified)",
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
