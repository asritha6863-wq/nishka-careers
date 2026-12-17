'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const { parseResume } = require('./resume-parser');
const createStore = require('./store');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (_) { /* .env is optional */ }

const PORT = Number(process.env.PORT) || 8080;
const PROD = process.env.NODE_ENV === 'production';

const COOKIE = 'nk_sid';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const STATUSES = ['Submitted', 'Under review', 'Shortlisted', 'Interview', 'Offered', 'Hired', 'Rejected'];
const CLOSED = ['Withdrawn', 'Hired', 'Rejected']; // candidate cannot withdraw these
const REQUIRED = ['phone', 'dob', 'gender', 'city', 'qualification', 'experience', 'skills', 'expectedSalary', 'heardFrom', 'formerEmployee'];
const OPTIONS = {
  gender: ['Female', 'Male', 'Other', 'Prefer not to say'],
  qualification: ['10th / 12th', 'Diploma', 'Graduate', 'Post graduate', 'Other'],
  experience: ['Fresher', '1-3 years', '3-5 years', '5-10 years', '10+ years'],
  notice: ['', 'Immediate', '15 days', '30 days', '60 days', '90 days'],
  heardFrom: ['LinkedIn', 'Indeed', 'Naukri / Naukrigulf', 'Bayt', 'Nishka website', 'Instagram', 'Facebook', 'Employee referral',
    'Friend or family', 'Recruitment agency', 'Job fair', 'Newspaper', 'Walk-in at a Nishka store', 'Other'],
  formerEmployee: ['Yes', 'No']
};

let store; // set at startup
// Loaded after .env so NISHKA_ONE_URL is seen. Jobs come from Nishka One when it is set, otherwise from jobs.json.
const nishkaOne = require('./nishka-one');
const readJobs = () => nishkaOne.getJobs();

/* ---------------- helpers ---------------- */
const now = () => new Date().toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Phone numbers are stored as "+<country code> <number>", e.g. "+971 501234567".
const PHONE_RE = /^\+\d{1,4} \d{6,14}$/;
const PHONE_MSG = 'Please choose your country code and enter a valid mobile number.';
function phoneFrom(b) {
  if (b.phoneCode !== undefined || b.phoneNumber !== undefined) {
    const code = str(b.phoneCode, 5);
    const num = str(b.phoneNumber, 25).replace(/[\s\-().]/g, '').replace(/^0+/, '');
    return code && num ? `${code} ${num}` : '';
  }
  return str(b.phone, 25);
}
// Whole years between a YYYY-MM-DD date and today; null if the date is not real.
function ageFrom(dob) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || '')) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const t = new Date();
  let age = t.getUTCFullYear() - y;
  if (t.getUTCMonth() + 1 < m || (t.getUTCMonth() + 1 === m && t.getUTCDate() < d)) age--;
  return age;
}
const MIN_AGE = 16, MAX_AGE = 80;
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
    locked: u.role === 'candidate' ? isLocked(u) : undefined,
    age: u.role === 'candidate' ? ageFrom((u.profile || {}).dob) : undefined,
    linkedin: u.linkedin ? { name: u.linkedin.name, email: u.linkedin.email, at: u.linkedin.at } : null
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
  const { external, ...rest } = a; // internal sync details stay with HR
  return { ...rest, snapshot: { ...s, resume: s.resume ? { name: s.resume.originalName } : null }, withdrawal: withdrawalOf(a) };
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
// Old .doc files are not accepted: Nishka One and the resume reader only handle PDF and DOCX.
const RESUME_EXT = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 30 },
  fileFilter: (req, file, cb) => (RESUME_EXT[path.extname(file.originalname).toLowerCase()]
    ? cb(null, true) : cb(bad('Resume must be a PDF or DOCX file.')))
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
app.get('/api/jobs', async (req, res) => res.json(await readJobs()));
app.get('/api/config', (req, res) => res.json({ hrEmail: process.env.HR_EMAIL || 'careers@nishka.example', passwordResetByEmail: mailEnabled, withdrawReasons: WITHDRAW_REASONS, linkedinEnabled, minAge: MIN_AGE }));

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
  const name = str(b.name, 100), email = str(b.email, 150).toLowerCase(), phone = phoneFrom(b);
  const password = typeof b.password === 'string' ? b.password : '';
  if (!name) throw bad('Please enter your full name.');
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (!PHONE_RE.test(phone)) throw bad(PHONE_MSG);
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

