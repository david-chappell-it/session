import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readBill, writeBill } from "../worker/private.js";

function d1() {
  const db = new DatabaseSync(":memory:");
  const prepare = (q) => {
    let args = [];
    const wrap = {
      bind: (...a) => ((args = a), wrap),
      run: async () => db.prepare(q).run(...args),
      all: async () => ({ results: db.prepare(q).all(...args) }),
      first: async () => db.prepare(q).get(...args) || null,
    };
    return wrap;
  };
  return { prepare, batch: async (list) => { for (const s of list) await s.run(); } };
}

test("saves, reads back and refuses bad input", async () => {
  const db = d1();
  await writeBill(db, "note", { bill: "HB0001", text: "test note" });
  await writeBill(db, "position", { bill: "HB0001", seat: "H1", stance: "maybe" });
  const got = await readBill(db, "HB0001");
  assert.equal(got.note, "test note");
  assert.equal(got.positions[0].stance, "maybe");
  assert.equal((await writeBill(db, "position", { bill: "HB0001", seat: "H1", stance: "lean-yes" })).status, 400);
  assert.equal((await readBill(db, "x'; --")).status, 400);
  await writeBill(db, "position", { bill: "HB0001", seat: "H1", stance: "" });
  assert.equal((await readBill(db, "HB0001")).positions.length, 0);
});

test("notes follow a bill when it gets its number", async () => {
  const db = d1();
  await writeBill(db, "note", { bill: "ABCDEFGHIJ", title: "Sample Amendments", text: "early" });
  assert.equal((await readBill(db, "HB0002", "Sample Amendments")).note, "early");
});

test("every House district has exactly one desk", () => {
  const block = /const DESKS = \[([\s\S]*?)\n  \];/.exec(readFileSync("docs/whip.js", "utf8"))[1];
  const districts = [...block.matchAll(/\[(\d+),/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  assert.deepEqual(districts, Array.from({ length: 75 }, (_, i) => i + 1));
});
