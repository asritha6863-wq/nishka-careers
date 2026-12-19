'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const createStore = require('./store');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (_) { /* .env is optional */ }

const PORT = Number(process.env.PORT) || 8080;
const PROD = process.env.NODE_ENV === 'production';
const JOBS_FILE = path.join(__dirname, 'jobs.json');
const COOKIE = 'nk_sid';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const STATUSES = ['Submitted', 'Under review', 'Shortlisted', 'Interview', 'Offered', 'Hired', 'Rejected'];
// Statuses that come from the Nishka One HR module for applications sent there (see syncFromHr)
const HR_STATUS = {
  under_review: 'Under review', shortlisted: 'Shortlisted', invited: 'Invited', details_submitted: 'Details submitted', documents_pending: 'Documents needed', interview: 'Interview',
  interviews_done: 'Interviews completed', offer: 'Offered', offer_accepted: 'Offer accepted', hired: 'Hired', on_hold: 'On hold',
  not_selected: 'Not selected', withdrawn: 'Withdrawn'
};
const CLOSED = ['Withdrawn', 'Hired', 'Rejected', 'Not selected', 'Offer accepted']; // candidate cannot withdraw these
const REQUIRED = ['phone', 'dob', 'gender', 'city', 'qualification', 'experience', 'skills', 'expectedSalary'];
const OPTIONS = {
  gender: ['Female', 'Male', 'Other', 'Prefer not to say'],
  qualification: ['10th / 12th', 'Diploma', 'Graduate', 'Post graduate', 'Other'],
  experience: ['Fresher', '1-3 years', '3-5 years', '5-10 years', '10+ years'],
  notice: ['', 'Immediate', '15 days', '30 days', '60 days', '90 days']
};

let store; // set at startup
const readJobs = () => JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));

/* ---------------- jobs from the Nishka One HR module ----------------
   Set NISHKA_HR_API (e.g. https://nishka-test.onrender.com) and the site lists the jobs HR publishes there
   (GET /api/public/careers/jobs) instead of jobs.json. Applications are forwarded to HR with the candidate's CV
   (POST /api/public/careers/apply/{slug}), so HR sees them under Candidates. Without the setting, jobs.json is used as before. */
const HR_API = String(process.env.NISHKA_HR_API || '').trim().replace(/\/+$/, '');
const HR_CACHE_MS = 60 * 1000;
let hrCache = { at: 0, jobs: [] };

function hrToJob(card, detail) {
  const req = (detail && detail.requirements) || {};
  const text = String((detail && detail.description) || card.summary || '');
  const lines = text.split(/\r?\n|(?<=\.)\s+(?=[A-Z])/).map((s) => s.replace(/^[-•*\d.)\s]+/, '').trim()).filter((s) => s.length > 2).slice(0, 12);
  const langs = (req.languages || card.languages || []).filter(Boolean);
  const openings = Number(card.openings) || 1;
  return {
    id: card.slug,
    hrSlug: card.slug,
    title: card.title,
    dept: card.department || '',
    location: card.location || 'UAE',
    type: openings > 1 ? `${openings} openings` : '1 opening',
    exp: card.min_years ? `${card.min_years}+ years` : (req.experience || 'Any experience'),
    posted: String(card.posted_at || '').slice(0, 10),
    summary: card.summary || '',
    responsibilities: lines,
    requirements: [req.education, req.experience, ...(req.technical_skills || []), ...(req.soft_skills || []),
      langs.length ? `Languages: ${langs.join(', ')}` : ''].map((s) => String(s || '').trim()).filter(Boolean)
  };
}

async function hrFetch(pathname, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeout || 20000);
  try { return await fetch(HR_API + pathname, { ...init, signal: ctrl.signal }); } finally { clearTimeout(timer); }
}

async function getJobs() {
  if (!HR_API) return readJobs();
  if (Date.now() - hrCache.at < HR_CACHE_MS) return hrCache.jobs;
  try {
    const r = await hrFetch('/api/public/careers/jobs', { timeout: 60000 }); // the free host may need a minute to wake up
    if (!r.ok) throw new Error(`HR jobs list: HTTP ${r.status}`);
    const cards = (await r.json()).items || [];
    const jobs = await Promise.all(cards.map(async (c) => {
      try {
        const d = await hrFetch(`/api/public/careers/jobs/${encodeURIComponent(c.slug)}`);
        return hrToJob(c, d.ok ? await d.json() : null);
      } catch (_) { return hrToJob(c, null); }
    }));
    hrCache = { at: Date.now(), jobs };
  } catch (e) {
    console.warn('[careers] could not load jobs from HR:', e.message, '- showing the last list');
    hrCache.at = Date.now() - HR_CACHE_MS + 15000; // try again in 15 seconds
  }
  return hrCache.jobs;
}

