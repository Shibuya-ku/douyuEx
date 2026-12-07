"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseGiftBalance, distributeWeighted } = require("../automation/daily-live-task.cjs");

const bag = list => ({ error: 0, data: { list } });
const stick = (id, count, expiry = {}) => ({ id, count, isValuable: 0, ...expiry });

test("all remaining free sticks are allocated by multiplier regardless of expiry metadata", async () => {
  const balances = [
    bag([stick(268, 7, { expire_time: "2099-12-31" }), stick(2358, 5), { id: 99, count: 50, isValuable: 1 }]),
    bag([stick(268, 6, { expire_time: "2099-12-31" }), stick(2358, 5, { expire_time: "unknown" })]),
  ];
  const aliases = ["6657", "12306", "3487376", "3168536"];
  const multipliers = [1, 2, 1, 1];
  const sends = [];
  const events = [];
  let reads = 0;
  const page = { evaluate: async () => balances[reads++] };
  await distributeWeighted(page, {}, { roomIds: aliases }, "6657", event => events.push(event), {
    readMultiplier: async (_, alias) => ({ roomId: alias, multiplier: multipliers[aliases.indexOf(alias)] }),
    send: async (_, giftId, amount, roomId) => sends.push({ giftId, amount, roomId }),
    wait: async () => {},
  });

  assert.equal(reads, 2);
  assert.deepEqual(events.find(event => event.event === "allocation").allocation.map(room => room.amount), [2, 5, 2, 2]);
  assert.deepEqual(sends, [
    { giftId: 268, amount: 2, roomId: "6657" },
    { giftId: 268, amount: 4, roomId: "12306" },
    { giftId: 2358, amount: 1, roomId: "12306" },
    { giftId: 2358, amount: 2, roomId: "3487376" },
    { giftId: 2358, amount: 2, roomId: "3168536" },
  ]);
  assert.equal(sends.reduce((total, item) => total + item.amount, 0), 11);
  assert.ok(events.some(event => event.event === "distribution_complete" && event.total === 11));
  assert.deepEqual(parseGiftBalance(balances[0]), [{ id: 268, count: 7 }, { id: 2358, count: 5 }]);
});

test("empty backpack skips multiplier pages and gift sending", async () => {
  const events = [];
  let reads = 0;
  await distributeWeighted({ evaluate: async () => { reads++; return bag([]); } }, {}, { roomIds: ["6657"] }, "6657", event => events.push(event), {
    readMultiplier: async () => assert.fail("No multiplier pages should open"),
    send: async () => assert.fail("No gifts should be sent"),
  });
  assert.equal(reads, 1);
  assert.ok(events.some(event => event.event === "distribution_empty"));
  assert.ok(!events.some(event => event.event === "distribution_complete"));
});

test("balance disappearing during multiplier checks sends nothing", async () => {
  const balances = [bag([stick(268, 3)]), bag([])];
  const events = [];
  await distributeWeighted({ evaluate: async () => balances.shift() }, {}, { roomIds: ["6657"] }, "6657", event => events.push(event), {
    readMultiplier: async () => ({ roomId: "6657", multiplier: 1 }),
    send: async () => assert.fail("No gifts should be sent"),
  });
  assert.ok(events.some(event => event.event === "distribution_empty"));
  assert.ok(!events.some(event => event.event === "allocation"));
});

test("unconfirmed gift response stops the distribution", async () => {
  const response = bag([stick(268, 4, { expire_time: "2099-12-31" })]);
  let sends = 0;
  const events = [];
  await assert.rejects(() => distributeWeighted({ evaluate: async () => response }, {}, { roomIds: ["6657", "12306"] }, "6657", event => events.push(event), {
    readMultiplier: async (_, alias) => ({ roomId: alias, multiplier: 1 }),
    send: async () => { sends++; throw new Error("赠送回执未确认"); },
    wait: async () => {},
  }), /赠送回执未确认/);
  assert.equal(sends, 1);
  assert.ok(!events.some(event => event.event === "distribution_complete"));
});
