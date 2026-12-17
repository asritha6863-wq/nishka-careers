'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const createStore = require('./store');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (_) { /* .env is optional */ }

const PORT = Number(process.env.PORT) || 8080;
const PROD = process.env.NODE_ENV === 'production';
const JOBS_FILE = path.join(__dirname, 'jobs.json');
const COOKIE = 'nk_sid';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const STATUSES = ['Submitted', 'Under review', 'Shortlisted', 'Interview', 'Offered', 'Hired', 'Rejected'];
const CLOSED = ['Withdrawn', 'Hired', 'Rejected']; // candidate cannot withdraw these
const REQUIRED = ['phone', 'dob', 'gender', 'city', 'qualification', 'experience', 'skills', 'expectedSalary'];
const OPTIONS = {
  gender: ['Female', 'Male', 'Other', 'Prefer not to say'],
  qualification: ['10th / 12th', 'Diploma', 'Graduate', 'Post graduate', 'Other'],
  experience: ['Fresher', '1-3 years', '3-5 years', '5-10 years', '10+ years'],
  notice: ['', 'Immediate', '15 days', '30 days', '60 days', '90 days']
};

let store; // set at startup
const readJobs = () => JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));

/* ---------------- helpers ---------------- */
const now = () => new Date().toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[0-9+\-\s]{8,15}$/;
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);
const newest = (a, b) => String(b.createdAt || b.at).localeCompare(String(a.createdAt || a.at));
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

function completeness(u) {
  const p = u.profile || {};
  const done = REQUIRED.filter((f) => String(p[f] ?? '').trim()).length;
  return { pct: Math.round((done / REQUIRED.length) * 100), complete: done === REQUIRED.length };
}
function publicUser(u) {
  return {
    id: u.id, role: u.role, name: u.name, email: u.email, createdAt: u.createdAt,
    profile: u.profile || {},
    resume: u.resume ? { name: u.resume.originalName, uploadedAt: u.resume.uploadedAt } : null,
    completeness: u.role === 'candidate' ? completeness(u) : undefined
  };
}
async function findCandidate(id) {
  const u = await store.getUserById(id);
  if (!u || u.role !== 'candidate') throw new HttpError(404, 'Candidate not found.');
  return u;
}

/* ---------------- sessions ---------------- */
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch (_) { /* ignore bad cookie */ } }
  });
  return out;
}
async function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  await store.addSession({ hash: sha(token), userId: user.id, exp: Date.now() + SESSION_MS });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_MS, path: '/' });
}
async function sessionUser(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const s = await store.getSession(sha(token));
  return s ? store.getUserById(s.userId) : null;
}
const requireRole = (role) => async (req, res, next) => {
  const u = await sessionUser(req);
  if (!u || u.role !== role) return res.status(401).json({ error: 'Please log in.' });
  req.user = u;
  next();
};
const candidateOnly = requireRole('candidate');
const adminOnly = requireRole('admin');

/* ---------------- login rate limit ---------------- */
const attempts = new Map();
function rateLimit(key) {
  const t = Date.now();
  const list = (attempts.get(key) || []).filter((x) => t - x < 15 * 60 * 1000);
  attempts.set(key, list);
  if (list.length >= 10) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
  return () => list.push(t);
}

/* ---------------- resume uploads (kept in memory, then stored by the store) ---------------- */
const RESUME_EXT = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 30 },
  fileFilter: (req, file, cb) => (RESUME_EXT[path.extname(file.originalname).toLowerCase()]
    ? cb(null, true) : cb(bad('Resume must be a PDF, DOC or DOCX file.')))
});
async function sendResume(res, u) {
  if (!u.resume) throw new HttpError(404, 'No resume uploaded.');
  const buf = await store.getResume(u.resume.file);
  if (!buf) throw new HttpError(404, 'Resume file is missing.');
  const ext = path.extname(u.resume.originalName).toLowerCase();
  res.attachment(`${u.id} - ${u.resume.originalName.replace(/[^\w.\- ]/g, '_')}`);
  res.type(RESUME_EXT[ext] || 'application/octet-stream');
  res.send(buf);
}