/* Live status from HR. Needs NISHKA_SYNC_KEY (the same value as CAREERS_SYNC_KEY on the Nishka One backend).
   HR returns only the candidate-facing status and message, never internal notes or scores. */
const HR_SYNC_KEY = String(process.env.NISHKA_SYNC_KEY || '').trim();
const SYNC_MS = 30 * 1000;
const lastSync = new Map(); // application id -> time of the last check

async function hrPost(pathname, body) {
  return hrFetch(pathname, { method: 'POST', body: JSON.stringify(body), timeout: 30000,
    headers: { 'Content-Type': 'application/json', 'X-Careers-Key': HR_SYNC_KEY } });
}

// An application is handled in HR when it was sent there, or (for older records) when its job comes from HR.
async function isHrApp(a) {
  if (a.sentToHr) return true;
  if (!HR_API) return false;
  return (await getJobs()).some((j) => j.hrSlug && j.id === a.jobId);
}

async function syncFromHr(apps, { force = false } = {}) {
  if (!HR_API || !HR_SYNC_KEY) return;
  const hrSlugs = new Set((await getJobs()).filter((j) => j.hrSlug).map((j) => j.id));
  const due = apps.filter((a) => (a.sentToHr || hrSlugs.has(a.jobId)) && a.status !== 'Withdrawn' && (force || Date.now() - (lastSync.get(a.id) || 0) > SYNC_MS));
  if (!due.length) return;
  const emails = new Map();
  for (const a of due) {
    if (!emails.has(a.userId)) emails.set(a.userId, ((await store.getUserById(a.userId)) || {}).email || '');
  }
  for (let i = 0; i < due.length; i += 200) {
    const part = due.slice(i, i + 200);
    let items = [];
    try {
      const r = await hrPost('/api/public/careers/status', { items: part.map((a) => ({ email: emails.get(a.userId), slug: a.jobId })) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      items = (await r.json()).items || [];
    } catch (e) { console.warn('[careers] status sync failed:', e.message); return; }
    for (let k = 0; k < part.length; k++) {
      const a = part[k], s = items[k];
      lastSync.set(a.id, Date.now());
      if (!s || !s.found || !HR_STATUS[s.code]) continue;
      const label = HR_STATUS[s.code];
      if (label === a.status && s.message === a.hrMessage && a.sentToHr) continue;
      if (label !== a.status) a.history.push({ status: label, at: now(), by: 'hr' });
      a.sentToHr = a.sentToHr || a.at;
      a.status = label;
      a.hrMessage = s.message || '';
      a.updatedAt = now();
      await store.saveApp(a);
    }
  }
}

// every two minutes, so the admin panel is up to date too
if (HR_API && HR_SYNC_KEY) {
  setInterval(() => { if (store) store.listApps().then((apps) => syncFromHr(apps)).catch((e) => console.warn('[careers] sync:', e.message)); }, 120 * 1000).unref();
}

// Sends the application with the candidate's CV to HR. Returns nothing on success; throws an HttpError the candidate can read.
async function sendToHr(job, user, clientIp) {
  if (!user.resume) throw bad('Please upload your resume first.');
  const ext = path.extname(user.resume.originalName).toLowerCase();
  if (!['.pdf', '.docx'].includes(ext)) throw bad('Please upload your resume as a PDF or DOCX file (Word .doc files are not accepted for this role).');
  const buf = await store.getResume(user.resume.file);
  if (!buf) throw bad('Your resume file is missing. Please upload it again in your profile.');
  const form = new FormData();
  form.append('full_name', user.name || '');
  form.append('email', user.email || '');
  form.append('consent', 'yes');
  form.append('source', 'careers_site');
  const p = user.profile || {};
  for (const [k, v] of [['phone', p.phone], ['city', p.city], ['experience', p.experience], ['expected_salary', p.expectedSalary], ['notice_period', p.notice]]) {
    if (v) form.append(k, String(v));
  }
  form.append('cv', new Blob([buf], { type: RESUME_EXT[ext] }), user.resume.originalName);
  let r;
  try {
    // The candidate's own address, so HR's limit of applications per address counts each candidate, not this server.
    r = await hrFetch(`/api/public/careers/apply/${encodeURIComponent(job.hrSlug)}`, { method: 'POST', body: form, timeout: 60000, headers: clientIp ? { 'X-Forwarded-For': clientIp } : {} });
  } catch (e) {
    console.warn('[careers] HR apply failed:', e.message);
    throw new HttpError(503, 'We could not send your application just now. Please try again in a minute.');
  }
  if (r.ok || r.status === 409) return; // 409: HR already has this email for this job
  let msg = '';
  try { msg = (await r.json()).detail || ''; } catch (_) { /* not JSON */ }
  if (r.status === 404) { hrCache.at = 0; throw new HttpError(404, 'This role is no longer open.'); }
  if (r.status === 429) throw new HttpError(429, 'Too many applications from your connection. Please try again later.');
  throw new HttpError(r.status >= 500 ? 503 : 400, typeof msg === 'string' && msg ? msg : 'HR could not accept the application. Please try again.');
}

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

// A profile counts as complete when every required field is filled and a resume is uploaded.
function completeness(u) {
  const p = u.profile || {};
  const done = REQUIRED.filter((f) => String(p[f] ?? '').trim()).length + (u.resume ? 1 : 0);
  const total = REQUIRED.length + 1;
  return { pct: Math.round((done / total) * 100), complete: done === total };
}
// Once complete, a profile is locked. Admin can unlock it (locked === false) for one more edit.
const isLocked = (u) => u.role === 'candidate' && completeness(u).complete && u.locked !== false;
function publicUser(u) {
  return {
    id: u.id, role: u.role, name: u.name, email: u.email, createdAt: u.createdAt,
    profile: u.profile || {},
    resume: u.resume ? { name: u.resume.originalName, uploadedAt: u.resume.uploadedAt } : null,
    completeness: u.role === 'candidate' ? completeness(u) : undefined,
    locked: u.role === 'candidate' ? isLocked(u) : undefined
  };
}
const WITHDRAW_REASONS = ['Accepted another offer', 'Salary expectations not met', 'Location not suitable', 'Role is not the right fit',
  'Personal reasons', 'Applied by mistake', 'Other'];
function withdrawalOf(a) {
  if (a.status !== 'Withdrawn') return null;
  const h = [...(a.history || [])].reverse().find((x) => x.status === 'Withdrawn');
  return h ? { at: h.at, reason: h.reason || '', note: h.note || '' } : null;
}
// Hide internal file names from candidates.
function publicApp(a) {
  const s = a.snapshot || {};
  return { ...a, snapshot: { ...s, resume: s.resume ? { name: s.resume.originalName } : null }, withdrawal: withdrawalOf(a) };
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
async function sendResume(res, u, resume = u.resume) {
  if (!resume) throw new HttpError(404, 'No resume uploaded.');
  const buf = await store.getResume(resume.file);
  if (!buf) throw new HttpError(404, 'Resume file is missing.');
  const ext = path.extname(resume.originalName).toLowerCase();
  res.attachment(`${u.id} - ${resume.originalName.replace(/[^\w.\- ]/g, '_')}`);
  res.type(RESUME_EXT[ext] || 'application/octet-stream');
  res.send(buf);
}

/* ---------------- email (for password reset) ---------------- */
// Brevo's HTTPS API works on hosts that block SMTP ports (Render's free plan does). SMTP is used otherwise.
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const MAIL_FROM = (process.env.MAIL_FROM || process.env.SMTP_USER || '').trim();
const MAIL_NAME = process.env.MAIL_FROM_NAME || 'Nishka Careers';
const smtp = process.env.SMTP_HOST ? nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465,
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
}) : null;
const mailEnabled = Boolean(MAIL_FROM && (process.env.BREVO_API_KEY || smtp));

async function sendMail(to, subject, text, html) {
  if (process.env.BREVO_API_KEY) {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: MAIL_NAME, email: MAIL_FROM }, to: [{ email: to }], subject, textContent: text, htmlContent: html })
    });
    if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return;
  }
  if (smtp) { await smtp.sendMail({ from: `"${MAIL_NAME}" <${MAIL_FROM}>`, to, subject, text, html }); return; }
  throw new Error('Email is not configured');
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
app.get('/api/jobs', async (req, res) => res.json((await getJobs()).map(({ hrSlug, ...j }) => j)));
// Apply links that HR copies (CAREERS_SITE_URL/apply/<slug>) open the job on the home page.
app.get('/apply/:slug', (req, res) => res.redirect(302, '/?job=' + encodeURIComponent(str(req.params.slug, 80))));
app.get('/api/config', (req, res) => res.json({ hrEmail: process.env.HR_EMAIL || 'careers@nishka.example', passwordResetByEmail: mailEnabled, withdrawReasons: WITHDRAW_REASONS }));

