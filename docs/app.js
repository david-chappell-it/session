// Runs both pages. index.html has #bill-list, discussion.html has #discussion.
// Votes and comments sit in localStorage until the API exists (api/README.md).
//
// On Squarespace, set links before the script loads:
//   window.BILL_BOARD = { boardUrl: "/bills", discussionUrl: "/bill-discussion" };

(function () {
  const here = document.currentScript.src;
  const DATA_URL = new URL("data/bills_2027GS.json", here).href;
  const cfg = Object.assign(
    { boardUrl: new URL("index.html", here).href, discussionUrl: new URL("discussion.html", here).href },
    window.BILL_BOARD || {}
  );
  const COMMENT_KEY = "bill-comments-v0";
  const VOTE_KEY = "bill-votes-v0";

  const $ = (id) => document.getElementById(id);

  function store(key) {
    return {
      all() {
        try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; }
      },
      save(v) { localStorage.setItem(key, JSON.stringify(v)); },
    };
  }
  const comments = store(COMMENT_KEY);
  const votes = store(VOTE_KEY);

  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function discussionHref(id) {
    const u = new URL(cfg.discussionUrl, location.href);
    u.searchParams.set("bill", id);
    return u.href;
  }

  function sponsorLine(bill) {
    let s = bill.sponsor || "No sponsor listed";
    if (bill.floor_sponsor) s += ` · Floor sponsor: ${bill.floor_sponsor}`;
    return s;
  }

  // Summary block: AI text if we have it, else the Legislature's own description.
  function summaryBlock(bill) {
    const box = make("div", "summary");
    if (bill.summary) {
      box.append(make("p", null, bill.summary));
      box.append(make("p", "fine", "AI summary of the Legislature's description. It can get things wrong, so check the bill text."));
    } else if (bill.description) {
      box.append(make("p", null, bill.description));
      box.append(make("p", "fine", "The Legislature's description. A plain-language summary is coming."));
    } else {
      box.append(make("p", null, "No description yet. Read the bill on le.utah.gov."));
    }
    return box;
  }

  function provisionsBlock(bill) {
    if (!bill.provisions || !bill.provisions.length) return null;
    const d = make("details", "provisions");
    d.append(make("summary", null, "What the bill says it does"));
    const ul = make("ul");
    bill.provisions.forEach((p) => ul.append(make("li", null, p)));
    d.append(ul);
    if (bill.appropriations && bill.appropriations !== "None") {
      d.append(make("p", "fine", `Money appropriated: ${bill.appropriations}`));
    }
    return d;
  }

  function voteButtons(bill, onChange) {
    const wrap = make("div", "vote");
    wrap.append(make("span", "vote-label", "Your vote"));
    ["yea", "nay"].forEach((v) => {
      const b = make("button", `vote-btn vote-${v}`, v === "yea" ? "Yea" : "Nay");
      b.type = "button";
      const set = () => b.setAttribute("aria-pressed", String(votes.all()[bill.id] === v));
      set();
      b.addEventListener("click", () => {
        const all = votes.all();
        if (all[bill.id] === v) delete all[bill.id]; else all[bill.id] = v;
        votes.save(all);
        wrap.querySelectorAll(".vote-btn").forEach((x) => x.dispatchEvent(new Event("sync")));
        if (onChange) onChange();
      });
      b.addEventListener("sync", set);
      wrap.append(b);
    });
    return wrap;
  }

  function commentItem(c) {
    const li = make("li", "comment");
    const when = new Date(c.at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    li.append(make("span", "comment-who", `${c.author} · ${when}`), make("p", null, c.text));
    return li;
  }

  /* ---------- board ---------- */

  function initBoard() {
    const list = $("bill-list");
    const status = $("status");
    const count = $("count");
    let bills = [];

    function panel(bill) {
      const p = make("div", "card-body");
      p.append(summaryBlock(bill));
      const prov = provisionsBlock(bill);
      if (prov) p.append(prov);
      if (bill.subjects && bill.subjects.length) {
        p.append(make("p", "fine", `Topics: ${bill.subjects.join(", ")}`));
      }
      if (bill.last_action) {
        p.append(make("p", "fine", `Latest: ${bill.last_action}${bill.last_action_date ? ` (${bill.last_action_date})` : ""}`));
      }
      p.append(voteButtons(bill));

      const thread = comments.all()[bill.id] || [];
      if (thread.length) {
        const ul = make("ul", "comment-list compact");
        thread.slice(-2).reverse().forEach((c) => ul.append(commentItem(c)));
        p.append(ul);
      }

      const links = make("div", "card-links");
      const go = make("a", "go", thread.length ? `See full discussion (${thread.length})` : "Start the discussion");
      go.href = discussionHref(bill.id);
      const src = make("a", null, "Bill text on le.utah.gov");
      src.href = bill.url;
      src.target = "_blank";
      src.rel = "noopener";
      links.append(go, src);
      p.append(links);
      return p;
    }

    function card(bill) {
      const li = make("li", "card");
      li.id = `bill-${bill.id}`;
      const head = make("button", "card-head");
      head.type = "button";
      head.setAttribute("aria-expanded", "false");
      head.append(
        make("span", "card-num", bill.label),
        make("span", "card-title", bill.title),
        make("span", "card-meta", sponsorLine(bill))
      );
      head.addEventListener("click", () => {
        const open = head.getAttribute("aria-expanded") === "true";
        head.setAttribute("aria-expanded", String(!open));
        const body = li.querySelector(".card-body");
        if (open) { body && body.remove(); return; }
        li.append(panel(bill)); // built on open, so it always shows the latest comments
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

    $("filter").addEventListener("input", (e) => render(e.target.value));

    load((data) => {
      bills = data.bills;
      render("");
      // #HB0011 on the board opens that card
      const want = decodeURIComponent(location.hash.slice(1));
      const target = want && document.getElementById(`bill-${want}`);
      if (target) {
        target.querySelector(".card-head").click();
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
      const items = (comments.all()[id] || []).slice().reverse().map(commentItem);
      list.replaceChildren(...items);
      if (!items.length) list.append(make("li", "comment empty", "No comments yet. Be the first."));
    }

    load((data) => {
      const bill = data.bills.find((b) => b.id === id);
      if (!bill) {
        status.hidden = false;
        status.textContent = "We couldn't find that bill.";
        form.hidden = true;
        return;
      }
      const back = $("back");
      const u = new URL(cfg.boardUrl, location.href);
      u.hash = bill.id;
      back.href = u.href;
      document.title = `${bill.label}: ${bill.title}`;

      const src = make("a", null, "Bill text on le.utah.gov");
      src.href = bill.url;
      src.target = "_blank";
      src.rel = "noopener";
      const parts = [make("h1", "disc-title", `${bill.label}: ${bill.title}`), make("p", "card-meta", sponsorLine(bill)), summaryBlock(bill)];
      const prov = provisionsBlock(bill);
      if (prov) parts.push(prov);
      parts.push(voteButtons(bill), src);
      body.replaceChildren(...parts);
      renderComments();
    }, status);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = $("comment-text").value.trim();
      if (!id || !text) return;
      const all = comments.all();
      (all[id] = all[id] || []).push({
        text,
        author: $("comment-anon").checked ? "Anonymous" : "Named (not verified)",
        at: new Date().toISOString(),
      });
      comments.save(all);
      $("comment-text").value = "";
      renderComments();
    });
  }

  function load(done, status) {
    fetch(DATA_URL, { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(done)
      .catch(() => {
        status.hidden = false;
        status.textContent = "Bill list did not load. Try again in a bit.";
      });
  }

  if ($("bill-list")) initBoard();
  else if ($("discussion")) initDiscussion();
})();
