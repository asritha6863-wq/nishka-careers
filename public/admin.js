(async function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = API.esc;
  let STATUSES = [], JOBS = [], booted = false;

  function toast(msg, isErr) {
    const t = $("#toast"); t.textContent = msg; t.className = "toast" + (isErr ? " bad" : ""); t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 5000);
  }
  const onAuthError = (ex) => { if (ex.status === 401) { showLogin(); return true; } toast(ex.message, true); return false; };

  function showLogin() {
    $("#loginView").hidden = false; $("#appView").hidden = true; $("#logout").hidden = true;
    $("#loginForm").identifier.focus();
  }

  async function boot() {
    let me;
    try { me = await API.get("/api/admin/me"); } catch (ex) { if (ex.status !== 401) alert(ex.message); showLogin(); return; }
    $("#loginView").hidden = true; $("#appView").hidden = false; $("#logout").hidden = false;
    $("#adminEmail").textContent = me.email;
    if (!booted) {
      booted = true;
      [JOBS] = await Promise.all([API.get("/api/jobs")]);
      JOBS.forEach((j) => $("#aJob").add(new Option(j.title, j.id)));
    }
    showTab("overview");
  }

  // Login
  const loginForm = $("#loginForm");
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = loginForm.querySelector(".error"), btn = loginForm.querySelector("button");
    err.textContent = "";
    if (!loginForm.checkValidity()) { err.textContent = "Please enter your email and password."; return; }
    btn.disabled = true;
    try {
      await API.post("/api/admin/login", { identifier: loginForm.identifier.value, password: loginForm.password.value });
      loginForm.reset();
      await boot();
    } catch (ex) { err.textContent = ex.message; }
    finally { btn.disabled = false; }
  });
  $("#logout").addEventListener("click", async () => { await API.post("/api/logout").catch(() => {}); showLogin(); });

  // Tabs
  function showTab(name) {
    document.querySelectorAll("#tabnav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    ["overview", "candidates", "applications"].forEach((t) => ($("#tab-" + t).hidden = t !== name));
    ({ overview: loadOverview, candidates: loadCandidates, applications: loadApplications })[name]();
  }
  $("#tabnav").addEventListener("click", (e) => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); });

  const statusSelect = (a) => a.status === "Withdrawn"
    ? `<span class="${API.statusClass(a.status)}">Withdrawn</span>${a.withdrawal && a.withdrawal.reason
      ? `<div class="wd-reason"><strong>Reason:</strong> ${esc(a.withdrawal.reason)}${a.withdrawal.note ? ` – ${esc(a.withdrawal.note)}` : ""}</div>` : ""}`
    : `<select class="status-select" data-app="${esc(a.id)}" aria-label="Status">${STATUSES.map((s) => `<option${s === a.status ? " selected" : ""}>${esc(s)}</option>`).join("")}</select>`;

  // Whether the application reached Nishka One
  const syncBadge = (a) => {
    const x = a.external; if (!x) return "";
    if (x.status === "sent") return `<div class="sync ok" title="${esc(x.message || "")}">✓ In Nishka One${x.reference ? " · ref " + esc(x.reference) : ""}</div>`;
    const again = a.status !== "Withdrawn" ? ` <button class="btn-link" data-resend="${esc(a.id)}">Send again</button>` : "";
    if (x.status === "failed") return `<div class="sync bad" title="${esc(x.message || "")}">✕ Not sent to Nishka One: ${esc(x.message || "rejected")}${again}</div>`;
    return `<div class="sync wait" title="${esc(x.message || "")}">… Waiting to send to Nishka One (tries: ${x.attempts || 0})${again}</div>`;
  };
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-resend]"); if (!b) return;
    b.disabled = true; b.textContent = "Sending...";
    try {
      const a = await API.post(`/api/admin/applications/${encodeURIComponent(b.dataset.resend)}/resend`);
      const ok = a.external && a.external.status === "sent";
      toast(ok ? "Sent to Nishka One." : "Still not sent: " + ((a.external && a.external.message) || "unknown error"), !ok);
      b.closest(".sync").outerHTML = syncBadge(a);
    } catch (ex) { b.disabled = false; b.textContent = "Send again"; onAuthError(ex); }
  });

  // Overview
  async function loadOverview() {
    try {
      const s = await API.get("/api/admin/summary");
      STATUSES = s.statuses;
      if ($("#aStatus").options.length === 1) [...STATUSES, "Withdrawn"].forEach((x) => $("#aStatus").add(new Option(x, x)));
      $("#kpis").innerHTML = [
        ["Candidates", s.candidates], ["New this week", s.newThisWeek], ["Complete profiles", s.completeProfiles],
        ["Applications", s.applications], ["Active applications", s.active]
      ].map(([l, v]) => `<div class="kpi"><strong>${v}</strong><span>${l}</span></div>`).join("");
      const rows = (obj, cls) => {
        const e = Object.entries(obj).sort((a, b) => b[1] - a[1]);
        return e.length ? `<table class="table compact"><tbody>${e.map(([k, v]) => `<tr><td>${cls ? `<span class="${API.statusClass(k)}">${esc(k)}</span>` : esc(k)}</td><td class="num">${v}</td></tr>`).join("")}</tbody></table>`
          : '<p class="muted">No applications yet.</p>';
      };
      $("#byJob").innerHTML = rows(s.byJob);
      $("#byStatus").innerHTML = rows(s.byStatus, true);
    } catch (ex) { onAuthError(ex); }
  }

  // Candidates
  let searchTimer;
  $("#cSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadCandidates, 250); });
  async function loadCandidates() {
    try {
      const list = await API.get("/api/admin/candidates?q=" + encodeURIComponent($("#cSearch").value.trim()));
      $("#cCount").textContent = list.length + (list.length === 1 ? " candidate" : " candidates");
      $("#cList").innerHTML = list.length ? `<table class="table"><thead><tr>
        <th>ID</th><th>Name</th><th>Contact</th><th>Age</th><th>City</th><th>Experience</th><th>Expected</th><th>Profile</th><th>Applied</th><th>Registered</th><th></th></tr></thead><tbody>
        ${list.map((c) => `<tr>
          <td data-label="ID">${esc(c.id)}</td>
          <td data-label="Name"><strong>${esc(c.name)}</strong></td>
          <td data-label="Contact">${esc(c.email)}<br><span class="muted">${esc(c.phone)}</span></td>
          <td data-label="Age">${c.age != null ? c.age : "—"}</td>
          <td data-label="City">${esc(c.city) || "—"}</td>
          <td data-label="Experience">${esc(c.experience) || "—"}</td>
          <td data-label="Expected">${API.aed(c.expectedSalary) || "—"}</td>
          <td data-label="Profile">${c.completeness}%${c.hasResume ? " · CV" : ""}</td>
          <td data-label="Applied">${c.applications}</td>
          <td data-label="Registered">${API.date(c.createdAt)}</td>
          <td><button class="btn-link" data-view="${esc(c.id)}">View</button></td></tr>`).join("")}
        </tbody></table>` : '<p class="muted">No candidates found.</p>';
    } catch (ex) { onAuthError(ex); }
  }

  // Applications
  ["#aJob", "#aStatus"].forEach((s) => $(s).addEventListener("change", loadApplications));
  async function loadApplications() {
    try {
      if (!STATUSES.length) await loadOverview();
      const qs = new URLSearchParams({ jobId: $("#aJob").value, status: $("#aStatus").value });
      const list = await API.get("/api/admin/applications?" + qs);
      $("#aCount").textContent = list.length + (list.length === 1 ? " application" : " applications");
      $("#aList").innerHTML = list.length ? `<table class="table"><thead><tr>
        <th>Candidate</th><th>Role</th><th>Applied</th><th>Experience</th><th>Expected</th><th>Status</th><th></th></tr></thead><tbody>
        ${list.map((a) => `<tr>
          <td data-label="Candidate"><strong>${esc(a.candidate.name)}</strong><br><span class="muted">${esc(a.candidate.id)} · ${esc(a.candidate.phone)}</span></td>
          <td data-label="Role">${esc(a.title)}<br><span class="muted">${esc(a.location)}</span>${syncBadge(a)}</td>
          <td data-label="Applied">${API.date(a.at)}</td>
          <td data-label="Experience">${esc(a.candidate.experience) || "—"}</td>
          <td data-label="Expected">${API.aed(a.candidate.expectedSalary) || "—"}</td>
          <td data-label="Status">${statusSelect(a)}</td>
          <td><button class="btn-link" data-view="${esc(a.candidate.id)}">View</button></td></tr>`).join("")}
        </tbody></table>` : '<p class="muted">No applications found.</p>';
    } catch (ex) { onAuthError(ex); }
  }

  // Status change (applications tab and candidate modal)
  document.addEventListener("change", async (e) => {
    const sel = e.target.closest(".status-select"); if (!sel) return;
    sel.disabled = true;
    try { await API.patch(`/api/admin/applications/${encodeURIComponent(sel.dataset.app)}`, { status: sel.value }); toast("Status updated to " + sel.value + "."); }
    catch (ex) { onAuthError(ex); }
    finally { sel.disabled = false; }
  });

  // Unlock a submitted profile so the candidate can correct it
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-unlock]"); if (!b) return;
    if (!confirm("Allow this candidate to edit their profile? It locks again after they save.")) return;
    b.disabled = true;
    try {
      await API.post(`/api/admin/candidates/${encodeURIComponent(b.dataset.unlock)}/unlock`);
      b.outerHTML = '<span class="muted">Candidate can edit their profile once more</span>';
      toast("Profile unlocked. The candidate can now make changes.");
    } catch (ex) { b.disabled = false; onAuthError(ex); }
  });

  // Candidate detail modal
  const modal = $("#candModal");
  const closeModal = () => { modal.hidden = true; document.body.style.overflow = ""; };
  modal.addEventListener("click", (e) => { if (e.target === modal || e.target.closest("[data-close]")) closeModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) closeModal(); });

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-view]"); if (!b) return;
    try {
      if (!STATUSES.length) await loadOverview();
      const c = await API.get("/api/admin/candidates/" + encodeURIComponent(b.dataset.view));
      const p = c.profile || {};
      const row = (k, v) => `<div><dt>${k}</dt><dd>${v || "—"}</dd></div>`;
      $("#candBody").innerHTML = `
        <p class="eyebrow">${esc(c.id)}</p>
        <h3 class="cand-name">${esc(c.name)}</h3>
        <p class="muted">Registered ${API.date(c.createdAt)} · Profile ${c.completeness.pct}% complete</p>
        <div class="cand-actions">
          <a class="btn btn-small" href="mailto:${esc(c.email)}">Email</a>
          ${p.phone ? `<a class="btn btn-small" href="tel:${esc(p.phone.replace(/\s/g, ""))}">Call</a>` : ""}
          ${c.resume ? `<a class="btn btn-outline dark" href="/api/admin/candidates/${encodeURIComponent(c.id)}/resume">Download resume</a>` : '<span class="muted">No resume uploaded</span>'}
          ${c.locked ? `<button class="btn btn-outline dark" data-unlock="${esc(c.id)}">Allow profile edit</button>`
            : c.completeness.complete ? '<span class="muted">Candidate can edit their profile once more</span>' : ""}
        </div>
        <dl class="details">
          ${row("Email", esc(c.email))}${row("Phone", esc(p.phone))}${row("Date of birth", esc(p.dob) + (c.age != null ? ` (age ${c.age})` : ""))}${row("Gender", esc(p.gender))}
          ${c.linkedin ? row("LinkedIn", "Connected as " + esc(c.linkedin.name)) : ""}
          ${row("City", esc(p.city))}${row("Qualification", esc(p.qualification))}${row("Experience", esc(p.experience))}${row("Current company", esc(p.company))}
          ${row("Expected salary", API.aed(p.expectedSalary) + (p.expectedSalary ? " / month" : ""))}${row("Notice period", esc(p.notice))}
          ${row("Link", p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener noreferrer">${esc(p.link)}</a>` : "")}
          ${row("Skills", esc(p.skills))}
          ${row("Heard about us", esc(p.heardFrom === "Other" ? `Other: ${p.heardFromOther || ""}` : p.heardFrom))}
          ${row("Worked at Nishka before", p.formerEmployee === "Yes" ? `<strong>Yes</strong>, employee ID ${esc(p.employeeId)}` : esc(p.formerEmployee))}
        </dl>
        ${p.about ? `<h5 class="sub">About</h5><p class="about">${esc(p.about)}</p>` : ""}
        <h5 class="sub">Applications</h5>
        ${c.applications.length ? `<table class="table"><thead><tr><th>Role</th><th>Applied</th><th>Status</th></tr></thead><tbody>
          ${c.applications.map((a) => `<tr><td data-label="Role">${esc(a.title)}${syncBadge(a)}</td><td data-label="Applied">${API.date(a.at)}</td><td data-label="Status">${statusSelect(a)}</td></tr>`).join("")}
          </tbody></table>` : '<p class="muted">No applications yet.</p>'}`;
      modal.hidden = false; document.body.style.overflow = "hidden";
      modal.querySelector(".close").focus();
    } catch (ex) { onAuthError(ex); }
  });

  boot();
})();
