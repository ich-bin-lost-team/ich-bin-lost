const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function openStorage(filename, legacyFilename) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE,
      courseName TEXT NOT NULL,
      startedAt TEXT NOT NULL,
      endedAt TEXT,
      peak INTEGER NOT NULL DEFAULT 0,
      legacyThreshold INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS submissions (
      sessionId TEXT NOT NULL REFERENCES sessions(id),
      clientId TEXT NOT NULL,
      id TEXT NOT NULL,
      categoryId TEXT NOT NULL,
      level REAL NOT NULL,
      slide INTEGER,
      comment TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (sessionId, clientId, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS submissions_timeline ON submissions (sessionId, createdAt);
  `);

  const queries = {
    session: db.prepare("SELECT * FROM sessions WHERE id = ?"),
    join: db.prepare("SELECT * FROM sessions WHERE code = ? AND endedAt IS NULL"),
    active: db.prepare("SELECT id, code, courseName, startedAt FROM sessions WHERE endedAt IS NULL ORDER BY startedAt DESC, rowid DESC"),
    archived: db.prepare("SELECT * FROM sessions WHERE endedAt IS NOT NULL AND (? IS NULL OR id = ?) ORDER BY endedAt DESC, rowid DESC"),
    archivePage: db.prepare("SELECT * FROM sessions WHERE endedAt IS NOT NULL ORDER BY endedAt DESC, rowid DESC LIMIT ? OFFSET ?"),
    create: db.prepare("INSERT INTO sessions (id, code, courseName, startedAt) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO NOTHING"),
    end: db.prepare("UPDATE sessions SET endedAt = ? WHERE id = ? AND endedAt IS NULL"),
    rename: db.prepare("UPDATE sessions SET courseName = ? WHERE id = ? AND endedAt IS NULL"),
    peak: db.prepare("UPDATE sessions SET peak = ? WHERE id = ? AND peak < ? AND endedAt IS NULL"),
    insert: db.prepare(`INSERT INTO submissions (sessionId, clientId, id, categoryId, level, slide, comment, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (sessionId, clientId, id) DO NOTHING`),
    submitted: db.prepare("SELECT 1 FROM submissions WHERE sessionId = ? AND clientId = ? AND id = ?"),
    allSubmissions: db.prepare("SELECT * FROM submissions WHERE sessionId = ? ORDER BY createdAt, rowid"),
    recentFeed: db.prepare("SELECT * FROM submissions WHERE sessionId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 12"),
    stats: db.prepare("SELECT COUNT(*) AS totalSignals, COALESCE(ROUND(AVG(level), 1), 0) AS averageLost FROM submissions WHERE sessionId = ?"),
    recent: db.prepare("SELECT COUNT(DISTINCT clientId) AS count FROM submissions WHERE sessionId = ? AND createdAt >= ?"),
    chartCounts: db.prepare(`SELECT (unixepoch(createdAt) / 1800) * 1800 AS slot, COUNT(*) AS count
      FROM submissions WHERE sessionId = ? GROUP BY slot`),
    categories: db.prepare("SELECT categoryId, COUNT(*) AS count FROM submissions WHERE sessionId = ? GROUP BY categoryId")
  };

  if (legacyFilename) {
    importLegacyHistory(db, queries.insert, legacyFilename);
  }
  return queries;
}

function importLegacyHistory(db, insertSubmission, filename) {
  const { history } = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (!Array.isArray(history)) {
    throw new Error("Die bisherige Archivdatei enthält keine Vorlesungsliste.");
  }
  const importLecture = db.prepare(`INSERT INTO sessions (id, courseName, startedAt, endedAt, legacyThreshold)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const lecture of history) {
      if (typeof lecture.id !== "string" || !lecture.id || !Array.isArray(lecture.submissions)) {
        throw new Error("Ungültiger Eintrag in der bisherigen Archivdatei.");
      }
      const { changes } = importLecture.run(lecture.id, String(lecture.courseName || "Vorlesung"),
        new Date(lecture.startedAt).toISOString(), new Date(lecture.endedAt).toISOString(),
        Number.isSafeInteger(lecture.threshold) ? lecture.threshold : null);
      if (!changes) continue;

      for (const item of lecture.submissions) {
        insertSubmission.run(lecture.id, String(item.clientId || item.id), String(item.id),
          String(item.categoryId || "other"), Number(item.level), Number.isSafeInteger(item.slide) ? item.slide : null,
          String(item.comment || ""), new Date(item.createdAt).toISOString());
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

module.exports = { openStorage };
