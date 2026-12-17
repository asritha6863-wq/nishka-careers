'use strict';
// Connection to Nishka One (the HR system). HR posts vacancies there; this site shows them and forwards applications.
// If NISHKA_ONE_URL is not set, jobs come from jobs.json and nothing is forwarded.
const fs = require('fs');
const path = require('path');

const BASE = (process.env.NISHKA_ONE_URL || '').trim().replace(/\/+$/, '');
const enabled = Boolean(BASE);
const API = `${BASE}/api/public/careers`;
const JOBS_FILE = path.join(__dirname, 'jobs.json');
const CACHE_MS = 2 * 60 * 1000;

let cache = { at: 0, jobs: null };
let refreshing = null;

const titleCase = (s) => String(s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bIt\b/, 'IT').replace(/\bHr\b/, 'HR');
const list = (a) => (Array.isArray(a) ? a.filter(Boolean).map(String) : []);
const sentences = (t) => String(t || '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 3);

// Nishka One job -> the job shape this site uses
function toJob(card, detail) {
  const d = detail || card;
  const r = (detail && detail.requirements) || {};
  const years = Number(r.min_years || card.min_years || 0);
  const openings = Number(card.openings || 1);
  const requirements = [];
  if (r.education) requirements.push('Education: ' + r.education);
  if (r.experience) requirements.push('Experience: ' + r.experience);
  if (list(r.technical_skills).length) requirements.push('Technical skills: ' + list(r.technical_skills).join(', '));
  if (list(r.soft_skills).length) requirements.push('Soft skills: ' + list(r.soft_skills).join(', '));
  const langs = list(r.languages).length ? list(r.languages) : list(card.languages);
  if (langs.length) requirements.push('Languages: ' + langs.join(', '));
  const desc = d.description || card.summary || '';
  const resp = sentences(desc);
  return {
    id: String(card.slug),
    title: String(card.title || 'Open position'),
    dept: titleCase(card.department) || 'General',
    location: String(card.location || 'UAE'),
    type: openings > 1 ? `${openings} openings` : '1 opening',
    exp: years > 0 ? `${years % 1 ? years : Math.round(years)}+ years` : 'Any experience',
    posted: String(card.posted_at || ''),
    summary: String(card.summary || desc).trim(),
    responsibilities: resp.length > 1 ? resp : [],
    requirements,
    source: 'nishka-one'
  };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) { const e = new Error(`Nishka One ${r.status} for ${url}`); e.status = r.status; throw e; }
  return r.json();
}

async function refresh() {
  const data = await getJson(`${API}/jobs`);
  const cards = Array.isArray(data.items) ? data.items : [];
  const jobs = await Promise.all(cards.map(async (c) => {
    try { return toJob(c, await getJson(`${API}/jobs/${encodeURIComponent(c.slug)}`)); } catch (_) { return toJob(c, null); }
  }));
  cache = { at: Date.now(), jobs };
  return jobs;
}

// Open jobs. Uses a 2-minute cache; if Nishka One is unreachable, keeps showing the last list it had.
async function getJobs() {
  if (!enabled) return JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
  if (cache.jobs && Date.now() - cache.at < CACHE_MS) return cache.jobs;
  try {
    refreshing = refreshing || refresh().finally(() => { refreshing = null; });
    return await refreshing;
  } catch (e) {
    console.error('Could not load jobs from Nishka One:', e.message);
    if (cache.jobs) return cache.jobs;
    throw Object.assign(new Error('Job openings are temporarily unavailable. Please try again in a few minutes.'), { status: 503 });
  }
}

// Send an application to Nishka One. Returns { status, reference?, message? }:
//   sent      - accepted (or Nishka One already had it)
//   retry     - temporary problem, try again later
//   failed    - rejected for good (job closed, file not accepted, ...)
async function forwardApplication({ jobId, fullName, email, cv, cvName, clientIp }) {
  if (!enabled) return { status: 'skipped' };
  const fd = new FormData();
  fd.append('full_name', fullName);
  fd.append('email', email);
  fd.append('consent', 'true');
  fd.append('cv', new Blob([cv]), cvName);
  let r;
  try {
    r = await fetch(`${API}/apply/${encodeURIComponent(jobId)}`, {
      method: 'POST', body: fd, signal: AbortSignal.timeout(60000),
      // Nishka One limits applications per address, so pass on the candidate's address instead of this server's
      headers: clientIp ? { 'x-forwarded-for': clientIp } : {}
    });
  } catch (e) {
    return { status: 'retry', message: 'Nishka One unreachable: ' + e.message };
  }
  let body = {};
  try { body = await r.json(); } catch (_) { /* not JSON */ }
  const msg = typeof body.detail === 'string' ? body.detail : body.message || `HTTP ${r.status}`;
  if (r.ok) return { status: 'sent', reference: body.reference || '', message: body.message || '' };
  if (r.status === 409) return { status: 'sent', message: 'Already in Nishka One: ' + msg };
  if (r.status === 404 || r.status === 422 || r.status === 400) return { status: 'failed', message: msg };
  return { status: 'retry', message: msg }; // 429, 5xx
}

module.exports = { enabled, BASE, getJobs, forwardApplication };
