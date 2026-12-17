'use strict';
// Storage layer. Uses MongoDB when MONGODB_URI is set (production), otherwise a local JSON file (development).
const fs = require('fs');
const path = require('path');

class DuplicateError extends Error {}

function fileStore() {
  const DATA_DIR = path.join(__dirname, 'data');
  const UPLOAD_DIR = path.join(__dirname, 'uploads');
  const DB_FILE = path.join(DATA_DIR, 'db.json');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const db = Object.assign({ seq: 0, users: [], apps: [], sessions: [] },
    fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : {});
  const save = () => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_FILE);
  };
  const resumePath = (f) => path.join(UPLOAD_DIR, path.basename(f));
  return {
    kind: 'JSON file (data/db.json)',
    async nextSeq() { db.seq += 1; save(); return db.seq; },
    async getUserById(id) { return db.users.find((u) => u.id === id) || null; },
    async getUserByEmail(email) { return db.users.find((u) => u.email === email) || null; },
    async getUserByLogin(role, ident) { return db.users.find((u) => u.role === role && (u.email === ident.toLowerCase() || u.id === ident.toUpperCase())) || null; },
    async getAdmin() { return db.users.find((u) => u.role === 'admin') || null; },
    async listCandidates() { return db.users.filter((u) => u.role === 'candidate'); },
    async insertUser(u) {
      if (db.users.some((x) => x.email === u.email)) throw new DuplicateError();
      db.users.push(u); save();
    },
    async saveUser() { save(); },
    async listApps() { return db.apps.slice(); },
    async listAppsByUser(userId) { return db.apps.filter((a) => a.userId === userId); },
    async getApp(id) { return db.apps.find((a) => a.id === id) || null; },
    async insertApp(a) { db.apps.push(a); save(); },
    async saveApp() { save(); },
    async addSession(s) { const t = Date.now(); db.sessions = db.sessions.filter((x) => x.exp > t); db.sessions.push(s); save(); },
    async getSession(hash) { return db.sessions.find((s) => s.hash === hash && s.exp > Date.now()) || null; },
    async deleteSession(hash) { db.sessions = db.sessions.filter((s) => s.hash !== hash); save(); },
    async deleteSessionsForUser(userId) { db.sessions = db.sessions.filter((s) => s.userId !== userId); save(); },
    async addReset(r) { const t = Date.now(); db.resets = (db.resets || []).filter((x) => x.exp > t && x.userId !== r.userId); db.resets.push(r); save(); },
    async getReset(hash) { return (db.resets || []).find((x) => x.hash === hash && x.exp > Date.now()) || null; },
    async deleteResets(userId) { db.resets = (db.resets || []).filter((x) => x.userId !== userId); save(); },
    async putResume(file, buffer) { fs.writeFileSync(resumePath(file), buffer); },
    async getResume(file) { const p = resumePath(file); return fs.existsSync(p) ? fs.readFileSync(p) : null; },
    async deleteResume(file) { fs.unlink(resumePath(file), () => {}); }
  };
}