/* ----- forgot / reset password (candidates) ----- */
const RESET_MS = 30 * 60 * 1000;
const RESET_REPLY = 'If an account exists for this email, we have sent a password reset link. Please check your inbox and spam folder.';
app.post('/api/forgot-password', async (req, res) => {
  rateLimit(`${req.ip}|forgot`)(); // counts every request: max 10 per 15 minutes
  const email = str((req.body || {}).email, 150).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  const u = await store.getUserByEmail(email);
  if (u && u.role === 'candidate') {
    const token = crypto.randomBytes(32).toString('hex');
    await store.addReset({ hash: sha(token), userId: u.id, exp: Date.now() + RESET_MS });
    const link = `${APP_URL}/reset.html?token=${token}`;
    if (!mailEnabled) {
      if (PROD) console.error('Password reset requested but email is not configured (set BREVO_API_KEY or SMTP_* and MAIL_FROM).');
      else console.log(`  [dev] Password reset link for ${email}: ${link}`);
    } else {
      const first = u.name.split(' ')[0];
      sendMail(email, 'Reset your Nishka Careers password',
        `Hi ${first},\n\nUse this link to set a new password. It expires in 30 minutes:\n${link}\n\nIf you did not ask for this, you can ignore this email.\n\nNishka Careers`,
        `<p>Hi ${first.replace(/[<>&"]/g, '')},</p><p>Use the button below to set a new password. The link expires in 30 minutes.</p>
         <p><a href="${link}" style="background:#c0405f;color:#fff;padding:12px 22px;text-decoration:none;display:inline-block">Reset password</a></p>
         <p style="color:#777;font-size:13px">If you did not ask for this, you can ignore this email.</p><p>Nishka Careers</p>`)
        .catch((e) => console.error('Password reset email failed:', e.message));
    }
  }
  res.json({ ok: true, message: RESET_REPLY });
});
app.post('/api/reset-password', async (req, res) => {
  const b = req.body || {};
  const token = str(b.token, 100), password = typeof b.password === 'string' ? b.password : '';
  const expired = bad('This reset link is invalid or has expired. Please request a new one.');
  if (!/^[a-f0-9]{64}$/.test(token)) throw expired;
  if (password.length < 8 || password.length > 128) throw bad('Password must be at least 8 characters.');
  const r = await store.getReset(sha(token));
  const u = r && await store.getUserById(r.userId);
  if (!u || u.role !== 'candidate') throw expired;
  u.hash = await bcrypt.hash(password, 12);
  u.updatedAt = now();
  await store.saveUser(u);
  await store.deleteResets(u.id);
  await store.deleteSessionsForUser(u.id); // sign out everywhere
  res.json({ ok: true });
});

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
  const u = req.user;
  if (isLocked(u)) throw new HttpError(403, 'Your profile has been submitted and can no longer be edited. Please contact HR if something needs to change.');
  const { name, profile } = cleanProfile(req.body || {});
  if (!req.file && !u.resume) throw bad('Please upload your resume.');
  u.name = name;
  u.profile = profile;
  if (req.file) {
    const old = u.resume && u.resume.file;
    const file = crypto.randomUUID() + path.extname(req.file.originalname).toLowerCase();
    await store.putResume(file, req.file.buffer);
    u.resume = { file, originalName: req.file.originalname.slice(0, 150), size: req.file.size, uploadedAt: now() };
    // Keep the old file if an application still points to it.
    const used = old && (await store.listAppsByUser(u.id)).some((a) => a.snapshot?.resume?.file === old);
    if (old && !used) await store.deleteResume(old);
  }
  delete u.locked; // complete profiles lock again after saving
  u.updatedAt = now();
  await store.saveUser(u);
  res.json(publicUser(u));
});

