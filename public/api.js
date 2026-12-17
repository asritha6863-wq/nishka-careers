// Small client for the Nishka Careers server API.
window.API = (function () {
  async function call(method, url, body) {
    const opt = { method, credentials: "same-origin", headers: { Accept: "application/json", "X-Requested-With": "nishka" } };
    if (body instanceof FormData) opt.body = body;
    else if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opt); } catch (_) { throw new Error("Cannot reach the server. Please check your connection."); }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const e = new Error((data && data.error) || "Something went wrong. Please try again.");
      e.status = res.status;
      throw e;
    }
    return data;
  }
  // Show / hide button on every password field
  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M2 12s3.6-7 10-7c2 0 3.8.7 5.3 1.7M22 12s-3.6 7-10 7c-2 0-3.8-.7-5.3-1.7"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-width="1.8" d="M3 3l18 18"/></svg>';
  function addEyes() {
    document.querySelectorAll('input[type="password"]:not([data-eye])').forEach((input) => {
      input.dataset.eye = "1";
      const wrap = document.createElement("span");
      wrap.className = "pw-wrap";
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pw-eye";
      btn.setAttribute("aria-label", "Show password");
      btn.innerHTML = EYE;
      btn.addEventListener("click", () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.innerHTML = show ? EYE_OFF : EYE;
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        input.focus();
      });
      wrap.appendChild(btn);
    });
  }
  // Country codes for phone fields (GCC and common home countries first)
  const COUNTRY_CODES = [
    ["+971", "UAE"], ["+966", "Saudi Arabia"], ["+974", "Qatar"], ["+968", "Oman"], ["+965", "Kuwait"], ["+973", "Bahrain"],
    ["+91", "India"], ["+92", "Pakistan"], ["+880", "Bangladesh"], ["+94", "Sri Lanka"], ["+977", "Nepal"], ["+63", "Philippines"],
    ["+20", "Egypt"], ["+962", "Jordan"], ["+961", "Lebanon"], ["+44", "United Kingdom"], ["+1", "USA / Canada"]
  ];
  function fillCountryCodes() {
    document.querySelectorAll("select[data-country-codes]:not([data-filled])").forEach((sel) => {
      sel.dataset.filled = "1";
      COUNTRY_CODES.forEach(([code, name]) => sel.add(new Option(`${name} (${code})`, code)));
      sel.value = "+971";
    });
  }
  function onReady() { addEyes(); fillCountryCodes(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady);
  else onReady();

  // "+971 501234567" -> { code: "+971", number: "501234567" }
  function splitPhone(phone) {
    const m = String(phone || "").match(/^(\+\d{1,4})\s*(.*)$/);
    const known = m && COUNTRY_CODES.some(([c]) => c === m[1]);
    return known ? { code: m[1], number: m[2].replace(/\s/g, "") } : { code: "+971", number: String(phone || "").replace(/^\+/, "").replace(/\s/g, "") };
  }
  // Whole years from a YYYY-MM-DD date; null if not a real date
  function ageFrom(dob) {
    const m = String(dob || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    const t = new Date();
    let age = t.getFullYear() - y;
    if (t.getMonth() + 1 < mo || (t.getMonth() + 1 === mo && t.getDate() < d)) age--;
    return age;
  }

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  return {
    get: (u) => call("GET", u),
    post: (u, b) => call("POST", u, b || {}),
    put: (u, b) => call("PUT", u, b),
    patch: (u, b) => call("PATCH", u, b),
    me: () => call("GET", "/api/me").catch((e) => { if (e.status === 401) return null; throw e; }),
    esc,
    date: (s) => (s ? new Date(s).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : ""),
    aed: (n) => (n ? "AED " + Number(n).toLocaleString("en-US") : ""),
    statusClass: (s) => "badge st-" + String(s).toLowerCase().replace(/\s+/g, "-"),
    splitPhone, ageFrom, fillCountryCodes
  };
})();
