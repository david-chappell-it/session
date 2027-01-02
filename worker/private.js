// David's private notes and whip counts. They sit in their own D1 database
// (binding NOTES), and only a fresh sign-in by an account holding private.notes
// reaches them. Nothing here is sent to the AI search or to anyone else.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS notes (bill TEXT PRIMARY KEY, text TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS positions (
     bill TEXT NOT NULL, seat TEXT NOT NULL, stance TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL, PRIMARY KEY (bill, seat))`,
  `CREATE TABLE IF NOT EXISTS titles (bill TEXT PRIMARY KEY, title TEXT NOT NULL)`,
];

const STANCES = ["yes", "no", "maybe"];
// a numbered bill, or the ten letters of one not released yet
const BILL = /^([A-Z]{2,4}\d{4}|[A-Z]{10})$/;
const SEAT = /^[HS]\d{1,2}$/;

const ready = new WeakMap();
function setup(db) {
  if (!ready.has(db)) ready.set(db, db.batch(SCHEMA.map((s) => db.prepare(s))).catch((e) => { ready.delete(db); throw e; }));
  return ready.get(db);
}

// Notes made before a bill had a number follow it over, matched on the exact title
async function adopt(db, bill, title) {
  if (!title || !/\d/.test(bill)) return;
  if (await db.prepare("SELECT 1 FROM titles WHERE bill = ?1").bind(bill).first()) return;
  const old = await db.prepare("SELECT bill FROM titles WHERE title = ?1 AND length(bill) = 10").bind(title).first();
  if (!old) return;
  await db.batch(["notes", "positions", "titles"].map((t) => db.prepare(`UPDATE ${t} SET bill = ?1 WHERE bill = ?2`).bind(bill, old.bill)));
}

export async function readBill(db, bill, title) {
  if (!BILL.test(bill)) return { error: "Bad bill id.", status: 400 };
  await setup(db);
  await adopt(db, bill, String(title || "").slice(0, 200));
  const note = await db.prepare("SELECT text FROM notes WHERE bill = ?1").bind(bill).first();
  const { results } = await db.prepare("SELECT seat, stance, note FROM positions WHERE bill = ?1").bind(bill).all();
  return { note: note ? note.text : "", positions: results };
}

// Which bills have a note, for sorting them to the top
export async function notedBills(db) {
  await setup(db);
  const { results } = await db.prepare("SELECT bill FROM notes").bind().all();
  return { bills: results.map((r) => r.bill) };
}

export async function writeBill(db, kind, body) {
  const bill = String(body.bill || "");
  if (!BILL.test(bill)) return { error: "Bad request.", status: 400 };
  await setup(db);
  const now = new Date().toISOString();
  if (kind === "note") {
    if (typeof body.text !== "string" || body.text.length > 20000) return { error: "Notes are limited to 20,000 characters.", status: 400 };
    if (body.text) {
      await db.prepare(`INSERT INTO notes (bill, text, updated_at) VALUES (?1, ?2, ?3)
        ON CONFLICT (bill) DO UPDATE SET text = ?2, updated_at = ?3`).bind(bill, body.text, now).run();
    } else {
      await db.prepare("DELETE FROM notes WHERE bill = ?1").bind(bill).run();
    }
  } else {
    const seat = String(body.seat || ""), stance = String(body.stance || ""), note = String(body.note || "").slice(0, 500);
    if (!SEAT.test(seat) || (stance && !STANCES.includes(stance))) return { error: "Bad request.", status: 400 };
    if (stance || note) {
      await db.prepare(`INSERT INTO positions (bill, seat, stance, note, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT (bill, seat) DO UPDATE SET stance = ?3, note = ?4, updated_at = ?5`).bind(bill, seat, stance, note, now).run();
    } else {
      await db.prepare("DELETE FROM positions WHERE bill = ?1 AND seat = ?2").bind(bill, seat).run();
    }
  }
  const title = String(body.title || "").slice(0, 200);
  if (title) await db.prepare("INSERT INTO titles (bill, title) VALUES (?1, ?2) ON CONFLICT (bill) DO UPDATE SET title = ?2").bind(bill, title).run();
  return { ok: true };
}