/* ----- Apply with LinkedIn (Sign In with LinkedIn using OpenID Connect) ----- */
// LinkedIn only shares name, email and photo with ordinary apps; work history needs LinkedIn partner approval.
const LI_ID = (process.env.LINKEDIN_CLIENT_ID || '').trim(), LI_SECRET = (process.env.LINKEDIN_CLIENT_SECRET || '').trim();
const linkedinEnabled = Boolean(LI_ID && LI_SECRET);
const LI_REDIRECT = `${APP_URL}/auth/linkedin/callback`;
const LI_STATE = 'nk_li_state';

app.get('/auth/linkedin', async (req, res) => {
  if (!linkedinEnabled) return res.redirect('/dashboard.html?linkedin=off');
  const u = await sessionUser(req);
  if (!u || u.role !== 'candidate') return res.redirect('/index.html?login=1');
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(LI_STATE, state, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 10 * 60 * 1000, path: '/auth/linkedin' });
  const q = new URLSearchParams({ response_type: 'code', client_id: LI_ID, redirect_uri: LI_REDIRECT, state, scope: 'openid profile email' });
  res.redirect('https://www.linkedin.com/oauth/v2/authorization?' + q);
});

app.get('/auth/linkedin/callback', async (req, res) => {
  const fail = (why) => { if (why) console.error('LinkedIn sign-in failed:', why); res.redirect('/dashboard.html?linkedin=error'); };
  res.clearCookie(LI_STATE, { path: '/auth/linkedin' });
  if (!linkedinEnabled) return fail();
  const state = cookies(req)[LI_STATE];
  if (!state || str(req.query.state, 64) !== state) return fail('state mismatch');
  if (req.query.error) return fail(); // user cancelled
  const u = await sessionUser(req);
  if (!u || u.role !== 'candidate') return res.redirect('/index.html?login=1');
  try {
    const tok = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: str(req.query.code, 2000), redirect_uri: LI_REDIRECT, client_id: LI_ID, client_secret: LI_SECRET })
    });
    if (!tok.ok) return fail('token ' + tok.status);
    const { access_token: accessToken } = await tok.json();
    const info = await fetch('https://api.linkedin.com/v2/userinfo', { headers: { authorization: 'Bearer ' + accessToken } });
    if (!info.ok) return fail('userinfo ' + info.status);
    const p = await info.json();
    u.linkedin = { name: str(p.name, 100), email: str(p.email, 150).toLowerCase(), at: now() };
    await store.saveUser(u);
    res.redirect('/dashboard.html?linkedin=ok');
  } catch (e) { fail(e.message); }
});

/* ----- candidate ----- */
app.get('/api/me', candidateOnly, (req, res) => res.json(publicUser(req.user)));
app.get('/api/me/resume', candidateOnly, (req, res) => sendResume(res, req.user));

function cleanProfile(b) {
  const p = {
    phone: phoneFrom(b), dob: str(b.dob, 10), gender: str(b.gender, 30), city: str(b.city, 80),
    qualification: str(b.qualification, 40), experience: str(b.experience, 30), company: str(b.company, 100),
    expectedSalary: str(b.expectedSalary, 10), notice: str(b.notice, 20), link: str(b.link, 300),
    skills: str(b.skills, 300), about: str(b.about, 2000),
    heardFrom: str(b.heardFrom, 40), heardFromOther: str(b.heardFromOther, 100),
    formerEmployee: str(b.formerEmployee, 3), employeeId: str(b.employeeId, 20).toUpperCase()
  };
  const name = str(b.name, 100);
  if (!name) throw bad('Please enter your full name.');
  if (REQUIRED.some((f) => !p[f])) throw bad('Please complete all required fields.');
  if (!PHONE_RE.test(p.phone)) throw bad(PHONE_MSG);
  const age = ageFrom(p.dob);
  if (age === null || age < 0) throw bad('Please choose a valid date of birth (day, month and year).');
  if (age < MIN_AGE) throw bad(`You must be at least ${MIN_AGE} years old to apply.`);
  if (age > MAX_AGE) throw bad('Please check your date of birth.');
  for (const [k, list] of Object.entries(OPTIONS)) if (!list.includes(p[k])) throw bad(`Please choose a valid ${k}.`);
  const sal = Number(p.expectedSalary);
  if (!Number.isFinite(sal) || sal < 500 || sal > 1000000) throw bad('Expected salary must be between AED 500 and AED 1,000,000 per month.');
  p.expectedSalary = String(Math.round(sal));
  if (p.link && !/^https?:\/\/\S+$/i.test(p.link)) throw bad('Link must start with http:// or https://');
  if (p.heardFrom === 'Other' && !p.heardFromOther) throw bad('Please tell us where you heard about us.');
  if (p.heardFrom !== 'Other') p.heardFromOther = '';
  if (p.formerEmployee === 'Yes' && !/^[A-Z0-9][A-Z0-9\-\/]{1,19}$/.test(p.employeeId)) throw bad('Please enter your Nishka employee ID (letters and numbers only).');
  if (p.formerEmployee !== 'Yes') p.employeeId = '';
  return { name, profile: p };
}

