"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { openRoom, selectFirstLive, formatChineseLog } = require("../automation/daily-live-task.cjs");

const timeout = () => new Error("page.goto: net::ERR_CONNECTION_TIMED_OUT");
function fixture(outcomes, { connected = true, closeFails = false } = {}) {
  const pages = [], events = [], delays = [];
  const context = {
    browser: () => ({ isConnected: () => connected }),
    newPage: async () => {
      const outcome = outcomes[pages.length];
      const page = {
        closed: false, on() {}, isClosed() { return this.closed; },
        async close() { if (closeFails) throw new Error("cannot close tab"); this.closed = true; },
        async goto(url) {
          this.url = url;
          if (outcome instanceof Error) throw outcome;
          return { status: () => outcome?.status || 200 };
        },
        async waitForFunction() { if (outcome?.metadataError) throw outcome.metadataError; },
        async content() { return outcome?.html || 'window.$ROOM={"room_id":6979222,"show_status":1};'; },
      };
      pages.push(page);
      return page;
    },
  };
  return { context, pages, events, delays, logger: e => events.push(e), options: {
    wait: async delay => { assert.ok(pages.at(-1).closed); delays.push(delay); },
  } };
}

test("connection timeouts recover on a fresh third tab after bounded backoff", async () => {
  const f = fixture([timeout(), timeout(), {}]);
  const result = await openRoom(f.context, "6657", f.logger, f.options);
  assert.equal(result.roomId, "6979222");
  assert.equal(result.live, true);
  assert.deepEqual(f.delays, [15000, 30000]);
  assert.deepEqual(f.pages.map(p => p.closed), [true, true, false]);
  assert.ok(f.pages.every(p => p.url === "https://www.douyu.com/6657"));
  assert.deepEqual(f.events.map(e => e.event), ["room_open_retry", "room_open_retry", "room_open_recovered"]);
  assert.match(formatChineseLog(f.events[0]), /第 1\/3 次失败.*15 秒后重试/);
});

test("persistent failure stops at three attempts and closes every failed tab", async () => {
  const errors = [timeout(), timeout(), timeout()];
  const f = fixture(errors);
  await assert.rejects(openRoom(f.context, "6657", f.logger, f.options), error => error === errors[2]);
  assert.equal(f.pages.length, 3);
  assert.ok(f.pages.every(p => p.closed));
  assert.deepEqual(f.delays, [15000, 30000]);
  assert.equal(f.events.at(-1).event, "room_open_failed");
});

test("temporary HTTP and metadata timeouts recover, permanent failures do not", async () => {
  for (const status of [408, 502, 503, 504]) {
    const f = fixture([{ status }, {}]);
    await openRoom(f.context, "6657", f.logger, f.options);
    assert.equal(f.pages.length, 2);
  }
  const metadataError = Object.assign(new Error("metadata wait timed out"), { name: "TimeoutError" });
  const f = fixture([{ metadataError }, {}]);
  await openRoom(f.context, "6657", f.logger, f.options);
  assert.equal(f.pages.length, 2);
  for (const outcome of [{ status: 403 }, { status: 404 }, { status: 429 }, { html: "invalid room metadata" }, new Error("net::ERR_CERT_AUTHORITY_INVALID")]) {
    const f = fixture([outcome]);
    await assert.rejects(openRoom(f.context, "6657", f.logger, f.options));
    assert.equal(f.pages.length, 1);
    assert.equal(f.pages[0].closed, true);
    assert.deepEqual(f.delays, []);
  }
});

test("browser disconnection or failed tab cleanup does not launch more pages", async () => {
  for (const options of [{ connected: false }, { closeFails: true }]) {
    const f = fixture([timeout()], options);
    await assert.rejects(openRoom(f.context, "6657", f.logger, f.options), /ERR_CONNECTION_TIMED_OUT/);
    assert.equal(f.pages.length, 1);
    assert.deepEqual(f.delays, []);
  }
});

test("unknown room state aborts selection without treating it as offline", async () => {
  const f = fixture([{ status: 403 }, {}]);
  await assert.rejects(selectFirstLive(f.context, ["6657", "12306"], f.logger), /HTTP 403/);
  assert.equal(f.pages.length, 1);
  assert.ok(!f.events.some(e => ["room_probe", "fallback_room"].includes(e.event)));
});
