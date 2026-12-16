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
