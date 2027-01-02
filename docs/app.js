// Runs both pages. index.html has #bill-list, discussion.html has #discussion.
//
// Squarespace sets links before the script loads:
//   window.BILL_BOARD = { boardUrl: "/session", discussionUrl: "/session-discussion" };

(function () {
  const here = document.currentScript.src;
  // Bump with every style change. The Squarespace loader only copies the page body,
  // so the stylesheet is added here with a version to get past browser caches.
  const VERSION = "180";
  if (!document.querySelector('link[data-bb-css="' + VERSION + '"]')) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = new URL("styles.css?v=" + VERSION, here).href;
    css.dataset.bbCss = VERSION;
    document.head.appendChild(css);
  }

  const DATA = (f) => new URL(`data/${f}`, here).href;
  // Previews on your own computer use the test service too, so trying things out never touches real accounts
  const apiUrl = ["session-test-site.david-chappell-office-it.workers.dev", "localhost", "127.0.0.1"].includes(location.hostname)
    ? "https://session-test.david-chappell-office-it.workers.dev"
    : "https://session.david-chappell-office-it.workers.dev";
  const cfg = Object.assign(
    {
      boardUrl: new URL("index.html", here).href,
      discussionUrl: new URL("discussion.html", here).href,
      // The Cloudflare Worker in worker/. Empty means accounts, shared vote
      // counts and AI answers are off, and the page still works without them.
      api: apiUrl,
    },
    window.BILL_BOARD || {}
  );
  const entryUrl = new URL(location.href);
  const recoveryTokenFromUrl = entryUrl.searchParams.get("recovery");
  const badgeCodeFromUrl = entryUrl.searchParams.get("badge");
  if (recoveryTokenFromUrl || badgeCodeFromUrl) {
    entryUrl.searchParams.delete("recovery");
    entryUrl.searchParams.delete("badge");
    history.replaceState(null, "", entryUrl);
  }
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
  const votes = store("bill-votes-v0");
  const reasons = store("bill-board-reasons"); // bill id -> why it matters to you
  const hiddenVotes = store("bill-board-hidden-votes"); // bill id -> true
  const me = store("bill-board-me-v2"); // { name, city, house, senate, pass, skipped }
  const auth = store("bill-board-auth-v1"); // { token, username }
  const deviceStore = store("bill-board-device");
  let device = deviceStore.get("");
  if (!device) {
    device = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    deviceStore.set(device);
  }
  const myTopics = store("bill-board-topics"); // topic keys picked for sorting
  let myPrefs = { email: "", updates: false, recoveryEmailSet: false };

  // Watched bills, for accounts only. add and remove hold changes the account hasn't saved yet.
  const watchStore = store("bill-board-watch"); // { ids, add, remove }
  const watching = () => ({ ids: [], add: [], remove: [], ...watchStore.get({}) });
  const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  let listWatches = () => {}; // set by the bill list, which keeps watched bills on top
  let askForAccount = () => {}; // set by initYou, which owns the popup
  const isWatched = (id) => !!auth.get({}).token && watching().ids.includes(id);
  function paintWatch(btn, on) {
    btn.setAttribute("aria-pressed", String(on));
    btn.title = !auth.get({}).token ? "Make an account to watch bills" : on ? "Stop watching this bill" : "Watch this bill";
  }
  const paintAllWatches = () => {
    document.querySelectorAll(".bb-watch").forEach((b) => paintWatch(b, isWatched(b.dataset.bill)));
  };
  function watchButton(id, label) {
    const btn = make("button", "bb-watch");
    btn.type = "button";
    btn.dataset.bill = id;
    btn.innerHTML = EYE;
    btn.setAttribute("aria-label", `Watch ${label}`);
    paintWatch(btn, isWatched(id));
    btn.addEventListener("click", () => {
      if (!auth.get({}).token) return askForAccount();
      const w = watching();
      const on = !w.ids.includes(id);
      const without = (list) => list.filter((x) => x !== id);
      watchStore.set({
        ids: on ? [...w.ids, id] : without(w.ids),
        add: on ? [...without(w.add), id] : without(w.add),
        remove: on ? without(w.remove) : [...without(w.remove), id],
      });
      const card = btn.closest(".bb-bill");
      const list = card?.parentElement;
      const from = card?.getBoundingClientRect();
      listWatches();
      const fresh = card && $(card.id); // the list was redrawn
      if (on && fresh) flyToTop(list, fresh, from);
      // The list was redrawn, so put a keyboard user back on the same eye, without scrolling
      const eye = `.bb-watch[data-bill="${CSS.escape(id)}"]`;
      (list?.querySelector(eye) || document.querySelector(`.bb-list ${eye}`))?.focus({ preventScroll: true });
      saveWatches();
    });
    return btn;
  }
  // A copy of the card lifts off the page, flies up to its small tile and becomes it
  function flyToTop(list, card, from) {
    const tile = document.querySelector(`#bb-watching [data-mini="${CSS.escape(card.id)}"]`);
    if (!tile || !tile.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = tile.getBoundingClientRect();
    const ghost = card.cloneNode(true);
    ghost.removeAttribute("id");
    ghost.classList.add("is-flying");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    Object.entries({ position: "fixed", left: `${from.left}px`, top: `${from.top}px`, width: `${card.offsetWidth}px`, height: `${card.offsetHeight}px`, margin: "0" })
      .forEach(([k, v]) => ghost.style.setProperty(k, v, "important"));
    list.append(ghost);
    const dx = to.left + to.width / 2 - (from.left + card.offsetWidth / 2);
    const dy = to.top + to.height / 2 - (from.top + card.offsetHeight / 2);
    const flat = "drop-shadow(0 0 0 rgba(48, 35, 22, 0))";
    const raised = "drop-shadow(0 34px 22px rgba(48, 35, 22, .45))";
    const flight = ghost.animate([
      { translate: "0px 0px", scale: 1, opacity: 1, filter: flat, easing: "ease-out" },
      { translate: "0px 0px", scale: 1.12, opacity: 1, filter: raised, offset: .25, easing: "ease-in-out" },
      { translate: `${dx}px ${dy}px`, scale: to.width / card.offsetWidth, opacity: .9, filter: raised, offset: .85, easing: "ease-in" },
      { translate: `${dx}px ${dy}px`, scale: to.width / card.offsetWidth, opacity: 0, filter: flat },
    ], { duration: 1200, fill: "forwards" });
    flight.onfinish = flight.oncancel = () => ghost.remove();
    tile.animate([{ opacity: 0 }, { opacity: 0, offset: .8 }, { opacity: 1 }], { duration: 1200 });
  }
  async function saveWatches() {
    const sent = watching();
    if (!auth.get({}).token || !(sent.add.length || sent.remove.length)) return;
    try {
      await api("/api/prefs", { method: "POST", body: { watch: { add: sent.add, remove: sent.remove } } });
      const now = watching(); // more clicks may have landed while this was saving
      watchStore.set({ ...now, add: now.add.filter((x) => !sent.add.includes(x)), remove: now.remove.filter((x) => !sent.remove.includes(x)) });
    } catch { /* kept in add and remove, so it's sent again next time */ }
  }
  let viewAs = ""; // "", "volunteer", "account" or "everyone": the rep and volunteers previewing
  const SUBSTACK = "https://davidforutah.substack.com/subscribe";
  const hasMyAddress = () => {
    if (viewAs === "everyone") return false;
    if (viewAs === "account") return true;
    const m = me.get({});
    return !!m.pass || (!!auth.get({}).token && !!m.address);
  };

  let people = [];
  let committees = [];
  let schedule = [];
  let tallies = {};
  let talliesLoaded = false;

  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function passwordControl(input, label) {
    const wrapper = make("div", "bb-password-field");
    if (input.parentNode) input.replaceWith(wrapper);
    wrapper.append(input);
    const toggle = make("button", "bb-password-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-label", `Show ${label.toLowerCase()}`);
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("focusable", "false");
    const eye = document.createElementNS("http://www.w3.org/2000/svg", "path");
    eye.setAttribute("d", "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z");
    const pupil = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    pupil.setAttribute("cx", "12");
    pupil.setAttribute("cy", "12");
    pupil.setAttribute("r", "3");
    icon.append(eye, pupil);
    toggle.append(icon);
    toggle.addEventListener("click", () => {
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      toggle.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${label.toLowerCase()}`);
    });
    wrapper.append(toggle);
    return { wrapper, input };
  }

  function sanitizeCommentText(value) {
    return String(value == null ? "" : value)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, "")
      .replace(/[<>]/g, (ch) => ch === "<" ? "\uFF1C" : "\uFF1E")
      .trim()
      .slice(0, 2000);
  }

  function sanitizeCommentName(value) {
    return String(value == null ? "" : value)
      .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, "")
      .replace(/[<>]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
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

  let qrCodeLoader;
  function loadQrCode() {
    if (window.qrcode) return Promise.resolve();
    if (!qrCodeLoader) {
      qrCodeLoader = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = new URL("vendor/qrcode.js", here).href;
        script.onload = resolve;
        script.onerror = () => reject(new Error("The ranger badge QR generator couldn't load."));
        document.head.appendChild(script);
      });
    }
    return qrCodeLoader;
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

  // Eight arrows. Both chambers have a Rules step before their committee.
  function stepNames(origin) {
    const o = chamberWord(origin), x = chamberWord(origin === "S" ? "H" : "S");
    return ["Numbered", `${o} Rules`, `${o} committee`, `${o} floor`, `${x} Rules`, `${x} committee`, `${x} floor`, "Governor"];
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
      // "2027-01-21 14:00" -> "2027-01-21T14:00", which every browser can read
      hearing: st.hearing && { ...st.hearing, date: st.hearing.date.replace(" ", "T") },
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
    // The data counts the second chamber's Rules and committee as one step (4),
    // so split them by where the bill sits now.
    let cur = st.step >= 5 ? st.step + 1 : st.step;
    if (st.step === 4 && !st.place.endsWith("Rules Committee")) cur = 5;
    if (st.kind === "law") cur = names.length;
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

  // Legislators are shown by last name. Two in the same chamber with the same one keep an initial.
  function surname(full) {
    const w = full.trim().split(/\s+/);
    const particle = w.length > 2 && /^(van|von|de|del|la|st\.?)$/i.test(w[w.length - 2]);
    return w.slice(particle ? -2 : -1).join(" ");
  }
  function shortName(p) {
    if (!p.chamber) return p.name; // the governor
    const last = surname(p.name);
    const twin = people.some((o) => o.chamber === p.chamber && o.name !== p.name && surname(o.name) === last);
    return twin ? `${p.name[0]}. ${last}` : last;
  }
  // "Sen. Weiler, Todd" -> "Sen. Weiler"
  function shortSponsor(text, id) {
    const m = /^(Rep|Sen)\. ([^,]+),/.exec(text || "");
    if (!m) return text;
    const p = memberFor(text, id);
    return `${m[1]}. ${p ? shortName(p) : m[2]}`;
  }

  // What hovering a district number says: roughly where it is
  function districtPlace(chamber, n) {
    const name = `${chamber === "S" ? "Senate" : "House"} District ${n}`;
    const p = people.find((x) => x.chamber === chamber && String(x.district) === String(n) && x.counties);
    if (!p) return `${name}: area not listed yet`;
    const list = p.counties.split(",").map((c) => c.trim()).filter(Boolean);
    return `${name}: ${list.length > 1 ? `parts of ${list.join(", ")} counties` : `in ${list[0]} County`}`;
  }
  // A district number with that hover note
  function districtTag(cls, text, chamber, n) {
    const tag = make("span", `${cls} bb-hasplace`, text);
    tag.title = districtPlace(chamber, n);
    return tag;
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
    const label = text ? `${role}: ${p ? shortName(p) : shortSponsor(text, id)}` : `No ${chamberWord(chamber)} sponsor yet`;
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

  // Shown in a random order. "by" is the credit printed on the photo.
  const PHOTOS = [
    { src: "img/capitol-dome.jpg" },
    { src: "img/house-chamber.jpg" },
    { src: "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8a/Utah_State_Capitol_dome_interior.jpg/1280px-Utah_State_Capitol_dome_interior.jpg", by: "Curtis Fry, CC BY 2.0", at: "https://commons.wikimedia.org/wiki/File:Utah_State_Capitol_dome_interior.jpg" },
    { src: "https://www.nagelphotography.com/img/s/v-10/p1262228203-6.jpg", by: "Nagel Photography", at: "https://www.nagelphotography.com/" },
    { src: "https://www.sltrib.com/resizer/v2/GRXTVS6NGZAP5AXIHXOITTW5OU.jpg?auth=1a720b230754ede4b89115521bf01c1f63b85fce5281cef670ad0eb95c2301e3&width=1024&quality=88", by: "The Salt Lake Tribune", at: "https://www.sltrib.com/news/politics/2025/03/05/beehive-development-agency-top/" },
    { src: "https://images.trvl-media.com/place/6068205/bffc6594-ec6f-4680-ba1a-40b63cc303bb.jpg", by: "Expedia", at: "https://www.expedia.com/", pos: "center 85%" },
    { src: "https://images.squarespace-cdn.com/content/v1/5708611d1d07c0eea2025133/1651792050502-0I07HQ9QDAYEQOAYPOWX/State+Capitol+Building+2022-24.jpg?format=1500w", by: "Drew Armstrong", at: "http://www.drewarmstrong.com/utah-state-capitol-building-2022" },
  ];

  // Fades to the next photo every 6 seconds. A photo that won't load is skipped.
  function initPhotos() {
    const box = $("bb-slides");
    if (!box) return;
    const credit = $("bb-credit");
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // A new order on every visit
    for (let n = PHOTOS.length - 1; n > 0; n--) {
      const k = Math.floor(Math.random() * (n + 1));
      [PHOTOS[n], PHOTOS[k]] = [PHOTOS[k], PHOTOS[n]];
    }
    let i = -1, fails = 0, shown = 0;
    function next() {
      i = (i + 1) % PHOTOS.length;
      const photo = PHOTOS[i];
      const img = new Image();
      img.alt = "";
      if (photo.pos) {
        img.style.objectPosition = photo.pos; // which part shows when cropped
        img.style.transformOrigin = "center 85%"; // so the slow zoom doesn't trim the bottom off again
      }
      const show = () => {
        fails = 0;
        // Each photo keeps its own drift direction. Going by position made it jump when an old one was removed.
        if (shown++ % 2) img.className = "is-back";
        box.append(img);
        requestAnimationFrame(() => requestAnimationFrame(() => img.classList.add("is-on")));
        credit.hidden = !photo.by;
        credit.textContent = photo.by ? `Photo: ${photo.by}` : "";
        if (photo.at) credit.href = photo.at; else credit.removeAttribute("href");
        while (box.children.length > 2) box.firstChild.remove();
        if (!still) setTimeout(next, 6000);
      };
      // Decode first, so the fade doesn't stutter on a large photo
      img.onload = () => img.decode().then(show, show);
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
    if (p.phone && p.can_text) act.append(link("Text", `sms:${digits}`, "bb-cbtn is-quiet"));
    if (p.email) act.append(link("Email", `mailto:${p.email}`, "bb-cbtn is-quiet"));
    if (phone) act.append(link("Call", `tel:${digits}`, "bb-cbtn"));
    if (p.url) act.append(link("Contact page", p.url, "bb-cbtn", true));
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
    const nm = make("span", "bb-name", shortName(p));
    if (p.party) {
      nm.append(" ", partyBadge(p.party));
      if (p.district) nm.append(" ", districtTag("bb-party", `${p.chamber === "S" ? "SD" : "HD"} ${p.district}`, p.chamber, p.district));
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
  const SHORT = [
    [/Brigham Young University/gi, "BYU"], [/University of Utah/gi, "U of U"], [/Utah State University/gi, "USU"],
    [/Utah Valley University/gi, "UVU"], [/Weber State University/gi, "Weber State"], [/Southern Utah University/gi, "SUU"],
    [/Bachelor of Science/gi, "BS"], [/Bachelor of Arts/gi, "BA"], [/Master of Science/gi, "MS"], [/Master of Arts/gi, "MA"],
    [/Master of Business Administration/gi, "MBA"], [/Master of Public Administration/gi, "MPA"], [/Juris Doctor(ate)?/gi, "JD"],
    [/University/g, "Univ."], [/Appropriations Subcommittee/gi, "Budget"], [/Appropriations/gi, "Budget"],
    [/ (Interim |Standing )?Committee\b/gi, ""], [/ and /g, " & "],
  ];
  const abbrev = (text) => SHORT.reduce((t, [from, to]) => t.replace(from, to), String(text)).trim();
  // Cut at a word, with an ellipsis
  const clip = (text, max) => text.length <= max ? text : `${text.slice(0, max).replace(/[\s,;:.]+\S*$/, "")}\u2026`;
  // The first few of a list, then how many more
  const few = (list, n, joiner = ", ") => list.slice(0, n).join(joiner) + (list.length > n ? ` +${list.length - n} more` : "");
  const items = (text, by = /\s*;\s*/) => String(text || "").split(by).map((x) => x.trim()).filter(Boolean);

  function aboutBlock(p) {
    const since = String(p.serviceStart || "").match(/\d{4}(?!.*\d{4})/);
    const bio = /^(true|false)$/i.test(p.bio || "") ? "" : p.bio;
    // [label, short version, the whole thing]
    const whole = (list, joiner = "; ") => list.join(joiner);
    const areas = items(p.counties, /\s*,\s*/);
    const groups = items(p.professionalAffiliations);
    const honors = items(p.recognitionsAndHonors);
    const panels = p.committees || [];
    const facts = [
      ["Role", p.position && abbrev(p.position)],
      ["Work", p.profession && clip(p.profession, 60), p.profession],
      ["Area", p.counties && few(areas, 3), whole(areas, ", ")],
      ["Since", since && since[0]],
      ["School", p.education && clip(abbrev(p.education), 70), p.education],
      ["Member", p.professionalAffiliations && few(groups.map((x) => clip(abbrev(x), 40)), 2, "; "), whole(groups)],
      ["Honors", p.recognitionsAndHonors && few(honors.map((x) => clip(abbrev(x), 40)), 2, "; "), whole(honors)],
      ["Panels", panels.length && few(panels.map(abbrev), 3, "; "), whole(panels)],
      // the Legislature's data says just "True" for some people
      ["Bio", bio && clip(bio, 140), bio],
    ].filter((f) => f[1]);
    const socials = Object.keys(SOCIAL).filter((k) => p[k]);
    const records = [["Their bills", p.legislation],
      ["Conflicts of Interest", p.CofI && p.CofI[0]], ["District Demographics", p.demographic]].filter((r) => r[1]);
    if (!facts.length && !socials.length && !records.length) return null;
    const d = make("details", "bb-about");
    d.append(make("summary", null, "About"));
    if (facts.length) {
      const dl = make("dl", "bb-facts");
      facts.forEach(([k, short, full]) => {
        const dd = make("dd");
        const text = make("span", null, short);
        dd.append(text);
        // Only offer more when something was actually cut off
        if (full && (short.includes("\u2026") || / \+\d+ more$/.test(short))) {
          const more = make("button", "bb-linkbtn bb-more-text", "(show more)");
          more.type = "button";
          more.setAttribute("aria-expanded", "false");
          more.addEventListener("click", () => {
            const open = more.getAttribute("aria-expanded") !== "true";
            more.setAttribute("aria-expanded", String(open));
            more.textContent = open ? "(show less)" : "(show more)";
            text.textContent = open ? full : short;
          });
          dd.append(" ", more);
        }
        dl.append(make("dt", null, k), dd);
      });
      d.append(dl);
    }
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
    const why = (reasons.get({})[bill.id] || "").trim().replace(/[.!?\s]+$/, "") || "[one sentence on why it matters to you]";
    return `Hi, my name is ${name} and I live in ${where}. I'm calling about ${bill.label}, ${bill.title}. ` +
      `I'd like ${target} to ${ask} on it because ${why}. Thank you.`;
  }

  // A box for your own reason, which drops into the script as you type
  function reasonBox(bill) {
    const label = make("label", "bb-why");
    const box = make("textarea");
    box.rows = 2;
    box.maxLength = 300;
    box.placeholder = "It matters to me because\u2026";
    box.value = reasons.get({})[bill.id] || "";
    box.addEventListener("input", () => {
      const all = reasons.get({});
      if (box.value.trim()) all[bill.id] = box.value; else delete all[bill.id];
      reasons.set(all);
      document.querySelectorAll(`.bb-say[data-bill="${bill.id}"]`).forEach((n) => { n.textContent = scriptFor(bill, "you"); });
    });
    label.append(make("span", "bb-label", "Add your reason"), box);
    return label;
  }

  // Contact details for one person, opened by tapping their picture.
  function openPerson(p, role, bill) {
    const pop = make("dialog", "bb-card-pop");
    const x = make("button", "bb-x", "\u00d7");
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", () => pop.close());
    const ul = make("ul", "bb-people");
    ul.append(personRow(p, role));
    pop.append(x, ul);
    if (!may.rep && bill.stage && !["law", "dead"].includes(stageOf(bill).kind)) {
      const say = make("p", "bb-say", scriptFor(bill, "you"));
      pop.append(make("h3", "bb-sub", "What to say"), say);
    }
    pop.addEventListener("close", () => pop.remove());
    pop.addEventListener("click", (e) => { if (e.target === pop) pop.close(); }); // tap outside
    document.querySelector(".board").append(pop);
    pop.showModal();
  }

  // Just a face, a name and a party. Tap for the rest.
  function tile(p, role, bill) {
    const b = make("button", "bb-tile");
    b.type = "button";
    const pic = make("span", "bb-mug-pic", p.name.split(" ").pop()[0]);
    if (p.image) {
      const img = make("img");
      img.src = p.image;
      img.alt = "";
      img.loading = "lazy";
      img.addEventListener("error", () => img.remove());
      pic.append(img);
    }
    const name = make("span", "bb-tile-name", shortName(p));
    if (p.party) name.append(" ", partyBadge(p.party));
    b.append(pic, name);
    // the chair and vice chair wear a star on their photo
    if (role) b.append(make("span", `bb-star${role === "Chair" ? "" : " is-vice"}`, role));
    b.addEventListener("click", () => openPerson(p, role, bill));
    return b;
  }

  // The committee holding the bill, boxed, with the sponsor and your own legislator beside it.
  function callBlock(bill) {
    const st = stageOf(bill);
    const box = make("div", "bb-calls");
    const com = committeeFor(st);

    if (st.kind !== "law" && st.kind !== "dead") {
      const intro = make("div", "bb-call-intro");
      const say = make("p", "bb-say", scriptFor(bill, "you"));
      say.dataset.bill = bill.id;
      intro.append(make("h2", "bb-step", "Who to call"));
      const next = nextMeeting(bill);
      if (next) {
        const due = make("div", "bb-due");
        due.append(make("p", next.none ? "bb-deadline is-none" : "bb-deadline", next.text));
        if (next.time) {
          const add = link("Add to calendar", URL.createObjectURL(new Blob([icsFor(next)], { type: "text/calendar" })), "bb-add");
          add.download = `call-${bill.id.toLowerCase()}.ics`;
          due.append(add);
        }
        if (next.committee) due.append(commentSteps(bill, next));
        intro.append(due);
      }
      intro.append(make("p", "bb-hint", "Tap a face to contact them. Here's what to say:"), say, reasonBox(bill));
      box.append(intro);
    }

    if (com) {
      const card = make("section", "bb-committee");
      card.append(make("h3", "bb-sub", com.name.replace(/ Committee$/, "")));
      if (st.hearing && upcoming(st.hearing.date)) card.append(make("p", "bb-hint", `Hearing ${niceDate(st.hearing.date)}`));
      const faces = make("div", "bb-tiles");
      committeeMembers(com).forEach(({ m, p }) =>
        faces.append(tile(p, m.position === "member" ? "" : m.position === "chair" ? "Chair" : "Vice chair", bill)));
      card.append(faces);
      box.append(card);
    } else if (st.kind === "governor") {
      const card = make("section", "bb-committee");
      card.append(make("h3", "bb-sub", "Governor's desk"), tile(GOVERNOR, "", bill));
      box.append(card);
    } else if (st.kind === "floor") {
      const card = make("section", "bb-committee");
      card.append(make("h3", "bb-sub", `Next: the whole ${chamberWord(st.chamber)} votes`));
      box.append(card);
    }

    const side = make("div", "bb-side");
    const group = (title, node) => {
      const g = make("div");
      g.append(make("h3", "bb-sub", title), node);
      side.append(g);
    };
    const sp = sponsorOf(bill);
    if (sp) group("Sponsor", tile(sp, "", bill));
    const mine = myLegislator(st.chamber);
    // "Your representative" doesn't fit this narrow column on one line
    const yours = memberTitle(st.chamber) === "Representative" ? "Your Rep." : "Your senator";
    if (mine) {
      group(yours, tile(mine, "", bill));
    } else {
      // The address popup lives on the board, so the discussion page links there
      const add = $("bb-dock") ? make("button", "bb-linkbtn", "Add your voting address") : link("Add your voting address", cfg.boardUrl);
      if ($("bb-dock")) {
        add.type = "button";
        add.addEventListener("click", () => $("bb-dock").querySelector("button").click());
      }
      group(yours, add);
    }
    box.append(side);
    // Signed in as the representative there's nobody to call, so the section goes
    box.dataset.comments = bill.id;
    box.draw = () => { box.hidden = may.rep; };
    box.draw();
    return box;
  }

  /* ---------- history, laws changed, schedule ---------- */

  const upcoming = (time) => new Date(time) >= new Date(Date.now() - 3600e3);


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
  const COMMITTEE_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3l13 7H3zM5 12h4v12H5zm9 0h4v12h-4zm9 0h4v12h-4zM3 26h26v3H3z"/></svg>';
  function committeeFace(name) {
    const fig = make("figure", "bb-mug is-com");
    const frame = make("span", "bb-mug-pic");
    fig.title = `Sponsor: ${name} Committee`;
    frame.setAttribute("role", "img");
    frame.setAttribute("aria-label", fig.title);
    frame.innerHTML = COMMITTEE_ICON;
    const caption = make("figcaption");
    caption.append(make("span", "bb-mug-name", `${name} Committee`));
    fig.append(frame, caption);
    return fig;
  }

  // The top of a card, laid out like a printed Utah bill
  function masthead(label, title) {
    const box = make("div", "bb-mast");
    box.append(
      label,
      make("span", "bb-name-line", title));
    return box;
  }

  // A bold heading with its text indented under it, like the parts of a long title
  function section(heading, ...body) {
    const box = make("span", "bb-sec");
    box.append(make("strong", null, heading), ...body);
    return box;
  }

  /* Cards are solid objects: they never cross or cover each other. An open bill
     takes two columns, the cards beside it stay put, and the ones it needs the
     room from slide straight down. */
  const columns = (list) => getComputedStyle(list).gridTemplateColumns.split(" ").length;
  const openCard = (list) => list.querySelector('.bb-toggle[aria-expanded="true"]')?.closest("li");

  function arrange(list) {
    const cards = [...list.children];
    const put = (c, k, v) => (v ? c.style.setProperty(k, v, "important") : c.style.removeProperty(k));
    cards.forEach((c) => { put(c, "grid-column", ""); put(c, "grid-row", ""); });
    const star = openCard(list);
    const n = columns(list);
    if (!star || n < 2) return;
    const at = cards.indexOf(star);
    const row = Math.floor(at / n);
    const col = Math.min(at % n, n - 2); // the last column opens leftward
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    put(star, "grid-column", `${col + 1} / span 2`);
    // the middle height, since cards sharing the bill's row are stretched right now
    const heights = cards.filter((c) => c !== star).map((c) => c.offsetHeight).sort((x, y) => x - y);
    const closed = heights[Math.floor(heights.length / 2)] || 1;
    const tall = Math.max(1, Math.ceil((star.offsetHeight + gap) / (closed + gap)));
    put(star, "grid-row", `${row + 1} / span ${tall}`);
    cards.forEach((c, i) => {
      if (c === star) return;
      const x = i % n, y = Math.floor(i / n);
      put(c, "grid-column", String(x + 1));
      put(c, "grid-row", String(y + 1 + ((x === col || x === col + 1) && y >= row ? tall : 0)));
    });
  }

  const tween = (ms, step) => new Promise((done) => {
    let start = null;
    requestAnimationFrame(function frame(now) {
      start = start === null ? now : start;
      const t = Math.min(1, (now - start) / ms);
      step(t);
      if (t < 1) requestAnimationFrame(frame); else done();
    });
  });
  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const springy = (t) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2; // past the mark, then back

  // A card's own box, ignoring its slight tilt
  function trueBox(c) {
    const r = c.getBoundingClientRect();
    const w = c.offsetWidth, h = c.offsetHeight;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2, width: w, height: h };
  }

  async function unfold(list, star, was, opening) {
    const small = was.get(star);
    const full = star.getBoundingClientRect();
    // grow as far as the screen will show once the page has finished moving
    const tall = Math.max(small.height, Math.min(full.height, window.innerHeight));
    const others = [...list.children].filter((c) => c !== star && was.has(c)).map((c) => {
      const now = c.getBoundingClientRect(), r = was.get(c);
      // under: in the columns the open bill takes
      const under = now.left < full.right - 1 && now.right > full.left + 1 && r.top > small.top - small.height / 2;
      return { c, r, now, under, shiftX: r.left - now.left, shiftY: r.top - now.top };
    });
    const set = (el, k, v) => el.style.setProperty(k, v, "important");

    const draw = (t) => {
      const wind = clamp(t / 0.18), boom = clamp((t - 0.18) / 0.82);
      const push = 1 - (1 - boom) ** 3;
      const bump = Math.sin(Math.PI * clamp(boom * 1.25));
      const open = springy(boom);
      let w = small.width + (full.width - small.width) * open;
      let x = small.left + (full.left - small.left) * clamp(open);
      let h = small.height + (tall - small.height) * open;
      let floor = Infinity;
      const beside = [];
      others.forEach((o) => {
        const side = o.now.left + o.now.width / 2 < full.left + full.width / 2 ? -1 : 1;
        const bumped = !o.under && Math.abs(o.r.top - small.top) < small.height;
        const nudge = bumped ? side * 16 * bump : 0;
        const y = o.shiftY * (1 - push);
        set(o.c, "translate", `${o.shiftX * (1 - push) + nudge}px ${y}px`);
        set(o.c, "rotate", `${bumped ? side * 2.5 * bump : 0}deg`);
        if (!o.under) return;
        const top = o.now.top + y;
        if (o.r.top > small.top + small.height / 2) floor = Math.min(floor, top);
        else beside.push(top);
      });
      h = Math.max(small.height, Math.min(h, floor - full.top - 8));
      // no wider until the card next to it has dropped out of the way
      if (beside.some((top) => top < full.top + h + 6)) { w = small.width; x = small.left; h = small.height; }
      set(star, "width", `${w}px`);
      set(star, "height", `${h}px`);
      // hold the rows steady while the bill is still smaller than its place
      set(star, "margin-bottom", `${full.height - h}px`);
      set(star, "translate", `${x - full.left}px 0px`);
      set(star, "scale", String(1 - 0.07 * Math.sin(Math.PI * wind)));
    };

    // opening is the closing played backwards
    draw(opening ? 0 : 1);
    if (opening) await tween(520, (t) => draw(t ** 1.4));
    else await tween(520, (t) => draw((1 - t) ** 1.4));
  }

  // Glides until the top of the card sits near the top of the screen, easing in
  // and out, longer for longer trips. Scrolling by hand takes over right away.
  async function toTop(card) {
    const margin = parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
    const from = window.scrollY;
    const room = document.documentElement.scrollHeight - window.innerHeight;
    const to = clamp(from + card.getBoundingClientRect().top - margin, 0, Math.max(0, room));
    if (Math.abs(to - from) < 4) return;
    const jump = (top) => window.scrollTo({ top, behavior: "instant" });
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { jump(to); return; }
    let taken = false;
    const take = () => { taken = true; };
    const hands = ["wheel", "touchstart", "mousedown"];
    hands.forEach((e) => window.addEventListener(e, take, { passive: true }));
    await tween(Math.min(950, 550 + Math.abs(to - from) * 0.3), (t) => {
      if (!taken) jump(from + (to - from) * (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2));
    });
    hands.forEach((e) => window.removeEventListener(e, take));
  }

  // "change" opens or closes the star; this wraps it in the motion.
  let moving = false;
  async function jostle(list, star, change) {
    if (moving) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      change();
      if (openCard(list) === star) toTop(star);
      return;
    }
    moving = true;
    const clean = () => [...list.children].forEach((c) =>
      ["height", "width", "margin-bottom", "translate", "rotate", "scale"].forEach((k) => c.style.removeProperty(k)));
    try {
      const other = openCard(list);
      if (other && other !== star) {
        // put the other bill away first, with its own closing motion
        await shut(list, other, () => other.querySelector(".bb-toggle").click());
        clean();
      }
      if (openCard(list) === star) {
        // closing from the bottom: get back to the top of the bill first
        if (star.getBoundingClientRect().top < 0) await toTop(star);
        await shut(list, star, change);
      } else {
        const was = places(list);
        change();
        // one motion: the page glides up while the bill opens
        await Promise.all([unfold(list, star, was, true), toTop(star)]);
      }
    } finally {
      clean();
      moving = false;
    }
  }

  const places = (list) => new Map([...list.children].map((c) => {
    const r = c.getBoundingClientRect();
    return [c, { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, box: trueBox(c) }];
  }));

  // Closing needs the card's closed size first: peek at it, then play it backwards.
  async function shut(list, star, change) {
    const toggle = star.querySelector(".bb-toggle");
    const body = star.querySelector(".bb-body");
    toggle.setAttribute("aria-expanded", "false");
    if (body) body.hidden = true;
    arrange(list);
    const was = places(list);
    toggle.setAttribute("aria-expanded", "true");
    if (body) body.hidden = false;
    arrange(list);
    await unfold(list, star, was, false);
    change();
  }

  function draftCard(d) {
    const li = make("li", "bb-bill is-draft");
    li.id = `bill-${d.id}`;
    const head = make("div", "bb-head");
    const text = make("div", "bb-head-text");
    text.append(section("Status:", numberRow(make("span", "bb-status", "No number yet"))));
    if (!d.sponsor && !d.committee) text.append(make("span", "bb-deadline", "No sponsor listed yet"));
    const mug = make("div", "bb-faces");
    if (d.sponsor) mug.append(face(d.sponsor, d.sponsor_id, d.chamber, "Sponsor", d.sponsor_party));
    else if (d.committee) mug.append(committeeFace(d.committee));
    head.append(masthead(make("span", "bb-num", d.chamber === "S" ? "S. ___" : "H. ___"), d.title), mug, text);
    li.append(watchButton(d.id, d.title), head);
    return li;
  }

  /* ---------- bill pieces ---------- */

  // "requires a report; and" -> "require a report", to read after "this bill would:"
  const VERBS = {};
  ("make require provide modify define establish amend clarify repeal address allow create extend authorize remove prohibit " +
    "add update direct expand reduce change grant limit eliminate describe enact increase revise impose exempt urge recognize " +
    "move maintain correct classify designate recodify specify reorganize exclude transfer assign renumber replace permit " +
    "encourage lower integrate prioritize preserve subject facilitate outline coordinate consolidate " +
    "complete report train ensure reauthorize determine include set oversee develop assist distribute adopt protect contain take " +
    "enhance reorder fix apply receive instruct identify support highlight promote study standardize place conduct investigate " +
    "survey give obtain categorize distinguish evaluate use propose challenge sunset reenact").split(" ").forEach((v) => {
    const third = /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : /(ss|sh|ch|x|z)$/.test(v) ? `${v}es` : `${v}s`;
    VERBS[third] = VERBS[v] = v;
  });

  function afterWould(point) {
    const text = point.replace(/;?\s*(and|or)?\s*$/i, "").replace(/[;:.]$/, "");
    if (/^this (bill|resolution)\b/i.test(text)) return "";
    const [first, ...rest] = text.split(" ");
    const verb = VERBS[first.toLowerCase()];
    // Anything that isn't a verb gets a subject of its own
    return verb ? [verb, ...rest].join(" ") : `cover ${text}`;
  }

  // Everything about the bill in one read: what it does, then where it's been.
  // "@cf/mistralai/mistral-small-3.1-24b-instruct" reads as "Mistral Small 3.1"
  function modelName(id) {
    const words = String(id || "").split("/").pop().replace(/-(\d+b|instruct|it|fp8|fast)(?=-|$)/g, "").split("-");
    return words.filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || "AI";
  }

  function briefingBlock(bill) {
    const box = make("div", "bb-brief");
    box.append(make("h2", "bb-brief-title", "Your briefing"));
    box.append(make("p", "bb-written", bill.briefing_checked
      ? `by ${modelName(bill.summary_model)}`
      : "No AI used. This is the Legislature's wording."));
    const para = (text) => box.append(make("p", null, text));

    if (bill.briefing_checked && bill.briefing && bill.briefing.length) {
      const [lead, ...points] = bill.briefing;
      if (bill.background && bill.background.length) {
        box.append(make("h3", "bb-sub", "How it works today"));
        para(bill.background.join(" "));
      }
      box.append(make("h3", "bb-sub", "What would change"));
      box.append(make("p", "bb-lead", lead));
      const ul = make("ul", "bb-dots");
      points.forEach((t) => ul.append(make("li", null, t)));
      box.append(ul);
    } else if (bill.provisions && bill.provisions.length) {
      // No AI briefing yet: the official points, reworded to follow a subject
      box.append(make("p", "bb-lead", "If passed, this bill would:"));
      const ul = make("ul", "bb-dots");
      bill.provisions.map(afterWould).filter(Boolean).forEach((t) => ul.append(make("li", null, t)));
      box.append(ul);
    } else {
      para(bill.description || "The Legislature hasn't posted a description yet.");
    }
    if (bill.appropriations && bill.appropriations !== "None") para(`Money appropriated: ${bill.appropriations}`);

    if (bill.updates && bill.updates.length) {
      box.append(make("h3", "bb-sub", "How it has changed"));
      const ul = make("ul", "bb-dots");
      bill.updates.forEach((u) => ul.append(make("li", null, `${shortDate(u.date)}, ${u.version.toLowerCase()}: ${u.text}`)));
      box.append(ul);
    }
    const story = storySoFar(bill);
    if (story) para(story);
    const links = sourceLinks(bill);
    if (links.children.length) box.append(links);
    return box;
  }

  // History, recommendations, hearings and passage as a few sentences.
  function storySoFar(bill) {
    const out = [];
    const history = bill.history || [];
    const published = history.find((h) => /Publicly Distributed/i.test(h.text));
    if (published) out.push(`Made public ${shortDate(published.date)}.`);
    (bill.recommended_by || []).forEach((c) => out.push(`Recommended by the ${c}.`));
    // Votes, plus any substitute or amendment, in the order they happened
    history.filter((h) => h.vote || /substitut|amend(ed|ment)/i.test(h.text)).forEach((h) => {
      const [yea, nay] = (h.vote || "").split("-");
      out.push(`${shortDate(h.date)}: ${h.text.replace("/ ", " ")}${h.vote ? `, ${yea} to ${nay}` : ""}.`);
    });
    (bill.hearings || []).forEach((h) => out.push(`${upcoming(h.date) ? "Hearing set" : "Heard"} ${shortDate(h.date.slice(0, 10))} in the ${h.committee}.`));
    const p = bill.passed;
    if (p && p.date) out.push(`Passed the Legislature ${shortDate(p.date)}${p.effective ? ` and takes effect ${shortDate(p.effective)}` : ""}.`);
    return out.join(" ");
  }

  // Fiscal note, agendas, minutes, audio and other documents in one row.
  function sourceLinks(bill) {
    const row = make("p", "bb-links");
    const add = (name, href) => href && row.append(link(name, href, null, true));
    add("Fiscal note", bill.fiscal_note_url);
    (bill.hearings || []).forEach((h) => {
      add(`Agenda ${shortDate(h.date.slice(0, 10))}`, h.agenda);
      add(`Minutes ${shortDate(h.date.slice(0, 10))}`, h.minutes);
    });
    (bill.debates || []).forEach((d) => add(`${chamberWord(d.chamber)} debate audio, ${d.date}`, d.url));
    (bill.documents || []).filter((d) => !/fiscal note|introduced/i.test(d.name)).forEach((d) => add(d.name, d.url));
    return row;
  }

  function voteBlock(bill) {
    const wrap = make("div", "bb-vote");
    const row = make("div", "bb-vote-row");
    const result = make("div", "bb-result");
    const note = make("p", "bb-vote-note");
    note.setAttribute("role", "status");
    const needsAddress = () => !!cfg.api && !hasMyAddress();
    // Without an address the buttons are greyed out, with the way in just above them
    const lock = make("div", "bb-lock");
    const addressLink = () => {
      const onBoard = !!$("bb-dock"); // the discussion page has no popup, so it links to the board
      const add = onBoard ? make("button", "bb-unlock", "Add your address to vote") : link("Add your address to vote", cfg.boardUrl, "bb-unlock");
      if (onBoard) {
        add.type = "button";
        add.addEventListener("click", () => $("bb-dock").querySelector("button").click());
      }
      return add;
    };
    const btns = ["yea", "nay"].map((v) => {
      const b = make("button", `bb-vote-btn is-${v}`, v === "yea" ? "Yes, pass it" : "No, stop it");
      b.type = "button";
      b.dataset.v = v;
      return b;
    });
    // The count shows before anyone votes. It is always three rows (count, bar, note),
    // so nothing below moves when the first vote lands or an address is added.
    const showResult = () => {
      const mineV = votes.get({})[bill.id];
      const locked = needsAddress();
      lock.classList.toggle("is-locked", locked);
      btns.forEach((b) => {
        b.disabled = locked;
        b.setAttribute("aria-pressed", String(mineV === b.dataset.v));
      });
      result.replaceChildren();
      if (!cfg.api) {
        if (mineV) result.append(make("p", "bb-hint", "Your vote is saved in this browser."));
        return;
      }
      const t = tallies[bill.id] || {};
      const yea = t.yea || 0, nay = t.nay || 0, total = yea + nay;
      const line = make("p", "bb-count-line");
      const bar = make("div", total ? "bb-bar" : "bb-bar is-empty");
      const foot = make("p", "bb-hint bb-vote-foot");
      if (!talliesLoaded) {
        line.textContent = mineV ? "Your vote is saved in this browser." : "\u00a0";
      } else if (!total) {
        line.textContent = "No votes yet. Be the first.";
      } else {
        const pct = Math.round((yea / total) * 100);
        const y = make("span", "bb-bar-yea");
        y.style.width = `${pct}%`;
        bar.append(y);
        line.append(make("strong", "is-yea", `${pct}% yes (${yea})`), make("strong", "is-nay", `${100 - pct}% no (${nay})`));
        foot.textContent = `${total} vote${total === 1 ? "" : "s"}${t.hd62 ? `, ${t.hd62} from House District 62` : ""}. ` +
          (locked ? "" : mineV ? "Tap the other button to change yours." : "Add yours.");
      }
      if (t.hd62) foot.title = districtPlace("H", 62);
      if (locked) foot.append(addressLink());
      result.append(line, bar, foot);
    };
    const keep = (value) => {
      const all = votes.get({});
      if (value) all[bill.id] = value; else delete all[bill.id];
      votes.set(all);
      showResult();
      // the call script says which way you voted
      document.querySelectorAll(`.bb-say[data-bill="${bill.id}"]`).forEach((n) => { n.textContent = scriptFor(bill, "you"); });
      // and so does a comment preview
      document.querySelectorAll(`[data-hide-vote="${bill.id}"]`).forEach((n) => n.dispatchEvent(new Event("synced")));
    };
    btns.forEach((b) => b.addEventListener("click", async () => {
      const was = votes.get({})[bill.id] || null;
      const next = was === b.dataset.v ? null : b.dataset.v;
      if (next && needsAddress()) { showResult(); return; }
      note.textContent = "";
      keep(next);
      if (!cfg.api) return;
      try {
        const t = await api("/api/vote", { method: "POST", body: { bill: bill.id, vote: next, device, pass: me.get({}).pass } });
        tallies[bill.id] = t;
        showResult();
        loadComments(() => redrawComments(bill.id)); // your comments show the new vote
      } catch (err) {
        keep(was); // it didn't count, so don't show it as your vote
        note.textContent = err.status === 403 ? err.message : "Your vote didn't go through. Try again.";
      }
    }));
    row.append(...btns);
    lock.append(row);
    wrap.append(result, lock, note);
    if (cfg.api) wrap.append(resultsMap(bill));
    wrap.refresh = showResult;
    showResult();
    return wrap;
  }

  /* ---------- results by House district ---------- */

  let outlines = null; // district shapes, fetched the first time a map is opened
  const loadOutlines = () => (outlines = outlines || fetch(DATA("house_districts.json"))
    .then((r) => { if (!r.ok) throw new Error("no outlines"); return r.json(); })
    .catch((e) => { outlines = null; throw e; }));

  // Darkest red is all no, darkest green is all yes, pale in the middle
  function shade(share) {
    const [no, even, yes] = [[122, 12, 12], [240, 230, 196], [24, 84, 16]];
    const end = share < 0.5 ? no : yes;
    const mix = Math.abs(share - 0.5) * 2;
    return `rgb(${even.map((v, i) => Math.round(v + (end[i] - v) * mix)).join()})`;
  }

  // view is [west, south, east, north]
  function drawMap(shapes, counts, view, say) {
    const NS = "http://www.w3.org/2000/svg";
    const squeeze = Math.cos((39.5 * Math.PI) / 180); // longitude is narrower than latitude here
    const x = (lon) => (lon - view[0]) * squeeze * 1000;
    const y = (lat) => (view[3] - lat) * 1000;
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${x(view[2])} ${y(view[1])}`);
    svg.setAttribute("role", "img");
    shapes.features.forEach((f) => {
      const n = Number(f.properties.DIST);
      const { yea = 0, nay = 0 } = counts[n] || {};
      const total = yea + nay;
      const rings = f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat();
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", rings.map((ring) => `M${ring.map(([lon, lat]) => `${x(lon).toFixed(1)} ${y(lat).toFixed(1)}`).join("L")}Z`).join(""));
      path.setAttribute("fill", total ? shade(yea / total) : "#d8d4c6");
      const text = `House District ${n}: ` +
        (total ? `${Math.round((yea / total) * 100)}% yes, ${yea} yes and ${nay} no` : "no votes yet");
      const title = document.createElementNS(NS, "title");
      title.textContent = text;
      path.append(title);
      ["pointerenter", "click"].forEach((e) => path.addEventListener(e, () => say(text)));
      svg.append(path);
    });
    return svg;
  }

  function resultsMap(bill) {
    const wrap = make("div", "bb-map");
    const toggle = make("button", "bb-btn is-quiet", "Show results map");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    const body = make("div", "bb-map-body");
    body.hidden = true;
    toggle.addEventListener("click", async () => {
      const open = body.hidden;
      body.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.textContent = open ? "Hide results map" : "Show results map";
      if (!open) return;
      body.replaceChildren(make("p", "bb-hint", "Loading the map\u2026"));
      try {
        const [shapes, results] = await Promise.all([loadOutlines(), api(`/api/results?bill=${bill.id}`)]);
        const readout = make("p", "bb-map-readout", "Tap a district to see its count.");
        readout.setAttribute("role", "status");
        const say = (text) => { readout.textContent = text; };
        const figure = (caption, view) => {
          const fig = make("figure");
          fig.append(drawMap(shapes, results.districts, view, say), make("figcaption", "bb-hint", caption));
          return fig;
        };
        const maps = make("div", "bb-maps");
        maps.append(figure("Utah", [-114.1, 36.95, -109, 42.05]), figure("Wasatch Front", [-112.2, 40.0, -111.55, 41.35]));
        const key = make("p", "bb-map-key");
        key.append(make("span", null, "All no"), make("i"), make("span", null, "All yes"));
        body.replaceChildren(maps, readout, key, make("p", "bb-fine", "Votes from visitors to this page, not a poll. Gray districts have none yet."));
      } catch {
        body.replaceChildren(make("p", "bb-hint", "The map isn't available yet."));
      }
    });
    wrap.append(toggle, body);
    return wrap;
  }

  const unsent = {}; // text typed but not posted, so redrawing the list doesn't lose it
  const REP_NAME = "Representative Chappell";
  let talk = {}; // bill id -> comments, shared with everyone
  let may = {
    rep: false, write: false, editOwn: false, editAny: false,
    deleteOwn: false, deleteAny: false, hide: false, pin: false, notes: false,
  };
  let canReply = false; // an older server would post a reply as a new comment
  let replyTo = null; // the comment whose reply box is open
  let editingComment = null;

  const hideParts = {}; // districts left off a comment being written, by form
  let realMay = {}; // what the account can really do
  let rawTalk = {};

  function takeAccess(r) {
    const p = r.permissions || {};
    realMay = {
      rep: !!r.rep, mod: !!r.mod, write: !!p.write,
      editOwn: !!p.editOwn, editAny: !!p.editAny, deleteOwn: !!p.deleteOwn,
      deleteAny: p.deleteAny == null ? (p.delete == null ? !!r.mod : !!p.delete) : !!p.deleteAny,
      hide: p.hide == null ? !!r.mod : !!p.hide,
      pin: p.pin == null ? !!r.rep : !!p.pin,
      notes: !!p.notes,
    };
    applyView();
  }

  // The page is drawn from may and talk, so a preview only has to trim those
  function applyView() {
    const own = { editOwn: realMay.editOwn, deleteOwn: realMay.deleteOwn };
    may = !viewAs ? realMay
      : viewAs === "volunteer" ? { ...own, mod: true, hide: true, deleteAny: true }
      : viewAs === "account" ? own
      : {};
    if (!viewAs) { talk = rawTalk; return; }
    talk = {};
    Object.entries(rawTalk).forEach(([id, list]) => {
      const gone = new Set(may.hide ? [] : list.filter((c) => c.hidden).map((c) => c.id));
      talk[id] = list.filter((c) => !gone.has(c.id) && !gone.has(c.parent))
        .map((c) => (viewAs === "everyone" ? { ...c, mine: false } : c));
    });
  }

  function takeComments(r) {
    rawTalk = r.comments || {};
    takeAccess(r);
    canReply = !!r.replies;
  }

  // A switch for the rep and volunteers to see the page the way others do
  function viewBar(redraw) {
    let bar = $("bb-viewas");
    const roles = realMay.rep ? [["", "Representative"], ["volunteer", "Volunteer"]] : realMay.mod ? [["", "Volunteer"]] : null;
    if (!roles) { if (bar) bar.remove(); viewAs = ""; return; }
    roles.push(["account", "Account holder"], ["everyone", "Everyone"]);
    if (!bar) {
      bar = make("label", "bb-viewas");
      bar.id = "bb-viewas";
      $("bb-main").prepend(bar);
    }
    const pick = make("select");
    roles.forEach(([v, word]) => pick.append(new Option(word, v, false, v === viewAs)));
    pick.addEventListener("change", () => { viewAs = pick.value; applyView(); redraw(); });
    bar.replaceChildren("View as ", pick, ...(viewAs ? [make("span", "bb-hint", " Preview only. Posting is off.")] : []));
  }

  function loadComments(done) {
    if (cfg.api) api("/api/comments").then((r) => { takeComments(r); done(); }).catch(() => {});
  }

  const hasPin = (id) => (talk[id] || []).some((c) => c.superpinned && !c.hidden);

  function redrawComments(id) {
    document.querySelectorAll(`[data-comments="${id}"]`).forEach((n) => n.draw());
  }

  // The official portrait once the Legislature has one; blank until then.
  function repPicture() {
    const pic = make("span", "bb-say-pic");
    const rep = people.find((p) => p.chamber === "H" && p.name === "David Chappell");
    if (rep && rep.image) {
      const img = make("img");
      img.src = rep.image;
      img.alt = "";
      img.addEventListener("error", () => img.remove());
      pic.append(img);
    }
    return pic;
  }

  // Your own comments know the saved choice; otherwise this browser remembers it
  function voteIsHidden(id) {
    const own = (talk[id] || []).find((c) => c.mine);
    return own ? !!own.voteHidden : !!hiddenVotes.get({})[id];
  }

  function rememberHidden(id, hide) {
    const all = hiddenVotes.get({});
    if (hide) all[id] = true; else delete all[id];
    hiddenVotes.set(all);
  }

  function voteSwitch(bill, problem) {
    const label = make("label", "bb-check bb-hide-vote");
    const box = make("input");
    box.type = "checkbox";
    box.dataset.hideVote = bill.id;
    box.checked = voteIsHidden(bill.id);
    box.addEventListener("change", async () => {
      const hide = box.checked;
      box.disabled = true;
      problem.textContent = "";
      try {
        takeComments(await api("/api/vote-privacy", { method: "POST", body: { bill: bill.id, hide, device } }));
        rememberHidden(bill.id, hide);
        redrawComments(bill.id);
      } catch (err) {
        box.checked = !hide;
        problem.textContent = `That didn't save: ${err.message}`;
      }
      box.disabled = false;
      box.dispatchEvent(new Event("synced"));
    });
    label.title = "Keeps your yes or no off all your comments on this bill";
    label.append(box, " Hide my vote");
    return label;
  }

  // How the comment will look. Tapping your name, a district or your vote hides it.
  function previewBlock(bill, text, hide, anon, voteBox) {
    const box = make("div", "bb-preview");
    const chip = (word, off, flip, what) => {
      const b = make("button", "bb-chip", word);
      b.type = "button";
      b.setAttribute("aria-pressed", String(off));
      b.setAttribute("aria-label", `${off ? "Show" : "Hide"} ${what}`);
      b.addEventListener("click", () => { flip(); draw(); });
      return b;
    };
    function draw() {
      const m = me.get({});
      const value = sanitizeCommentText(text.value);
      box.hidden = !value || may.rep || !!viewAs;
      if (box.hidden) return;
      const who = make("p", "bb-say-who");
      who.append(chip(m.name || "Anonymous", anon.checked, () => { anon.checked = !anon.checked; }, "your name"));
      if (m.house) who.append(chip(`HD ${m.house}`, !!hide.house, () => { hide.house = !hide.house; }, "your House district"));
      if (m.senate) who.append(chip(`SD ${m.senate}`, !!hide.senate, () => { hide.senate = !hide.senate; }, "your Senate district"));
      const vote = votes.get({})[bill.id];
      if (vote) who.append(chip(vote === "yea" ? "Yes" : "No", voteBox.checked, () => voteBox.click(), "your vote"));
      box.replaceChildren(make("p", "bb-fine", "Preview. Tap anything crossed out to bring it back, or anything else to hide it."),
        who, make("p", "bb-preview-text", value));
    }
    text.addEventListener("input", draw);
    anon.addEventListener("change", draw);
    voteBox.addEventListener("change", draw);
    voteBox.addEventListener("synced", draw);
    draw();
    return box;
  }

  function commentItem(c, bill) {
    const li = make("li", "bb-comment");
    if (c.rep) li.classList.add("is-rep");
    if (c.deleted) li.classList.add("is-deleted");
    if (c.hidden) li.classList.add("is-hidden");
    const who = make("div", "bb-say-who");
    if (c.rep) who.append(repPicture());
    who.append(make("strong", null, c.rep ? REP_NAME : sanitizeCommentName(c.name)));
    // the representative's comments always show House District 62, and no Senate district
    const house = c.rep ? 62 : c.house;
    if (house) who.append(districtTag("bb-district", `HD ${house}`, "H", house));
    if (c.senate && !c.rep) who.append(districtTag("bb-district", `SD ${c.senate}`, "S", c.senate));
    if (c.vote) who.append(make("span", `bb-voted is-${c.vote}`, c.vote === "yea" ? "Yes" : "No"));
    const date = make("time", "bb-hint", new Date(c.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    date.dateTime = c.at;
    who.append(date);
    if (c.edited) who.append(make("span", "bb-hint", "(edited)"));
    if (c.superpinned) who.append(make("span", "bb-hint", "\u{1F4CC} Superpinned"));
    else if (c.pinned) who.append(make("span", "bb-hint", "\u{1F4CC} Pinned"));
    if (c.hidden) who.append(make("span", "bb-hint", "Hidden from everyone but moderators"));
    li.append(who);
    if (editingComment === c.id) li.append(commentEditForm(c, bill));
    else li.append(make("p", null, sanitizeCommentText(c.text)));

    const protectedOfficial = c.rep && !may.rep;
    const canEdit = !c.deleted && !protectedOfficial && (may.editAny || (c.mine && may.editOwn));
    const canDeleteOwn = !c.deleted && !protectedOfficial && c.mine && may.deleteOwn;
    const canDeleteAny = may.deleteAny;
    const canModerate = !c.deleted && !protectedOfficial;
    if (canEdit || canDeleteOwn || canDeleteAny || (canModerate && (may.pin || may.hide))) {
      const tools = make("div", "bb-mod");
      const act = (label, action, ask) => {
        const b = make("button", "bb-linkbtn", label);
        b.type = "button";
        b.addEventListener("click", async () => {
          if (ask && !window.confirm(ask)) return;
          try {
            takeComments(await api("/api/moderate", { method: "POST", body: { id: c.id, action } }));
            redrawComments(bill.id);
          } catch (err) { window.alert(err.message); }
        });
        tools.append(b);
      };
      if (canEdit) {
        const edit = make("button", "bb-linkbtn", "Edit");
        edit.type = "button";
        edit.addEventListener("click", () => {
          editingComment = c.id;
          redrawComments(bill.id);
          const input = document.querySelector(`[data-edit="${c.id}"]`);
          if (input) input.focus();
        });
        tools.append(edit);
      }
      if (canModerate && may.pin && !c.parent) {
        if (!c.pinned) act("Pin", "pin");
        if (!c.superpinned) act("Superpin", "superpin");
        if (c.pinned || c.superpinned) act("Unpin", "unpin");
      }
      if (canModerate && may.hide) act(c.hidden ? "Unhide" : "Hide", c.hidden ? "show" : "hide");
      if (canDeleteOwn) {
        const replies = (talk[bill.id] || []).filter((r) => r.parent === c.id);
        if (!replies.some((r) => r.rep)) {
          act("Delete mine", "delete_own", replies.length
            ? "Remove your comment but keep its replies visible?"
            : "Delete your comment?");
        }
      }
      if (c.hides && c.mine && !c.deleted && !c.rep) {
        [["name", "name"], ["house", "HD"], ["senate", "SD"]].forEach(([part, word]) => {
          const b = make("button", "bb-linkbtn", `${c.hides[part] ? "Show" : "Hide"} my ${word}`);
          b.type = "button";
          b.addEventListener("click", async () => {
            try {
              takeComments(await api("/api/comments/privacy", { method: "POST", body: { id: c.id, part, hide: !c.hides[part] } }));
              redrawComments(bill.id);
            } catch (err) { window.alert(err.message); }
          });
          tools.append(b);
        });
      }
      if (canDeleteAny) act(c.parent ? "Delete" : "Delete thread", "delete_any", "Remove this comment and its replies from public view?");
      if (tools.childElementCount) li.append(tools);
    }
    if (!c.parent) li.append(...replyParts(c, bill));
    return li;
  }

  function commentEditForm(c, bill) {
    const form = make("form", "bb-compose bb-edit-form");
    const text = make("textarea");
    text.rows = 3;
    text.maxLength = 2000;
    text.setAttribute("aria-label", "Edit comment");
    text.dataset.edit = c.id;
    text.value = unsent[`e${c.id}`] == null ? sanitizeCommentText(c.text) : sanitizeCommentText(unsent[`e${c.id}`]);
    text.addEventListener("input", () => { unsent[`e${c.id}`] = text.value; });
    const row = make("div", "bb-compose-row");
    const cancel = make("button", "bb-linkbtn", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      editingComment = null;
      delete unsent[`e${c.id}`];
      redrawComments(bill.id);
    });
    const save = make("button", "bb-btn", "Save");
    save.type = "submit";
    const problem = make("p", "bb-fine");
    problem.setAttribute("role", "status");
    row.append(cancel, save);
    form.append(text, row, problem);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = sanitizeCommentText(text.value);
      if (!value) return;
      text.value = unsent[`e${c.id}`] = value;
      save.disabled = true;
      try {
        takeComments(await api("/api/comments", { method: "PUT", body: { id: c.id, text: value } }));
        editingComment = null;
        delete unsent[`e${c.id}`];
        redrawComments(bill.id);
      } catch (err) {
        problem.textContent = `That didn't save: ${err.message}`;
        save.disabled = false;
      }
    });
    return form;
  }

  // Under a top-level comment: its replies, oldest first, then the way to add one.
  function replyParts(c, bill) {
    const parts = [];
    const kids = (talk[bill.id] || []).filter((r) => r.parent === c.id).sort((a, b) => a.id - b.id);
    if (kids.length) {
      const ul = make("ul", "bb-replies");
      ul.append(...kids.map((r) => commentItem(r, bill)));
      parts.push(ul);
    }
    if (!canReply || c.deleted || c.hidden || (!may.rep && !hasMyAddress())) return parts;
    if (replyTo !== c.id) {
      const open = make("button", "bb-linkbtn bb-reply", "Reply");
      open.type = "button";
      open.addEventListener("click", () => {
        replyTo = c.id;
        redrawComments(bill.id);
        const box = document.querySelector(`[data-reply="${c.id}"]`);
        if (box) box.focus();
      });
      parts.push(open);
      return parts;
    }
    const form = make("form", "bb-compose bb-reply-form");
    const text = make("textarea");
    text.rows = 2;
    text.maxLength = 2000;
    text.placeholder = "Write a reply";
    text.setAttribute("aria-label", "Your reply");
    text.dataset.reply = c.id;
    text.value = unsent[`r${c.id}`] || "";
    text.addEventListener("input", () => { unsent[`r${c.id}`] = text.value; });
    const row = make("div", "bb-compose-row");
    const check = make("label", "bb-check");
    const tick = make("input");
    tick.type = "checkbox";
    tick.checked = !may.rep && !me.get({}).name;
    check.append(tick, " Post anonymously");
    check.hidden = may.rep; // the representative always posts by name
    const problem = make("p", "bb-fine");
    problem.setAttribute("role", "status");
    const hide = (hideParts[`r${c.id}`] = hideParts[`r${c.id}`] || {});
    const hideVoteLabel = voteSwitch(bill, problem);
    const voteBox = hideVoteLabel.firstChild;
    const picks = make("div", "bb-compose-picks");
    picks.append(check, hideVoteLabel);
    const cancel = make("button", "bb-linkbtn", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => { replyTo = null; redrawComments(bill.id); });
    const post = make("button", "bb-btn", "Reply");
    post.type = "submit";
    row.append(picks, cancel, post);
    post.disabled = !!viewAs;
    form.append(text, previewBlock(bill, text, hide, tick, voteBox), row, problem);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = sanitizeCommentText(text.value);
      if (!value || viewAs) return;
      text.value = unsent[`r${c.id}`] = value;
      post.disabled = true;
      try {
        takeComments(await api("/api/comments", { method: "POST", body: {
          bill: bill.id, parent: c.id, text: value, device, pass: me.get({}).pass,
          hideVote: voteIsHidden(bill.id),
          name: me.get({}).name, hide: { ...hide, name: tick.checked },
        } }));
        unsent[`r${c.id}`] = "";
        replyTo = null;
        redrawComments(bill.id);
      } catch (err) {
        problem.textContent = `That didn't post: ${err.message}`;
        post.disabled = false;
      }
    });
    parts.push(form);
    return parts;
  }

  // The whip count loads only for the account that has private notes
  let whipScript = null;
  function loadWhip() {
    return (whipScript = whipScript || new Promise((done, fail) => {
      const s = document.createElement("script");
      s.src = new URL("whip.js?v=" + VERSION, here).href;
      s.onload = done;
      s.onerror = () => { whipScript = null; s.remove(); fail(new Error("The whip count did not load.")); };
      document.head.append(s);
    }));
  }

  function whipBlock(bill) {
    const box = make("div", "bb-whip");
    box.dataset.comments = bill.id; // redrawn when we learn who is signed in
    let shown = false;
    box.draw = () => {
      box.hidden = !may.notes;
      if (!may.notes || shown) return;
      shown = true;
      loadWhip().then(() => window.BillWhip(box, {
        api, make, bill, people, committees,
        likely: (chamber) => estimatedCommittee(bill, { chamber }),
        signInAgain: () => { auth.set({}); location.reload(); },
      })).catch((err) => { shown = false; box.textContent = err.message; });
    };
    box.draw();
    return box;
  }

  // Pinned notes sit at the top of the open bill
  function pinBlock(bill) {
    const list = make("ul", "bb-comments bb-pins");
    list.dataset.comments = bill.id;
    list.draw = () => {
      list.replaceChildren(...(talk[bill.id] || []).filter((c) => c.superpinned && !c.parent).map((c) => commentItem(c, bill)));
      list.hidden = !list.children.length;
    };
    list.draw();
    return list;
  }

  function sponsorLine(bill) {
    const chief = shortSponsor(bill.sponsor, bill.sponsor_id);
    let s = chief || "No sponsor listed";
    if (bill.floor_sponsor) s += `\nFloor sponsor: ${shortSponsor(bill.floor_sponsor, bill.floor_sponsor_id)}`;
    if (bill.cosponsors && bill.cosponsors.length) s += `\nCo-sponsors: ${bill.cosponsors.map((c) => shortSponsor(c)).join(", ")}`;
    const p = make("p", "bb-meta bb-lines", s);
    // The party badge sits right after the sponsor's name
    if (bill.sponsor && bill.sponsor_party) {
      p.textContent = chief;
      p.append(" ", partyBadge(bill.sponsor_party), s.slice(chief.length));
    }
    return p;
  }

  function discussionBlock(bill) {
    const box = make("div", "bb-thread");
    box.append(make("h2", "bb-step", "Discussion"));
    if (!cfg.api) return box;
    const isRep = may.rep;
    const home = hasMyAddress();
    const locked = !isRep && !may.write && !home;

    const form = make("form", "bb-compose");
    const text = make("textarea");
    text.rows = 2;
    text.maxLength = 2000;
    text.placeholder = "What do you think?";
    text.setAttribute("aria-label", "Your comment");
    text.value = unsent[bill.id] || "";
    text.disabled = locked;
    text.addEventListener("input", () => { unsent[bill.id] = text.value; });
    const row = make("div", "bb-compose-row");
    const check = make("label", "bb-check");
    const tick = make("input");
    tick.type = "checkbox";
    // For the representative this pins; for everyone else it leaves their name off
    tick.checked = !isRep && !me.get({}).name;
    tick.disabled = locked;
    check.hidden = isRep && !may.pin;
    check.append(tick, isRep ? " Pin to the top" : " Post anonymously");
    const post = make("button", "bb-btn", "Post");
    post.type = "submit";
    post.disabled = locked;
    const hidden = (hideParts[bill.id] = hideParts[bill.id] || {});
    const problem = make("p", "bb-fine");
    problem.setAttribute("role", "status");
    const hide = voteSwitch(bill, problem);
    hide.firstChild.disabled = locked;
    const picks = make("div", "bb-compose-picks");
    picks.append(check, hide);
    row.append(picks, post);
    post.disabled = locked || !!viewAs;
    form.append(text, previewBlock(bill, text, hidden, tick, hide.firstChild), row);

    const list = make("ul", "bb-comments");
    list.dataset.comments = bill.id;
    list.draw = () => {
      hide.firstChild.checked = voteIsHidden(bill.id);
      const items = (talk[bill.id] || []).filter((c) => !c.superpinned && !c.parent)
        .sort((a, b) => b.pinned - a.pinned || b.id - a.id).map((c) => commentItem(c, bill));
      list.replaceChildren(...items);
      if (!items.length) list.append(make("li", "bb-hint", "No comments yet. Be the first."));
    };
    list.draw();

    if (locked) {
      const add = make("button", "bb-unlock", "Add your address to comment");
      add.type = "button";
      add.addEventListener("click", () => $("bb-dock").querySelector("button").click());
      box.append(add);
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = sanitizeCommentText(text.value);
      if (!value || viewAs) return;
      text.value = unsent[bill.id] = value;
      problem.textContent = "";
      post.disabled = true;
      try {
        takeComments(await api("/api/comments", { method: "POST", body: {
          bill: bill.id, text: value, device, pass: me.get({}).pass, hideVote: voteIsHidden(bill.id),
          name: me.get({}).name, hide: { ...hidden, name: !isRep && tick.checked }, pinned: isRep && may.pin && tick.checked,
        } }));
        text.value = unsent[bill.id] = "";
        text.dispatchEvent(new Event("input")); // clears the preview
        redrawComments(bill.id);
      } catch (err) {
        problem.textContent = `That didn't post: ${err.message}`;
      }
      post.disabled = false;
    });
    box.append(form, problem);
    if (!isRep && home) box.append(make("p", "bb-fine", "Everyone can see your comment, with your districts and vote unless you hide them."));
    box.append(list);
    return box;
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

  const SESSION_REQUESTS = 1400; // about how many bills get requested for a general session

  // The next time this bill could be voted on, which is the deadline for calling.
  // A date only shows once the bill is on a committee's agenda. Anywhere else, you just call.
  function nextMeeting(bill) {
    const st = stageOf(bill);
    if (st.kind === "law" || st.kind === "dead") return null;
    if (st.kind === "governor") return { text: "The governor could sign any day. Call now." };
    if (st.kind === "floor") return { text: `Call your legislator before the ${chamberWord(st.chamber)} votes.` };
    const h = st.hearing;
    if (h && upcoming(h.date) && !String(h.committee_id || "").endsWith("RUL")) {
      const name = (h.committee || st.place).replace(/ Committee$/, "");
      const posted = (bill.hearings || []).find((x) => x.agenda && x.date.slice(0, 10) === h.date.slice(0, 10));
      return { time: h.date, name: `${name} Committee: ${bill.label}`, place: h.place,
        text: `Call before the committee vote on ${niceDate(h.date)}`, committee: `${name} Committee`,
        page: h.committee_id && `https://le.utah.gov/committee/committee.jsp?year=${h.date.slice(0, 4)}&com=${h.committee_id}`,
        agenda: posted && posted.agenda };
    }
    return { text: "No meeting set yet.", none: true };
  }

  // Meeting details and the Legislature's own steps for speaking there.
  function commentSteps(bill, next) {
    const box = make("div", "bb-comment-how");
    box.append(make("h3", "bb-sub", "Or speak at the meeting"),
      make("p", null, [next.committee, niceDate(next.time), next.place].filter(Boolean).join(", ")));
    const ul = make("ul", "bb-dots");
    const person = make("li", null, `In person: go to ${next.place || "the meeting room"} and ask to speak when the chair calls for public comment on ${bill.label}.`);
    const online = make("li", null, "Online: ");
    online.append(next.page ? link("open the committee's page", next.page, null, true) : "open the committee's page",
      " and choose \u201cParticipate in Virtual Meeting.\u201d It appears 15 minutes before the start. Sign in with your first and last name and email, then use \u201craise hand\u201d when the chair calls for public comment.");
    ul.append(person, online, make("li", null, "The chair decides whether to take comment, so you may not get a turn. Signs and posters aren't allowed in the room."));
    box.append(ul);
    const links = make("p", "bb-links");
    if (next.agenda) links.append(link("Agenda", next.agenda, null, true));
    links.append(link("Legislature's instructions", "https://le.utah.gov/Documents/2024VirtualMeetingInstructions.pdf", null, true));
    box.append(links);
    return box;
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

  // A bill has no official committee until Rules sends it to one.
  const inRules = (st) => st.kind === "committee" && st.place.endsWith("Rules Committee");

  // How many of a bill's topics, plus its title, name the committee's subject.
  function committeeScore(bill, c) {
    const words = c.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !COM_SKIP.test(w));
    return [...(bill.subjects || []), bill.title || ""].filter((t) => words.some((w) => t.toLowerCase().includes(w.slice(0, 6)))).length;
  }

  // The single likeliest committee in the chamber that has the bill now.
  function estimatedCommittee(bill, st) {
    const open = committees.filter((c) => c.id.startsWith(st.chamber) && !c.id.endsWith("RUL"));
    const likely = bill.likely_committees || [];
    if (likely.length) return open.find((c) => likely.includes(c.id));
    const best = open.map((c) => ({ c, n: committeeScore(bill, c) })).sort((x, y) => y.n - x.n)[0];
    return best && best.n ? best.c : null;
  }

  // One element for where the bill is. While it sits in Rules, our committee guess
  // goes in the same box, marked with a ? so it doesn't read as official.
  function statusPill(bill, chosen) {
    const st = stageOf(bill);
    const pill = make("span", `bb-status is-${st.kind}`, plainStatus(st));
    if (st.statusDate) pill.title = `Since ${shortDate(st.statusDate)}`;
    const com = inRules(st) && (chosen || estimatedCommittee(bill, st));
    if (!com) return pill;
    const mark = make("span", "bb-q", "?");
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "Includes our guess:");
    pill.classList.add("is-estimate");
    pill.prepend(mark);
    pill.append(`, likely ${com.name.replace(/^(House|Senate) | Committee$/g, "")}`);
    pill.title = `The committee is our guess. It's not official until the bill gets out of Rules.`;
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
    const unit = u ? u[1] : "";
    if (u) t = (t.slice(0, u.index) + t.slice(u.index + u[0].length)).trim();
    const parts = t.split(",").map((x) => x.trim()).filter(Boolean);
    let street = parts[0] || "";
    if (parts.length > 1) city = parts.slice(1).join(" ");
    else {
      const m = street.match(/^(.*\b(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|cir|circle|ct|court|blvd|boulevard|pkwy|parkway|pl|place|ter|terrace|hwy|highway|loop|trl|trail|cv|cove|row|\d+\s+[NSEW]|[NSEW]))\.?\s+([A-Za-z][A-Za-z .'-]*)$/i);
      if (m && !/\b(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|blvd|cir|ct|pkwy|pl)\.?$/i.test(m[2])) { street = m[1]; city = m[2].trim(); }
    }
    return { street, city, zip, unit };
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
    let editing = false; // changing info that's already saved
    let managing = false; // the Manage account panel is open
    const parts = ["bb-guest-box", "bb-saved", "bb-you-form", "bb-acct", "bb-done-row"];
    passwordControl($("bb-pass"), "password");

    // A bright red problem, or "" to clear it
    const fail = (el, text) => { el.textContent = text; el.classList.toggle("is-error", !!text); };
    const hasInfo = () => !!(me.get({}).house || me.get({}).senate);
    const findLabel = () => (hasInfo() ? "Save" : "Find my legislators");

    // What's saved, shown in place of the empty form
    function showSaved() {
      const m = me.get({});
      // A device that has no voting pass yet has to confirm the address once
      const confirm = hasInfo() && !!cfg.api && !m.pass;
      const view = hasInfo() && !editing && !confirm;
      $("bb-saved").hidden = !view;
      $("bb-you-form").hidden = view;
      $("bb-change").hidden = !!auth.get({}).token; // Manage account covers it
      $("bb-keep").hidden = !(editing && !confirm);
      pop.querySelector(".bb-you-why").hidden = hasInfo();
      btn.textContent = findLabel();
      if (hasInfo() && !view) {
        $("bb-name").value = m.name || "";
        $("bb-addr").value = m.address || "";
        if (confirm && !msg.classList.contains("is-error")) msg.textContent = m.address ? "Press Save to confirm your address on this device, so you can vote and comment." : "Enter your address again so you can vote and comment.";
      }
      if (!view) return;
      const rows = [
        ["First name", !auth.get({}).token && (m.name || "Not added")],
        ["Address", m.address || "Not saved on this device"],
        ["Districts", [m.house && `House ${m.house}`, m.senate && `Senate ${m.senate}`].filter(Boolean).join(", ")],
      ].filter((r) => r[1]);
      $("bb-saved-facts").replaceChildren(...rows.flatMap(([k, v]) => [make("dt", null, k), make("dd", null, v)]));
    }

    // The strip at the top of the page. It's where the popup goes when closed.
    function showDock() {
      const reps = [myLegislator("H"), myLegislator("S")].filter(Boolean);
      const { token, username } = auth.get({});
      const guest = !!cfg.api && !token;
      const button = (cls, text, go) => {
        const b = make("button", cls, text);
        b.type = "button";
        b.addEventListener("click", go);
        return b;
      };
      const join = () => {
        const row = make("div", "bb-dock-join");
        row.append(button("bb-btn", "Create account", () => openPop("signup")), button("bb-linkbtn", "Sign In", () => openPop("signin")));
        return row;
      };
      const why = "Create an account to vote, comment, and track bills.";
      dock.classList.toggle("is-bar", !reps.length);
      if (!reps.length) {
        if (guest) return dock.replaceChildren(make("p", null, why), join());
        dock.replaceChildren(make("p", null, token ? `Signed in as ${username}. Add your address to see your legislators.`
          : "Enter your address to look up your legislators."), button("bb-btn", "Add my address", () => openPop()));
        return;
      }
      const ul = make("ul", "bb-people");
      reps.forEach((p) => ul.append(personRow(p, `Your ${memberTitle(p.chamber)}`)));
      const title = make("h2", "bb-step", "Your legislators");
      if (guest) {
        const ask = make("div", "bb-dock-ask");
        ask.append(make("p", null, `${why} It also saves your legislators, so they're here on any device.`), join());
        return dock.replaceChildren(title, ul, ask);
      }
      // the popup it opens is also where you sign out
      const account = make("p", "bb-dock-account");
      if (token) account.append("Signed in as ", make("strong", null, username), " \u2738 ");
      account.append(button("bb-linkbtn", token ? "manage account or sign out" : "change address", () => openPop()));
      dock.replaceChildren(title, account, ul);
    }

    // One view at a time: guest (make an account), signed in, or managing the account.
    function show() {
      const m = me.get({});
      const { token, username } = auth.get({});
      const guest = !!cfg.api && !token;
      showDock();
      if (!$("bb-recovery-delivery").hidden) return; // the recovery screens stand alone
      pop.classList.toggle("is-account-simple", guest);
      if (!token) managing = false;
      $("bb-guest-box").hidden = !guest && (hasInfo() || !!token);
      $("bb-done-row").hidden = guest || managing || !(hasInfo() || token);
      if (m.name) $("bb-name").value = m.name;
      showSaved();
      if (guest || managing) ["bb-saved", "bb-you-form"].forEach((id) => { $(id).hidden = true; });
      showAccount();
      $("bb-account-manage").hidden = !managing;
      $("bb-signed-in").hidden = !token;
      $("bb-signed-name").textContent = token ? `Signed in as ${username}` : "";
      $("bb-manage-open").hidden = managing;
      pop.classList.toggle("is-managing", managing);
      $("bb-x").hidden = !managing;
    }

    function openPop(first) {
      if (pop.open) return;
      fail(msg, "");
      editing = false;
      managing = false;
      mode = "signin";
      $("bb-acct-form").reset();
      $("bb-acct-form").hidden = true;
      $("bb-acct-msg").textContent = "";
      $("bb-pass").type = "password";
      $("bb-pass").parentElement.querySelector(".bb-password-toggle").setAttribute("aria-label", "Show password");
      $("bb-recovery-tools").hidden = true;
      $("bb-recovery-email-form").reset();
      $("bb-recovery-trail-form").reset();
      $("bb-recovery-badge-form").reset();
      $("bb-recovery-msg").textContent = "";
      $("bb-recovery-delivery").replaceChildren();
      $("bb-recovery-delivery").hidden = true;
      show();
      // Signed out always gets the same popup: make an account (or sign in), or continue as guest.
      // An address and an account go together, so this holds even with an address saved on the device.
      // Before showModal, so no field grabs focus and raises a phone keyboard.
      if (pop.classList.contains("is-account-simple")) openForm(first === "signin" ? "signin" : "signup");
      // Signed in, it goes straight to Manage account, unless a recovery still needs a new password
      else if (auth.get({}).token && !auth.get({}).recovery) openAccountManage();
      pop.showModal();
      pop.scrollTop = 0; // the taller signup form would otherwise open scrolled to the guest button
    }

    // Close the popup by flying it up into the strip at the top of the page.
    async function dismiss() {
      if (!pop.open || closing) return;
      closing = true;
      const m = me.get({});
      // a name typed by a new visitor counts; an unsaved edit doesn't
      me.set(Object.assign(m, { skipped: true, name: hasInfo() ? m.name : $("bb-name").value.trim().slice(0, 40) || m.name }));
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (document.startViewTransition && !still) {
        // The popup's box reshapes into the strip while its words blur into the strip's
        pop.style.viewTransitionName = "bb-you-box";
        const vt = document.startViewTransition(() => {
          pop.style.viewTransitionName = "";
          pop.close();
          showDock();
          dock.style.viewTransitionName = "bb-you-box";
        });
        await vt.finished.catch(() => {});
        dock.style.viewTransitionName = "";
        closing = false;
        return;
      }
      showDock();
      if (pop.animate && !still) {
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

    $("bb-guest").addEventListener("click", dismiss);
    $("bb-done").addEventListener("click", dismiss);
    pop.addEventListener("cancel", (e) => {
      e.preventDefault();
      if ($("bb-recovery-delivery").hidden) dismiss();
    }); // Esc key

    // Our server checks the address and returns districts plus a voting pass.
    async function lookUp(a) {
      try {
        if (cfg.api) return await api("/api/household", { method: "POST", body: a });
      } catch (err) {
        if (err.status !== 404) throw err; // 404: the server is an older version
      }
      const res = await fetch(DISTRICT_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "districts", street: a.street, zip: a.zip, city: a.city }),
      });
      return res.json();
    }

    async function find() {
      const raw = $("bb-addr").value.trim();
      const name = $("bb-name").value.trim().slice(0, 40);
      const a = splitAddress(raw);
      const was = me.get({});
      // Only the name changed, so there's nothing to look up again
      if (hasInfo() && raw && raw === was.address && (was.pass || !cfg.api)) {
        me.set(Object.assign(was, { name }));
        editing = false;
        await saveProfile();
        show();
        return;
      }
      if (!a.street || (!a.zip && !a.city)) {
        fail(msg, 'Add your city or ZIP, like "123 N 500 W, Provo 84601".');
        return;
      }
      btn.disabled = true;
      btn.textContent = "Looking\u2026";
      fail(msg, "");
      try {
        const out = await lookUp(a);
        if (out.status === "found" && (out.house || out.senate)) {
          lastAddress = raw;
          me.set({ name, address: raw, city: a.city ? titleCase(a.city) : "", house: out.house, senate: out.senate, pass: out.pass });
          $("bb-addr").value = "";
          await saveProfile();
          editing = false;
          show();
          onChange();
          dismiss();
        } else if (out.status === "not_found") {
          fail(msg, "Couldn't find that address. Check the N/S/E/W and ZIP.");
        } else {
          throw new Error("unavailable");
        }
      } catch (err) {
        fail(msg, err.message === "unavailable" ? "The address lookup isn't working right now. You can still look at the bills." : plainError(err));
      }
      btn.disabled = false;
      btn.textContent = findLabel();
    }

    $("bb-change").addEventListener("click", () => { editing = true; msg.textContent = ""; showSaved(); $("bb-addr").focus(); });
    $("bb-keep").addEventListener("click", () => { editing = false; msg.textContent = ""; showSaved(); });

    btn.addEventListener("click", find);
    $("bb-addr").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });

    /* account: optional, only when the API is set up */
    let mode = "signin";
    let recoveryNotice = "";
    function profilePayload(m) {
      const address = splitAddress(m.address || lastAddress);
      address.city = address.city || m.city || "";
      return { name: m.name || "", address, house: m.house, senate: m.senate };
    }
    async function saveProfile() {
      const a = auth.get({});
      if (!cfg.api || !a.token) return;
      const m = me.get({});
      await api("/api/me", { method: "PUT", body: { pass: m.pass, profile: profilePayload(m) } });
    }
    function formatAddress(address) {
      if (!address) return "";
      if (typeof address === "string") return address;
      const street = [address.street, address.unit && `Apt ${address.unit}`].filter(Boolean).join(" ");
      return [street, address.city, address.zip].filter(Boolean).join(", ");
    }
    function usePrefs(p) {
      if (!p) return;
      myPrefs = { email: p.email || "", updates: !!p.updates, recoveryEmailSet: !!p.recoveryEmailSet };
      if (p.topics && p.topics.length) myTopics.set(p.topics);
      if (p.watched) {
        const w = watching();
        watchStore.set({ ...w, ids: [...p.watched.filter((x) => !w.add.includes(x)), ...w.add].filter((x) => !w.remove.includes(x)) });
        paintAllWatches();
        listWatches();
        saveWatches();
      }
    }
    function useProfile(p) {
      if (!p) return;
      const was = me.get({});
      const pass = was.house === p.house && was.senate === p.senate ? was.pass : undefined;
      const address = formatAddress(p.address);
      me.set({
        name: p.name || "",
        address: address || was.address,
        city: p.address && typeof p.address === "object" ? p.address.city || "" : "",
        house: p.house,
        senate: p.senate,
        pass,
      });
    }
    const SAVED_HERE = ["bill-board-auth-v1", "bill-board-me-v2", "bill-votes-v0", "bill-board-reasons", "bill-board-hidden-votes", "bill-whip-unsent", "bill-board-device", "bill-board-topics", "bill-board-watch"];
    // Leave nothing behind on a shared computer: info, votes, reasons, sign-in, device id
    function forgetMe() {
      SAVED_HERE.forEach((k) => localStorage.removeItem(k));
      location.reload();
    }
    function passwordForm() {
      const form = make("form", "bb-pass-form");
      form.noValidate = true;
      const field = (label, auto) => {
        const i = make("input");
        Object.assign(i, { type: "password", autocomplete: auto, placeholder: label });
        i.setAttribute("aria-label", label);
        return passwordControl(i, label);
      };
      const recovering = !!auth.get({}).recovery;
      const now = recovering ? null : field("Current password", "current-password");
      const next = field("New password", "new-password");
      const save = make("button", "bb-btn", recovering ? "Set new password" : "Save new password");
      save.type = "submit";
      const note = make("p", "bb-hint");
      note.setAttribute("role", "status");
      form.append(...[now && now.wrapper, next.wrapper, note, save].filter(Boolean));
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (now && !now.input.value) { fail(note, "Add your current password."); return now.input.focus(); }
        if (!next.input.value) { fail(note, "Add a new password."); return next.input.focus(); }
        save.disabled = true;
        try {
          await api("/api/password", { method: "POST", body: { current: now ? now.input.value : "", password: next.input.value } });
          window.alert("Password changed. Sign in with your new password.");
          auth.set({});
          location.reload();
        } catch (err) {
          fail(note, plainError(err));
          save.disabled = false;
        }
      });
      return form;
    }

    // Guests get the account form here. Signed in, it's only for setting a password after a recovery.
    function showAccount() {
      if (!cfg.api) return;
      const { token, recovery } = auth.get({});
      const line = $("bb-acct-line");
      line.replaceChildren();
      line.hidden = !token;
      acct.hidden = !!token && (managing || !recovery);
      if (!token) return;
      $("bb-acct-form").hidden = true;
      $("bb-recovery-tools").hidden = true;
      $("bb-recovery-open-row").hidden = true;
      if (recovery) line.append(make("p", null, recoveryNotice || "Set a new password to finish recovering your account."), passwordForm());
    }
    function fillManage() {
      const m = me.get({});
      $("bb-manage-username").value = auth.get({}).username || "";
      $("bb-manage-address").value = m.address || "";
      fillManageEmail();
    }
    function fillManageEmail() {
      $("bb-manage-email").value = myPrefs.email || "";
      // Recovery emails are stored scrambled, so one that isn't also on the update list can't be shown again
      $("bb-manage-email").placeholder = myPrefs.recoveryEmailSet && !myPrefs.email ? "Saved (type a new one to replace it)" : "you@example.com";
      $("bb-manage-updates").checked = myPrefs.updates;
    }
    function openAccountManage() {
      if (!auth.get({}).token) return;
      managing = true;
      clearFieldErrors();
      fillManage();
      ["bb-account-msg", "bb-recovery-note", "bb-delete-msg"].forEach((id) => fail($(id), ""));
      const change = make("button", "bb-linkbtn", "Change password");
      change.type = "button";
      change.addEventListener("click", () => {
        const form = passwordForm();
        change.replaceWith(form);
        form.querySelector("input").focus();
      });
      $("bb-manage-password").replaceChildren(change);
      show();
      pop.scrollTop = 0;
    }
    $("bb-manage-open").addEventListener("click", openAccountManage);
    $("bb-x").addEventListener("click", dismiss);
    $("bb-sign-out").addEventListener("click", async () => {
      try { await api("/api/logout", { method: "POST" }); } catch { /* fine */ }
      forgetMe();
    });

    /* Manage account checks each box as you go, like the signup form */
    async function checkManageUser() {
      const u = $("bb-manage-username").value.trim();
      const same = u.toLowerCase() === String(auth.get({}).username).toLowerCase();
      const problem = same ? "" : nameShape(u) || await nameTaken(u);
      return $("bb-manage-username").value.trim() === u && fieldError("manage-username", problem);
    }
    async function checkManageAddress() {
      const raw = $("bb-manage-address").value.trim();
      const m = me.get({});
      // Nothing to look up if it's the one already confirmed, or there never was one
      const problem = raw === (m.address || "") && (m.pass || !raw) ? "" : await addressProblem(raw);
      return $("bb-manage-address").value.trim() === raw && fieldError("manage-address", problem);
    }
    const checkManageEmail = () => fieldError("manage-email",
      emailProblem($("bb-manage-email").value.trim(), $("bb-manage-updates").checked));
    function watchManageFields() {
      let timer;
      $("bb-manage-username").addEventListener("input", () => {
        fieldError("manage-username", "");
        clearTimeout(timer);
        if ($("bb-manage-username").value.trim().length >= 3) timer = setTimeout(checkManageUser, 500);
      });
      ["manage-address", "manage-email"].forEach((k) => $(FIELDS[k]).addEventListener("input", () => fieldError(k, "")));
      $("bb-manage-username").addEventListener("change", checkManageUser);
      $("bb-manage-address").addEventListener("change", checkManageAddress);
      $("bb-manage-email").addEventListener("change", checkManageEmail);
      $("bb-manage-updates").addEventListener("change", checkManageEmail);
    }
    $("bb-account-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const note = $("bb-account-msg");
      const save = $("bb-account-form").querySelector("[type=submit]");
      fail(note, "");
      save.disabled = true;
      let step = "";
      try {
        const results = await Promise.all([checkManageUser(), checkManageAddress(), checkManageEmail()]);
        if (results.includes(false)) {
          $("bb-account-form").querySelector("[aria-invalid=true]")?.focus();
          return;
        }
        const m = me.get({});
        const raw = $("bb-manage-address").value.trim();
        const next = { ...m, address: raw };
        if (raw && (raw !== m.address || !m.pass)) {
          const out = await found.result;
          const { city } = splitAddress(raw);
          Object.assign(next, { city: city ? titleCase(city) : "", house: out.house, senate: out.senate, pass: out.pass });
        }
        const out = await api("/api/me", { method: "PUT", body: {
          username: $("bb-manage-username").value.trim(), pass: next.pass, profile: profilePayload(next),
        } });
        auth.set({ ...auth.get({}), username: out.username });
        useProfile(out.profile);
        me.set({ ...me.get({}), pass: next.pass }); // new districts come with a new voting pass
        step = "email";
        const email = $("bb-manage-email").value.trim();
        const updates = $("bb-manage-updates").checked;
        if (email !== myPrefs.email || updates !== myPrefs.updates) {
          usePrefs(await api("/api/prefs", { method: "POST", body: {
            updates, email, ...(!email && myPrefs.email && { clearRecoveryEmail: true }),
          } }));
        }
        fillManage();
        show();
        note.textContent = "Account saved.";
        onChange();
      } catch (err) {
        const text = plainError(err);
        if (/username/i.test(text)) fieldError("manage-username", text);
        else if (step === "email" && /email/i.test(text)) fieldError("manage-email", text);
        else if (/address/i.test(text)) fieldError("manage-address", text);
        else fail(note, text);
      } finally { save.disabled = false; }
    });
    $("bb-new-badge").addEventListener("click", async () => {
      if (!window.confirm("Your current trail pass and ranger badge will stop working. Get new ones?")) return;
      try {
        const replacement = await api("/api/recovery/credentials/rotate", { method: "POST", body: {} });
        showRecoveryDelivery(replacement, { replacing: true, returnToSettings: true });
      } catch (err) { fail($("bb-recovery-note"), plainError(err)); }
    });
    $("bb-delete-account").addEventListener("click", async () => {
      if (!window.confirm("Delete your account and all its data permanently? This cannot be undone.")) return;
      try {
        await api("/api/account", { method: "DELETE" });
        forgetMe();
      } catch (err) { fail($("bb-delete-msg"), plainError(err)); }
    });
    function openForm(m) {
      mode = m;
      $("bb-recovery-tools").hidden = true;
      $("bb-recovery-open-row").hidden = m !== "signin";
      $("bb-acct-line").hidden = true;
      $("bb-acct-email-row").hidden = m !== "signup";
      $("bb-acct-address-row").hidden = m !== "signup";
      $("bb-acct-updates-row").hidden = m !== "signup";
      $("bb-acct-email").required = false;
      if (m !== "signup") $("bb-acct-updates").checked = false;
      clearFieldErrors();
      if (m === "signup") {
        const saved = me.get({});
        if (saved.address) $("bb-acct-address").value = saved.address;
      }
      document.querySelector('label[for="bb-user"]').textContent = m === "signin" ? "Username or email" : "Username";
      // The form is always open, so this link swaps forms instead of closing
      $("bb-acct-cancel").textContent = m === "signup" ? "Sign In" : "Make a new account";
      $("bb-acct-form").hidden = false;
      $("bb-acct-privacy").hidden = m !== "signup";
      $("bb-acct-privacy").open = false;
      $("bb-acct-why").hidden = m !== "signup";
      $("bb-acct-go").textContent = m === "signin" ? "Sign in" : "Create account";
      $("bb-pass").autocomplete = m === "signin" ? "current-password" : "new-password";
      $("bb-acct-msg").textContent = "";
      $("bb-user").focus();
    }
    $("bb-recovery-open").addEventListener("click", () => {
      $("bb-acct-form").hidden = true;
      $("bb-recovery-open-row").hidden = true;
      $("bb-recovery-tools").hidden = false;
      $("bb-recovery-email").focus();
    });
    $("bb-recovery-back").addEventListener("click", () => openForm("signin"));
    $("bb-recovery-email-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const note = $("bb-recovery-msg");
      fail(note, "");
      try {
        await api("/api/recovery/email", { method: "POST", body: {
          email: $("bb-recovery-email").value.trim(), returnUrl: new URL(cfg.boardUrl, location.href).href,
        } });
        note.textContent = "If that email is on an account, a one-time sign-in link is on its way. Check your inbox and spam folder.";
      } catch (err) { fail(note, plainError(err)); }
    });
    async function useRecoveryCode(path, body) {
      const note = $("bb-recovery-msg");
      fail(note, "");
      try {
        const out = await api(path, { method: "POST", body });
        recoveryNotice = `Account recovered: ${out.username}. Set a new password within 30 minutes.`;
        auth.set({ token: out.token, username: out.username, recovery: !!out.recovery });
        takeAccess(out);
        usePrefs(out.prefs);
        useProfile(out.profile);
        $("bb-acct-form").hidden = true;
        $("bb-recovery-tools").hidden = true;
        $("bb-recovery-open-row").hidden = true;
        const cleanUrl = new URL(location.href);
        cleanUrl.searchParams.delete("recovery");
        cleanUrl.searchParams.delete("badge");
        history.replaceState(null, "", cleanUrl);
        show();
        if (!pop.open) pop.showModal();
        onChange();
        api("/api/comments").then((r) => { takeComments(r); onChange(); })
          .catch((err) => window.alert(`Signed in, but comments couldn't refresh: ${err.message}`));
        return true;
      } catch (err) {
        fail(note, plainError(err));
        return false;
      }
    }
    $("bb-recovery-trail-form").addEventListener("submit", (e) => {
      e.preventDefault();
      useRecoveryCode("/api/recovery/trail", { trailPass: $("bb-trail-pass").value });
    });
    $("bb-recovery-badge-form").addEventListener("submit", (e) => {
      e.preventDefault();
      useRecoveryCode("/api/recovery/badge", { badgeCode: $("bb-badge-code").value });
    });
    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
      })[ch]);
    }
    async function downloadBadge(username, badgeCode, trailPass) {
      await loadQrCode();
      const target = new URL(cfg.boardUrl, location.href);
      target.searchParams.set("badge", badgeCode);
      const qr = window.qrcode(0, "M");
      qr.addData(target.href);
      qr.make();
      const svg = qr.createSvgTag(5, 8);
      const card = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ranger badge</title><style>body{font:16px Arial,sans-serif;color:#302316;margin:0;padding:24px}.card{box-sizing:border-box;border:3px solid #59841b;border-radius:14px;padding:22px;max-width:520px;text-align:center}h1{margin:0 0 8px;color:#426314}p{line-height:1.45}.warning{font-weight:bold;color:#8b2d18}.qr svg{width:220px;height:220px}small{display:block;color:#555;margin-top:8px}code{overflow-wrap:anywhere}@media print{body{padding:0}.card{max-width:none;width:100%}}</style><main class="card"><h1>Bill Board Ranger Badge</h1><p>Username: <strong>${escapeHtml(username)}</strong></p><div class="qr">${svg}</div><p class="warning">Anyone holding this card or trail pass can access your account. Keep them private and secure.</p><p>Trail pass: <code>${escapeHtml(trailPass)}</code></p><small>Scan the QR code to sign in and recover your account.</small><small>Manual badge code: <code>${escapeHtml(badgeCode)}</code></small></main></html>`;
      const blob = new Blob([card], { type: "text/html" });
      const url = URL.createObjectURL(blob);
      const link = make("a");
      link.href = url;
      link.download = `ranger-badge-${username}.html`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function recoveryScreen() {
      const box = $("bb-recovery-delivery");
      box.replaceChildren();
      box.hidden = false;
      for (const id of ["bb-guest-box", "bb-saved", "bb-you-form", "bb-acct", "bb-done-row", "bb-signed-in", "bb-account-manage", "bb-x"]) {
        $(id).hidden = true;
      }
      box.setAttribute("role", "group");
      box.setAttribute("aria-labelledby", "bb-recovery-delivery-title");
      if (!pop.open) pop.showModal();
      return box;
    }
    function recoveryHeading(box, text) {
      const title = make("h2", "bb-step", text);
      title.id = "bb-recovery-delivery-title";
      title.tabIndex = -1;
      box.append(title);
      return title;
    }
    async function finishRecoverySetup(returnToSettings = false) {
      const box = $("bb-recovery-delivery");
      if (returnToSettings) {
        box.replaceChildren();
        box.hidden = true;
        show();
        return;
      }
      await dismiss();
      box.replaceChildren();
      box.hidden = true;
      openTopics((savedTopics) => onChange(savedTopics), true);
    }
    async function openBadgeBackup(out, options = {}) {
      const credentials = out.trailPass && out.badgeCode
        ? out
        : await api("/api/recovery/credentials/rotate", { method: "POST", body: {} });
      showRecoveryDelivery(credentials, options);
    }
    function showSignupRecovery(out) {
      if (myPrefs.recoveryEmailSet) {
        showEmailRecoverySaved(out);
        return;
      }
      const box = recoveryScreen();
      const title = recoveryHeading(box, "Don't get locked out");
      box.append(make("p", "bb-hint", "Recommended: if you forget your password, we can email you a magic sign-in link."));
      const form = make("form", "bb-recovery-email-setup");
      const label = make("label", "bb-label", "Recovery email");
      label.htmlFor = "bb-recovery-setup-email";
      const email = make("input");
      Object.assign(email, {
        id: "bb-recovery-setup-email", type: "email", autocomplete: "email",
        placeholder: "you@example.com", required: true,
      });
      const updates = make("input");
      updates.type = "checkbox";
      updates.id = "bb-recovery-setup-updates";
      updates.checked = false;
      const updatesLabel = make("label", "bb-check");
      updatesLabel.htmlFor = updates.id;
      updatesLabel.append(updates, " Also subscribe me to email updates");
      form.append(label, email, updatesLabel,
        make("p", "bb-hint", "Recovery email is stored as a hash. If you subscribe, your address is stored in plain text for updates."));
      const save = make("button", "bb-btn", "Save recovery email");
      save.type = "submit";
      const note = make("p", "bb-hint");
      note.setAttribute("role", "status");
      form.append(save, note);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        save.disabled = true;
        try {
          usePrefs(await api("/api/prefs", { method: "POST", body: {
            updates: updates.checked, email: email.value.trim(),
          } }));
          showEmailRecoverySaved(out);
        } catch (err) {
          fail(note, plainError(err));
          save.disabled = false;
        }
      });
      box.append(form);
      const badgeInstead = make("button", "bb-linkbtn", "No thanks, show me a ranger badge instead");
      badgeInstead.type = "button";
      badgeInstead.addEventListener("click", async () => {
        badgeInstead.disabled = true;
        try { await openBadgeBackup(out); }
        catch (err) {
          fail(note, plainError(err));
          badgeInstead.disabled = false;
        }
      });
      box.append(badgeInstead);
      title.focus();
    }
    function showEmailRecoverySaved(out) {
      const box = recoveryScreen();
      const title = recoveryHeading(box, "Email recovery is ready");
      box.append(make("p", "bb-hint", "If you forget your password, request a magic sign-in link using your recovery email. A ranger badge is another option for an offline backup."));
      const actions = make("div", "bb-recovery-actions");
      const done = make("button", "bb-btn", "Continue");
      done.type = "button";
      done.addEventListener("click", () => finishRecoverySetup());
      const badgeToo = make("button", "bb-linkbtn", "Also save a ranger badge");
      badgeToo.type = "button";
      badgeToo.addEventListener("click", async () => {
        badgeToo.disabled = true;
        try { await openBadgeBackup(out); }
        catch (err) {
          const note = make("p", "bb-hint");
          note.setAttribute("role", "status");
          fail(note, plainError(err));
          actions.after(note);
          badgeToo.disabled = false;
        }
      });
      actions.append(done, badgeToo);
      box.append(actions);
      title.focus();
    }
    function showRecoveryDelivery(out, { replacing = false, returnToSettings = false } = {}) {
      if (!out.trailPass || !out.badgeCode || !out.username) throw new Error("The server did not return the recovery credentials. Please try again.");
      const box = recoveryScreen();
      const title = recoveryHeading(box, "Save a ranger badge");
      box.append(make("p", "bb-hint", "This trail pass can get you back into your account. We can only show it once."));
      box.append(make("p", "bb-hint", "Download the ranger badge to save this phrase and its sign-in code together in one file."));
      const passRow = make("div", "bb-recovery-pass-row");
      passRow.append(make("code", "bb-recovery-secret", out.trailPass));
      const note = make("p", "bb-hint");
      note.setAttribute("role", "status");
      const copy = make("button", "bb-btn is-quiet", "Copy");
      copy.type = "button";
      copy.addEventListener("click", async () => {
        try {
          if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("Clipboard access isn't available in this browser.");
          await navigator.clipboard.writeText(out.trailPass);
          note.textContent = "Trail pass copied.";
        } catch (err) {
          note.textContent = `${err.message} You can select the trail pass or download the badge.`;
        }
      });
      passRow.append(copy);
      box.append(passRow);
      const download = make("button", "bb-btn is-quiet", "Download ranger badge");
      download.type = "button";
      download.addEventListener("click", async () => {
        try {
          await downloadBadge(out.username, out.badgeCode, out.trailPass);
          note.textContent = "Badge downloaded with your trail pass.";
        } catch (err) { fail(note, plainError(err)); }
      });
      box.append(download);
      box.append(make("p", "bb-hint", "Anyone with this trail pass or badge can get into your account. Keep them private."));
      if (replacing) {
        box.append(make("p", "bb-hint", "Your previous trail pass and badge have stopped working."));
      }
      if (!myPrefs.recoveryEmailSet) {
        box.append(make("p", "bb-hint bb-recovery-warning", replacing
          ? "Without a recovery email or saved new credentials, you could lose access to your account."
          : "Without a recovery email or a saved badge, you could lose access to your account if you forget your password."));
      }
      box.append(note);
      const actions = make("div", "bb-recovery-actions");
      const saved = make("button", "bb-btn", "I saved it");
      saved.type = "button";
      saved.addEventListener("click", () => finishRecoverySetup(returnToSettings));
      const noBackup = make("button", "bb-linkbtn", myPrefs.recoveryEmailSet
        ? "No thanks, continue with email recovery"
        : "No, I don't want to back up my account");
      noBackup.type = "button";
      noBackup.addEventListener("click", () => finishRecoverySetup(returnToSettings));
      actions.append(saved, noBackup);
      box.append(actions);
      title.focus();
    }
    async function recoverFromUrl() {
      const token = recoveryTokenFromUrl;
      const badgeCode = badgeCodeFromUrl;
      if (!token && !badgeCode) return;
      const recovered = await useRecoveryCode(token ? "/api/recovery/link" : "/api/recovery/badge",
        token ? { token } : { badgeCode });
      if (!recovered) {
        const why = $("bb-recovery-msg").textContent;
        if (!pop.open) openPop("signin");
        if (!auth.get({}).token) { openForm("signin"); $("bb-acct-msg").textContent = why; }
      }
    }
    askForAccount = () => openPop("signup");
    $("bb-acct-cancel").addEventListener("click", () => openForm(mode === "signup" ? "signin" : "signup"));
    /* each field shows its own problem underneath, checked as you go */
    const FIELDS = { user: "bb-user", pass: "bb-pass", email: "bb-acct-email", address: "bb-acct-address",
      "manage-username": "bb-manage-username", "manage-address": "bb-manage-address", "manage-email": "bb-manage-email" };
    function fieldError(key, text) {
      $(`bb-err-${key}`).textContent = text || "";
      $(FIELDS[key]).setAttribute("aria-invalid", String(!!text));
      return !text;
    }
    const clearFieldErrors = () => Object.keys(FIELDS).forEach((k) => fieldError(k, ""));
    const TAKEN = "That username is taken.";
    const nameShape = (u) => (/^[A-Za-z0-9_.-]{3,30}$/.test(u) ? "" : "Usernames are 3 to 30 letters, numbers, dots, dashes or underscores.");
    async function nameTaken(u) {
      try { return (await api(`/api/username?u=${encodeURIComponent(u)}`)).taken ? TAKEN : ""; } catch { return ""; } // saving checks again
    }
    const emailProblem = (email, updates) => !email ? (updates ? "Add your email to get updates, or uncheck the box." : "")
      : /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email) ? "" : "Check your email address.";
    let found = { raw: "", result: null }; // the last address looked up, so saving doesn't ask twice
    async function addressProblem(raw) {
      const address = splitAddress(raw);
      if (!address.street || (!address.zip && !address.city)) return 'Add your address, like "123 N 500 W, Provo 84601".';
      if (found.raw !== raw) {
        const result = lookUp(address);
        found = { raw, result };
        result.catch(() => { if (found.result === result) found = { raw: "", result: null }; });
      }
      try {
        const out = await found.result;
        return out.status === "found" && (out.house || out.senate) ? "" : "Couldn't find that address. Check the street, city or ZIP.";
      } catch (err) { return plainError(err); }
    }
    async function checkUser() {
      const u = $("bb-user").value.trim();
      if (!u) return fieldError("user", mode === "signin" ? "Add your username or email." : "Pick a username.");
      if (mode !== "signup") return fieldError("user", "");
      const problem = nameShape(u) || await nameTaken(u);
      if ($("bb-user").value.trim() !== u || mode !== "signup") return false; // they've typed on since
      return fieldError("user", problem);
    }
    const checkPass = () => fieldError("pass", $("bb-pass").value ? "" : "Add a password.");
    const checkEmail = () => mode !== "signup" || fieldError("email", emailProblem($("bb-acct-email").value.trim(), $("bb-acct-updates").checked));
    async function checkAddress() {
      if (mode !== "signup") return true;
      const raw = $("bb-acct-address").value.trim();
      const problem = await addressProblem(raw);
      if ($("bb-acct-address").value.trim() !== raw) return false;
      return fieldError("address", problem);
    }
    const plainError = (err) => err.message === "no api" ? "Accounts aren't on yet."
      : err.message === "Failed to fetch" || err.message === "Load failed"
        ? "We couldn't reach the account service. Please try again." : err.message;
    let userTimer;
    $("bb-user").addEventListener("input", () => {
      fieldError("user", "");
      clearTimeout(userTimer);
      if (mode === "signup" && $("bb-user").value.trim().length >= 3) userTimer = setTimeout(checkUser, 500);
    });
    ["pass", "email", "address"].forEach((k) => $(FIELDS[k]).addEventListener("input", () => fieldError(k, "")));
    // Leaving a filled-in field checks it. Empty ones wait for the button, so tabbing past doesn't scold.
    [["user", checkUser], ["pass", checkPass], ["email", checkEmail], ["address", checkAddress]].forEach(([k, check]) =>
      $(FIELDS[k]).addEventListener("change", () => { if ($(FIELDS[k]).value.trim()) check(); }));
    $("bb-acct-updates").addEventListener("change", checkEmail);
    watchManageFields();

    $("bb-acct-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      clearTimeout(userTimer);
      $("bb-acct-msg").textContent = "";
      const username = $("bb-user").value.trim();
      const password = $("bb-pass").value;
      const email = $("bb-acct-email").value.trim();
      const updates = mode === "signup" && $("bb-acct-updates").checked;
      try {
        const results = await Promise.all([checkUser(), checkPass(), checkEmail(), checkAddress()]);
        if (results.includes(false)) {
          Object.values(FIELDS).map($).find((el) => el.getAttribute("aria-invalid") === "true")?.focus();
          return;
        }
        let m = me.get({});
        let out;
        if (mode === "signin") {
          out = await api("/api/login", { method: "POST", body: { username, password } });
        } else {
          const rawAddress = $("bb-acct-address").value.trim();
          const address = splitAddress(rawAddress);
          $("bb-acct-go").disabled = true;
          $("bb-acct-go").textContent = "Checking address\u2026";
          const checked = await found.result;
          m = Object.assign(m, {
            address: rawAddress,
            city: address.city ? titleCase(address.city) : "",
            house: checked.house,
            senate: checked.senate,
            pass: checked.pass,
          });
          me.set(m);
          out = await api("/api/signup", { method: "POST", body: { username, password, pass: checked.pass,
            profile: profilePayload({ ...m, name: m.name || $("bb-name").value.trim() }),
            email,
            updates,
            deferRecoveryCredentials: true } });
        }
        auth.set({ token: out.token, username: out.username, recovery: !!out.recovery });
        takeAccess(out);
        usePrefs(out.prefs);
        const joined = mode === "signup";
        $("bb-pass").value = "";
        $("bb-acct-form").hidden = true;
        useProfile(out.profile);
        show();
        if (joined) showSignupRecovery(out);
        onChange();
        api("/api/comments").then((r) => { takeComments(r); onChange(); })
          .catch((err) => window.alert(`Signed in, but comments couldn't refresh: ${err.message}`));
        const now = me.get({});
        if ((now.house || now.senate) && !joined) await dismiss();
      } catch (err) {
        // Put the server's complaint under the field it's about
        const text = plainError(err);
        const key = /username or password|wrong password/i.test(text) ? "pass" : /^(that )?usernames? /i.test(text) ? "user"
          : /email/i.test(text) ? "email" : /password/i.test(text) ? "pass" : /address/i.test(text) ? "address" : "";
        if (key && !(mode === "signin" && (key === "email" || key === "address"))) fieldError(key, text);
        else $("bb-acct-msg").textContent = text;
      } finally {
        $("bb-acct-go").disabled = false;
        $("bb-acct-go").textContent = mode === "signin" ? "Sign in" : "Create account";
      }
    });

    // Signed in on this browser already: pull the saved info.
    if (cfg.api && auth.get({}).token) {
      api("/api/me").then((out) => {
        auth.set({ ...auth.get({}), recovery: !!out.recovery });
        usePrefs(out.prefs); useProfile(out.profile);
        if (managing) fillManage(); // it opened before the saved email and address arrived
        show(); onChange();
      }).catch((err) => {
        if (err.status === 401) { auth.set({}); show(); if (pop.open) openForm("signin"); listWatches(); }
      });
    }
    show();
    // First visit only. Closing it or continuing as a guest is remembered.
    const m = me.get({});
    if (!(m.house || m.senate || m.skipped || auth.get({}).token)) openPop();
    recoverFromUrl();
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

  /* ---------- topics you care about ---------- */

  // Matched against the Legislature's subject tags, or the title when a bill has none
  const TOPICS = [
    ["schools", "Schools", /education|school/i],
    ["housing", "Housing and land", /housing|real property|land use|landlord|rental|zoning/i],
    ["health", "Health care", /health|medicaid|medical|insurance/i],
    ["crime", "Crime and courts", /crime|criminal|judicial|court|punishment|sentencing|law enforcement|offense|peace officer/i],
    ["taxes", "Taxes and budget", /\btax|revenue|appropriation|budget/i],
    ["nature", "Water, air and wildlife", /water|environment|natural resource|wildlife|air quality/i],
    ["roads", "Roads and transit", /transportation|road|motor vehicle|transit|highway/i],
    ["work", "Jobs and business", /business|labor|employment|licensing|economic|workforce/i],
    ["elections", "Elections", /election|campaign|ballot|voter/i],
    ["energy", "Energy and tech", /energy|utilit|technology|data center|artificial intelligence/i],
    ["family", "Kids and families", /child|family|foster|adoption|human services|parent/i],
    ["local", "Cities and counties", /political subdivision|count(y|ies)|municipal|local government/i],
    ["guns", "Guns", /weapon|firearm/i],
    ["veterans", "Veterans and military", /veteran|military/i],
  ];
  const topicText = (b) => (b.subjects && b.subjects.length ? b.subjects.join(" | ") : b.title);
  function topicScore(b) {
    const mine = myTopics.get([]);
    const text = topicText(b);
    return TOPICS.filter(([key, , re]) => mine.includes(key) && re.test(text)).length;
  }

  function openTopics(done, joined) {
    const pop = make("dialog", "bb-card-pop bb-topics");
    pop.setAttribute("aria-label", "Topics you care about");
    const form = make("form");
    const picks = make("div", "bb-topic-picks");
    const mine = myTopics.get([]);
    TOPICS.forEach(([key, word]) => {
      const label = make("label");
      const box = make("input");
      box.type = "checkbox";
      box.value = key;
      box.checked = mine.includes(key);
      label.append(box, " ", word);
      picks.append(label);
    });
    const row = make("div", "bb-row");
    const save = make("button", "bb-btn", "Sort my bills");
    save.type = "submit";
    const skip = make("button", "bb-linkbtn", "Skip");
    skip.type = "button";
    skip.addEventListener("click", () => pop.close());
    row.append(save, skip);
    form.append(make("h2", "bb-step", "What do you care about?"),
      make("p", "bb-hint", "Bills on these topics go to the top of your list."), picks, row);
    let saved = false;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const topics = [...picks.querySelectorAll("input:checked")].map((i) => i.value);
      myTopics.set(topics);
      saved = true;
      if (auth.get({}).token) api("/api/prefs", { method: "POST", body: { topics } }).catch(() => {});
      pop.close();
    });
    pop.addEventListener("close", () => { pop.remove(); done(saved); });
    pop.append(form);
    document.querySelector(".board").append(pop);
    pop.showModal();
  }

  /* ---------- board ---------- */

  // Shows up once you've scrolled a screen down the list.
  function topButton() {
    const btn = make("button", "bb-top", "\u2191 Top");
    btn.type = "button";
    btn.setAttribute("aria-label", "Back to top of page");
    btn.hidden = true;
    btn.addEventListener("click", () => {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: calm ? "auto" : "smooth" });
    });
    window.addEventListener("scroll", () => { btn.hidden = window.scrollY < window.innerHeight; }, { passive: true });
    $("bb-main").append(btn);
  }

  function initBoard() {
    initPhotos();
    topButton();
    // The long example doesn't fit on a phone
    if (window.matchMedia("(max-width: 640px)").matches) $("filter").placeholder = "Search or ask about bills";
    const list = $("bill-list");
    const status = $("status");
    const count = $("count");
    let bills = [];
    let drafts = [];
    let aiRank = null; // { q, ids } from the last AI search
    const PAGE = 25;
    let limit = PAGE;
    let matched = []; // numbered bills that pass the search and filters
    let order = []; // every id in list order, shown or not
    const URL_KEYS = { q: "filter", status: "f-status", com: "f-com", party: "f-party", sort: "f-sort" };

    // Search and filters live in the address bar, so a view can be shared or reloaded
    function saveView() {
      const u = new URL(location.href);
      Object.entries(URL_KEYS).forEach(([k, id]) => {
        const v = $(id).value.trim();
        if (v && !(k === "sort" && v === "number")) u.searchParams.set(k, v);
        else u.searchParams.delete(k);
      });
      history.replaceState(history.state, "", u);
    }

    function readView() {
      const params = new URLSearchParams(location.search);
      Object.entries(URL_KEYS).forEach(([k, id]) => {
        const v = params.get(k);
        if (v === null) return;
        const field = $(id);
        if (field.options && ![...field.options].some((o) => o.value === v)) return;
        field.value = v;
      });
    }

    function panel(bill) {
      const p = make("div", "bb-body");
      p.append(stepsBar(bill));
      p.append(pinBlock(bill));
      p.append(briefingBlock(bill));
      p.append(voteBlock(bill));
      p.append(callBlock(bill));
      p.append(discussionBlock(bill));
      p.append(whipBlock(bill));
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
        section("Status:", numberRow(statusPill(bill))),
        ...(hasPin(bill.id) ? [make("span", "bb-status is-pinned", "\u{1F4CC} Note from Rep. Chappell")] : []),
        section("Full Text:", link("Read the bill on le.utah.gov", bill.url, "bb-billlink", true))
      );
      const next = nextMeeting(bill);
      // "No meeting set" already shows under Who to call, so the card skips it
      if (next && !next.none) text.append(section("Next Meeting:", make("span", "bb-deadline",
        next.committee ? `${next.text}, or comment at the meeting` : next.text)));
      head.append(masthead(make("span", "bb-num", bill.label), bill.title), faces(bill), text, make("button", "bb-open", "Learn more"), toggle);
      head.querySelector(".bb-open").type = "button";
      const change = () => {
        // measured first: the card moves as soon as it's marked open
        const top = li.getBoundingClientRect().top;
        const open = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!open));
        const body = li.querySelector(".bb-body");
        if (open) { if (body) body.remove(); arrange(list); return; }
        // One bill at a time. Closing one above would slide this one up, so hold it in place.
        list.querySelectorAll('.bb-toggle[aria-expanded="true"]').forEach((t) => {
          if (t === toggle) return;
          t.setAttribute("aria-expanded", "false");
          t.closest("li").querySelector(".bb-body")?.remove();
        });
        const content = panel(bill);
        const shutBtn = make("button", "bb-btn bb-wide bb-close", "Close bill");
        shutBtn.type = "button";
        shutBtn.addEventListener("click", () => jostle(list, li, change));
        content.append(shutBtn);
        li.append(content);
        if (window.ResizeObserver) {
          let high = 0;
          new ResizeObserver(([entry]) => {
            const now = Math.round(entry.contentRect.height);
            if (high && now !== high && !moving && content.isConnected) arrange(list);
            high = now;
          }).observe(content);
        }
        if (li.isConnected) {
          arrange(list);
          window.scrollBy({ top: li.getBoundingClientRect().top - top, behavior: "instant" });
        }
      };
      head.addEventListener("click", (e) => {
        if (e.target.closest("a")) return;
        // Redraws and search results click from code, and those don't need the show
        if (e.isTrusted) jostle(list, li, change); else change();
      });
      li.append(watchButton(bill.id, bill.label), head);
      return li;
    }

    function matchesCommittee(b, id) {
      if (!id) return true;
      const com = committeeFor(stageOf(b));
      if (com && !com.id.endsWith("RUL")) return com.id === id;
      if (b.likely_committees && b.likely_committees.length) return b.likely_committees.includes(id);
      return guessCommittee(b, id);
    }


    // Profile is how many votes a bill has here. Supported and contested are the share of
    // yes or no votes. All four only list bills with enough votes to mean something.
    const MIN_VOTES = 5;
    const voteCount = (b) => ((tallies[b.id] || {}).yea || 0) + ((tallies[b.id] || {}).nay || 0);
    const share = (b, side) => ((tallies[b.id] || {})[side] || 0) / voteCount(b);
    const NEEDS_VOTES = { supported: "most supported", contested: "most contested", high: "high profile", low: "low profile" };

    const sorters = {
      number: () => 0,
      notes: () => 0, // bill number order, then the noted ones are lifted to the top below
      supported: (a, b) => share(b, "yea") - share(a, "yea") || voteCount(b) - voteCount(a),
      contested: (a, b) => share(b, "nay") - share(a, "nay") || voteCount(b) - voteCount(a),
      high: (a, b) => voteCount(b) - voteCount(a),
      low: (a, b) => voteCount(a) - voteCount(b),
      long: (a, b) => (b.words || 0) - (a.words || 0),
      short: (a, b) => (a.words || 1e9) - (b.words || 1e9),
      sections: (a, b) => (b.sections || 0) - (a.sections || 0),
      topics: (a, b) => topicScore(b) - topicScore(a),
      recent: (a, b) => String((b.stage || {}).status_date || "").localeCompare(String((a.stage || {}).status_date || "")),
    };

    // "My notes first" is for the representative: pinned notes, plus private ones, which stay in memory only
    let privateNoted = null; // bill ids once asked for
    let notesProblem = "";
    function loadNoted() {
      privateNoted = [];
      notesProblem = "";
      api("/api/private/list").then((r) => { privateNoted = r.bills; render(); })
        .catch((err) => { notesProblem = `Your private notes didn't load, so only pinned notes are on top. ${err.message}`; render(); });
    }

    // Watched bills above the search bar, newest watch first, whatever the filters say.
    // A tile opens in place; watching is only turned off from inside it (or from the bill below).
    let openTile = ""; // the watched bill that's open up here
    function paintWatched() {
      const ids = auth.get({}).token ? watching().ids : [];
      const mine = [...ids].reverse().map((id) => bills.find((b) => b.id === id) || drafts.find((d) => d.id === id)).filter(Boolean);
      const strip = $("bb-watching");
      strip.hidden = !mine.length;
      strip.querySelector("ul").replaceChildren(...mine.map(watchedTile));
    }
    function watchedTile(b) {
      const draft = !b.label; // unnumbered bills have nothing to open, so they jump to their card
      const li = make("li", "bb-mini");
      li.dataset.mini = `bill-${b.id}`;
      const open = make("button", "bb-mini-open");
      open.type = "button";
      open.append(make("strong", null, b.label || "No number yet"), make("span", "bb-mini-title", b.title));
      if (!draft) {
        open.append(statusPill(b));
        const next = nextMeeting(b);
        if (next && !next.none) open.append(make("span", "bb-mini-next", `Next meeting: ${next.text}`));
      }
      li.append(open);
      const show = li.show = (on) => {
        li.classList.toggle("is-open", on);
        open.setAttribute("aria-expanded", String(on));
        li.querySelectorAll(".bb-mini-more").forEach((n) => n.remove());
        if (!on) return;
        const more = make("div", "bb-mini-more");
        const shut = make("button", "bb-btn bb-wide bb-close", "Close bill");
        shut.type = "button";
        shut.addEventListener("click", () => { openTile = ""; show(false); open.focus(); });
        more.append(watchButton(b.id, b.label), link("Read the bill on le.utah.gov", b.url, "bb-billlink", true), panel(b), shut);
        li.append(more);
      };
      if (draft) {
        open.addEventListener("click", () => openBill(b.id));
        return li;
      }
      open.addEventListener("click", () => {
        const on = openTile !== b.id;
        openTile = on ? b.id : "";
        $("bb-watching").querySelectorAll(".bb-mini.is-open").forEach((other) => other !== li && other.show(false));
        show(on);
      });
      show(openTile === b.id);
      return li;
    }

    listWatches = () => render();
    function render() {
      const q = $("filter").value.trim();
      paintWatched();
      const mine = may.rep || may.notes;
      $("f-sort").querySelector('[value="notes"]').hidden = !mine;
      const fStatus = $("f-status").value;
      const fCom = $("f-com").value;
      const fParty = $("f-party").value;
      const sort = $("f-sort").value;

      let shown = bills.filter((b) => {
        const st = stageOf(b);
        const key = st.kind === "dead" ? "dead" : String(st.kind === "law" ? 7 : st.step || 0).replace(/^1$/, "0");
        if (fStatus && key !== fStatus) return false;
        if (fParty === "both" ? !bipartisan(b) : fParty && b.sponsor_party !== fParty) return false;
        if (NEEDS_VOTES[sort] && voteCount(b) < MIN_VOTES) return false;
        return matchesCommittee(b, fCom);
      });

      const number = new Map(bills.map((b, i) => [b.id, i]));
      const by = (a, b) => sorters[sort](a, b) || number.get(a.id) - number.get(b.id);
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
      const found = q ? matchDrafts(q).map((d) => d.id) : [];
      const early = drafts.filter((d) => !NEEDS_VOTES[sort] && (!fStatus || fStatus === "draft") && !fCom &&
        (!fParty || d.sponsor_party === fParty) && (!q || keywordScore(d, q) > 0 || found.includes(d.id)));
      early.sort((x, y) => found.includes(y.id) - found.includes(x.id));
      const opened = [...list.querySelectorAll('.bb-toggle[aria-expanded="true"]')].map((t) => t.closest("li").id);
      matched = shown;
      const unnumbered = new Set(early);
      const rows = [...shown, ...early];
      const byNotes = sort === "notes" && mine && !q;
      if (byNotes) {
        if (may.notes && privateNoted === null) loadNoted();
        const noted = (b) => hasPin(b.id) || (!!may.notes && (privateNoted || []).includes(b.id));
        rows.sort((x, y) => noted(y) - noted(x));
      }
      order = rows.map((x) => x.id);
      list.replaceChildren(...rows.slice(0, limit).map((b) => {
        if (unnumbered.has(b)) return draftCard(b);
        const li = card(b);
        const com = committees.find((c) => c.id === fCom);
        if (com) li.querySelector(".bb-num-row .bb-status").replaceWith(statusPill(b, com));
        return li;
      }));
      $("bb-more").hidden = order.length <= limit;
      opened.forEach((id) => { const t = $(id); if (t) t.querySelector(".bb-toggle").click(); });
      arrange(list);
      const unranked = NEEDS_VOTES[sort] && !bills.some((b) => voteCount(b) >= MIN_VOTES);
      const sortNote = unranked ? `Not enough votes to sort by ${NEEDS_VOTES[sort]}. A bill needs at least ${MIN_VOTES}.` : byNotes ? notesProblem : "";
      $("sort-note").hidden = !sortNote;
      $("sort-note").textContent = sortNote;
      const any = shown.length + early.length;
      // Protected requests aren't published, so their number is what's left of a typical session's total.
      const hidden = Math.max(0, SESSION_REQUESTS - bills.length - drafts.length);
      count.textContent = [`${shown.length} of ${bills.length} numbered bills`, `${early.length} unprotected bills with no number yet`,
        hidden && `Approximately ${hidden} protected bills with no number yet`].filter(Boolean).join(" \u2738 ");
      status.hidden = any > 0 || unranked;
      status.textContent = any ? "" : "No bills match. Try fewer filters or other words.";
      saveView();
      viewBar(render);
    }

    window.addEventListener("resize", () => arrange(list));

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
      ["f-status", "f-com", "f-party", "f-sort"].forEach((id) => $(id).addEventListener("change", () => { limit = PAGE; privateNoted = null; render(); }));
      $("f-sort").addEventListener("change", () => { if ($("f-sort").value === "topics" && !myTopics.get([]).length) pickTopics(); });
      $("bb-pick-topics").addEventListener("click", pickTopics);
    }

    function sortByTopics() {
      $("f-sort").value = myTopics.get([]).length ? "topics" : "number";
      limit = PAGE;
      render();
    }
    function pickTopics() { openTopics(sortByTopics); }

    // Opens a bill from a search result, clearing the filters if they're hiding it.
    function openBill(id) {
      if (!order.includes(id)) {
        ["filter", "f-status", "f-com", "f-party"].forEach((f) => { $(f).value = ""; });
        $("f-sort").value = "number";
        render();
      }
      if (order.indexOf(id) >= limit) {
        limit = order.indexOf(id) + 1;
        render();
      }
      const li = $(`bill-${id}`);
      if (!li) return;
      const toggle = li.querySelector('.bb-toggle[aria-expanded="false"]');
      if (toggle) toggle.click();
      li.classList.remove("is-found");
      void li.offsetWidth; // restarts the highlight
      li.classList.add("is-found");
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      li.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    }

    function billAnchor(id, label) {
      const a = make("a", "bb-hit", label);
      a.href = `#bill-${id}`;
      a.addEventListener("click", (e) => { e.preventDefault(); openBill(id); });
      return a;
    }

    // Turns "H.B. 13" and quoted draft titles in the answer into links.
    function linked(text) {
      const p = make("p");
      const key = (s) => s.replace(/[.\s]/g, "").toUpperCase();
      const byLabel = new Map(bills.map((b) => [key(b.label), b.id]));
      const byTitle = new Map(drafts.map((d) => [d.title, d.id]));
      text.split(/(\b[HS]\.?\s?(?:[JC]\.?\s?)?[BR]\.?\s?\d+\b|\u201c[^\u201d]+\u201d)/).forEach((piece, i) => {
        const id = i % 2 && (piece[0] === "\u201c" ? byTitle.get(piece.slice(1, -1)) : byLabel.get(key(piece)));
        p.append(id ? billAnchor(id, piece) : piece);
      });
      return p;
    }

    // Unnumbered bills are only a title and a sponsor, so they're matched on words here,
    // and what we say about them is written here instead of by the AI.
    const DRAFT_SKIP = new Set(("a an the and or for are was what whats which who about any anything some there their being would does do is it on of to in " +
      "i me my have has that this with from utah legislature session law laws bill bills draft drafted drafting rep representative sen senator " +
      "doing working work coming up new can will how tell show find").split(" "));
    const DRAFT_ALSO = { gun: ["firearm", "weapon"], abortion: ["pregnancy", "unborn"], trans: ["transgender", "sex designation"],
      school: ["education", "student"], teacher: ["educator"], tax: ["revenue"], housing: ["dwelling", "residential", "landlord"],
      police: ["law enforcement", "peace officer"], immigration: ["immigrant", "alien"], voting: ["election", "ballot"],
      kid: ["child", "minor"], children: ["child", "minor"], ai: ["artificial intelligence"], healthcare: ["health care", "medicaid"] };

    function matchDrafts(q) {
      const words = (q.toLowerCase().match(/[a-z]{2,}/g) || []).filter((w) => !DRAFT_SKIP.has(w));
      if (!words.length) return [];
      const terms = words.map((w) => {
        const stem = w.length > 3 ? w.replace(/s$/, "") : w;
        const alts = [stem].concat(DRAFT_ALSO[w] || DRAFT_ALSO[stem] || []);
        return new RegExp(`\\b(${alts.join("|")})${stem.length < 3 ? "\\b" : ""}`, "i");
      });
      return drafts.map((d) => {
        const last = ((/^(?:Rep|Sen)\. ([^,]+),/.exec(d.sponsor || "") || [])[1] || "").toLowerCase();
        if (last && words.includes(last)) return { d, s: 2 };
        return { d, s: terms.filter((re) => re.test(d.title)).length / terms.length };
      }).filter((x) => x.s >= (words.length <= 2 ? 1 : 0.6))
        .sort((x, y) => y.s - x.s || !x.d.sponsor - !y.d.sponsor)
        .map((x) => x.d);
    }

    function draftNote(found) {
      if (!found.length) return null;
      const box = make("div", "bb-unreleased");
      box.append(make("h3", "bb-sub", "Not released yet"));
      const ul = make("ul");
      const add = (d) => {
        const who = shortSponsor(d.sponsor, d.sponsor_id) || (d.committee && `The ${d.committee} Committee`);
        const li = make("li");
        li.append(who ? `${who} has a bill called ` : "No sponsor listed yet: ", billAnchor(d.id, d.title));
        ul.append(li);
      };
      found.slice(0, 5).forEach(add);
      const note = make("p", "bb-hint", `Keep an eye out for when ${found.length > 1 ? "these are" : "it is"} released.`);
      box.append(ul, note);
      if (found.length > 5) {
        const more = make("button", "bb-linkbtn", `Show ${found.length - 5} more`);
        more.type = "button";
        more.addEventListener("click", () => { found.slice(5).forEach(add); more.remove(); });
        note.append(" ", more);
      }
      return box;
    }

    function bySponsor(q) {
      const words = q.toLowerCase().match(/[a-z]{2,}/g) || [];
      return bills.filter((b) => words.includes(((/^(?:Rep|Sen)\. ([^,]+),/.exec(b.sponsor || "") || [])[1] || "").toLowerCase()));
    }

    // A few matching bills, as links.
    function hitList(hits, total = hits.length) {
      if (!hits.length) return null;
      const box = make("div", "bb-hits");
      box.append(make("p", null, `${total} numbered ${total === 1 ? "bill matches" : "bills match"}.`));
      const ul = make("ul");
      hits.slice(0, 5).forEach((b) => {
        const li = make("li");
        li.append(billAnchor(b.id, `${b.label} ${b.title}`));
        ul.append(li);
      });
      box.append(ul);
      return box;
    }

    // The top matches in the list, for searches that don't get a written answer.
    function topHits() {
      return hitList(matched.slice(0, 5), matched.length);
    }

    // The drawer that hangs off the search bar. Bill pages flip while we read,
    // then the results are dealt into the drawer one at a time.
    function showAnswer(text, wait, extras = []) {
      const box = $("bb-answer");
      const parts = extras.filter(Boolean);
      const open = !!(text || parts.length);
      box.hidden = !open;
      $("bb-searchbox").classList.toggle("is-open", open);
      box.replaceChildren();
      if (!open) return;
      if (wait) {
        const pages = make("span", "bb-riffle");
        pages.setAttribute("aria-hidden", "true");
        pages.append(make("i"), make("i"), make("i"), make("i"));
        const line = make("div", "bb-reading");
        line.append(pages, make("p", "bb-hint", text));
        box.append(line);
        return;
      }
      if (text) text.split("\n\n").forEach((part) => box.append(linked(part)));
      box.append(...parts);
      [...box.children].forEach((el, i) => el.style.setProperty("--deal", i));
    }

    let typing;
    $("filter").addEventListener("input", () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        limit = PAGE;
        if (!$("filter").value.trim()) { aiRank = null; showAnswer(""); }
        render();
      }, 150);
    });
    $("bb-search").addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = $("filter").value.trim();
      limit = PAGE;
      render();
      if (!cfg.api || q.split(/\s+/).length < 2) return showAnswer("", false, q ? [topHits(), draftNote(matchDrafts(q))] : []);
      showAnswer("Reading the bills\u2026", true);
      try {
        const out = await api("/api/ask", { method: "POST", body: { q } });
        aiRank = { q, ids: out.bills.map((b) => b.id) };
        render();
        const found = matchDrafts(q);
        // With nothing from the AI, only a sponsor's name is a sure enough match to list.
        const theirs = out.bills.length ? [] : bySponsor(q);
        const answer = out.bills.length ? out.answer : theirs.length ? "" : found.length ? "No numbered bill clearly covers that yet." : out.answer;
        // Credit the model under anything it wrote (the fallback covers a server that doesn't name it yet)
        const by = out.bills.length && answer ? make("p", "bb-answer-by", `by ${modelName(out.model || "mistral-small-3.1")}`) : null;
        showAnswer(answer, false, [by, hitList(theirs), draftNote(found)]);
      } catch (err) {
        showAnswer(err.status === 429 ? err.message : "", false, [topHits(), draftNote(matchDrafts(q))]);
      }
    });

    load((data) => {
      bills = data.bills;
      fillFilters();
      readView();
      $("bb-more").addEventListener("click", () => { limit += PAGE; render(); });
      comingUp();
      drafts = data.drafts || [];
      // true means topics were just saved, so the list should use them
      initYou((topicsSaved) => (topicsSaved ? sortByTopics() : render()));
      render();
      loadComments(render);
      if (cfg.api) api("/api/tallies").then((t) => { tallies = t; talliesLoaded = true; render(); }).catch(() => {});
      const want = decodeURIComponent(location.hash.slice(1));
      if (want) openBill(want);
    }, status);
  }

  /* ---------- old discussion page ---------- */

  // Comments moved into each bill on the board, so old links go there.
  function initDiscussion() {
    const id = new URLSearchParams(location.search).get("bill") || decodeURIComponent(location.hash.slice(1));
    const u = new URL(cfg.boardUrl, location.href);
    u.hash = id;
    location.replace(u.href);
  }

  function load(done, status) {
    const get = (f) => fetch(DATA(f), { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    Promise.all([get("bills_2027GS.json"), get("legislators.json").catch(() => null)])
      .then(([bills, roster]) => {
        if (roster) { people = roster.legislators; committees = roster.committees; schedule = roster.schedule || []; }
        // Stands in until the Legislature posts an official portrait
        const rep = people.find((p) => p.chamber === "H" && p.name === "David Chappell");
        if (rep && !rep.image) rep.image = new URL("img/chappell.jpg", here).href;
        // Contact details from davidforutah.com/contact, unless the roster has its own
        if (rep && !rep.phone) Object.assign(rep, { phone: "801-960-2217", can_text: true });
        if (rep && !rep.email) rep.email = "info@davidforutah.com";
        done(bills);
      })
      .catch((err) => {
        console.error("Bill list load failed", err);
        status.hidden = false;
        status.textContent = "The bill list didn't load. Try again in a bit.";
      });
  }

  if ($("bill-list")) initBoard();
  else if ($("discussion")) initDiscussion();
})();
