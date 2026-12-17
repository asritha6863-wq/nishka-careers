'use strict';
// Reads text from a PDF or DOCX resume and guesses profile fields from it.
// The guesses are suggestions only; the candidate checks them before submitting.
const mammoth = require('mammoth');
let unpdf; // ESM-only package, loaded on first use
async function pdfText(buffer) {
  unpdf = unpdf || await import('unpdf');
  const doc = await unpdf.getDocumentProxy(new Uint8Array(buffer));
  const { text } = await unpdf.extractText(doc, { mergePages: true });
  return Array.isArray(text) ? text.join('\n') : text;
}

const SKILLS = ['Sales', 'Retail sales', 'Customer service', 'Client relationship', 'CRM', 'Clienteling', 'Visual merchandising', 'Inventory management',
  'Store operations', 'Team leadership', 'Team management', 'Cash handling', 'POS', 'Billing', 'Communication', 'Negotiation',
  'Jewellery design', 'Jewelry design', 'CAD', 'Rhino', 'MatrixGold', 'JewelCAD', 'Sketching', 'Stone setting', 'Polishing', 'Casting', 'Goldsmith',
  'Gemology', 'Diamond grading', 'GIA', 'Hallmarking', 'Quality control',
  'Digital marketing', 'Social media', 'SEO', 'Google Ads', 'Meta Ads', 'Content writing', 'Photoshop', 'Illustrator', 'Canva',
  'E-commerce', 'Shopify', 'WooCommerce', 'Logistics', 'Order processing',
  'Accounting', 'Tally', 'GST', 'VAT', 'TDS', 'Excel', 'MS Office', 'SAP', 'Zoho', 'Bookkeeping', 'Reconciliation',
  'English', 'Arabic', 'Hindi', 'Malayalam', 'Tamil', 'Urdu', 'Tagalog'];
const CITIES = ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Al Ain', 'Ras Al Khaimah', 'Fujairah', 'Umm Al Quwain', 'Doha', 'Riyadh', 'Jeddah', 'Dammam',
  'Muscat', 'Kuwait City', 'Manama', 'Mumbai', 'Delhi', 'New Delhi', 'Bangalore', 'Bengaluru', 'Chennai', 'Hyderabad', 'Pune', 'Kolkata', 'Surat',
  'Ahmedabad', 'Jaipur', 'Kochi', 'Cochin', 'Thrissur', 'Kozhikode', 'Calicut', 'Trivandrum', 'Thiruvananthapuram', 'Coimbatore', 'Lucknow',
  'Karachi', 'Lahore', 'Islamabad', 'Dhaka', 'Colombo', 'Kathmandu', 'Manila', 'Cairo', 'Amman', 'Beirut', 'London'];
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function extractText(buffer, ext) {
  if (ext === '.pdf') return (await pdfText(buffer)) || '';
  if (ext === '.docx') return (await mammoth.extractRawText({ buffer })).value || '';
  return ''; // old .doc files are not supported
}

function guessPhone(text) {
  const m = text.match(/(\+\s?\d{1,4}[\s\-]?)?(\(?\d{2,4}\)?[\s\-]?\d{3,4}[\s\-]?\d{3,5})/);
  if (!m) return null;
  const raw = m[0];
  let digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+')) {
    // Try known codes from longest to shortest
    for (const code of ['971', '966', '974', '968', '965', '973', '880', '977', '962', '961', '91', '92', '94', '63', '20', '44', '1']) {
      if (digits.startsWith(code) && digits.length - code.length >= 6) return { code: '+' + code, number: digits.slice(code.length).replace(/^0+/, '') };
    }
    return null;
  }
  if (/^05\d{8}$/.test(digits)) return { code: '+971', number: digits.slice(1) };
  if (/^[6-9]\d{9}$/.test(digits)) return { code: '+91', number: digits };
  return null;
}

function guessDob(text) {
  const m = text.match(/(?:d\.?o\.?b\.?|date\s+of\s+birth|born(?:\s+on)?)\s*[:\-]?\s*(\d{1,2})(?:st|nd|rd|th)?[\s\/\-.]+([A-Za-z]{3,9}|\d{1,2})[\s\/\-.,]+(\d{4})/i);
  if (!m) return null;
  const d = Number(m[1]), y = Number(m[3]);
  const mo = /^\d+$/.test(m[2]) ? Number(m[2]) : MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith('sept') ? 4 : 3)];
  if (!mo || d < 1 || d > 31 || mo > 12) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt > new Date()) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function guessName(lines) {
  for (const line of lines.slice(0, 8)) {
    const l = line.replace(/\s+/g, ' ').trim();
    if (!l || /@|\d|resume|curriculum|vitae|profile|objective|summary/i.test(l)) continue;
    const words = l.split(' ');
    if (words.length >= 2 && words.length <= 4 && words.every((w) => /^[A-Za-z][A-Za-z.'\-]*$/.test(w))) {
      return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    }
  }
  return null;
}

function guessExperience(text) {
  const m = text.match(/(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:work\s+|professional\s+|relevant\s+|total\s+)?experience/i);
  if (m) {
    const n = Number(m[1]);
    return n < 1 ? 'Fresher' : n < 3 ? '1-3 years' : n < 5 ? '3-5 years' : n < 10 ? '5-10 years' : '10+ years';
  }
  return /\bfresher\b/i.test(text) ? 'Fresher' : null;
}

function guessQualification(text) {
  if (/\b(MBA|M\.?\s?Com|M\.?\s?Sc|M\.?\s?A\.?|MCA|M\.?\s?Tech|Master'?s?|Post\s?graduate|PGDM)\b/i.test(text)) return 'Post graduate';
  if (/\b(B\.?\s?Com|B\.?\s?Sc|B\.?\s?A\.?|BBA|BCA|B\.?\s?Tech|B\.?\s?E\.?|Bachelor'?s?|Graduate|Degree)\b/.test(text)) return 'Graduate';
  if (/\bDiploma\b/i.test(text)) return 'Diploma';
  if (/\b(12th|10th|HSC|SSC|Higher Secondary|High School)\b/i.test(text)) return '10th / 12th';
  return null;
}

async function parseResume(buffer, ext) {
  let text = '';
  try { text = await extractText(buffer, ext); } catch (_) { text = ''; }
  if (!text.trim()) return { readable: false, fields: {} };
  const lines = text.split(/\r?\n/);
  const fields = {};
  const email = text.match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/);
  if (email) fields.email = email[0].toLowerCase();
  const phone = guessPhone(text);
  if (phone) { fields.phoneCode = phone.code; fields.phoneNumber = phone.number; }
  const name = guessName(lines); if (name) fields.name = name;
  const dob = guessDob(text); if (dob) fields.dob = dob;
  const li = text.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9\-_%]+/i);
  if (li) fields.link = 'https://www.' + li[0].replace(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?/i, '');
  const city = CITIES.find((c) => new RegExp(`\\b${esc(c)}\\b`, 'i').test(text)); if (city) fields.city = city;
  const exp = guessExperience(text); if (exp) fields.experience = exp;
  const q = guessQualification(text); if (q) fields.qualification = q;
  const skills = SKILLS.filter((s) => new RegExp(`(^|[^A-Za-z])${esc(s)}([^A-Za-z]|$)`, 'i').test(text));
  if (skills.length) fields.skills = [...new Set(skills.map((s) => (s === 'Jewelry design' ? 'Jewellery design' : s)))].slice(0, 15).join(', ');
  return { readable: true, fields };
}

module.exports = { parseResume };