/* ---------------- app ---------------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Render and most hosts sit behind one proxy
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.use(express.json({ limit: '50kb' }));
// CSRF guard: state-changing API calls must send a custom header, which other sites cannot add.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.get('X-Requested-With') !== 'nishka') return res.status(403).json({ error: 'Forbidden' });
  res.set('Cache-Control', 'no-store'); // always return fresh, private data
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

/* ----- public ----- */
app.get('/api/jobs', (req, res) => res.json(readJobs()));
app.get('/api/config', (req, res) => res.json({ hrEmail: process.env.HR_EMAIL || 'careers@nishka.example' }));

app.post('/api/register', async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 100), email = str(b.email, 150).toLowerCase(), phone = str(b.phone, 20);
  const password = typeof b.password === 'string' ? b.password : '';
  if (!name) throw bad('Please enter your full name.');
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (!PHONE_RE.test(phone)) throw bad('Please enter a valid mobile number.');
  if (password.length < 8 || password.length > 128) throw bad('Password must be at least 8 characters.');
  if (b.consent !== true) throw bad('Please accept the consent statement.');
  const dup = new HttpError(409, 'An account with this email already exists. Please log in.');
  if (await store.getUserByEmail(email)) throw dup;
  const hash = await bcrypt.hash(password, 12);
  const seq = await store.nextSeq();
  const user = {
    id: `NSK-${new Date().getFullYear()}-${String(seq).padStart(4, '0')}`,
    role: 'candidate', name, email, hash, createdAt: now(), profile: { phone }
  };
  try { await store.insertUser(user); }
  catch (e) { if (e instanceof createStore.DuplicateError) throw dup; throw e; }
  await startSession(req, res, user);
  res.status(201).json(publicUser(user));
});

async function login(req, res, role) {
  const b = req.body || {};
  const id = str(b.identifier, 150);
  const password = typeof b.password === 'string' ? b.password : '';
  const record = rateLimit(`${req.ip}|${role}|${id.toLowerCase()}`);
  const u = id ? await store.getUserByLogin(role, id) : null;
  const ok = await bcrypt.compare(password, u ? u.hash : DUMMY_HASH);
  if (!u || !ok) {
    record();
    throw new HttpError(401, role === 'admin' ? 'Incorrect admin email or password.' : 'Incorrect email/Candidate ID or password.');
  }
  await startSession(req, res, u);
  res.json(publicUser(u));
}
app.post('/api/login', (req, res) => login(req, res, 'candidate'));
app.post('/api/admin/login', (req, res) => login(req, res, 'admin'));

