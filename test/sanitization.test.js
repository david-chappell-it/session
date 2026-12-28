import test from "node:test";
import assert from "node:assert/strict";

import {
  sanitizeCommentText,
  sanitizeCommentName,
  commenterName,
} from "../worker/index.js";

test("sanitizeCommentText maps HTML angle brackets to full-width characters", () => {
  assert.equal(
    sanitizeCommentText("<script>alert('xss')</script>"),
    "＜script＞alert('xss')＜/script＞",
  );
});

test("sanitizeCommentText removes control and bidirectional characters", () => {
  assert.equal(
    sanitizeCommentText("Hello\u0000\u202Eworld\u0007"),
    "Helloworld",
  );
});

test("sanitizeCommentText normalizes line endings and trims whitespace", () => {
  assert.equal(
    sanitizeCommentText("  first\r\nsecond\rthird  "),
    "first\nsecond\nthird",
  );
});

test("sanitizeCommentText rejects null input and enforces the length limit", () => {
  assert.equal(sanitizeCommentText(null), "");
  assert.equal(sanitizeCommentText("x".repeat(2100)).length, 2000);
});

test("sanitizeCommentText leaves SQL-looking text harmless because it is a parameter", () => {
  assert.equal(
    sanitizeCommentText("Robert'); DROP TABLE comments;--"),
    "Robert'); DROP TABLE comments;--",
  );
});

test("sanitizeCommentName removes markup, controls, and excess whitespace", () => {
  assert.equal(
    sanitizeCommentName("  <b>Jane\u0000  Doe</b>  "),
    "bJane Doe/b",
  );
});

test("sanitizeCommentName enforces the length limit", () => {
  assert.equal(sanitizeCommentName("A".repeat(50)), "A".repeat(40));
});

test("commenterName protects reserved and representative identities", () => {
  assert.equal(commenterName("Rep. Nobody"), "Anonymous");
  assert.equal(commenterName("David Chappell"), "Anonymous");
  assert.equal(commenterName("d4u"), "Anonymous");
  assert.equal(commenterName("  Jane   Doe  "), "Jane Doe");
  assert.equal(commenterName(""), "Anonymous");
});
