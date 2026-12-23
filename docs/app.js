// Runs both pages. index.html has #bill-list, discussion.html has #discussion.
//
// Squarespace sets links before the script loads:
//   window.BILL_BOARD = { boardUrl: "/session", discussionUrl: "/session-discussion" };

(function () {
  const here = document.currentScript.src;
  // Bump with every style change. The Squarespace loader only copies the page body,
  // so the stylesheet is added here with a version to get past browser caches.
  const VERSION = "22";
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
  let schedule = [];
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

  const PARTY = { R: "Republican", D: "Democrat", I: "Independent" };
  function partyBadge(letter) {
    const b = make("span", `bb-badge is-${PARTY[letter] ? letter : "other"}`, letter);
    b.title = PARTY[letter] || letter;
    return b;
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

  const sponsorOf = (bill) => memberFor(bill.sponsor, bill.sponsor_id);

  // Match on the Legislature's id, then on the name (new members' ids can differ).
  const memberFor = (text, id) => people.find((p) => p.id === id) || memberFrom(text);

  // "Sen. Weiler, Todd" -> that legislator, or null if it isn't a sure match.
  function memberFrom(text) {
    const m = /^(Rep|Sen)\.\s+([^,]+),\s*(\S)?/.exec(text || "");
    if (!m) return null;
    const chamber = m[1] === "Sen" ? "S" : "H";
    const last = m[2].trim().split(" ").pop().toLowerCase();
    const init = (m[3] || "").toLowerCase();
    const hits = people.filter((p) => p.chamber === chamber && p.name.split(" ").pop().toLowerCase() === last &&
      (!init || p.name[0].toLowerCase() === init));
    return hits.length === 1 ? hits[0] : null;
  }

  /* ---------- faces on each bill ---------- */

  // Chief sponsor on top, the other chamber's floor sponsor below.
  // The second spot stays empty until the bill has one.
  function faces(bill) {
    const chief = (bill.sponsor || "").startsWith("Sen") || (!bill.sponsor && bill.id[0] === "S") ? "S" : "H";
    const box = make("div", "bb-faces");
    box.append(
      face(bill.sponsor, bill.sponsor_id, chief, "Chief sponsor", bill.sponsor_party),
      face(bill.floor_sponsor, bill.floor_sponsor_id, chief === "S" ? "H" : "S", "Floor sponsor"));
    return box;
  }

  function face(text, id, chamber, role, party) {
    const p = memberFor(text, id);
    const fig = make("figure", "bb-mug");
    const frame = make("span", "bb-mug-pic");
    // "Sen. Escamilla, Luz" -> "Escamilla"
    const last = (text || "").replace(/^(Rep|Sen)\.\s+/, "").split(",")[0].trim();
    const label = text ? `${role}: ${p ? p.name : text}` : `No ${chamberWord(chamber)} sponsor yet`;
    fig.title = label;
    frame.setAttribute("role", "img");
    frame.setAttribute("aria-label", label);
    if (!text) {
      fig.classList.add("is-empty");
    } else {
      frame.textContent = last[0];
      // Someone not on the 2027 roster may still have a portrait under their id.
      const src = p ? p.image : id && `https://le.utah.gov/images/legislator/${id}.jpg`;
      if (src) {
        const img = make("img");
        img.src = src;
        img.alt = "";
        img.loading = "lazy";
        img.addEventListener("error", () => img.remove());
        frame.append(img);
      }
    }
    const caption = make("figcaption", null, chamberWord(chamber));
    const letter = (p && p.party) || party;
    if (text) {
      const name = make("span", last.length > 10 ? "bb-mug-name is-long" : "bb-mug-name", last);
      if (letter) name.append(" ", partyBadge(letter));
      caption.append(name);
    }
    fig.append(frame, caption);
    return fig;
  }

  /* ---------- photos across the top ---------- */

  // Shown in this order. "by" is the credit printed on the photo.
  const PHOTOS = [
    { src: "img/capitol-dome.jpg" },
    { src: "img/house-chamber.jpg" },
    { src: "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8a/Utah_State_Capitol_dome_interior.jpg/1280px-Utah_State_Capitol_dome_interior.jpg", by: "Curtis Fry, CC BY 2.0", at: "https://commons.wikimedia.org/wiki/File:Utah_State_Capitol_dome_interior.jpg" },
    { src: "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8b/Utah_State_Capitol_at_Night_by_Don_Ramey_Logan.jpg/1280px-Utah_State_Capitol_at_Night_by_Don_Ramey_Logan.jpg", by: "Don Ramey Logan, CC BY 4.0", at: "https://commons.wikimedia.org/wiki/File:Utah_State_Capitol_at_Night_by_Don_Ramey_Logan.jpg" },
    { src: "https://www.nagelphotography.com/img/s/v-10/p1262228203-6.jpg", by: "Nagel Photography", at: "https://www.nagelphotography.com/" },
    { src: "https://www.sltrib.com/resizer/v2/GRXTVS6NGZAP5AXIHXOITTW5OU.jpg?auth=1a720b230754ede4b89115521bf01c1f63b85fce5281cef670ad0eb95c2301e3&width=1024&quality=88", by: "The Salt Lake Tribune", at: "https://www.sltrib.com/news/politics/2025/03/05/beehive-development-agency-top/" },
    { src: "https://ctfassets.ksldigital.com/0wjmk6wgfops/1anDQ79gNT1igYd4f4mT1j/a1dca1bfcf968c540f44152a0926bb2a/c8af8a8692_30550fab-d951-4690-bc95-45335aba9079.jpg?w=1280&h=800&fit=fill&f=center&q=80", by: "KSL", at: "https://www.ksl.com/" },
    { src: "https://images.trvl-media.com/place/6068205/bffc6594-ec6f-4680-ba1a-40b63cc303bb.jpg", by: "Expedia", at: "https://www.expedia.com/" },
    { src: "https://angiemcmonigal.com/wp-content/uploads/2022/06/Salt-Lake-City-2022-05021.jpg", by: "Angie McMonigal", at: "https://angiemcmonigal.com/" },
    { src: "https://images.prismic.io/vcbo/ah24kweQX7-eWgBT_21400_00_N6.jpg?auto=format,compress&w=1400", by: "VCBO Architecture", at: "https://www.vcbo.com/projects/utah-north-capitol-building" },
    { src: "https://images.squarespace-cdn.com/content/v1/5708611d1d07c0eea2025133/1651792050502-0I07HQ9QDAYEQOAYPOWX/State+Capitol+Building+2022-24.jpg?format=1500w", by: "Drew Armstrong", at: "http://www.drewarmstrong.com/utah-state-capitol-building-2022" },
    { src: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQkJGkKJ6W486DudgsVRfDsBcGCw2ftN_hpTdey4o6gYw&s=10" },
  ];

  // Fades to the next photo every 6 seconds. A photo that won't load is skipped.
  function initPhotos() {
    const box = $("bb-slides");
    if (!box) return;
    const credit = $("bb-credit");
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let i = -1, fails = 0;
    function next() {
      i = (i + 1) % PHOTOS.length;
      const photo = PHOTOS[i];
      const img = new Image();
      img.alt = "";
      img.onload = () => {
        fails = 0;
        box.append(img);
        requestAnimationFrame(() => requestAnimationFrame(() => img.classList.add("is-on")));
        credit.hidden = !photo.by;
        credit.textContent = photo.by ? `Photo: ${photo.by}` : "";
        if (photo.at) credit.href = photo.at; else credit.removeAttribute("href");
        while (box.children.length > 2) box.firstChild.remove();
        if (!still) setTimeout(next, 6000);
      };
      img.onerror = () => { if (++fails < PHOTOS.length) next(); };
      img.src = new URL(photo.src, here).href;
    }
    next();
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
    if (p.party) {
      nm.append(" ", partyBadge(p.party));
      if (p.district) nm.append(make("span", "bb-party", ` ${p.chamber === "S" ? "SD" : "HD"} ${p.district}`));
    }
    who.append(nm);
    const about = aboutBlock(p);
    if (about) who.append(about);
    li.append(who, contactButtons(p));
    return li;
  }

  const SOCIAL = { twitter: "X", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn" };
  const SOCIAL_BASE = { twitter: "https://x.com/", facebook: "https://facebook.com/", instagram: "https://instagram.com/", linkedin: "https://linkedin.com/in/" };

  // Profile details from the Legislature, folded away under the name.
  function aboutBlock(p) {
    const facts = [p.position, p.profession, p.counties && `Represents part of ${p.counties}`,
      p.serviceStart && `Serving since ${p.serviceStart}`, p.education && `Education: ${p.education}`,
      p.professionalAffiliations && `Affiliations: ${p.professionalAffiliations}`,
      p.recognitionsAndHonors && `Honors: ${p.recognitionsAndHonors}`,
      p.committees && `Committees: ${p.committees.join("; ")}`, p.bio].filter(Boolean);
    const socials = Object.keys(SOCIAL).filter((k) => p[k]);
    const records = [["Bills they've sponsored", p.legislation], ["Campaign finance", p.FinanceReport],
      ["Conflict of interest form", p.CofI && p.CofI[0]], ["District profile", p.demographic]].filter((r) => r[1]);
    if (!facts.length && !socials.length && !records.length) return null;
    const d = make("details", "bb-about");
    d.append(make("summary", null, "About"));
    facts.forEach((f) => d.append(make("p", "bb-hint", f)));
    if (socials.length) {
      const row = make("p", "bb-links");
      socials.forEach((k) => {
        const v = p[k].trim();
        const href = /^https?:/i.test(v) ? v : /\.com\//i.test(v) ? `https://${v}` : SOCIAL_BASE[k] + encodeURIComponent(v.replace(/^@/, ""));
        row.append(link(SOCIAL[k], href, null, true));
      });
      d.append(row);
    }
    if (records.length) {
      const row = make("p", "bb-links");
      records.forEach(([name, href]) => row.append(link(name, href, null, true)));
      d.append(row);
    }
    return d;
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
      const meets = (com.meetings || []).find((m) => upcoming(m.time));
      if (st.hearing) box.append(make("p", "bb-hint", `Hearing ${niceDate(st.hearing.date)}, ${st.hearing.place}.`));
      else if (meets) box.append(make("p", "bb-hint", `The committee next meets ${niceDate(meets.time)}, ${meets.place}. This bill isn't on an agenda yet.`));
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

  /* ---------- history, laws changed, schedule ---------- */

  const upcoming = (time) => new Date(time) >= new Date(Date.now() - 3600e3);

  function fold(title, ...kids) {
    const d = make("details", "bb-fold");
    d.append(make("summary", null, title), ...kids);
    return d;
  }

  function historyBlock(bill) {
    if (!bill.history || !bill.history.length) return null;
    const ul = make("ul", "bb-dots");
    bill.history.slice().reverse().forEach((h) => {
      let text = `${shortDate(h.date)}: ${h.text}`;
      if (h.vote) {
        const [yea, nay, absent] = h.vote.split("-");
        text += ` (${yea} yea, ${nay} nay, ${absent} not voting)`;
      }
      ul.append(make("li", null, text));
    });
    return fold("What's happened so far", ul);
  }

  // "C53-22-S106_2027..." is section 106 of Title 53, Chapter 22.
  function codeHref(uid) {
    const m = /^C([^-]+)-([^-]+)-S([^_]+)_/.exec(uid);
    return m ? `https://le.utah.gov/xcode/Title${m[1]}/Chapter${m[2]}/${m[1]}-${m[2]}-S${m[3]}.html` : "";
  }

  function lawsBlock(bill) {
    if (!bill.code_sections || !bill.code_sections.length) return null;
    const ul = make("ul", "bb-laws");
    bill.code_sections.forEach((c) => {
      const li = make("li");
      const href = codeHref(c.uid);
      li.append(href ? link(c.no, href, null, true) : c.no);
      ul.append(li);
    });
    const n = bill.code_sections.length;
    return fold(`Utah Code it touches (${n} section${n === 1 ? "" : "s"})`, ul,
      make("p", "bb-fine", "Links show the law as it reads today. A brand-new section has no page yet."));
  }

  // Hearings, floor recordings, recommendations, every version and fiscal note.
  function recordsBlock(bill) {
    const ul = make("ul", "bb-dots");
    const item = (text, ...links) => {
      const li = make("li", null, text);
      links.filter(([, href]) => href).forEach(([name, href]) => li.append(text ? " \u00b7 " : "", link(name, href, null, true)));
      ul.append(li);
    };
    const p = bill.passed;
    if (p && p.date) item(`Passed the Legislature ${shortDate(p.date)}${p.effective ? `. Takes effect ${shortDate(p.effective)}` : ""}`);
    (bill.recommended_by || []).forEach((c) => item(`Recommended by the ${c}`));
    (bill.hearings || []).forEach((h) => item(`${niceDate(h.date)}: ${h.committee}`, ["Agenda", h.agenda], ["Minutes", h.minutes]));
    (bill.debates || []).forEach((x) => item(`${x.date}: ${chamberWord(x.chamber)} floor debate`, ["Listen", x.url]));
    (bill.documents || []).forEach((x) => item("", [x.name, x.url]));
    return ul.children.length ? fold("Documents, hearings and recordings", ul) : null;
  }

  const CAL_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';

  // A calendar file for one event. Times are Utah clock time. The Legislature
  // gives no end time, so it's booked for an hour.
  function icsFor(ev) {
    const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    const pad = (n) => String(n).padStart(2, "0");
    const text = (t) => String(t).replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, " ");
    const start = new Date(ev.time);
    const zone = (name, month, byday, from, to) => ["BEGIN:" + name, `DTSTART:1970${month}T020000`,
      `RRULE:FREQ=YEARLY;BYMONTH=${Number(month.slice(0, 2))};BYDAY=${byday}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, "END:" + name];
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//session bill board//EN",
      "BEGIN:VTIMEZONE", "TZID:America/Denver",
      ...zone("DAYLIGHT", "0308", "2SU", "-0700", "-0600"), ...zone("STANDARD", "1101", "1SU", "-0600", "-0700"),
      "END:VTIMEZONE", "BEGIN:VEVENT",
      `UID:${stamp(start)}-${ev.name.replace(/\W+/g, "-")}@session`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`,
      `DTSTART;TZID=America/Denver:${stamp(start)}`,
      `DTEND;TZID=America/Denver:${stamp(new Date(+start + 3600e3))}`,
      `SUMMARY:${text(ev.name)}`,
      ...(ev.place ? [`LOCATION:${text(ev.place)}`] : []),
      ...(ev.link ? [`URL:${ev.link}`] : []),
      "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
  }

  // The next five things on the Legislature's calendar, side by side.
  function comingUp() {
    const box = $("bb-extras");
    if (!box) return;
    box.replaceChildren();
    const next = schedule.filter((s) => upcoming(s.time)).slice(0, 5);
    if (!next.length) return;
    const head = make("h2", "bb-sub bb-cal-head");
    head.innerHTML = CAL_ICON; // fixed markup above, no data in it
    head.append("Coming up at the Capitol");
    const ol = make("ol", "bb-events");
    next.forEach((s) => {
      const d = new Date(s.time);
      const li = make("li");
      const when = make("time", "bb-when", `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`);
      when.dateTime = s.time;
      const name = make("p", "bb-event-name");
      name.append(s.link ? link(s.name, s.link, null, true) : s.name);
      const add = link("Add to calendar", URL.createObjectURL(new Blob([icsFor(s)], { type: "text/calendar" })), "bb-add");
      add.download = `${s.name.replace(/\W+/g, "-").toLowerCase()}-${s.time.slice(0, 10)}.ics`;
      add.setAttribute("aria-label", `Add ${s.name}, ${when.textContent}, to your calendar`);
      li.append(when, name, add);
      if (s.place) li.title = s.place;
      ol.append(li);
    });
    box.append(head, ol);
  }

  // A requested bill with no number or text yet. Nothing to open or vote on.
  function draftCard(d) {
    const li = make("li", "bb-bill is-draft");
    const head = make("div", "bb-head");
    const text = make("div", "bb-head-text");
    text.append(numberRow(make("span", "bb-pill", "No number yet")), make("span", "bb-name-line", d.title));
    const mug = make("div", "bb-faces");
    if (d.sponsor) mug.append(face(d.sponsor, d.sponsor_id, d.chamber, "Sponsor", d.sponsor_party));
    head.append(mug, text);
    li.append(head);
    return li;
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
    if (bill.floor_sponsor) s += ` \u00b7 Floor sponsor: ${bill.floor_sponsor}`;
    if (bill.cosponsors && bill.cosponsors.length) s += ` \u00b7 Co-sponsors: ${bill.cosponsors.join(", ")}`;
    const p = make("p", "bb-meta", s);
    // The party badge sits right after the sponsor's name
    if (bill.sponsor && bill.sponsor_party) {
      p.textContent = bill.sponsor;
      p.append(" ", partyBadge(bill.sponsor_party), s.slice(bill.sponsor.length));
    }
    return p;
  }

  // Where the bill is, in everyday words. The Legislature's own wording is
  // still in "What's happened so far".
  function plainStatus(st) {
    if (st.kind === "law") return "Passed";
    if (st.kind === "dead") return "Didn't pass";
    if (st.kind === "governor") return "On the governor's desk";
    if (st.hearing && upcoming(st.hearing.date)) return `Hearing ${shortDate(st.hearing.date.slice(0, 10))}`;
    const where = chamberWord(st.chamber);
    if (st.kind === "floor") return `Waiting for ${where} vote`;
    return st.place.endsWith("Rules Committee") ? `Waiting for a ${where} committee` : `In ${where} committee`;
  }

  // The two chambers' sponsors belong to different parties.
  function bipartisan(bill) {
    const other = memberFor(bill.floor_sponsor, bill.floor_sponsor_id);
    return !!(bill.sponsor_party && other && other.party && other.party !== bill.sponsor_party);
  }

  function statusPill(bill) {
    const st = stageOf(bill);
    const pill = make("span", `bb-pill is-${st.kind}`, plainStatus(st));
    if (st.statusDate) pill.title = `Since ${shortDate(st.statusDate)}`;
    return pill;
  }

  function numberRow(...kids) {
    const row = make("span", "bb-num-row");
    row.append(...kids);
    return row;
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
    const pop = $("bb-you");
    const dock = $("bb-dock");
    const msg = $("bb-you-msg");
    const btn = $("bb-find");
    const acct = $("bb-acct");
    let lastAddress = "";
    let closing = false;

    // The strip at the top of the page. It's where the popup goes when closed.
    function showDock() {
      const m = me.get({});
      const reps = [myLegislator("H"), myLegislator("S")].filter(Boolean);
      const open = make("button", reps.length ? "bb-linkbtn" : "bb-btn", reps.length ? "Change" : "Add my info");
      open.type = "button";
      open.addEventListener("click", openPop);
      dock.classList.toggle("is-bar", !reps.length);
      if (!reps.length) {
        const who = auth.get({}).username;
        dock.replaceChildren(make("p", null, who ? `Signed in as ${who}. Add your address to see your legislators.` : "See your own legislators and fill in your call script."), open);
        return;
      }
      const ul = make("ul", "bb-people");
      reps.forEach((p) => ul.append(personRow(p, `Your ${memberTitle(p.chamber)}`)));
      const note = make("p", "bb-hint");
      note.append(`${m.name ? m.name + " \u00b7 " : ""}${m.city ? m.city + " \u00b7 " : ""}House District ${m.house || "?"} \u00b7 Senate District ${m.senate || "?"} `, open);
      dock.replaceChildren(make("h2", "bb-step", "Your legislators"), ul, note);
    }

    function show() {
      const m = me.get({});
      const has = !!(m.house || m.senate);
      $("bb-you-h").textContent = has ? "Your info" : "Start here";
      $("bb-guest-box").hidden = has || !!auth.get({}).token;
      if (m.name) $("bb-name").value = m.name;
      showDock();
      showAccount();
    }

    function openPop() {
      if (pop.open) return;
      msg.textContent = "";
      show();
      pop.showModal();
    }

    // Close the popup by flying it up into the strip at the top of the page.
    async function dismiss() {
      if (!pop.open || closing) return;
      closing = true;
      const m = me.get({});
      me.set(Object.assign(m, { skipped: true, name: $("bb-name").value.trim().slice(0, 40) || m.name }));
      showDock();
      if (pop.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const from = pop.getBoundingClientRect();
        const to = dock.getBoundingClientRect();
        const x = to.left + to.width / 2 - (from.left + from.width / 2);
        // If the page is scrolled down, fly off the top of the screen toward the strip.
        const y = Math.max(to.top + to.height / 2, 0) - (from.top + from.height / 2);
        pop.classList.add("is-closing");
        const fly = pop.animate(
          [{ transform: "none", opacity: 1 },
            { transform: `translate(${x}px, ${y}px) scale(${to.width / from.width}, ${Math.min(to.height / from.height, 1)})`, opacity: .15 }],
          { duration: 500, easing: "cubic-bezier(.5, 0, .2, 1)", fill: "forwards" });
        await fly.finished.catch(() => {});
        pop.close();
        fly.cancel();
        pop.classList.remove("is-closing");
        dock.animate([{ boxShadow: "0 0 0 4px #ffa71b" }, { boxShadow: "0 0 0 4px transparent" }], { duration: 900 });
      } else {
        pop.close();
      }
      closing = false;
    }

    $("bb-x").addEventListener("click", dismiss);
    $("bb-guest").addEventListener("click", dismiss);
    pop.addEventListener("cancel", (e) => { e.preventDefault(); dismiss(); }); // Esc key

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
          dismiss();
        } else if (out.status === "not_found") {
          msg.textContent = "Couldn't find that address. Check the N/S/E/W and ZIP.";
        } else {
          throw new Error("unavailable");
        }
      } catch {
        msg.textContent = "The address lookup isn't working right now. You can still look at the bills.";
      }
      btn.disabled = false;
      btn.textContent = "Find my legislators";
    }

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
          show();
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
        const now = me.get({});
        if (now.house || now.senate) dismiss();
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
    // First visit only. Closing it or continuing as a guest is remembered.
    const m = me.get({});
    if (!(m.house || m.senate || m.skipped || auth.get({}).token)) openPop();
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
    return [b.label, b.label && b.id, b.title, b.sponsor, b.description, b.summary, (b.provisions || []).join(" "), (b.subjects || []).join(" ")]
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
    initPhotos();
    const list = $("bill-list");
    const status = $("status");
    const count = $("count");
    let bills = [];
    let drafts = [];
    let aiRank = null; // { q, ids } from the last AI search

    function panel(bill) {
      const p = make("div", "bb-body");
      p.append(stepsBar(bill), make("p", "bb-next", stageOf(bill).next));
      p.append(provisionsBlock(bill));
      p.append(...[historyBlock(bill), recordsBlock(bill), lawsBlock(bill)].filter(Boolean));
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
        numberRow(make("span", "bb-num", bill.label), statusPill(bill)),
        make("span", "bb-name-line", bill.title),
        link("Read the bill on le.utah.gov", bill.url, "bb-billlink", true)
      );
      head.append(faces(bill), text, toggle);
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
        const key = st.kind === "dead" ? "dead" : String(st.kind === "law" ? 7 : st.step || 0).replace(/^1$/, "0");
        if (fStatus && key !== fStatus) return false;
        if (fParty === "both" ? !bipartisan(b) : fParty && b.sponsor_party !== fParty) return false;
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
      // Unnumbered bills go after the numbered ones. They have no committee yet.
      const early = drafts.filter((d) => (!fStatus || fStatus === "draft") && !fCom &&
        (!fParty || d.sponsor_party === fParty) && (!q || keywordScore(d, q) > 0));
      list.replaceChildren(...shown.map(card), ...early.map(draftCard));
      const any = shown.length + early.length;
      count.textContent = `${shown.length} of ${bills.length} numbered bills \u00b7 ${early.length} with no number yet`;
      status.hidden = any > 0;
      status.textContent = any ? "" : "No bills match. Try fewer filters or other words.";
    }

    function fillFilters() {
      const fs = $("f-status");
      fs.append(new Option("Any status", ""), new Option("No number yet", "draft"));
      ["Waiting for a committee", null, "In its first committee", "Waiting for its first vote",
        "In the other chamber's committee", "Waiting for the other chamber's vote", "On the governor's desk", "Passed"]
        .forEach((t, i) => t && fs.append(new Option(t, String(i))));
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
      comingUp();
      drafts = data.drafts || [];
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
        sponsorLine(bill),
        numberRow(statusPill(bill)),
        stepsBar(bill),
        make("p", "bb-next", stageOf(bill).next),
        ...[provisionsBlock(bill), historyBlock(bill), recordsBlock(bill), lawsBlock(bill),
          voteBlock(bill), callBlock(bill)].filter(Boolean)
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
        if (roster) { people = roster.legislators; committees = roster.committees; schedule = roster.schedule || []; }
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
