"use strict";
// Talent Finder – web server + API (Express + SQLite).
const express = require("express");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"); // set in production so logins survive restarts
const ADMIN_KEY = process.env.ADMIN_KEY || ""; // set this to enable /admin
const DEMO_OTP = process.env.DEMO_OTP !== "false"; // demo OTP enabled by default; set DEMO_OTP=false to use real SMS
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "talentfinder.db"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS talents(id INTEGER PRIMARY KEY, name TEXT, category TEXT, district TEXT, km INTEGER, rate INTEGER, rating REAL, verified TEXT, tag TEXT, status TEXT DEFAULT 'approved', phone TEXT, minor INTEGER DEFAULT 0, guardian_phone TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS users(phone TEXT PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP, consent_at TEXT);
CREATE TABLE IF NOT EXISTS otps(phone TEXT PRIMARY KEY, code_hash TEXT, expires INTEGER, tries INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY, ref TEXT, phone TEXT, talent_id INTEGER, date TEXT, hours INTEGER, base REAL, fee REAL, gst REAL, total REAL, status TEXT DEFAULT 'pending_payment', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS seminars(id INTEGER PRIMARY KEY, title TEXT, mode TEXT, when_text TEXT, host TEXT, price INTEGER, seats INTEGER, join_url TEXT, venue TEXT);
CREATE TABLE IF NOT EXISTS seminar_regs(seminar_id INTEGER, phone TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(seminar_id, phone));
CREATE TABLE IF NOT EXISTS waitlist(email TEXT PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY, ticket TEXT, type TEXT, details TEXT, phone TEXT, status TEXT DEFAULT 'open', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
if (!db.prepare("SELECT COUNT(*) c FROM talents").get().c) {
  const ins = db.prepare("INSERT INTO talents(name,category,district,km,rate,rating,verified,tag,status) VALUES(?,?,?,?,?,?,?,?, 'approved')");
  [["Meera Kulkarni","Singer","Hubli",3,3000,4.8,"id","Hindustani classical, bhajans"],["Arjun Patil","Musician","Dharwad",12,1500,4.6,"id","Tabla and percussion"],["Divya Naik","Dancer","Hubli",6,2500,4.9,"phone","Bharatanatyam, folk"],["Santosh Hiremath","Maker","Gadag",44,800,4.4,"phone","Carpentry and woodcraft"],["Rohit Desai","Sports","Dharwad",14,1200,4.5,"id","Cricket coaching"],["Anita Joshi","Singer","Belagavi",48,2000,4.7,"phone","Light music and film songs"]].forEach(r => ins.run(...r));
}
if (!db.prepare("SELECT COUNT(*) c FROM seminars").get().c) {
  const ins = db.prepare("INSERT INTO seminars(title,mode,when_text,host,price,seats,join_url,venue) VALUES(?,?,?,?,?,?,?,?)");
  [["Stage confidence for young singers","online","Sat 14 Dec, 5:00 PM","Meera Kulkarni",0,100,"https://meet.example.com/stage",null],["Tabla basics, hands-on","in","Sun 15 Dec, 10:00 AM","Arjun Patil",299,25,null,"Community hall, [YOUR DISTRICT]"],["Folk dance for beginners","in","Sat 21 Dec, 4:00 PM","Divya Naik",199,30,null,"Town hall, Hubli"],["Start earning from your craft","online","Wed 18 Dec, 7:00 PM","Santosh Hiremath",0,200,"https://meet.example.com/craft",null],["Cricket fitness for teens","online","Fri 20 Dec, 6:30 PM","Rohit Desai",149,80,"https://meet.example.com/fit",null]].forEach(r => ins.run(...r));
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
  next();
});

// tiny in-memory rate limiter
const hits = new Map();
function limit(max, windowMs) {
  return (req, res, next) => {
    const k = req.ip + req.path, now = Date.now();
    const h = (hits.get(k) || []).filter(t => now - t < windowMs);
    if (h.length >= max) return res.status(429).json({ error: "Too many requests. Please wait and try again." });
    h.push(now); hits.set(k, h); next();
  };
}
setInterval(() => hits.clear(), 3600000).unref();

// signed session tokens (no cookies, so no cookie-consent complexity)
const sign = s => crypto.createHmac("sha256", SECRET).update(s).digest("hex");
function makeToken(phone) { const p = phone + "." + (Date.now() + 30 * 864e5); return p + "." + sign(p); }
function auth(req, res, next) {
  const t = (req.headers.authorization || "").replace("Bearer ", "");
  const [phone, exp, sig] = t.split(".");
  if (!sig || !crypto.timingSafeEqual(Buffer.from(sig.padEnd(64, "0")), Buffer.from(sign(phone + "." + exp))) || Date.now() > +exp) return res.status(401).json({ error: "Please sign in." });
  req.phone = phone; next();
}
const isPhone = v => /^[6-9]\d{9}$/.test(String(v || ""));
const clean = (v, n) => String(v == null ? "" : v).trim().slice(0, n);

// ---------- auth ----------
app.post("/api/otp/send", limit(5, 600000), async (req, res) => {
  const phone = clean(req.body.phone, 10);
  if (!isPhone(phone)) return res.status(400).json({ error: "Enter a valid 10 digit mobile number." });
  const code = DEMO_OTP ? "123456" : String(crypto.randomInt(100000, 1000000));
  db.prepare("INSERT OR REPLACE INTO otps(phone,code_hash,expires,tries) VALUES(?,?,?,0)").run(phone, sign(phone + code), Date.now() + 5 * 60000);
  // Demo mode uses the fixed OTP below and deliberately sends no SMS.
  if (!DEMO_OTP) {
    try { await sendSms(phone, `Your Talent Finder OTP is ${code}. Valid for 5 minutes.`); }
    catch (e) { console.error("SMS failed", e.message); return res.status(502).json({ error: "Could not send SMS. Try again." }); }
  }
  res.json({ ok: true, demo: DEMO_OTP });
});
app.post("/api/otp/verify", limit(10, 600000), (req, res) => {
  const phone = clean(req.body.phone, 10), code = clean(req.body.code, 6);
  const row = db.prepare("SELECT * FROM otps WHERE phone=?").get(phone);
  if (!row || Date.now() > row.expires || row.tries >= 5) return res.status(400).json({ error: "OTP expired. Request a new one." });
  db.prepare("UPDATE otps SET tries=tries+1 WHERE phone=?").run(phone);
  if (row.code_hash !== sign(phone + code)) return res.status(400).json({ error: "That OTP is wrong." });
  db.prepare("DELETE FROM otps WHERE phone=?").run(phone);
  db.prepare("INSERT OR IGNORE INTO users(phone) VALUES(?)").run(phone);
  res.json({ token: makeToken(phone), phone });
});

// SMS: plug in an India DLT-registered provider (MSG91, Twilio, etc.) here.
async function sendSms(phone, text) {
  if (process.env.MSG91_AUTHKEY && process.env.MSG91_TEMPLATE_ID) {
    const r = await fetch("https://control.msg91.com/api/v5/flow/", { method: "POST", headers: { authkey: process.env.MSG91_AUTHKEY, "content-type": "application/json" }, body: JSON.stringify({ template_id: process.env.MSG91_TEMPLATE_ID, recipients: [{ mobiles: "91" + phone, otp: text.match(/\d{6}/)[0] }] }) });
    if (!r.ok) throw new Error("MSG91 " + r.status);
    return;
  }
  console.log(`[SMS not configured] to ${phone}: ${text}`); // visible in server logs for testing
}

// ---------- public data ----------
app.get("/api/talents", (req, res) => {
  res.json(db.prepare("SELECT id,name,category,district,km,rate,rating,verified,tag FROM talents WHERE status='approved' ORDER BY km").all());
});
app.get("/api/seminars", (req, res) => {
  const list = db.prepare("SELECT s.*, (SELECT COUNT(*) FROM seminar_regs r WHERE r.seminar_id=s.id) taken FROM seminars s").all();
  res.json(list.map(s => ({ id: s.id, title: s.title, mode: s.mode, when: s.when_text, host: s.host, price: s.price, seatsLeft: s.seats - s.taken })));
});
app.post("/api/waitlist", limit(5, 600000), (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email." });
  db.prepare("INSERT OR IGNORE INTO waitlist(email) VALUES(?)").run(email);
  res.json({ ok: true });
});
app.post("/api/reports", limit(5, 600000), (req, res) => {
  const type = clean(req.body.type, 40), details = clean(req.body.details, 1000);
  const ticket = "TF-R-" + crypto.randomInt(10000, 99999);
  db.prepare("INSERT INTO reports(ticket,type,details) VALUES(?,?,?)").run(ticket, type, details);
  res.json({ ticket });
});

// ---------- signed-in actions ----------
app.post("/api/profile", auth, limit(10, 3600000), (req, res) => {
  const b = req.body, name = clean(b.name, 80), cat = clean(b.category, 20), district = clean(b.district, 60);
  const rate = Math.round(+b.rate), minor = b.minor ? 1 : 0, g = clean(b.guardianPhone, 10);
  if (name.length < 2 || !(rate >= 0 && rate <= 1000000)) return res.status(400).json({ error: "Check name and rate." });
  if (!b.consent) return res.status(400).json({ error: "Consent is required." });
  if (minor && !isPhone(g)) return res.status(400).json({ error: "Guardian's valid mobile number is required." });
  db.prepare("UPDATE users SET consent_at=CURRENT_TIMESTAMP WHERE phone=?").run(req.phone);
  // Under-18 profiles and all new profiles wait for review; minors also need guardian approval before going live.
  db.prepare("INSERT INTO talents(name,category,district,km,rate,rating,verified,tag,status,phone,minor,guardian_phone) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(name, cat, district, 5, rate, 0, "phone", "", minor ? "pending_guardian" : "pending_review", req.phone, minor, g || null);
  res.json({ ok: true, status: minor ? "pending_guardian" : "pending_review" });
});
app.post("/api/bookings", auth, limit(20, 3600000), (req, res) => {
  const t = db.prepare("SELECT * FROM talents WHERE id=? AND status='approved'").get(+req.body.talentId);
  const hours = Math.round(+req.body.hours), date = clean(req.body.date, 10);
  if (!t) return res.status(404).json({ error: "Talent not found." });
  if (!(hours >= 1 && hours <= 10) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < new Date().toISOString().slice(0, 10)) return res.status(400).json({ error: "Choose a valid future date and hours." });
  const base = t.rate * hours, fee = +(base * 0.05).toFixed(2), gst = +(fee * 0.18).toFixed(2), total = +(base + fee + gst).toFixed(2);
  const ref = "TF-" + crypto.randomInt(100000, 999999);
  // Payment: create a Razorpay/Cashfree order here (RBI-authorised aggregator) and return its id.
  db.prepare("INSERT INTO bookings(ref,phone,talent_id,date,hours,base,fee,gst,total) VALUES(?,?,?,?,?,?,?,?,?)").run(ref, req.phone, t.id, date, hours, base, fee, gst, total);
  res.json({ ref, total, status: "pending_payment" });
});
app.get("/api/me", auth, (req, res) => {
  res.json({
    bookings: db.prepare("SELECT b.ref,b.date,b.total,b.status,t.name FROM bookings b JOIN talents t ON t.id=b.talent_id WHERE b.phone=? ORDER BY b.id DESC").all(req.phone),
    seminars: db.prepare("SELECT seminar_id FROM seminar_regs WHERE phone=?").all(req.phone).map(r => r.seminar_id)
  });
});
app.post("/api/seminars/:id/register", auth, (req, res) => {
  const s = db.prepare("SELECT * FROM seminars WHERE id=?").get(+req.params.id);
  if (!s) return res.status(404).json({ error: "Not found." });
  const taken = db.prepare("SELECT COUNT(*) c FROM seminar_regs WHERE seminar_id=?").get(s.id).c;
  if (taken >= s.seats) return res.status(409).json({ error: "Sorry, this seminar is full." });
  db.prepare("INSERT OR IGNORE INTO seminar_regs(seminar_id,phone) VALUES(?,?)").run(s.id, req.phone);
  res.json({ ok: true, joinUrl: s.join_url, venue: s.venue }); // paid seminars: add payment before returning the link
});
app.delete("/api/seminars/:id/register", auth, (req, res) => {
  db.prepare("DELETE FROM seminar_regs WHERE seminar_id=? AND phone=?").run(+req.params.id, req.phone);
  res.json({ ok: true });
});
// DPDP data rights: erase my account and data
app.delete("/api/me", auth, (req, res) => {
  ["users", "seminar_regs", "bookings", "reports"].forEach(t => db.prepare(`DELETE FROM ${t} WHERE phone=?`).run(req.phone));
  db.prepare("DELETE FROM talents WHERE phone=?").run(req.phone);
  res.json({ ok: true });
});

// ---------- admin ----------
function admin(req, res, next) {
  const k = req.headers["x-admin-key"] || "";
  if (!ADMIN_KEY || k.length !== ADMIN_KEY.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(ADMIN_KEY))) return res.status(401).json({ error: "Unauthorized" });
  next();
}
app.get("/api/admin/overview", admin, (req, res) => res.json({
  pending: db.prepare("SELECT id,name,category,district,rate,status,phone,minor FROM talents WHERE status!='approved' AND status!='rejected'").all(),
  reports: db.prepare("SELECT * FROM reports ORDER BY id DESC LIMIT 100").all(),
  bookings: db.prepare("SELECT * FROM bookings ORDER BY id DESC LIMIT 100").all(),
  waitlist: db.prepare("SELECT COUNT(*) c FROM waitlist").get().c,
  users: db.prepare("SELECT COUNT(*) c FROM users").get().c
}));
app.post("/api/admin/talents/:id/:action", admin, (req, res) => {
  const status = { approve: "approved", reject: "rejected" }[req.params.action];
  if (!status) return res.status(400).json({ error: "Bad action" });
  db.prepare("UPDATE talents SET status=? WHERE id=?").run(status, +req.params.id);
  res.json({ ok: true });
});
app.post("/api/admin/reports/:id/resolve", admin, (req, res) => { db.prepare("UPDATE reports SET status='resolved' WHERE id=?").run(+req.params.id); res.json({ ok: true }); });

app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));
app.use((req, res) => res.status(404).send("Not found"));
app.listen(PORT, () => console.log("Talent Finder running on port " + PORT + (DEMO_OTP ? " (DEMO OTP ON)" : "")));
