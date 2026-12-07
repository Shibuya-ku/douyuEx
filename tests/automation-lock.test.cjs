"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { acquireRunLock } = require("../automation/run-lock.cjs");
const { run } = require("../automation/daily-live-task.cjs");

const windowsOnly = { skip: process.platform !== "win32", timeout: 20000 };
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "douyuex-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function childLock(dir) {
  const code = `
    const { acquireRunLock } = require(process.argv[1]);
    process.on('message', async () => {
      try {
        await acquireRunLock(process.argv[2]);
        process.send({ status: 'acquired' });
      } catch (error) {
        process.send({ status: 'rejected', code: error.code });
      }
    });
    process.send({ status: 'ready' });
  `;
  return spawn(process.execPath, ["-e", code, require.resolve("../automation/run-lock.cjs"), dir], {
    windowsHide: true, stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

test("live owner is excluded and normal release removes its lock", windowsOnly, async t => {
  const dir = tempDir(t);
  const release = await acquireRunLock(dir);
  try {
    const original = fs.readFileSync(path.join(dir, "run.lock"), "utf8");
    await assert.rejects(acquireRunLock(dir), { code: "RUN_LOCK_BUSY" });
    assert.equal(fs.readFileSync(path.join(dir, "run.lock"), "utf8"), original);
  } finally { await release(); }
  assert.equal(fs.existsSync(path.join(dir, "run.lock")), false);
  await release();
});

test("legacy live PID and unreadable owner data are never reclaimed", windowsOnly, async t => {
  const dir = tempDir(t);
  const file = path.join(dir, "run.lock");
  fs.writeFileSync(file, String(process.pid));
  await assert.rejects(acquireRunLock(dir), { code: "RUN_LOCK_BUSY" });
  assert.equal(fs.readFileSync(file, "utf8"), String(process.pid));
  for (const value of ["", "not-json", "0", "null", '{"pid":-1}']) {
    fs.writeFileSync(file, value);
    await assert.rejects(acquireRunLock(dir), /保留文件并停止/);
    assert.equal(fs.readFileSync(file, "utf8"), value);
  }
});

test("forced exit releases the OS lock; legacy stale recovery preserves action journals", windowsOnly, async t => {
  const dir = tempDir(t);
  const child = childLock(dir);
  t.after(() => stop(child));
  await once(child, "message");
  const started = once(child, "message");
  child.send("start");
  assert.equal((await started)[0].status, "acquired");
  const oldPid = child.pid;
  await stop(child);
  assert.equal(fs.existsSync(path.join(dir, "run.lock")), true);
  const events = [];
  let release = await acquireRunLock(dir, event => events.push(event));
  await release();
  assert.ok(events.some(e => e.event === "stale_lock_recovered" && e.previousPid === oldPid));
  fs.writeFileSync(path.join(dir, "run.lock"), String(oldPid));
  const journal = path.join(dir, "2026-11-23-renew.json");
  fs.writeFileSync(journal, '{"status":"uncertain"}');
  release = await acquireRunLock(dir);
  await release();
  assert.equal(fs.readFileSync(journal, "utf8"), '{"status":"uncertain"}');
});

test("simultaneous recovery admits exactly one process", windowsOnly, async t => {
  const dir = tempDir(t);
  const previous = childLock(dir);
  t.after(() => stop(previous));
  await once(previous, "message");
  const started = once(previous, "message");
  previous.send("start");
  await started;
  await stop(previous);
  const children = Array.from({ length: 4 }, () => childLock(dir));
  t.after(async () => { await Promise.all(children.map(stop)); });
  await Promise.all(children.map(child => once(child, "message")));
  const outcomes = children.map(child => once(child, "message"));
  children.forEach(child => child.send("start"));
  const messages = (await Promise.all(outcomes)).map(result => result[0]);
  assert.equal(messages.filter(m => m.status === "acquired").length, 1);
  assert.equal(messages.filter(m => m.code === "RUN_LOCK_BUSY").length, 3);
  await Promise.all(children.map(stop));
});

test("browser startup failure still releases the runtime lock", windowsOnly, async t => {
  const dir = tempDir(t);
  await assert.rejects(run({ stateDir: dir, logDir: dir }, { playwrightModule: path.join(dir, "missing-playwright.cjs") }), /Cannot find module/);
  assert.equal(fs.existsSync(path.join(dir, "run.lock")), false);
  const release = await acquireRunLock(dir);
  await release();
});
