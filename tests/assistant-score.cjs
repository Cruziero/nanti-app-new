const assert = require("node:assert/strict");
const { test } = require("node:test");
const { scoreResult } = require("./assistant-live-eval.cjs");
const { total, fixtures } = require("./assistant-live-eval-fixtures.json");

const invoice = fixtures.find((f) => f.id === "invoice-corrected-wib");
const cancelled = fixtures.find((f) => f.id === "invoice-cancelled");
const task = {
  title: "Kirim invoice ke Bu Sari",
  kind: "task",
  who: "user",
  whenParsed: "2031-01-15",
  dueTime: "14:30",
};
const score = (...items) => scoreResult(invoice, { mode: "create", items });

test("68 distinct fixtures with explicit creation counts and critical invoice checks", () => {
  assert.equal(total, 68);
  assert.equal(fixtures.length, total);
  assert.equal(new Set(fixtures.map((f) => f.id)).size, total);
  for (const { expect } of fixtures) {
    if (expect.mode === "create") assert.equal(expect.exactItems, 1);
    assert.equal(expect.minItems, undefined);
  }
  assert.ok(invoice.critical && cancelled.critical);
});

test("one revised task, canonical owner and absolute WIB deadline", () => {
  assert.deepEqual(score(task), []);
  assert.deepEqual(score({ ...task, who: " Saya ", dueTime: "14.30 WIB" }), []);
  assert.deepEqual(score({ ...task, whenParsed: null, dueTime: null, when: "15 Januari 2031 jam 14.30 WIB" }), []);
});

test("duplicates and missing tasks fail even when the title matches", () => {
  for (const items of [[], [task, task], [{ ...task, dueTime: "09:00" }, task]]) {
    assert.match(score(...items).join(), /exactly 1/);
  }
});

test("reject incorrect owners, dates, stale clocks and conflicting output", () => {
  for (const patch of [
    { who: "Bu Sari" }, { who: "user lain" }, { who: null },
    { whenParsed: "2031-01-16" }, { whenParsed: null },
    { dueTime: "09:00" }, { dueTime: null }, { dueTime: "14:30 WITA" },
    { when: "14:30 atau 09:00" }, { when: "jam 09:00 WIB" }, { when: "14.30 WIT" },
    { when: "16 Januari 2031 jam 14.30 WIB" },
    { when: "jam 14.30 WIB", dueTime: null },
    { kind: "waiting" }, { title: "Kirim proposal" },
  ]) assert.ok(score({ ...task, ...patch }).length, JSON.stringify(patch));
});

test("a cancelled obligation requires an explicit empty array and no action", () => {
  const check = (items, mode = "answer") => scoreResult(cancelled, { mode, items });
  assert.deepEqual(check([]), []);
  assert.match(check([task]).join(), /exactly 0/);
  assert.ok(check(undefined).length);
  assert.ok(check([], "create").length);
});
