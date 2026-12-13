const express = require("express");
const http = require("node:http");
const path = require("node:path");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const QRCode = require("qrcode");
const { Server } = require("socket.io");
const { openStorage } = require("./storage");
const { QUESTION_CATEGORIES, buildChartData, buildLecturesCsv, getCategoryLabel, formatTime, formatDate } = require("./reports");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const PRODUCTION = process.env.NODE_ENV === "production";
const PASSWORD = process.env.LECTURER_PASSWORD;
const DEFAULT_COURSE = "Vorlesung";
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;
const ID_PATTERN = /^[a-f0-9-]{36}$/i;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LOGIN_WINDOW = 15 * 60 * 1000;
const LOGIN_LIFETIME = 12 * 60 * 60 * 1000;
const ARCHIVE_PAGE_SIZE = 8;
const RECENT_WINDOW = 10 * 60 * 1000;
const PUBLIC_ORIGIN = readPublicOrigin();

if (!PASSWORD || (PRODUCTION && PASSWORD.length < 12)) {
  throw new Error("LECTURER_PASSWORD fehlt oder hat im Produktionsbetrieb weniger als 12 Zeichen.");
}
if (PRODUCTION && !process.env.DATA_DIR) {
  throw new Error("DATA_DIR muss im Produktionsbetrieb auf ein dauerhaftes, beschreibbares Verzeichnis zeigen.");
}

const passwordDigest = digest(PASSWORD);
const storage = openStorage(
  path.resolve(process.env.DATA_DIR || ".runtime", "lectures.sqlite"),
  process.env.LEGACY_HISTORY_FILE
);
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 4096,
  allowRequest: (request, callback) => callback(null, originAllowed(request))
});
const logins = new Map();
const loginAttempts = new Map();
const connectedStudents = new Map();
const pendingUpdates = new Map();

