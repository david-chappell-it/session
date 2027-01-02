import test from "node:test";
import assert from "node:assert/strict";
import { passwordProblem } from "../worker/index.js";

test("new passwords need 12 characters", () => {
  assert.match(passwordProblem("elevenchars"), /at least 12/);
  assert.equal(passwordProblem("twelve chars"), "");
});

test("no special characters or numbers are required", () => {
  assert.equal(passwordProblem("purple otter reads maps"), "");
  assert.equal(passwordProblem("aaaaaaaaaaaa"), "");
});
