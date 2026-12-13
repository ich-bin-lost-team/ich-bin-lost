const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { io } = require("socket.io-client");

const publicOrigin = "https://lost.uni.example";

test("parallel rooms keep feedback separate and reports survive a restart", { timeout: 15000 }, async (t) => {
  const instance = await testServer(t);
  const token = await instance.login();
  const first = await instance.create(token, "Interaktion");
  const second = await instance.create(token, "Programmieren");
  assert.notEqual(first.code, second.code);
  assert.equal((await instance.request(`/api/session/qr.svg?session=${first.code}`)).status, 200);
  assert.equal((await instance.request("/api/lecturer/sessions")).status, 401);
  assert.equal((await instance.request("/api/lectures")).status, 401);

  const teacher = await instance.connect({ role: "lecturer", token });
  const firstDashboard = once(teacher, "lecturer:update");
  teacher.emit("session:watch", first.id);
  const [snapshot] = await firstDashboard;
  assert.equal(snapshot.joinUrl, `${publicOrigin}/?session=${first.code}`);

  const clientId = randomUUID();
  const student = await instance.connect({ role: "student", code: first.code, clientId }, ["websocket"]);
  const otherStudent = await instance.connect({ role: "student", code: second.code, clientId }, ["polling"]);
  const [studentSummary] = await once(otherStudent, "student:update");
  assert.deepEqual(Object.keys(studentSummary).sort(), [
    "averageLost", "connectedStudents", "courseName", "recentLostCount", "sessionCode"
  ]);
  assert.equal(studentSummary.courseName, second.courseName);
  assert.equal(studentSummary.averageLost, 0);

  const payload = {
    id: randomUUID(), categoryId: "pace", level: 8, slide: 7, comment: "Synthetischer Kommentar"
  };
  const update = eventMatching(teacher, "lecturer:update", (entry) => entry.totalSignals === 1);
  assert.deepEqual(await student.timeout(2000).emitWithAck("student:submit", payload), { ok: true });
  assert.deepEqual(await student.timeout(2000).emitWithAck("student:submit", payload), { ok: true });
  const result = await update;
  assert.equal(result.liveFeedback[0].commentLabel, payload.comment);
  assert.equal(result.averageLost, 8);

  await instance.restart();
  const newToken = await instance.login();
  const rooms = await instance.request("/api/lecturer/sessions", { token: newToken }).then((response) => response.json());
  assert.deepEqual(new Set(rooms.map(({ code }) => code)), new Set([first.code, second.code]));
  assert.equal((await instance.request("/api/lecturer/sessions", { token })).status, 401);
  const reconnected = await instance.connect({ role: "student", code: first.code, clientId });
  assert.deepEqual(await reconnected.timeout(2000).emitWithAck("student:submit", payload), { ok: true });
  const ended = once(reconnected, "session:ended");
  assert.equal((await instance.request(`/api/lecturer/sessions/${first.id}/end`, { method: "POST", token: newToken })).status, 204);
  await ended;
  assert.equal((await instance.request(`/api/session/qr.svg?session=${first.code}`)).status, 404);
  await assert.rejects(instance.connect({ role: "student", code: first.code, clientId }), /session_unavailable/);
  const remaining = await instance.request("/api/lecturer/sessions", { token: newToken }).then((response) => response.json());
  assert.deepEqual(remaining.map(({ id }) => id), [second.id]);

  await instance.restart();
  const finalToken = await instance.login();
  const archive = await instance.request("/api/lectures", { token: finalToken }).then((response) => response.json());
  assert.deepEqual(archive.lectures.map(({ id, totalSignals }) => [id, totalSignals]), [[first.id, 1]]);
  const exportResponse = await instance.request(`/api/lectures/export?lectureId=${first.id}`, { token: finalToken });
  assert.equal(exportResponse.status, 200);
  const csv = await exportResponse.text();
  assert.match(csv, /"Interaktion".*"Zu schnell";"8";"7";"Synthetischer Kommentar"/);
  assert.equal(csv.match(/Synthetischer Kommentar/g).length, 1);
});

