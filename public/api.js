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
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addEyes);
  else addEyes();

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
    statusClass: (s) => "badge st-" + String(s).toLowerCase().replace(/\s+/g, "-")
  };
})();