async function mongoStore(uri) {
  const { MongoClient, Binary } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'nishka');
  const users = db.collection('users'), apps = db.collection('apps'), sessions = db.collection('sessions');
  const resumes = db.collection('resumes'), counters = db.collection('counters'), resets = db.collection('password_resets');
  await Promise.all([
    users.createIndex({ email: 1 }, { unique: true }),
    users.createIndex({ role: 1 }),
    apps.createIndex({ userId: 1 }),
    sessions.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
    resets.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 })
  ]);
  const clean = (d) => { if (!d) return null; const { _id, ...rest } = d; return rest; };
  const cleanAll = (arr) => arr.map(clean);
  return {
    kind: 'MongoDB',
    async nextSeq() {
      const r = await counters.findOneAndUpdate({ _id: 'users' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
      return (r && r.seq) || (await counters.findOne({ _id: 'users' })).seq;
    },
    async getUserById(id) { return clean(await users.findOne({ _id: id })); },
    async getUserByEmail(email) { return clean(await users.findOne({ email })); },
    async getUserByLogin(role, ident) { return clean(await users.findOne({ role, $or: [{ email: ident.toLowerCase() }, { _id: ident.toUpperCase() }] })); },
    async getAdmin() { return clean(await users.findOne({ role: 'admin' })); },
    async listCandidates() { return cleanAll(await users.find({ role: 'candidate' }).toArray()); },
    async insertUser(u) {
      try { await users.insertOne({ _id: u.id, ...u }); }
      catch (e) { if (e.code === 11000) throw new DuplicateError(); throw e; }
    },
    async saveUser(u) { await users.replaceOne({ _id: u.id }, { _id: u.id, ...u }); },
    async listApps() { return cleanAll(await apps.find({}).toArray()); },
    async listAppsByUser(userId) { return cleanAll(await apps.find({ userId }).toArray()); },
    async getApp(id) { return clean(await apps.findOne({ _id: id })); },
    async insertApp(a) { await apps.insertOne({ _id: a.id, ...a }); },
    async saveApp(a) { await apps.replaceOne({ _id: a.id }, { _id: a.id, ...a }); },
    async addSession(s) { await sessions.insertOne({ _id: s.hash, ...s, expireAt: new Date(s.exp) }); },
    async getSession(hash) { const s = await sessions.findOne({ _id: hash }); return s && s.exp > Date.now() ? clean(s) : null; },
    async deleteSession(hash) { await sessions.deleteOne({ _id: hash }); },
    async deleteSessionsForUser(userId) { await sessions.deleteMany({ userId }); },
    async addReset(r) { await resets.deleteMany({ userId: r.userId }); await resets.insertOne({ _id: r.hash, ...r, expireAt: new Date(r.exp) }); },
    async getReset(hash) { const r = await resets.findOne({ _id: hash }); return r && r.exp > Date.now() ? clean(r) : null; },
    async deleteResets(userId) { await resets.deleteMany({ userId }); },
    async putResume(file, buffer) { await resumes.replaceOne({ _id: file }, { _id: file, data: new Binary(buffer) }, { upsert: true }); },
    async getResume(file) { const d = await resumes.findOne({ _id: file }); return d ? Buffer.from(d.data.buffer) : null; },
    async deleteResume(file) { await resumes.deleteOne({ _id: file }); }
  };
}

async function mysqlStore() {
  const mysql = require('mysql2/promise');
  const e = process.env;
  const cfg = e.MYSQL_URL
    ? { uri: e.MYSQL_URL }
    : { host: e.MYSQL_HOST || 'localhost', port: Number(e.MYSQL_PORT) || 3306, user: e.MYSQL_USER || 'root', password: e.MYSQL_PASSWORD || '' };
  // Encrypted connection for cloud MySQL (Aiven, TiDB, etc.). MYSQL_SSL_CA holds the provider's CA certificate text.
  if (e.MYSQL_SSL_CA) cfg.ssl = { ca: e.MYSQL_SSL_CA.replace(/\\n/g, '\n'), rejectUnauthorized: true };
  else if (/^(1|true|yes)$/i.test(e.MYSQL_SSL || '')) cfg.ssl = { rejectUnauthorized: true };
  const dbName = e.MYSQL_DATABASE || 'nishka_careers';
  if (!/^[A-Za-z0-9_]+$/.test(dbName)) throw new Error('MYSQL_DATABASE may only contain letters, numbers and underscores.');

  // Create the database if the account is allowed to; otherwise it must already exist.
  if (!e.MYSQL_URL) {
    try {
      const boot = await mysql.createConnection(cfg);
      await boot.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await boot.end();
    } catch (err) {
      const fatal = ['ER_ACCESS_DENIED_ERROR', 'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'HANDSHAKE_SSL_ERROR'];
      const code = err.code || (err.errors && err.errors[0] && err.errors[0].code) || '';
      if (fatal.includes(code) || /ssl|certificate/i.test(err.message || '')) {
        const detail = err.message || (err.errors && err.errors.map((x) => x.message).join('; ')) || code;
        throw new Error(`MySQL connection failed (${code || 'error'}) to ${cfg.host}:${cfg.port} as user "${cfg.user}", SSL ${cfg.ssl ? 'on' : 'off'}: ${detail}`);
      }
    }
  }
  const pool = mysql.createPool({ ...cfg, ...(e.MYSQL_URL ? {} : { database: dbName }), waitForConnections: true, connectionLimit: 10, charset: 'utf8mb4', dateStrings: true });
  await pool.query('SELECT 1');

  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(24) PRIMARY KEY, role VARCHAR(12) NOT NULL, name VARCHAR(120) NOT NULL,
    email VARCHAR(160) NOT NULL UNIQUE, hash VARCHAR(100) NOT NULL, created_at VARCHAR(30) NOT NULL,
    updated_at VARCHAR(30) NULL, profile JSON NULL, resume JSON NULL, INDEX (role)
  ) CHARACTER SET utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS applications (
    id CHAR(36) PRIMARY KEY, user_id VARCHAR(24) NOT NULL, job_id VARCHAR(60) NOT NULL, title VARCHAR(160) NOT NULL,
    dept VARCHAR(80) NULL, location VARCHAR(80) NULL, applied_at VARCHAR(30) NOT NULL, status VARCHAR(20) NOT NULL,
    withdrawn_at VARCHAR(30) NULL, updated_at VARCHAR(30) NULL, history JSON NULL, INDEX (user_id)
  ) CHARACTER SET utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sessions (
    hash CHAR(64) PRIMARY KEY, user_id VARCHAR(24) NOT NULL, exp BIGINT NOT NULL, INDEX (exp)
  ) CHARACTER SET utf8mb4`);
  await pool.query('CREATE TABLE IF NOT EXISTS resumes (file VARCHAR(80) PRIMARY KEY, data LONGBLOB NOT NULL)');
  await pool.query('CREATE TABLE IF NOT EXISTS counters (name VARCHAR(30) PRIMARY KEY, seq INT NOT NULL)');
  await pool.query(`CREATE TABLE IF NOT EXISTS password_resets (
    hash CHAR(64) PRIMARY KEY, user_id VARCHAR(24) NOT NULL, exp BIGINT NOT NULL, INDEX (user_id)
  ) CHARACTER SET utf8mb4`);
  // Add columns introduced after the first release (MySQL 8 has no ADD COLUMN IF NOT EXISTS).
  async function addColumn(table, col, def) {
    const [r] = await pool.query('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, col]);
    if (!r.length) await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${def}`);
  }
  await addColumn('users', 'extra', 'JSON NULL');
  await addColumn('applications', 'snapshot', 'JSON NULL');
  await addColumn('applications', 'external', 'JSON NULL');

  const parse = (v) => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);
  const toUser = (r) => {
    if (!r) return null;
    const u = { id: r.id, role: r.role, name: r.name, email: r.email, hash: r.hash, createdAt: r.created_at };
    if (r.updated_at) u.updatedAt = r.updated_at;
    if (r.profile) u.profile = parse(r.profile);
    if (r.resume) u.resume = parse(r.resume);
    const extra = parse(r.extra);
    if (extra && typeof extra.locked === 'boolean') u.locked = extra.locked;
    if (extra && extra.linkedin) u.linkedin = extra.linkedin;
    return u;
  };
  const toApp = (r) => {
    if (!r) return null;
    const a = { id: r.id, userId: r.user_id, jobId: r.job_id, title: r.title, dept: r.dept, location: r.location, at: r.applied_at, status: r.status, history: parse(r.history) || [] };
    if (r.withdrawn_at) a.withdrawnAt = r.withdrawn_at;
    if (r.updated_at) a.updatedAt = r.updated_at;
    const snap = parse(r.snapshot);
    if (snap) a.snapshot = snap;
    const ext = parse(r.external);
    if (ext) a.external = ext;
    return a;
  };
  const extraOf = (u) => {
    const x = {};
    if (typeof u.locked === 'boolean') x.locked = u.locked;
    if (u.linkedin) x.linkedin = u.linkedin;
    return Object.keys(x).length ? JSON.stringify(x) : null;
  };
  const userVals = (u) => [u.id, u.role, u.name, u.email, u.hash, u.createdAt, u.updatedAt || null,
    u.profile ? JSON.stringify(u.profile) : null, u.resume ? JSON.stringify(u.resume) : null, extraOf(u)];
  const appVals = (a) => [a.id, a.userId, a.jobId, a.title, a.dept || null, a.location || null, a.at, a.status,
    a.withdrawnAt || null, a.updatedAt || null, JSON.stringify(a.history || []), a.snapshot ? JSON.stringify(a.snapshot) : null,
    a.external ? JSON.stringify(a.external) : null];
  const one = async (sql, params) => { const [rows] = await pool.query(sql, params); return rows[0] || null; };

  return {
    kind: `MySQL (${dbName})`,
    async nextSeq() {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query("INSERT INTO counters (name, seq) VALUES ('users', 0) ON DUPLICATE KEY UPDATE seq = seq");
        const [[row]] = await conn.query("SELECT seq FROM counters WHERE name = 'users' FOR UPDATE");
        const next = row.seq + 1;
        await conn.query("UPDATE counters SET seq = ? WHERE name = 'users'", [next]);
        await conn.commit();
        return next;
      } catch (err) { await conn.rollback(); throw err; } finally { conn.release(); }
    },
    async getUserById(id) { return toUser(await one('SELECT * FROM users WHERE id = ?', [id])); },
    async getUserByEmail(email) { return toUser(await one('SELECT * FROM users WHERE email = ?', [email])); },
    async getUserByLogin(role, ident) { return toUser(await one('SELECT * FROM users WHERE role = ? AND (email = ? OR id = ?)', [role, ident.toLowerCase(), ident.toUpperCase()])); },
    async getAdmin() { return toUser(await one("SELECT * FROM users WHERE role = 'admin' LIMIT 1")); },
    async listCandidates() { const [rows] = await pool.query("SELECT * FROM users WHERE role = 'candidate'"); return rows.map(toUser); },
    async insertUser(u) {
      try {
        await pool.query('INSERT INTO users (id, role, name, email, hash, created_at, updated_at, profile, resume, extra) VALUES (?,?,?,?,?,?,?,?,?,?)', userVals(u));
      } catch (err) { if (err.code === 'ER_DUP_ENTRY') throw new DuplicateError(); throw err; }
    },
    async saveUser(u) {
      await pool.query('UPDATE users SET role=?, name=?, email=?, hash=?, created_at=?, updated_at=?, profile=?, resume=?, extra=? WHERE id=?',
        [...userVals(u).slice(1), u.id]);
    },
    async listApps() { const [rows] = await pool.query('SELECT * FROM applications'); return rows.map(toApp); },
    async listAppsByUser(userId) { const [rows] = await pool.query('SELECT * FROM applications WHERE user_id = ?', [userId]); return rows.map(toApp); },
    async getApp(id) { return toApp(await one('SELECT * FROM applications WHERE id = ?', [id])); },
    async insertApp(a) {
      await pool.query('INSERT INTO applications (id, user_id, job_id, title, dept, location, applied_at, status, withdrawn_at, updated_at, history, snapshot, external) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', appVals(a));
    },
    async saveApp(a) {
      await pool.query('UPDATE applications SET user_id=?, job_id=?, title=?, dept=?, location=?, applied_at=?, status=?, withdrawn_at=?, updated_at=?, history=?, snapshot=?, external=? WHERE id=?',
        [...appVals(a).slice(1), a.id]);
    },
    async addSession(s) {
      await pool.query('DELETE FROM sessions WHERE exp < ?', [Date.now()]);
      await pool.query('INSERT INTO sessions (hash, user_id, exp) VALUES (?,?,?)', [s.hash, s.userId, s.exp]);
    },
    async getSession(hash) {
      const r = await one('SELECT * FROM sessions WHERE hash = ? AND exp > ?', [hash, Date.now()]);
      return r ? { hash: r.hash, userId: r.user_id, exp: Number(r.exp) } : null;
    },
    async deleteSession(hash) { await pool.query('DELETE FROM sessions WHERE hash = ?', [hash]); },
    async deleteSessionsForUser(userId) { await pool.query('DELETE FROM sessions WHERE user_id = ?', [userId]); },
    async addReset(r) {
      await pool.query('DELETE FROM password_resets WHERE exp < ? OR user_id = ?', [Date.now(), r.userId]);
      await pool.query('INSERT INTO password_resets (hash, user_id, exp) VALUES (?,?,?)', [r.hash, r.userId, r.exp]);
    },
    async getReset(hash) {
      const r = await one('SELECT * FROM password_resets WHERE hash = ? AND exp > ?', [hash, Date.now()]);
      return r ? { hash: r.hash, userId: r.user_id, exp: Number(r.exp) } : null;
    },
    async deleteResets(userId) { await pool.query('DELETE FROM password_resets WHERE user_id = ?', [userId]); },
    async putResume(file, buffer) { await pool.query('REPLACE INTO resumes (file, data) VALUES (?, ?)', [file, buffer]); },
    async getResume(file) { const r = await one('SELECT data FROM resumes WHERE file = ?', [file]); return r ? Buffer.from(r.data) : null; },
    async deleteResume(file) { await pool.query('DELETE FROM resumes WHERE file = ?', [file]); }
  };
}

async function createStore() {
  const e = process.env;
  const which = (e.DB_TYPE || '').toLowerCase();
  if (which === 'mysql' || (!which && (e.MYSQL_URL || e.MYSQL_PASSWORD !== undefined || e.MYSQL_HOST))) return mysqlStore();
  const uri = (e.MONGODB_URI || '').trim();
  return which === 'mongodb' || (!which && uri) ? mongoStore(uri) : fileStore();
}
createStore.DuplicateError = DuplicateError;
module.exports = createStore;
