"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { finishWatching, onceAction } = require("../automation/daily-live-task.cjs");

test("closing sign-in starts after distribution, waits for feedback, and has its own daily journal", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "douyuex-exit-sign-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const day = "2026-11-24";
  for (const name of ["sign", "renew", "barrage", "distribution"]) {
    await onceAction(dir, `${day}-${name}`, async () => {});
  }
  const before = fs.readdirSync(dir).map(name => [name, fs.readFileSync(path.join(dir, name), "utf8")]);
  const order = [];
  let signedAt;
  const args = {
    watchOnly: false, deadline: 123, page: {}, logger: event => order.push(event.event),
    step: (name, action) => onceAction(dir, `${day}-${name}`, action),
  };
  const deps = {
    sign: async () => { signedAt = Date.now(); order.push("click"); },
    wait: async target => {
      assert.ok(target >= signedAt + 60000);
      order.push("feedback_done");
    },
  };
  await finishWatching(args, deps);
  assert.deepEqual(order, ["click", "sign_exit_wait", "feedback_done"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${day}-sign_exit.json`))).status, "completed");
  for (const [name, contents] of before) assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), contents);
  await assert.rejects(finishWatching(args, { ...deps, wait: async () => {} }), { code: "EEXIST" });
  assert.equal(order.filter(value => value === "click").length, 1);
});

test("watch-only mode ends without sign-in or feedback delay", async () => {
  const waits = [];
  await finishWatching({ watchOnly: true, deadline: 456, page: {}, step: () => assert.fail("unexpected sign-in"), logger: () => {} }, {
    wait: async target => waits.push(target), sign: () => assert.fail("unexpected click"),
  });
  assert.deepEqual(waits, [456]);
});

test("failed closing sign-in stays uncertain and is not repeated", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "douyuex-exit-failure-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clicks = 0;
  const args = { watchOnly: false, deadline: 0, page: {}, logger: () => {}, step: (name, action) => onceAction(dir, name, action) };
  const deps = { wait: async () => {}, sign: async () => { clicks++; throw new Error("click outcome unknown"); } };
  await assert.rejects(finishWatching(args, deps), /click outcome unknown/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "sign_exit.json"))).status, "uncertain");
  await assert.rejects(finishWatching(args, deps), { code: "EEXIST" });
  assert.equal(clicks, 1);
});
