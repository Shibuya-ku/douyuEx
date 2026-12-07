"use strict";

const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { createHash, randomUUID } = require("node:crypto");

// Windows releases this named pipe even if Node is killed before finally runs.
// Hold it throughout recovery and execution so concurrent starters cannot both
// delete a stale file and enter the browser workflow.
async function acquireRunLock(stateDir, logger = () => {}) {
  if (process.platform !== "win32") throw new Error("每日观看任务的运行锁需要 Windows 命名管道");
  fs.mkdirSync(stateDir, { recursive: true });
  const canonicalDir = fs.realpathSync.native(stateDir).toLowerCase();
  const key = createHash("sha256").update(canonicalDir).digest("hex");
  const pipe = `\\\\.\\pipe\\douyuex-daily-${key}`;
  const server = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once("error", error => {
      if (error.code === "EADDRINUSE") {
        error = new Error("已有自动化进程持有运行锁，本次不启动", { cause: error });
        error.code = "RUN_LOCK_BUSY";
      }
      reject(error);
    });
    server.listen(pipe, resolve);
  });
  server.unref();

  const lockPath = path.join(stateDir, "run.lock");
  const token = randomUUID();
  let owned = false;
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      if (owned) {
        try {
          const current = JSON.parse(fs.readFileSync(lockPath, "utf8"));
          if (current.token === token) fs.unlinkSync(lockPath);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };

  try {
    let previous;
    try { previous = fs.readFileSync(lockPath, "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    let previousPid;
    let ownerDead = false;
    if (previous !== undefined) {
      let record;
      try { record = JSON.parse(previous); }
      catch { throw new Error("运行锁内容损坏，无法确认原进程；保留文件并停止"); }
      // Older versions wrote only a decimal PID.
      previousPid = typeof record === "number" ? record : record?.pid;
      if (!Number.isSafeInteger(previousPid) || previousPid <= 0) throw new Error("运行锁进程编号无效，保留文件并停止");
      try {
        process.kill(previousPid, 0);
      } catch (error) {
        // EPERM and other unknown states must never be treated as a dead owner.
        if (error.code !== "ESRCH") throw error;
        ownerDead = true;
      }
      if (!ownerDead) {
        const error = new Error(`运行锁所属进程 ${previousPid} 仍在运行，本次不启动`);
        error.code = "RUN_LOCK_BUSY";
        throw error;
      }
    }
    // Write first, then atomically replace the diagnostic file. A crash cannot
    // leave a half-written run.lock. Daily action journals are never touched.
    const pending = `${lockPath}.${token}.tmp`;
    try {
      fs.writeFileSync(pending, JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() }), { flag: "wx" });
      fs.renameSync(pending, lockPath);
      owned = true;
    } finally {
      fs.rmSync(pending, { force: true });
    }
    if (previousPid) logger({ event: "stale_lock_recovered", previousPid });
    logger({ event: "run_lock_acquired", pid: process.pid });
    return release;
  } catch (error) {
    await release();
    throw error;
  }
}

module.exports = { acquireRunLock };
