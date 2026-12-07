"use strict";

const { PacketDecoder } = require("./barrage-receipt.cjs");
const monitors = new WeakMap();

function watchTasks(list) {
  if (!Array.isArray(list)) throw new Error("观看任务接口未返回任务列表");
  return list.filter(task => /观看直播/.test(task.name || "")).map(task => ({
    taskId: task.taskId, name: task.name, cur: task.cur, max: task.max,
    taskStatus: task.taskStatus, prizeStatus: task.prizeStatus,
  }));
}

class WatchDiagnostics {
  constructor(page) {
    this.page = page;
    this.sent = 0; this.received = 0; this.lastReceivedAt = null;
    this.byteCount = null; this.logins = 0; this.authenticated = null;
    this.closed = 0; this.lastSocketError = null;
    this.nextCheckAt = 0; this.latest = null;
    page.on("websocket", socket => {
      const outgoing = new PacketDecoder(), incoming = new PacketDecoder();
      let gateway = false;
      socket.on("framesent", ({ payload }) => {
        for (const msg of outgoing.push(payload)) if (msg.type === "keeplive") {
          gateway = true; this.sent++;
          this.byteCount = /^\d+$/.test(msg.vbw || "") ? Number(msg.vbw) : null;
        }
      });
      socket.on("framereceived", ({ payload }) => {
        for (const msg of incoming.push(payload)) {
          if (msg.type === "keeplive") {
            gateway = true; this.received++; this.lastReceivedAt = Date.now();
          }
          // Only retain a boolean; never persist user IDs or authentication data.
          if (msg.type === "loginres" && /wsproxy\./.test(socket.url())) {
            this.logins++; this.authenticated = Number(msg.userid) > 0;
          }
          if (gateway && msg.type === "error") this.lastSocketError = String(msg.code || "unknown").slice(0, 30);
        }
      });
      socket.on("close", () => { if (gateway) this.closed++; });
    });
  }

  heartbeat() {
    return {
      sent: this.sent, received: this.received,
      lastAckSeconds: this.lastReceivedAt === null ? null : Math.round((Date.now() - this.lastReceivedAt) / 1000),
      byteCount: this.byteCount, logins: this.logins, authenticated: this.authenticated,
      closed: this.closed, errorCode: this.lastSocketError,
    };
  }

  async check(roomId, logger, { force = false, phase = "watching" } = {}) {
    if (!force && Date.now() < this.nextCheckAt) return this.latest;
    this.nextCheckAt = Date.now() + 5 * 60000;
    try {
      const request = this.page.context().request;
      const read = async url => {
        const response = await request.get(url, { timeout: 15000 });
        if (!response.ok()) throw new Error(`观看任务接口 HTTP ${response.status()}`);
        const result = await response.json();
        if (result.error !== 0) throw new Error(`观看任务接口错误码 ${result.error}`);
        return result;
      };
      const detail = await read(`https://www.douyu.com/japi/interactnc/web/userLevel/userLevelDetail?rid=${roomId}`);
      const ids = detail.data?.taskIds;
      if (!Array.isArray(ids) || !ids.length || ids.some(id => !/^\d+$/.test(String(id)))) throw new Error("观看任务编号缺失或无效");
      const result = await read("https://www.douyu.com/japi/tasksys/userLevelTask/getTaskStatus?taskIds=" + ids.join(","));
      const tasks = watchTasks(result.data?.list);
      this.latest = tasks;
      logger({ event: "watch_task_status", phase, roomId, tasks, gateway: this.heartbeat() });
      return tasks;
    } catch (error) {
      logger({ event: "watch_task_check_error", phase, roomId, error: error.message, gateway: this.heartbeat() });
      // A final failed query must not reuse an earlier result as final evidence.
      return null;
    }
  }
}

function attachWatchDiagnostics(page) {
  const monitor = new WatchDiagnostics(page);
  monitors.set(page, monitor);
  return monitor;
}

function watchTaskFailure(tasks) {
  if (!tasks) return "退出前无法查询服务端观看任务状态";
  const task = tasks.find(item => /观看直播\s*30\s*分钟/.test(item.name || ""));
  if (!task) return "服务端未返回观看直播30分钟任务，无法确认完成";
  if (Number(task.taskStatus) !== 1) return `观看直播30分钟任务未完成：服务端进度 ${task.cur}/${task.max}`;
  if (Number(task.prizeStatus) !== 1) return `观看直播30分钟任务已完成，但奖励未确认领取（prizeStatus=${task.prizeStatus}）`;
  return null;
}

module.exports = { attachWatchDiagnostics, getWatchDiagnostics: page => monitors.get(page), watchTasks, watchTaskFailure, WatchDiagnostics };