app.post('/api/logout', async (req, res) => {
  const t = cookies(req)[COOKIE];
  if (t) await store.deleteSession(sha(t));
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

/* ----- candidate ----- */
app.get('/api/me', candidateOnly, (req, res) => res.json(publicUser(req.user)));
app.get('/api/me/resume', candidateOnly, (req, res) => sendResume(res, req.user));

function cleanProfile(b) {
  const p = {
    phone: str(b.phone, 20), dob: str(b.dob, 10), gender: str(b.gender, 30), city: str(b.city, 80),
    qualification: str(b.qualification, 40), experience: str(b.experience, 30), company: str(b.company, 100),
    expectedSalary: str(b.expectedSalary, 10), notice: str(b.notice, 20), link: str(b.link, 300),
    skills: str(b.skills, 300), about: str(b.about, 2000)
  };
  const name = str(b.name, 100);
  if (!name) throw bad('Please enter your full name.');
  if (REQUIRED.some((f) => !p[f])) throw bad('Please complete all required fields.');
  if (!PHONE_RE.test(p.phone)) throw bad('Please enter a valid mobile number.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.dob) || Number.isNaN(Date.parse(p.dob)) || new Date(p.dob) > new Date()) throw bad('Please enter a valid date of birth.');
  for (const [k, list] of Object.entries(OPTIONS)) if (!list.includes(p[k])) throw bad(`Please choose a valid ${k}.`);
  const sal = Number(p.expectedSalary);
  if (!Number.isFinite(sal) || sal < 500 || sal > 1000000) throw bad('Expected salary must be between AED 500 and AED 1,000,000 per month.');
  p.expectedSalary = String(Math.round(sal));
  if (p.link && !/^https?:\/\/\S+$/i.test(p.link)) throw bad('Link must start with http:// or https://');
  return { name, profile: p };
}

app.put('/api/me/profile', candidateOnly, upload.single('resume'), async (req, res) => {
  const { name, profile } = cleanProfile(req.body || {});
  const u = req.user;
  u.name = name;
  u.profile = profile;
  if (req.file) {
    const old = u.resume && u.resume.file;
    const file = crypto.randomUUID() + path.extname(req.file.originalname).toLowerCase();
    await store.putResume(file, req.file.buffer);
    u.resume = { file, originalName: req.file.originalname.slice(0, 150), size: req.file.size, uploadedAt: now() };
    if (old) await store.deleteResume(old);
  }
  u.updatedAt = now();
  await store.saveUser(u);
  res.json(publicUser(u));
});

app.get('/api/me/applications', candidateOnly, async (req, res) => {
  res.json((await store.listAppsByUser(req.user.id)).sort(newest));
});
app.post('/api/me/applications', candidateOnly, async (req, res) => {
  const jobId = str((req.body || {}).jobId, 60);
  const job = readJobs().find((j) => j.id === jobId);
  if (!job) throw new HttpError(404, 'This role is no longer open.');
  if (!completeness(req.user).complete) throw bad('Please complete your profile before applying.');
  const mine = await store.listAppsByUser(req.user.id);
  if (mine.some((a) => a.jobId === jobId && a.status !== 'Withdrawn')) throw new HttpError(409, 'You have already applied for this role.');
  const t = now();
  const a = { id: crypto.randomUUID(), userId: req.user.id, jobId, title: job.title, dept: job.dept, location: job.location, at: t, status: 'Submitted', history: [{ status: 'Submitted', at: t }] };
  await store.insertApp(a);
  res.status(201).json(a);
});
app.post('/api/me/applications/:id/withdraw', candidateOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  if (CLOSED.includes(a.status)) throw bad('This application can no longer be withdrawn.');
  a.status = 'Withdrawn';
  a.withdrawnAt = now();
  a.history.push({ status: 'Withdrawn', at: a.withdrawnAt, by: 'candidate' });
  await store.saveApp(a);
  res.json(a);
});

/* ----- admin ----- */
app.get('/api/admin/me', adminOnly, (req, res) => res.json(publicUser(req.user)));

app.get('/api/admin/summary', adminOnly, async (req, res) => {
  const [cands, apps] = await Promise.all([store.listCandidates(), store.listApps()]);
  const weekAgo = Date.now() - 7 * 864e5;
  const byStatus = {}, byJob = {};
  apps.forEach((a) => {
    byStatus[a.status] = (byStatus[a.status] || 0) + 1;
    if (a.status !== 'Withdrawn') byJob[a.title] = (byJob[a.title] || 0) + 1;
  });
  res.json({
    candidates: cands.length,
    newThisWeek: cands.filter((u) => Date.parse(u.createdAt) > weekAgo).length,
    completeProfiles: cands.filter((u) => completeness(u).complete).length,
    applications: apps.length,
    active: apps.filter((a) => !CLOSED.includes(a.status)).length,
    byStatus, byJob, statuses: STATUSES
  });
});

app.get('/api/admin/candidates', adminOnly, async (req, res) => {
  const q = str(req.query.q, 100).toLowerCase();
  const [cands, apps] = await Promise.all([store.listCandidates(), store.listApps()]);
  const counts = {};
  apps.forEach((a) => { if (a.status !== 'Withdrawn') counts[a.userId] = (counts[a.userId] || 0) + 1; });
  const list = cands.filter((u) => !q || [u.id, u.name, u.email, u.profile?.phone, u.profile?.city, u.profile?.skills]
    .join(' ').toLowerCase().includes(q));
  res.json(list.sort(newest).map((u) => {
    const p = u.profile || {};
    return {
      id: u.id, name: u.name, email: u.email, phone: p.phone || '', city: p.city || '',
      experience: p.experience || '', expectedSalary: p.expectedSalary || '', qualification: p.qualification || '',
      completeness: completeness(u).pct, hasResume: !!u.resume, applications: counts[u.id] || 0, createdAt: u.createdAt
    };
  }));
});
app.get('/api/admin/candidates/:id', adminOnly, async (req, res) => {
  const u = await findCandidate(req.params.id);
  res.json({ ...publicUser(u), applications: (await store.listAppsByUser(u.id)).sort(newest) });
});
app.get('/api/admin/candidates/:id/resume', adminOnly, async (req, res) => sendResume(res, await findCandidate(req.params.id)));

app.get('/api/admin/applications', adminOnly, async (req, res) => {
  const jobId = str(req.query.jobId, 60), status = str(req.query.status, 30);
  const [apps, cands] = await Promise.all([store.listApps(), store.listCandidates()]);
  const byId = new Map(cands.map((u) => [u.id, u]));
  res.json(apps.filter((a) => (!jobId || a.jobId === jobId) && (!status || a.status === status)).sort(newest).map((a) => {
    const u = byId.get(a.userId) || { profile: {} };
    return { ...a, candidate: { id: u.id, name: u.name, email: u.email, phone: u.profile?.phone, experience: u.profile?.experience, expectedSalary: u.profile?.expectedSalary, hasResume: !!u.resume } };
  }));
});
app.patch('/api/admin/applications/:id', adminOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a) throw new HttpError(404, 'Application not found.');
  const status = str((req.body || {}).status, 30);
  if (!STATUSES.includes(status)) throw bad('Invalid status.');
  if (a.status === 'Withdrawn') throw bad('The candidate has withdrawn this application.');
  a.status = status;
  a.updatedAt = now();
  a.history.push({ status, at: a.updatedAt, by: 'admin' });
  await store.saveApp(a);
  res.json(a);
});

