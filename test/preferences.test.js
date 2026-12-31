import test from "node:test";
import assert from "node:assert/strict";
import { shapeComment, cleanEmail, cleanRecoveryEmail, cleanTopics, generateTrailPass } from "../worker/index.js";
import { wordlist } from "@scure/bip39/wordlists/english.js";

const row = { id: 1, parent: null, voter: "user:7", name: "Summer", text: "hi", house: 56, senate: 24, created_at: "2027-01-02 10:00:00", vote: "yea" };

test("hidden parts never leave the server, even to their author", () => {
  const c = shapeComment({ ...row, hide_name: true, hide_house: true, hide_senate: true, vote_hidden: true }, 7);
  assert.deepEqual([c.name, c.house, c.senate, c.vote], ["Anonymous", null, null, null]);
  assert.deepEqual(c.hides, { name: true, house: true, senate: true });
});

test("only the author is told what was hidden", () => {
  const c = shapeComment({ ...row, hide_name: true }, 8);
  assert.equal(c.hides, undefined);
  assert.equal(c.house, 56);
});

test("email and topics are checked", () => {
  assert.equal(cleanEmail(" a@b.co "), "a@b.co");
  assert.equal(cleanEmail("a@b"), "");
  assert.equal(cleanRecoveryEmail(" A@B.Co "), "a@b.co");
  assert.equal(cleanRecoveryEmail("not an email"), "");
  assert.deepEqual(cleanTopics(["guns", "nope", "schools"]), ["schools", "guns"]);
});

test("trail passes use four words selected from a 2,048-word list", () => {
  assert.equal(wordlist.length, 2048);
  const words = generateTrailPass().split("-");
  assert.equal(words.length, 4);
  assert.ok(words.every((word) => wordlist.includes(word)));
});
