// Starter only. Comments live in localStorage until the API exists.
// See api/README.md for the planned accounts, votes and moderation endpoints.

const DATA_URL = new URL("data/bills_2027GS.json", document.currentScript.src).href;
const COMMENT_KEY = "bill-comments-v0";

const state = { bills: [], filter: "" };

const el = {
  list: document.getElementById("bill-list"),
  status: document.getElementById("status"),
  filter: document.getElementById("filter"),
  board: document.getElementById("bill-board"),
  view: document.getElementById("bill-view"),
  body: document.getElementById("bill-body"),
  form: document.getElementById("comment-form"),
  text: document.getElementById("comment-text"),
  anon: document.getElementById("comment-anon"),
  comments: document.getElementById("comment-list"),
};

function loadComments() {
  try {
    return JSON.parse(localStorage.getItem(COMMENT_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveComments(all) {
  localStorage.setItem(COMMENT_KEY, JSON.stringify(all));
}

function billCard(bill) {
  const li = document.createElement("li");
  li.className = "bill-row";
  const link = document.createElement("a");
  link.href = `#${bill.id}`;
  link.className = "bill-link";
  link.textContent = bill.label;
  const title = document.createElement("span");
  title.className = "bill-title";
  title.textContent = bill.title;
  const meta = document.createElement("span");
  meta.className = "bill-meta";
  meta.textContent = bill.sponsor || "No sponsor listed";
  li.append(link, title, meta);
  return li;
}

function renderList() {
  const q = state.filter.trim().toLowerCase();
  const shown = state.bills.filter((b) =>
    !q || [b.label, b.title, b.sponsor].join(" ").toLowerCase().includes(q)
  );
  el.list.replaceChildren(...shown.map(billCard));
  el.status.hidden = shown.length > 0;
  el.status.textContent = shown.length ? "" : "No bills match that filter.";
}

function renderBill(bill) {
  const h = document.createElement("h2");
  h.textContent = `${bill.label}: ${bill.title}`;
  const sponsor = document.createElement("p");
  sponsor.className = "bill-meta";
  sponsor.textContent = bill.sponsor || "No sponsor listed";
  const summary = document.createElement("p");
  summary.className = "summary";
  summary.textContent = bill.summary || "No summary yet.";
  const source = document.createElement("a");
  source.href = bill.url;
  source.textContent = "Full bill text on le.utah.gov";
  el.body.replaceChildren(h, sponsor, summary, source);
  renderComments(bill.id);
}

function renderComments(billId) {
  const items = (loadComments()[billId] || []).map((c) => {
    const li = document.createElement("li");
    li.className = "comment";
    const who = document.createElement("span");
    who.className = "comment-who";
    who.textContent = `${c.author} · ${c.stance || "no vote"}`;
    const body = document.createElement("p");
    body.textContent = c.text;
    li.append(who, body);
    return li;
  });
  el.comments.replaceChildren(...items);
}

function route() {
  const id = decodeURIComponent(location.hash.slice(1));
  const bill = state.bills.find((b) => b.id === id);
  el.board.hidden = !!bill;
  el.view.hidden = !bill;
  if (bill) {
    renderBill(bill);
    el.form.dataset.bill = bill.id;
  }
}

el.form.addEventListener("submit", (e) => {
  e.preventDefault();
  const billId = el.form.dataset.bill;
  const text = el.text.value.trim();
  if (!billId || !text) return;
  const stance = document.querySelector('input[name="stance"]:checked')?.value || "";
  const all = loadComments();
  all[billId] = all[billId] || [];
  all[billId].push({
    text,
    stance,
    author: el.anon.checked ? "Anonymous" : "Named (not verified)",
    at: new Date().toISOString(),
  });
  saveComments(all);
  el.text.value = "";
  renderComments(billId);
});

el.filter.addEventListener("input", (e) => {
  state.filter = e.target.value;
  renderList();
});

window.addEventListener("hashchange", route);

fetch(DATA_URL, { cache: "no-store" })
  .then((r) => {
    if (!r.ok) throw new Error(r.status);
    return r.json();
  })
  .then((data) => {
    state.bills = data.bills;
    renderList();
    route();
  })
  .catch(() => {
    el.status.hidden = false;
    el.status.textContent = "Bill list did not load. Try again in a bit.";
  });