app.get('/api/admin/export/candidates.csv', adminOnly, async (req, res) => {
  const [cands, apps] = await Promise.all([store.listCandidates(), store.listApps()]);
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const head = ['Candidate ID', 'Name', 'Email', 'Phone', 'Date of birth', 'Gender', 'City', 'Qualification', 'Experience',
    'Current company', 'Expected salary (AED/month)', 'Notice period', 'Skills', 'Link', 'Resume uploaded', 'Applications', 'Registered'];
  const rows = cands.sort(newest).map((u) => {
    const p = u.profile || {};
    const list = apps.filter((a) => a.userId === u.id).map((a) => `${a.title} (${a.status})`).join('; ');
    return [u.id, u.name, u.email, p.phone, p.dob, p.gender, p.city, p.qualification, p.experience, p.company,
      p.expectedSalary, p.notice, p.skills, p.link, u.resume ? 'Yes' : 'No', list, u.createdAt.slice(0, 10)];
  });
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="nishka-candidates-${now().slice(0, 10)}.csv"` });
  res.send('\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
});

/* ----- errors ----- */
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Resume must be 5 MB or smaller.' : 'Upload failed.' });
  }
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error. Please try again.' : err.message });
});

/* ----- admin account bootstrap ----- */
async function ensureAdmin() {
  // Ignore stray spaces or quotes that often sneak in when pasting into hosting dashboards.
  const clean = (v) => String(v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  const email = (clean(process.env.ADMIN_EMAIL) || 'admin@nishka.local').toLowerCase();
  const envPw = clean(process.env.ADMIN_PASSWORD) || undefined;
  const admin = await store.getAdmin();
  if (!admin) {
    if (PROD && !envPw) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD environment variables before starting in production.');
    const pw = envPw || crypto.randomBytes(9).toString('base64url');
    await store.insertUser({ id: 'ADMIN', role: 'admin', name: 'Administrator', email, hash: await bcrypt.hash(pw, 12), createdAt: now() });
    if (!envPw) console.log(`\n  Admin account created\n  Email:    ${email}\n  Password: ${pw}\n  Set ADMIN_EMAIL / ADMIN_PASSWORD in .env to change it.\n`);
  } else if (envPw && (admin.email !== email || !(await bcrypt.compare(envPw, admin.hash)))) {
    admin.email = email;
    admin.hash = await bcrypt.hash(envPw, 12);
    await store.saveUser(admin);
    console.log('  Admin login updated from environment settings');
  }
  console.log(`  Admin login email: ${email} (password ${envPw ? 'from ADMIN_PASSWORD setting' : 'unchanged'})`);
}

(async () => {
  store = await createStore();
  await ensureAdmin();
  app.listen(PORT, () => console.log(`Nishka Careers running on port ${PORT} (storage: ${store.kind})`));
})().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