app.get('/api/me/applications', candidateOnly, async (req, res) => {
  const apps = await store.listAppsByUser(req.user.id);
  await syncFromHr(apps).catch(() => {}); // the latest status from HR; on a problem the last known status is shown
  res.json(apps.sort(newest).map(publicApp));
});
app.get('/api/me/applications/:id', candidateOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  await syncFromHr([a]).catch(() => {});
  const p = req.user.profile || {};
  // Older applications have no snapshot; fall back to the current profile.
  const snapshot = a.snapshot || { expectedSalary: p.expectedSalary, experience: p.experience, notice: p.notice, resume: req.user.resume || null };
  const job = (await getJobs()).find((j) => j.id === a.jobId);
  res.json({ ...publicApp({ ...a, snapshot }), job: job ? (({ hrSlug, ...j }) => j)(job) : null, canWithdraw: !CLOSED.includes(a.status) });
});
app.get('/api/me/applications/:id/resume', candidateOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  await sendResume(res, req.user, a.snapshot?.resume || req.user.resume);
});
app.post('/api/me/applications', candidateOnly, async (req, res) => {
  const jobId = str((req.body || {}).jobId, 60);
  const job = (await getJobs()).find((j) => j.id === jobId);
  if (!job) throw new HttpError(404, 'This role is no longer open.');
  if (!completeness(req.user).complete) throw bad('Please complete your profile before applying.');
  const mine = await store.listAppsByUser(req.user.id);
  if (mine.some((a) => a.jobId === jobId && a.status !== 'Withdrawn')) throw new HttpError(409, 'You have already applied for this role.');
  if (job.hrSlug) await sendToHr(job, req.user, req.ip);   // HR must have it before we confirm to the candidate
  const t = now();
  const p = req.user.profile || {};
  const r = req.user.resume;
  const a = {
    id: crypto.randomUUID(), userId: req.user.id, jobId, title: job.title, dept: job.dept, location: job.location, at: t, status: 'Submitted',
    ...(job.hrSlug ? { sentToHr: t } : {}),
    history: [{ status: 'Submitted', at: t }],
    // What the candidate submitted with this application
    snapshot: { expectedSalary: p.expectedSalary, experience: p.experience, notice: p.notice, resume: r ? { file: r.file, originalName: r.originalName } : null }
  };
  await store.insertApp(a);
  res.status(201).json(publicApp(a));
});
/* ----- candidate page: details, documents, interviews and offer, handled by Nishka One HR -----
   The candidate is signed in here, so no e-mailed code is needed: this server asks HR for a private session
   (POST /api/public/careers/portal-session, with NISHKA_SYNC_KEY) and passes the calls on to HR's candidate portal. */