test("the archive imports legacy lectures once and exports beyond its first page", { timeout: 15000 }, async (t) => {
  const history = {
    history: [{
      id: randomUUID(), courseName: "Ältere Vorlesung", threshold: 4,
      startedAt: "2026-04-01T10:00:00.000Z", endedAt: "2026-04-01T11:00:00.000Z",
      submissions: [{
        clientId: randomUUID(), id: randomUUID(), categoryId: "concept", level: 4,
        slide: null, comment: "Archivtest", createdAt: "2026-04-01T10:05:00.000Z"
      }]
    }]
  };
  const instance = await testServer(t, history);
  const token = await instance.login();
  for (let index = 1; index <= 9; index++) {
    const room = await instance.create(token, `Vorlesung ${index}`);
    const ended = await instance.request(`/api/lecturer/sessions/${room.id}/end`, { method: "POST", token });
    assert.equal(ended.status, 204);
  }
  await instance.restart();
  const nextToken = await instance.login();
  const firstPage = await instance.request("/api/lectures", { token: nextToken }).then((response) => response.json());
  const secondPage = await instance.request("/api/lectures?page=2", { token: nextToken }).then((response) => response.json());
  assert.equal(firstPage.lectures.length, 8);
  assert.equal(firstPage.hasNext, true);
  assert.equal(secondPage.lectures.length, 2);
  assert.equal(secondPage.lectures[1].totalSignals, 1);
  assert.equal(secondPage.hasNext, false);
  const csv = await instance.request("/api/lectures/export", { token: nextToken }).then((response) => response.text());
  assert.equal(csv.trim().split("\r\n").length, 11);
  assert.match(csv, /Ältere Vorlesung.*Archivtest/);
});

function eventMatching(socket, event, matches) {
  return new Promise((resolve) => {
    function listener(data) {
      if (!matches(data)) return;
      socket.off(event, listener);
      resolve(data);
    }
    socket.on(event, listener);
  });
}

async function testServer(t, legacyHistory) {
  const directory = mkdtempSync(path.join(tmpdir(), "lost-test-"));
  const env = {
    ...process.env, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production",
    LECTURER_PASSWORD: randomUUID(), PUBLIC_ORIGIN: publicOrigin, DATA_DIR: directory,
    LEGACY_HISTORY_FILE: ""
  };
  if (legacyHistory) {
    env.LEGACY_HISTORY_FILE = path.join(directory, "legacy.json");
    writeFileSync(env.LEGACY_HISTORY_FILE, JSON.stringify(legacyHistory));
  }

  let base;
  let child;
  const sockets = new Set();
  async function stop() {
    for (const socket of sockets) socket.disconnect();
    sockets.clear();
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    rmSync(directory, { recursive: true, force: true });
  });

  async function start() {
    child = spawn(process.execPath, ["server.js"], { env, stdio: ["ignore", "pipe", "inherit"] });
    base = await new Promise((resolve, reject) => {
      const onExit = (code) => reject(new Error(`Server exited (${code})`));
      child.once("exit", onExit);
      child.once("error", reject);
      child.stdout.once("data", (chunk) => {
        child.off("exit", onExit);
        const port = String(chunk).match(/127\.0\.0\.1:(\d+)/)?.[1];
        if (port) resolve(`http://127.0.0.1:${port}`);
        else reject(new Error("Server did not announce its listening port"));
      });
    });
  }

  function request(route, { method = "GET", token, body } = {}) {
    return fetch(base + route, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body && JSON.stringify(body)
    });
  }

  await start();
  return {
    request,
    async restart() {
      await stop();
      await start();
    },
    async login() {
      const response = await request("/api/lecturer/login", { method: "POST", body: { password: env.LECTURER_PASSWORD } });
      assert.equal(response.status, 200);
      return (await response.json()).token;
    },
    async create(token, courseName) {
      const response = await request("/api/lecturer/sessions", { method: "POST", body: { courseName }, token });
      assert.equal(response.status, 201);
      return response.json();
    },
    connect(auth, transports) {
      const socket = io(base, { auth, transports, forceNew: true, reconnection: false, timeout: 2500 });
      sockets.add(socket);
      return new Promise((resolve, reject) => {
        socket.once("connect", () => resolve(socket));
        socket.once("connect_error", reject);
      });
    }
  };
}