app.put('/api/me/profile', candidateOnly, upload.single('resume'), async (req, res) => {
  const u = req.user;
  if (isLocked(u)) throw new HttpError(403, 'Your profile has been submitted and can no longer be edited. Please contact HR if something needs to change.');
  const { name, profile } = cleanProfile(req.body || {});
  if (!req.file && !u.resume) throw bad('Please upload your resume.');
  u.name = name;
  u.profile = profile;
  if (req.file) await saveResumeFile(u, req.file);
  delete u.locked; // complete profiles lock again after saving
  u.updatedAt = now();
  await store.saveUser(u);
  res.json(publicUser(u));
});

async function saveResumeFile(u, f) {
  const old = u.resume && u.resume.file;
  const file = crypto.randomUUID() + path.extname(f.originalname).toLowerCase();
  await store.putResume(file, f.buffer);
  u.resume = { file, originalName: f.originalname.slice(0, 150), size: f.size, uploadedAt: now() };
  // Keep the old file if an application still points to it.
  const used = old && (await store.listAppsByUser(u.id)).some((a) => a.snapshot?.resume?.file === old);
  if (old && !used) await store.deleteResume(old);
}

// "Autofill with Resume": save the resume and return the details we could read from it.
app.post('/api/me/resume/autofill', candidateOnly, upload.single('resume'), async (req, res) => {
  const u = req.user;
  if (isLocked(u)) throw new HttpError(403, 'Your profile has already been submitted.');
  if (!req.file) throw bad('Please choose your resume file.');
  const ext = path.extname(req.file.originalname).toLowerCase();
  const { readable, fields } = await parseResume(req.file.buffer, ext);
  await saveResumeFile(u, req.file);
  u.updatedAt = now();
  await store.saveUser(u);
  delete fields.email; // the account email cannot change
  res.json({ user: publicUser(u), readable, fields });
});

app.get('/api/me/applications', candidateOnly, async (req, res) => {
  res.json((await store.listAppsByUser(req.user.id)).sort(newest).map(publicApp));
});
app.get('/api/me/applications/:id', candidateOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  const p = req.user.profile || {};
  // Older applications have no snapshot; fall back to the current profile.
  const snapshot = a.snapshot || { expectedSalary: p.expectedSalary, experience: p.experience, notice: p.notice, resume: req.user.resume || null };
  res.json({ ...publicApp({ ...a, snapshot }), job: (await readJobs().catch(() => [])).find((j) => j.id === a.jobId) || null, canWithdraw: !CLOSED.includes(a.status) });
});
app.get('/api/me/applications/:id/resume', candidateOnly, async (req, res) => {
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  await sendResume(res, req.user, a.snapshot?.resume || req.user.resume);
});
app.post('/api/me/applications', candidateOnly, async (req, res) => {
  const jobId = str((req.body || {}).jobId, 60);
  const job = (await readJobs()).find((j) => j.id === jobId);
  if (!job) throw new HttpError(404, 'This role is no longer open.');
  if (!completeness(req.user).complete) throw bad('Please complete your profile before applying.');
  const mine = await store.listAppsByUser(req.user.id);
  if (mine.some((a) => a.jobId === jobId && a.status !== 'Withdrawn')) throw new HttpError(409, 'You have already applied for this role.');
  const t = now();
  const p = req.user.profile || {};
  const r = req.user.resume;
  const a = {
    id: crypto.randomUUID(), userId: req.user.id, jobId, title: job.title, dept: job.dept, location: job.location, at: t, status: 'Submitted',
    history: [{ status: 'Submitted', at: t }],
    // What the candidate submitted with this application
    snapshot: {
      expectedSalary: p.expectedSalary, experience: p.experience, notice: p.notice,
      heardFrom: p.heardFrom === 'Other' ? `Other: ${p.heardFromOther}` : p.heardFrom,
      formerEmployee: p.formerEmployee, employeeId: p.employeeId || '',
      resume: r ? { file: r.file, originalName: r.originalName } : null
    }
  };
  if (nishkaOne.enabled) a.external = { system: 'Nishka One', status: 'retry', attempts: 0, ip: req.ip };
  await store.insertApp(a);
  if (nishkaOne.enabled) await sendToNishkaOne(a, req.user);
  res.status(201).json(publicApp(a));
});

