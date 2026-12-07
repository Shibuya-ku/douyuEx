"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { WatchDiagnostics, watchTasks, watchTaskFailure } = require("../automation/watch-diagnostics.cjs");

const task = (extra = {}) => ({ taskId: 27025, name: "观看直播30分钟", cur: 5, max: 30, taskStatus: 0, prizeStatus: 0, ...extra });

test("watch progress preserves server completion and claim states without unrelated personal data", () => {
  assert.deepEqual(watchTasks([task({ uid: "private", token: "secret" }), { name: "登录斗鱼", token: "secret" }]), [task()]);
  assert.throws(() => watchTasks(null), /未返回任务列表/);
  assert.match(watchTaskFailure([task()]), /进度 5\/30/);
  assert.match(watchTaskFailure([task({ taskStatus: 1, cur: 30 })]), /奖励未确认领取/);
  assert.equal(watchTaskFailure([task({ taskStatus: 1, prizeStatus: 1, cur: 30 })]), null);
  assert.match(watchTaskFailure(null), /无法查询/);
  assert.match(watchTaskFailure([]), /未返回/);
});

test("gateway accounting separates watch heartbeats from barrage keepalives and strips auth fields", () => {
  const page = new EventEmitter(); const monitor = new WatchDiagnostics(page);
  const gateway = new EventEmitter(); gateway.url = () => "wss://wsproxy.douyu.com:6671/";
  const barrage = new EventEmitter(); barrage.url = () => "wss://danmuproxy.douyu.com:8503/";
  page.emit("websocket", gateway); page.emit("websocket", barrage);
  gateway.emit("framereceived", { payload: "type@=loginres/userid@=123/sessionid@=secret/" });
  gateway.emit("framesent", { payload: "type@=keeplive/vbw@=1024/kd@=secret/sign@=secret/" });
  gateway.emit("framereceived", { payload: "type@=keeplive/nonce@=secret/" });
  barrage.emit("framesent", { payload: "type@=mrkl/" });
  barrage.emit("framereceived", { payload: "type@=mrkl/" });
  barrage.emit("close"); gateway.emit("close");
  const value = monitor.heartbeat();
  assert.equal(value.sent, 1); assert.equal(value.received, 1);
  assert.equal(value.byteCount, 1024); assert.equal(value.authenticated, true);
  assert.equal(value.closed, 1); assert.equal(value.logins, 1);
  assert.ok(value.lastAckSeconds >= 0);
  assert.doesNotMatch(JSON.stringify(value), /secret|sessionid|userid|nonce/);
});

test("read-only task queries throttle periodic checks but refresh the final state", async () => {
  const page = new EventEmitter(); const calls = [], events = []; let current = task();
  page.context = () => ({ request: { async get(url) {
    calls.push(url);
    return { ok: () => true, json: async () => ({ error: 0, data: url.includes("userLevelDetail") ? { taskIds: [27024, 27025] } : { list: [current] } }) };
  } } });
  const monitor = new WatchDiagnostics(page);
  const logger = e => events.push(e);
  assert.deepEqual(await monitor.check("12306", logger), [task()]);
  await monitor.check("12306", logger);
  assert.equal(calls.length, 2);
  current = task({ cur: 30, taskStatus: 1, prizeStatus: 1 });
  assert.equal(watchTaskFailure(await monitor.check("12306", logger, { force: true, phase: "before_exit" })), null);
  assert.equal(calls.length, 4);
  assert.equal(events.at(-1).phase, "before_exit");
  assert.ok(calls.every(url => !url.includes("getPrize")));
});

test("final query failures cannot reuse a previously successful snapshot", async () => {
  const page = new EventEmitter(); const events = []; let failed = false;
  page.context = () => ({ request: { async get(url) {
    if (failed) throw new Error("network unavailable");
    return { ok: () => true, json: async () => ({ error: 0, data: url.includes("userLevelDetail") ? { taskIds: [27025] } : { list: [task({ cur: 30, taskStatus: 1, prizeStatus: 1 })] } }) };
  } } });
  const monitor = new WatchDiagnostics(page);
  await monitor.check("12306", e => events.push(e));
  failed = true;
  const result = await monitor.check("12306", e => events.push(e), { force: true });
  assert.equal(result, null);
  assert.match(watchTaskFailure(result), /无法查询/);
  assert.equal(events.at(-1).event, "watch_task_check_error");
});

test("API errors and missing task IDs are reported as unavailable, not zero progress", async () => {
  for (const response of [
    { ok: () => false, status: () => 503 },
    { ok: () => true, json: async () => ({ error: 1 }) },
    { ok: () => true, json: async () => ({ error: 0, data: { taskIds: [] } }) },
  ]) {
    const page = new EventEmitter(); const events = [];
    page.context = () => ({ request: { get: async () => response } });
    const result = await new WatchDiagnostics(page).check("12306", e => events.push(e));
    assert.equal(result, null); assert.equal(events[0].event, "watch_task_check_error");
  }
});