app.disable("x-powered-by");
if (process.env.TRUST_PROXY) app.set("trust proxy", process.env.TRUST_PROXY);
app.use((_request, response, next) => {
  const socketOrigins = PUBLIC_ORIGIN ? PUBLIC_ORIGIN.replace(/^http/, "ws") : "ws: wss:";
  response.set({
    "Content-Security-Policy": `default-src 'self'; connect-src 'self' ${socketOrigins}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  });
  next();
});
app.use("/api", (request, response, next) => {
  response.set("Cache-Control", "no-store");
  if (!originAllowed(request)) return response.sendStatus(403);
  next();
});
app.use(express.json({ limit: "4kb" }));

for (const [url, filename] of [["/", "index.html"], ["/style.css", "style.css"], ["/script.js", "script.js"]]) {
  app.get(url, (_request, response) => response.sendFile(path.join(__dirname, filename)));
}

app.get("/healthz", (_request, response) => {
  storage.active.get();
  response.type("text").send("ok");
});

app.get("/api/session/qr.svg", async (request, response) => {
  const code = normalizedCode(request.query.session);
  if (!CODE_PATTERN.test(code) || !storage.join.get(code)) return response.sendStatus(404);
  const image = await QRCode.toString(joinUrl(request, code), { type: "svg", margin: 4, width: 280 });
  response.type("image/svg+xml").send(image);
});

app.post("/api/lecturer/login", (request, response) => {
  const address = request.ip;
  const now = Date.now();
  const attempts = loginAttempts.get(address);
  if (attempts?.until > now && attempts.count >= 12) {
    response.set("Retry-After", String(Math.ceil((attempts.until - now) / 1000)));
    return response.sendStatus(429);
  }
  const password = request.body?.password;
  if (typeof password !== "string" || !crypto.timingSafeEqual(digest(password), passwordDigest)) {
    const window = attempts?.until > now ? attempts : { until: now + LOGIN_WINDOW, count: 0 };
    window.count += 1;
    loginAttempts.set(address, window);
    return response.sendStatus(401);
  }
  loginAttempts.delete(address);
  const token = crypto.randomBytes(32).toString("base64url");
  logins.set(token, setTimeout(() => revokeLogin(token), LOGIN_LIFETIME).unref());
  response.json({ token });
});

app.use(["/api/lecturer", "/api/lectures"], (request, response, next) => {
  const token = request.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!logins.has(token)) return response.sendStatus(401);
  response.locals.token = token;
  next();
});

app.post("/api/lecturer/logout", (_request, response) => {
  revokeLogin(response.locals.token);
  response.sendStatus(204);
});

app.get("/api/lecturer/sessions", (_request, response) => response.json(storage.active.all()));

app.post("/api/lecturer/sessions", (request, response) => {
  const id = crypto.randomUUID();
  const name = courseName(request.body?.courseName);
  const startedAt = new Date().toISOString();
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join("");
  } while (!storage.create.run(id, code, name, startedAt).changes);
  io.to("lecturers").emit("rooms:changed");
  response.status(201).json({ id, code, courseName: name, startedAt });
});

app.patch("/api/lecturer/sessions/:id", (request, response) => {
  const id = request.params.id;
  if (!storage.rename.run(courseName(request.body?.courseName), id).changes) return response.sendStatus(404);
  queueUpdate(id);
  io.to("lecturers").emit("rooms:changed");
  response.sendStatus(204);
});

app.post("/api/lecturer/sessions/:id/end", (request, response) => {
  const id = request.params.id;
  if (!storage.end.run(new Date().toISOString(), id).changes) return response.sendStatus(404);
  io.to(studentRoom(id)).emit("session:ended");
  io.in(studentRoom(id)).disconnectSockets();
  io.in(lecturerRoom(id)).socketsLeave(lecturerRoom(id));
  io.to("lecturers").emit("rooms:changed");
  response.sendStatus(204);
});

app.get("/api/lectures", (request, response) => {
  const page = Number(request.query.page || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) return response.sendStatus(400);
  const rows = storage.archivePage.all(ARCHIVE_PAGE_SIZE + 1, (page - 1) * ARCHIVE_PAGE_SIZE);
  response.json({
    lectures: rows.slice(0, ARCHIVE_PAGE_SIZE).map(archivedOverview),
    hasNext: rows.length > ARCHIVE_PAGE_SIZE
  });
});

app.get("/api/lectures/export", async (request, response) => {
  const id = typeof request.query.lectureId === "string" ? request.query.lectureId : null;
  const lectures = storage.archived.all(id, id);
  if (!lectures.length) return response.sendStatus(404);
  const filename = id ? "vorlesung.csv" : "vorlesungsarchiv.csv";
  response.attachment(filename).type("text/csv; charset=utf-8");
  function* csvChunks() {
    yield "\uFEFF";
    for (const [index, lecture] of lectures.entries()) {
      const submissions = storage.allSubmissions.all(lecture.id);
      yield buildLecturesCsv([{ ...lecture, submissions }], index === 0) + "\r\n";
    }
  }
  await pipeline(Readable.from(csvChunks()), response);
});

app.use((error, _request, response, next) => {
  if (response.headersSent) return next(error);
  if (error.status && error.status < 500) return response.sendStatus(error.status);
  console.error(error);
  response.sendStatus(500);
});

io.use((socket, next) => {
  const { role, code, clientId, token } = socket.handshake.auth;
  if (role === "lecturer" && typeof token === "string" && logins.has(token)) {
    socket.data.lecturerToken = token;
    return next();
  }
  if (role === "student" && typeof clientId === "string" && ID_PATTERN.test(clientId)) {
    const session = storage.join.get(normalizedCode(code));
    if (session) {
      socket.data.sessionId = session.id;
      socket.data.clientId = digest(session.id + clientId).toString("hex");
      return next();
    }
    return next(new Error("session_unavailable"));
  }
  next(new Error("unauthorized"));
});

io.on("connection", (socket) => {
  if (socket.data.sessionId) {
    handleStudent(socket);
    return;
  }
  const token = socket.data.lecturerToken;
  if (!logins.has(token)) return socket.disconnect(true);
  socket.join(["lecturers", loginRoom(token)]);
  socket.on("session:watch", (id) => {
    if (!logins.has(token)) return socket.disconnect(true);
    const room = [...socket.rooms].find((name) => name.startsWith("lecture:"));
    if (room) socket.leave(room);
    if (typeof id !== "string") return;
    const session = storage.session.get(id);
    if (!session || session.endedAt) return;
    socket.join(lecturerRoom(id));
    socket.emit("lecturer:update", lecturerOverview(session));
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [key, attempts] of loginAttempts) {
    if (attempts.until <= now) loginAttempts.delete(key);
  }
  for (const { id } of storage.active.all()) {
    if (roomHasListeners(id)) queueUpdate(id);
  }
}, 10000).unref();

server.listen(PORT, HOST, () => {
  console.log(`Ich bin Lost lauscht auf ${HOST}:${server.address().port}`);
});

function handleStudent(socket) {
  const { sessionId, clientId } = socket.data;
  const session = storage.session.get(sessionId);
  if (session.endedAt) {
    socket.emit("session:ended");
    socket.disconnect(true);
    return;
  }
  const members = connectedStudents.get(sessionId) || new Map();
  const nextCount = members.size + Number(!members.has(clientId));
  if (nextCount > session.peak) storage.peak.run(nextCount, sessionId, nextCount);
  connectedStudents.set(sessionId, members);
  members.set(clientId, (members.get(clientId) || 0) + 1);
  socket.join(studentRoom(sessionId));
  queueUpdate(sessionId);

  let lastSubmission = 0;
  socket.on("student:submit", (payload, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    const submission = normalizeSubmission(payload);
    if (!submission) return acknowledge({ ok: false, error: "invalid" });
    try {
      if (storage.session.get(sessionId).endedAt) return acknowledge({ ok: false, error: "ended" });
      if (storage.submitted.get(sessionId, clientId, submission.id)) return acknowledge({ ok: true });
      const now = Date.now();
      if (now - lastSubmission < 750) return acknowledge({ ok: false, error: "rate" });
      storage.insert.run(sessionId, clientId, submission.id, submission.categoryId, submission.level,
        submission.slide, submission.comment, new Date(now).toISOString());
      lastSubmission = now;
      acknowledge({ ok: true });
      queueUpdate(sessionId);
    } catch (error) {
      console.error(error);
      acknowledge({ ok: false, error: "storage" });
    }
  });

  socket.on("disconnect", () => {
    const remaining = members.get(clientId) - 1;
    if (remaining > 0) members.set(clientId, remaining);
    else members.delete(clientId);
    if (!members.size) connectedStudents.delete(sessionId);
    queueUpdate(sessionId);
  });
}

function normalizeSubmission(payload) {
  if (!payload || typeof payload.id !== "string" || !ID_PATTERN.test(payload.id)
    || !QUESTION_CATEGORIES.some(({ id }) => id === payload.categoryId)
    || !Number.isInteger(payload.level) || payload.level < 0 || payload.level > 10
    || (payload.slide != null && (!Number.isSafeInteger(payload.slide) || payload.slide < 1 || payload.slide > 99999))
    || (payload.comment != null && (typeof payload.comment !== "string" || payload.comment.length > 240))) {
    return null;
  }
  return { ...payload, slide: payload.slide ?? null, comment: (payload.comment || "").trim() };
}

function queueUpdate(id) {
  if (pendingUpdates.has(id)) return;
  pendingUpdates.set(id, setTimeout(() => {
    pendingUpdates.delete(id);
    if (!roomHasListeners(id)) return;
    const session = storage.session.get(id);
    if (session.endedAt) return;
    const summary = studentOverview(session);
    io.to(studentRoom(id)).emit("student:update", summary);
    if (io.sockets.adapter.rooms.has(lecturerRoom(id))) {
      io.to(lecturerRoom(id)).emit("lecturer:update", lecturerOverview(session, summary));
    }
  }, 150));
}

function studentOverview(session) {
  return {
    courseName: session.courseName,
    sessionCode: session.code,
    connectedStudents: connectedStudents.get(session.id)?.size || 0,
    recentLostCount: storage.recent.get(session.id, new Date(Date.now() - RECENT_WINDOW).toISOString()).count,
    averageLost: storage.stats.get(session.id).averageLost
  };
}

function lecturerOverview(session, summary = studentOverview(session)) {
  const { totalSignals } = storage.stats.get(session.id);
  const threshold = stormThreshold(session);
  return {
    ...summary,
    id: session.id,
    joinUrl: PUBLIC_ORIGIN ? new URL(`/?session=${session.code}`, PUBLIC_ORIGIN).href : null,
    startedAt: session.startedAt,
    totalSignals,
    stormThreshold: threshold,
    currentSessionChart: buildChartData({
      title: "Live-Sitzung", subtitle: `${totalSignals} Signale gesamt`,
      startedAt: session.startedAt, endedAt: new Date().toISOString(),
      counts: storage.chartCounts.all(session.id), threshold, liveCount: summary.recentLostCount
    }),
    liveFeedback: storage.recentFeed.all(session.id).map((item) => ({
      timeLabel: formatTime(item.createdAt),
      categoryLabel: getCategoryLabel(item.categoryId),
      slideLabel: item.slide ? `Folie ${item.slide}` : "–",
      level: item.level,
      commentLabel: item.comment || "–"
    }))
  };
}

function archivedOverview(session) {
  const { totalSignals, averageLost } = storage.stats.get(session.id);
  const threshold = session.legacyThreshold ?? stormThreshold(session);
  const topCategories = storage.categories.all(session.id)
    .map(({ categoryId, count }) => ({ label: getCategoryLabel(categoryId), count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, "de"))
    .slice(0, 3);
  return {
    id: session.id,
    courseName: session.courseName,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    totalSignals,
    averageLost,
    threshold,
    topCategories,
    chart: buildChartData({
      title: "Verlauf", subtitle: `${formatDate(session.startedAt)} | ${totalSignals} Signale`,
      startedAt: session.startedAt, endedAt: session.endedAt,
      counts: storage.chartCounts.all(session.id), threshold, liveCount: null
    })
  };
}

function stormThreshold(session) {
  return Math.max(3, Math.ceil(session.peak * 0.35));
}

function roomHasListeners(id) {
  return connectedStudents.has(id) || io.sockets.adapter.rooms.has(lecturerRoom(id));
}

function studentRoom(id) {
  return `students:${id}`;
}

function lecturerRoom(id) {
  return `lecture:${id}`;
}

function loginRoom(token) {
  return `login:${token}`;
}

function revokeLogin(token) {
  clearTimeout(logins.get(token));
  logins.delete(token);
  io.in(loginRoom(token)).disconnectSockets();
}

function courseName(value) {
  return (typeof value === "string" && value.trim().slice(0, 80)) || DEFAULT_COURSE;
}

function normalizedCode(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

function digest(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function originAllowed(request) {
  return !request.headers.origin || request.headers.origin === (PUBLIC_ORIGIN || `http://${request.headers.host}`);
}

function joinUrl(request, code) {
  const origin = PUBLIC_ORIGIN || `http://${request.get("host")}`;
  return new URL(`/?session=${code}`, origin).href;
}

function readPublicOrigin() {
  const configured = process.env.PUBLIC_ORIGIN;
  if (!configured && !PRODUCTION) return null;
  const url = new URL(configured || "invalid");
  if ((PRODUCTION ? url.protocol !== "https:" : !["http:", "https:"].includes(url.protocol))
    || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("PUBLIC_ORIGIN muss die öffentliche Adresse ohne Pfad angeben (in Produktion HTTPS).");
  }
  return url.origin;
}