const DOC_EXT = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 10 },
  fileFilter: (req, file, cb) => (DOC_EXT[path.extname(file.originalname).toLowerCase()] ? cb(null, true) : cb(bad('Please upload a PDF, JPG or PNG file.')))
});
const portalCache = new Map(); // application id -> { token, session, until }

async function hrPortal(a, user, fresh) {
  if (!HR_API || !HR_SYNC_KEY) throw new HttpError(503, 'This step is not available right now. Please try again later.');
  const c = portalCache.get(a.id);
  if (!fresh && c && c.until > Date.now()) return c;
  let r;
  try { r = await hrPost('/api/public/careers/portal-session', { email: user.email, slug: a.jobId }); }
  catch (_) { throw new HttpError(503, 'We could not open your candidate page just now. Please try again in a minute.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status === 409 || r.status === 404 ? r.status : 503, typeof d.detail === 'string' ? d.detail : 'Your candidate page is not available right now.');
  const v = { token: d.token, session: d.session, until: Date.now() + Math.max(60, (d.expires_in || 7200) - 300) * 1000 };
  portalCache.set(a.id, v);
  return v;
}

// Calls HR's candidate portal for this application. raw = return the fetch Response (files).
async function portalCall(a, user, method, sub, { json, form, raw } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = await hrPortal(a, user, attempt > 0);
    const headers = { 'X-Portal-Session': p.session };
    let body;
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    let r;
    try { r = await hrFetch(`/api/public/candidate/${encodeURIComponent(p.token)}/${sub}`, { method, headers, body, timeout: 90000 }); }
    catch (_) { throw new HttpError(503, 'We could not reach HR just now. Please try again in a minute.'); }
    if ((r.status === 401 || r.status === 404) && attempt === 0) { portalCache.delete(a.id); continue; } // session or token renewed elsewhere
    if (raw && r.ok) return r;
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new HttpError(r.status >= 500 ? 503 : r.status, typeof d.detail === 'string' ? d.detail : 'Something went wrong. Please try again.');
    if (method !== 'GET') lastSync.delete(a.id); // the status changes: check HR again next time
    return d;
  }
  throw new HttpError(503, 'Your candidate page is not available right now.');
}

async function myHrApp(req) {
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  if (a.status === 'Withdrawn') throw bad('You withdrew this application.');
  if (!(await isHrApp(a))) throw bad('This application does not have an online candidate page.');
  return a;
}

const PORTAL_FIELDS = ['phone', 'nationality', 'date_of_birth', 'current_location', 'current_employer', 'notice_period', 'expected_salary', 'passport_number',
  'passport_expiry', 'visa_status', 'address', 'education', 'work_experience', 'emergency_contact_name', 'emergency_contact_phone', 'languages'];

app.get('/api/me/applications/:id/hr', candidateOnly, async (req, res) => {
  const a = await myHrApp(req);
  const me = await portalCall(a, req.user, 'GET', 'me');
  const p = req.user.profile || {};
  // what we already know from the careers profile, so the candidate does not type it twice
  const prefill = { phone: p.phone, date_of_birth: p.dob, current_location: p.city, current_employer: p.company, notice_period: p.notice,
    expected_salary: p.expectedSalary ? Number(p.expectedSalary) : undefined };
  res.json({ ...me, application: { ...Object.fromEntries(Object.entries(prefill).filter(([, v]) => v)), ...(me.application || {}) }, appId: a.id, title: a.title });
});
app.put('/api/me/applications/:id/hr/application', candidateOnly, async (req, res) => {
  const a = await myHrApp(req);
  const b = req.body || {};
  res.json(await portalCall(a, req.user, 'PUT', 'application', { json: Object.fromEntries(PORTAL_FIELDS.filter((k) => b[k] !== undefined && b[k] !== '').map((k) => [k, b[k]])) }));
});
app.post('/api/me/applications/:id/hr/submit', candidateOnly, async (req, res) => {
  res.json(await portalCall(await myHrApp(req), req.user, 'POST', 'application/submit', { json: {} }));
});
app.post('/api/me/applications/:id/hr/documents', candidateOnly, docUpload.single('file'), async (req, res) => {
  const a = await myHrApp(req);
  if (!req.file) throw bad('Please choose a file.');
  const f = new FormData();
  f.append('doc_type', str((req.body || {}).doc_type, 40));
  if ((req.body || {}).replaces) f.append('replaces', str(req.body.replaces, 40));
  f.append('file', new Blob([req.file.buffer], { type: DOC_EXT[path.extname(req.file.originalname).toLowerCase()] }), req.file.originalname.slice(0, 120));
  res.json(await portalCall(a, req.user, 'POST', 'documents', { form: f }));
});
async function passFile(res, r, fallbackName) {
  res.set('Content-Type', r.headers.get('content-type') || 'application/octet-stream');
  res.set('Content-Disposition', r.headers.get('content-disposition') || `attachment; filename="${fallbackName}"`);
  res.set('Cache-Control', 'private, no-store');
  res.send(Buffer.from(await r.arrayBuffer()));
}
app.get('/api/me/applications/:id/hr/documents/:docId', candidateOnly, async (req, res) => {
  const a = await myHrApp(req);
  await passFile(res, await portalCall(a, req.user, 'GET', `documents/${encodeURIComponent(str(req.params.docId, 40))}`, { raw: true }), 'document');
});
app.get('/api/me/applications/:id/hr/offer/letter', candidateOnly, async (req, res) => {
  const a = await myHrApp(req);
  await passFile(res, await portalCall(a, req.user, 'GET', 'offer/letter', { raw: true }), 'Nishka-offer.pdf');
});
app.post('/api/me/applications/:id/hr/offer/accept', candidateOnly, async (req, res) => {
  res.json(await portalCall(await myHrApp(req), req.user, 'POST', 'offer/accept', { json: {} }));
});
app.post('/api/me/applications/:id/hr/offer/decline', candidateOnly, async (req, res) => {
  res.json(await portalCall(await myHrApp(req), req.user, 'POST', 'offer/decline', { json: { reason: str((req.body || {}).reason, 500) } }));
});
app.post('/api/me/applications/:id/hr/offer/signed', candidateOnly, docUpload.single('file'), async (req, res) => {
  const a = await myHrApp(req);
  if (!req.file) throw bad('Please choose a file.');
  const f = new FormData();
  f.append('file', new Blob([req.file.buffer], { type: DOC_EXT[path.extname(req.file.originalname).toLowerCase()] }), req.file.originalname.slice(0, 120));
  res.json(await portalCall(a, req.user, 'POST', 'offer/signed', { form: f }));
});
// Messages with HR (shown in Nishka One on the candidate's screen; nothing is e-mailed).
app.post('/api/me/applications/:id/hr/messages', candidateOnly, async (req, res) => {
  const a = await myHrApp(req);
  const text = str((req.body || {}).text, 2000);
  if (text.length < 2) throw bad('Please write your message first.');
  res.json(await portalCall(a, req.user, 'POST', 'messages', { json: { text } }));
});
app.post('/api/me/applications/:id/hr/messages/read', candidateOnly, async (req, res) => {
  const a = await myHrApp(req);
  res.json(await portalCall(a, req.user, 'POST', 'messages/read', { json: {} }));
});

app.post('/api/me/applications/:id/withdraw', candidateOnly, async (req, res) => {
  const b = req.body || {};
  const reason = str(b.reason, 60), note = str(b.note, 500);
  if (!WITHDRAW_REASONS.includes(reason)) throw bad('Please choose a reason for withdrawing.');
  if (reason === 'Other' && !note) throw bad('Please tell us your reason in the details box.');
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  if (CLOSED.includes(a.status)) throw bad('This application can no longer be withdrawn.');
  if (HR_API && HR_SYNC_KEY && (await isHrApp(a))) {
    // HR must know first, otherwise the next status check would bring the application back
    let r;
    try { r = await hrPost('/api/public/careers/withdraw', { email: req.user.email, slug: a.jobId, reason: note ? `${reason}: ${note}` : reason }); }
    catch (e) { throw new HttpError(503, 'We could not withdraw your application just now. Please try again in a minute.'); }
    if (!r.ok && r.status !== 404) {
      let msg = ''; try { msg = (await r.json()).detail || ''; } catch (_) { /* not JSON */ }
      throw new HttpError(r.status === 409 ? 409 : 503, msg || 'We could not withdraw your application just now. Please try again.');
    }
  }
  a.status = 'Withdrawn';
  a.withdrawnAt = now();
  // The reason lives in the history entry so every storage type keeps it.
  a.history.push({ status: 'Withdrawn', at: a.withdrawnAt, by: 'candidate', reason, ...(note ? { note } : {}) });
  await store.saveApp(a);
  res.json(publicApp(a));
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
  res.json({ ...publicUser(u), applications: (await store.listAppsByUser(u.id)).sort(newest).map((a) => ({ ...a, withdrawal: withdrawalOf(a) })) });
});
app.get('/api/admin/candidates/:id/resume', adminOnly, async (req, res) => sendResume(res, await findCandidate(req.params.id)));
app.post('/api/admin/candidates/:id/unlock', adminOnly, async (req, res) => {
  const u = await findCandidate(req.params.id);
  u.locked = false;
  await store.saveUser(u);
  res.json(publicUser(u));
});

app.get('/api/admin/applications', adminOnly, async (req, res) => {
  const jobId = str(req.query.jobId, 60), status = str(req.query.status, 30);
  const [apps, cands] = await Promise.all([store.listApps(), store.listCandidates()]);
  const byId = new Map(cands.map((u) => [u.id, u]));
  res.json(apps.filter((a) => (!jobId || a.jobId === jobId) && (!status || a.status === status)).sort(newest).map((a) => {
    const u = byId.get(a.userId) || { profile: {} };
    return { ...a, withdrawal: withdrawalOf(a), candidate: { id: u.id, name: u.name, email: u.email, phone: u.profile?.phone, experience: u.profile?.experience, expectedSalary: u.profile?.expectedSalary, hasResume: !!u.resume } };
  }));
});
app.patch('/api/admin/applications/:id', adminOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a) throw new HttpError(404, 'Application not found.');
  const status = str((req.body || {}).status, 30);
  if (await isHrApp(a)) throw bad('This application is handled in Nishka One HR. Its status updates here automatically.');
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
    const list = apps.filter((a) => a.userId === u.id).map((a) => {
      const w = withdrawalOf(a);
      return `${a.title} (${a.status}${w && w.reason ? ': ' + w.reason + (w.note ? ' - ' + w.note : '') : ''})`;
    }).join('; ');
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
