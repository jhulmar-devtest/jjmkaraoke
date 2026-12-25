import "dotenv/config";
import express from "express";
import rateLimit from "express-rate-limit";
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Server } from "socket.io";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { networkInterfaces } from "node:os";

const app = express();
const http = createServer(app);
const io = new Server(http);
// Trust the forwarded address only from this computer (the tunnel or dev proxy),
// so each guest gets their own rate limit.
app.set("trust proxy", "loopback");
const dev = process.argv.includes("--dev");
const htmlEntities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};
function decodeHtmlEntities(value: string): string {
  const decodePass = (text: string) =>
    text.replace(
      /&(#x[\da-f]+|#\d+|[a-z][a-z\d]+);/gi,
      (entity, code: string) => {
        if (code[0] === "#") {
          const point =
            code[1]?.toLowerCase() === "x"
              ? Number.parseInt(code.slice(2), 16)
              : Number.parseInt(code.slice(1), 10);
          return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
            ? String.fromCodePoint(point)
            : entity;
        }
        return htmlEntities[code.toLowerCase()] ?? entity;
      },
    );
  const once = decodePass(value);
  return once === value ? once : decodePass(once);
}
const port = Number(process.env.PORT || 3001);
const hostPin = process.env.HOST_PIN?.trim() || "";
if (hostPin.length < 4 || hostPin === "2468") {
  console.error(
    "Set HOST_PIN in .env to your own PIN (at least 4 characters, not 2468).",
  );
  process.exit(1);
}
const dataDir = join(process.cwd(), "data");
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(join(dataDir, "karaoke.sqlite"));
db.exec("PRAGMA journal_mode = WAL");
db.exec(
  `CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY AUTOINCREMENT, videoId TEXT NOT NULL, title TEXT NOT NULL, channel TEXT NOT NULL, thumbnail TEXT NOT NULL, requester TEXT NOT NULL, addedAt INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
);
type Song = {
  id: number;
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
  requester: string;
  addedAt: number;
};
type Current = Omit<Song, "id" | "addedAt"> | null;
const getState = (key: string, fallback: string) =>
  String(
    db.prepare("SELECT value FROM state WHERE key=?").get(key)?.value ??
      fallback,
  );
const saveState = (key: string, value: string) =>
  db
    .prepare(
      "INSERT INTO state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .run(key, value);
let current: Current = JSON.parse(getState("current", "null"));
let playback = getState("playback", "paused");
let sessionActive = getState("sessionActive", "false") === "true";
const queue = () =>
  db.prepare("SELECT * FROM queue ORDER BY id").all() as Song[];
const snapshot = () => ({ current, playback, sessionActive, queue: queue() });
const broadcast = () => io.emit("state", snapshot());
const transaction = (fn: () => void) => {
  db.exec("BEGIN");
  try {
    fn();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};
const fail = (res: express.Response, status: number, error: string) =>
  res.status(status).json({ error });
app.use(express.json({ limit: "20kb" }));
const searchLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
const authLimit = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});
const requestLimit = rateLimit({
  windowMs: 60_000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
});
const adminTokens = new Set<string>();
const isAdmin = (req: express.Request) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  return !!token && adminTokens.has(token);
};
const adminOnly: express.RequestHandler = (req, res, next) =>
  isAdmin(req) ? next() : fail(res, 401, "Host authentication required.");
// Skip virtual adapters (VPN, WSL, virtual machines) that phones cannot reach.
function lanAddress() {
  const found = Object.entries(networkInterfaces())
    .filter(
      ([name]) =>
        !/vethernet|virtual|vmware|vbox|wsl|docker|tailscale|zerotier|vpn|loopback/i.test(
          name,
        ),
    )
    .flatMap(([, list]) => list || [])
    .filter((n) => !n.internal && n.family === "IPv4")
    .map((n) => n.address);
  return (
    found.find((a) => a.startsWith("192.168.")) ||
    found.find((a) => /^(10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) ||
    found[0] ||
    "localhost"
  );
}
const clientPort = dev ? 5173 : port;
const guestUrl = () =>
  process.env.PUBLIC_GUEST_URL?.trim() ||
  `http://${lanAddress()}:${clientPort}/`;
app.get("/api/info", (_req, res) => res.json({ guestUrl: guestUrl() }));
app.get("/api/state", (_req, res) => res.json(snapshot()));
app.post("/api/auth", authLimit, (req, res) => {
  const pin = String(req.body?.pin ?? "");
  const expected = hostPin;
  if (
    Buffer.byteLength(pin) !== Buffer.byteLength(expected) ||
    !timingSafeEqual(Buffer.from(pin), Buffer.from(expected))
  )
    return fail(res, 401, "That host PIN is incorrect.");
  const token = randomBytes(32).toString("hex");
  adminTokens.add(token);
  res.json({ token });
});
// Repeat searches are answered from memory to save YouTube quota.
const searchCache = new Map<string, unknown>();
app.get("/api/search", searchLimit, async (req, res) => {
  const query = String(req.query.q || "").trim();
  if (query.length < 2)
    return fail(res, 400, "Enter at least two characters to search.");
  if (query.length > 120)
    return fail(res, 400, "Search is limited to 120 characters.");
  const cacheKey = query.toLowerCase();
  if (searchCache.has(cacheKey)) return res.json(searchCache.get(cacheKey));
  const key = process.env.YOUTUBE_API_KEY;
  if (!key)
    return fail(
      res,
      503,
      "YouTube search is not configured. Add YOUTUBE_API_KEY to .env and restart.",
    );
  try {
    const url = new URL("https://www.googleapis.com/youtube/v3/search");
    url.search = new URLSearchParams({
      part: "snippet",
      type: "video",
      maxResults: "12",
      q: `${query} karaoke`,
      videoEmbeddable: "true",
      safeSearch: "moderate",
      key,
    }).toString();
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok) {
      const reason = data?.error?.errors?.[0]?.reason;
      if (reason === "quotaExceeded" || reason === "dailyLimitExceeded")
        return fail(
          res,
          429,
          "YouTube search quota is used up for today. Try again tomorrow.",
        );
      return fail(
        res,
        502,
        "YouTube search is temporarily unavailable. Check the API key and enabled YouTube Data API v3.",
      );
    }
    const results = (data.items || [])
      .filter((x: any) => /^[\w-]{11}$/.test(x.id?.videoId || ""))
      .map((x: any) => ({
        videoId: x.id.videoId,
        title: decodeHtmlEntities(x.snippet.title || ""),
        channel: decodeHtmlEntities(x.snippet.channelTitle || ""),
        thumbnail:
          x.snippet.thumbnails?.medium?.url ||
          x.snippet.thumbnails?.default?.url ||
          "",
      }));
    if (searchCache.size >= 200) searchCache.clear();
    searchCache.set(cacheKey, results);
    res.json(results);
  } catch {
    fail(
      res,
      502,
      "Could not reach YouTube. Check the laptop’s internet connection.",
    );
  }
});
app.post("/api/queue", requestLimit, (req, res) => {
  const { videoId, title, channel, thumbnail, requester } = req.body || {};
  if (typeof videoId !== "string" || !/^[\w-]{11}$/.test(videoId))
    return fail(res, 400, "That YouTube video ID is invalid.");
  if (
    ![title, channel].every(
      (x) => typeof x === "string" && x.trim().length > 0 && x.length <= 180,
    ) ||
    (requester != null &&
      (typeof requester !== "string" || requester.length > 180))
  )
    return fail(res, 400, "Choose a valid song.");
  if (
    typeof thumbnail !== "string" ||
    thumbnail.length > 1000 ||
    !thumbnail.startsWith("https://i.ytimg.com/")
  )
    return fail(res, 400, "That video thumbnail is invalid.");
  if (
    queue().some((s) => s.videoId === videoId) ||
    current?.videoId === videoId
  )
    return fail(
      res,
      409,
      "That song is already playing or waiting in the queue.",
    );
  db.prepare(
    "INSERT INTO queue(videoId,title,channel,thumbnail,requester,addedAt) VALUES(?,?,?,?,?,?)",
  ).run(
    videoId,
    title.trim(),
    channel.trim(),
    thumbnail,
    typeof requester === "string" && requester.trim()
      ? requester.trim().slice(0, 40)
      : "Guest",
    Date.now(),
  );
  if (sessionActive && !current) advance();
  else broadcast();
  res.status(201).json({ ok: true });
});
app.delete("/api/queue/:id", adminOnly, (req, res) => {
  const result = db
    .prepare("DELETE FROM queue WHERE id=?")
    .run(Number(req.params.id));
  if (!result.changes) return fail(res, 404, "Song not found in the queue.");
  broadcast();
  res.json({ ok: true });
});
app.post("/api/queue/reorder", adminOnly, (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.some((x: unknown) => !Number.isInteger(x)))
    return fail(res, 400, "Invalid queue order.");
  const songs = queue();
  if (
    ids.length !== songs.length ||
    new Set(ids).size !== songs.length ||
    ids.some((id: number) => !songs.some((s) => s.id === id))
  )
    return fail(res, 400, "Queue changed; refresh and try again.");
  const update = db.prepare("UPDATE queue SET id=? WHERE id=?");
  transaction(() => {
    ids.forEach((id: number, i: number) => update.run(-i - 1, id));
    ids.forEach((_: number, i: number) =>
      db.prepare("UPDATE queue SET id=? WHERE id=?").run(i + 1, -i - 1),
    );
    db.prepare("DELETE FROM sqlite_sequence WHERE name='queue'").run();
    db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('queue',?) ").run(
      ids.length,
    );
  });
  broadcast();
  res.json({ ok: true });
});
app.delete("/api/queue", adminOnly, (_req, res) => {
  db.prepare("DELETE FROM queue").run();
  broadcast();
  res.json({ ok: true });
});
function advance(expectedId?: string) {
  if (expectedId && current?.videoId !== expectedId) return false;
  transaction(() => {
    const item = db.prepare("SELECT * FROM queue ORDER BY id LIMIT 1").get() as
      Song | undefined;
    if (!item) {
      current = null;
      playback = "paused";
    } else {
      db.prepare("DELETE FROM queue WHERE id=?").run(item.id);
      const { id: _id, addedAt: _at, ...song } = item;
      current = song;
      playback = "playing";
    }
    saveState("current", JSON.stringify(current));
    saveState("playback", playback);
  });
  broadcast();
  return true;
}
app.post("/api/host/control", adminOnly, (req, res) => {
  const action = req.body?.action;
  if (action === "play" || action === "start") {
    sessionActive = true;
    saveState("sessionActive", "true");
    if (!current) advance();
    else {
      playback = "playing";
      saveState("playback", playback);
      broadcast();
    }
  } else if (action === "pause") {
    playback = "paused";
    saveState("playback", playback);
    broadcast();
  } else if (action === "skip" || action === "ended" || action === "error")
    advance(
      typeof req.body?.videoId === "string" ? req.body.videoId : undefined,
    );
  else if (action === "start") {
    if (!current) advance();
    else {
      playback = "playing";
      saveState("playback", playback);
      broadcast();
    }
  } else return fail(res, 400, "Unknown playback action.");
  res.json({ ok: true });
});
const distPath = join(process.cwd(), "dist");
if (!dev && existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get("*", (_req, res) => res.sendFile(join(distPath, "index.html")));
}
io.on("connection", (socket) => socket.emit("state", snapshot()));
http.listen(port, "0.0.0.0", () => {
  console.log(`\nHost dashboard: http://localhost:${clientPort}/host`);
  console.log(`Guest phones:   ${guestUrl()}\n`);
});