/* ----- forward applications to Nishka One (HR sees them there) ----- */
const MAX_TRIES = 12;
async function sendToNishkaOne(a, u) {
  const x = a.external;
  if (!x || x.status !== 'retry' || x.attempts >= MAX_TRIES || a.status === 'Withdrawn') return;
  try {
    const resume = a.snapshot && a.snapshot.resume;
    const cv = resume && await store.getResume(resume.file);
    const r = cv
      ? await nishkaOne.forwardApplication({ jobId: a.jobId, fullName: u.name, email: u.email, cv, cvName: resume.originalName, clientIp: x.ip })
      : { status: 'failed', message: 'No resume file found' };
    Object.assign(x, { status: r.status, message: r.message || '', attempts: x.attempts + 1, lastTry: now() }, r.reference ? { reference: r.reference } : {});
    if (r.status === 'sent') { x.sentAt = now(); delete x.ip; }
    if (r.status === 'failed') { delete x.ip; console.error(`Nishka One rejected application ${a.id}: ${r.message}`); }
    await store.saveApp(a);
  } catch (e) {
    console.error('Forwarding to Nishka One failed:', e.message);
  }
}
async function retryNishkaOne() {
  const pending = (await store.listApps()).filter((a) => a.external && a.external.status === 'retry' && a.external.attempts < MAX_TRIES);
  for (const a of pending) {
    const u = await store.getUserById(a.userId);
    if (u) await sendToNishkaOne(a, u);
  }
}
app.post('/api/me/applications/:id/withdraw', candidateOnly, async (req, res) => {
  const b = req.body || {};
  const reason = str(b.reason, 60), note = str(b.note, 500);
  if (!WITHDRAW_REASONS.includes(reason)) throw bad('Please choose a reason for withdrawing.');
  if (reason === 'Other' && !note) throw bad('Please tell us your reason in the details box.');
  const a = await store.getApp(req.params.id);
  if (!a || a.userId !== req.user.id) throw new HttpError(404, 'Application not found.');
  if (CLOSED.includes(a.status)) throw bad('This application can no longer be withdrawn.');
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
        age: ageFrom(p.dob),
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
  if (!STATUSES.includes(status)) throw bad('Invalid status.');
  if (a.status === 'Withdrawn') throw bad('The candidate has withdrawn this application.');
  a.status = status;
  a.updatedAt = now();
  a.history.push({ status, at: a.updatedAt, by: 'admin' });
  await store.saveApp(a);
  res.json(a);
});

app.post('/api/admin/applications/:id/resend', adminOnly, async (req, res) => {
  if (!nishkaOne.enabled) throw bad('Nishka One is not connected.');
  const a = await store.getApp(req.params.id);
  if (!a) throw new HttpError(404, 'Application not found.');
  if (a.status === 'Withdrawn') throw bad('The candidate has withdrawn this application.');
  const u = await store.getUserById(a.userId);
  if (!u) throw new HttpError(404, 'Candidate not found.');
  a.external = { system: 'Nishka One', status: 'retry', attempts: 0 };
  await sendToNishkaOne(a, u);
  res.json(a);
});

app.get('/api/admin/export/candidates.csv', adminOnly, async (req, res) => {
  const [cands, apps] = await Promise.all([store.listCandidates(), store.listApps()]);
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const head = ['Candidate ID', 'Name', 'Email', 'Phone', 'Date of birth', 'Age', 'Gender', 'City', 'Qualification', 'Experience',
    'Current company', 'Expected salary (AED/month)', 'Notice period', 'Skills', 'Link', 'How they heard about us', 'Former Nishka employee',
    'Employee ID', 'Resume uploaded', 'Applications', 'Registered'];
  const rows = cands.sort(newest).map((u) => {
    const p = u.profile || {};
    const list = apps.filter((a) => a.userId === u.id).map((a) => {
      const w = withdrawalOf(a);
      return `${a.title} (${a.status}${w && w.reason ? ': ' + w.reason + (w.note ? ' - ' + w.note : '') : ''})`;
    }).join('; ');
    return [u.id, u.name, u.email, p.phone, p.dob, ageFrom(p.dob) ?? '', p.gender, p.city, p.qualification, p.experience, p.company,
      p.expectedSalary, p.notice, p.skills, p.link,
      p.heardFrom === 'Other' ? `Other: ${p.heardFromOther || ''}` : p.heardFrom, p.formerEmployee, p.employeeId,
      u.resume ? 'Yes' : 'No', list, u.createdAt.slice(0, 10)];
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
  app.listen(PORT, () => console.log(`Nishka Careers running on port ${PORT} (storage: ${store.kind}; jobs: ${nishkaOne.enabled ? 'Nishka One at ' + nishkaOne.BASE : 'jobs.json'})`));
  if (nishkaOne.enabled) {
    setInterval(() => retryNishkaOne().catch((e) => console.error('Nishka One retry failed:', e.message)), 5 * 60 * 1000).unref();
    retryNishkaOne().catch(() => {});
  }
})().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
