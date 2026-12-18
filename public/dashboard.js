(async function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = API.esc;
  const FIELDS = ["phone", "dob", "gender", "city", "qualification", "experience", "company", "expectedSalary", "notice", "link", "skills", "about"];
  const CLOSED = ["Withdrawn", "Hired", "Rejected", "Not selected", "Offer accepted"];
  // statuses from HR where the candidate has something to fill in or follow on the candidate page
  const HR_STEPS = ["Invited", "Details submitted", "Documents needed", "Interview", "Interviews completed", "Offered", "Offer accepted", "On hold"];

  let user, JOBS = [], apps = [], cfg = { hrEmail: "" };
  try {
    user = await API.me();
    if (!user) { location.replace("index.html"); return; }
    [JOBS, apps, cfg] = await Promise.all([API.get("/api/jobs"), API.get("/api/me/applications"), API.get("/api/config")]);
  } catch (ex) {
    $(".panel").innerHTML = `<p class="toast bad">${esc(ex.message)}</p>`;
    return;
  }

  const form = $("#profileForm");

  function toast(msg, isErr) {
    const t = $("#toast"); t.textContent = msg; t.className = "toast" + (isErr ? " bad" : ""); t.hidden = false;
    scrollTo({ top: 0, behavior: "smooth" });
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 6000);
  }

  function refreshSide() {
    const { pct } = user.completeness;
    $("#who").textContent = user.id;
    $("#avatar").textContent = user.name.trim().charAt(0).toUpperCase();
    $("#sName").textContent = user.name; $("#sId").textContent = user.id;
    $("#bar").style.width = pct + "%";
    $("#pctText").textContent = user.locked ? "Profile submitted" : "Profile " + pct + "% complete";
  }

  // Profile: editable form until submitted, then a read-only summary
  function renderProfile() {
    const locked = user.locked;
    $("#profileView").hidden = !locked;
    form.hidden = locked;
    $("#profileIntro").hidden = locked;
    if (locked) {
      const p = user.profile || {};
      const row = (k, v) => `<div><dt>${k}</dt><dd>${v || "—"}</dd></div>`;
      $("#profileDl").innerHTML =
        row("Full name", esc(user.name)) + row("Email", esc(user.email)) + row("Mobile number", esc(p.phone)) +
        row("Date of birth", esc(p.dob)) + row("Gender", esc(p.gender)) + row("Current city", esc(p.city)) +
        row("Qualification", esc(p.qualification)) + row("Experience", esc(p.experience)) + row("Current company", esc(p.company)) +
        row("Expected salary", p.expectedSalary ? API.aed(p.expectedSalary) + " / month" : "") + row("Notice period", esc(p.notice)) +
        row("Link", p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener noreferrer">${esc(p.link)}</a>` : "") +
        row("Key skills", esc(p.skills)) + row("About", esc(p.about)) +
        row("Resume", user.resume ? `<a href="/api/me/resume">${esc(user.resume.name)}</a>` : "");
      const hr = $("#hrLink"); hr.textContent = cfg.hrEmail; hr.href = "mailto:" + cfg.hrEmail;
      return;
    }
    form.name.value = user.name; form.email.value = user.email;
    FIELDS.forEach((f) => { if (form[f]) form[f].value = user.profile[f] || ""; });
    form.resume.value = "";
    form.resume.required = !user.resume;
    $("#resumeName").innerHTML = user.resume
      ? `Current resume: <a href="/api/me/resume">${esc(user.resume.name)}</a> (uploaded ${API.date(user.resume.uploadedAt)}). Choose a file only to replace it.`
      : "Please upload your resume.";
  }

  // Tabs
  function showTab(name) {
    document.querySelectorAll("#tabnav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    ["profile", "jobs", "apps"].forEach((t) => ($("#tab-" + t).hidden = t !== name));
    if (name === "jobs") renderJobs();
    if (name === "apps") renderApps();
  }
  $("#tabnav").addEventListener("click", (e) => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); });

  // Profile submit
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#pErr"); err.textContent = "";
    form.querySelectorAll(".invalid").forEach((i) => i.classList.remove("invalid"));
    const bad = [...form.elements].filter((el) => el.willValidate && !el.checkValidity());
    const file = form.resume.files[0];
    if (file && file.size > 5 * 1024 * 1024) { bad.push(form.resume); err.textContent = "Resume must be 5 MB or smaller."; }
    if (bad.length) {
      bad.forEach((el) => el.classList.add("invalid"));
      if (!err.textContent) err.textContent = "Please complete the highlighted fields.";
      bad[0].focus(); return;
    }
    if (!confirm("Submit your profile? After submitting you won't be able to edit it. Please check all details first.")) return;
    const fd = new FormData(form);
    if (!file) fd.delete("resume");
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Saving...";
    try {
      user = await API.put("/api/me/profile", fd);
      refreshSide(); renderProfile();
      const pending = sessionStorage.getItem("nk_pending");
      if (pending && user.completeness.complete) await applyTo(pending);
      else toast("Profile submitted.");
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false; btn.textContent = "Submit Profile";
    }
  });

  // Jobs
  const jDept = $("#jDept"), jSearch = $("#jSearch");
  [...new Set(JOBS.map((j) => j.dept))].sort().forEach((d) => jDept.add(new Option(d, d)));
  jDept.addEventListener("change", renderJobs); jSearch.addEventListener("input", renderJobs);

  function renderJobs() {
    const q = jSearch.value.trim().toLowerCase();
    const applied = new Set(apps.filter((a) => a.status !== "Withdrawn").map((a) => a.jobId));
    const list = JOBS.filter((j) => (!jDept.value || j.dept === jDept.value) && (!q || (j.title + " " + j.summary).toLowerCase().includes(q)));
    $("#jList").innerHTML = list.length ? list.map((j) => `
      <article class="job">
        <div>
          <h4>${esc(j.title)}</h4>
          <div class="tags"><span class="tag">${esc(j.dept)}</span><span class="tag">${esc(j.location)}</span><span class="tag">${esc(j.type)}</span><span class="tag">${esc(j.exp)}</span></div>
          <p>${esc(j.summary)}</p>
        </div>
        <div class="job-actions">${applied.has(j.id)
          ? `<button class="btn btn-outline dark" data-job="${esc(j.id)}">Applied · View</button>`
          : `<button class="btn btn-small" data-job="${esc(j.id)}">View &amp; Apply</button>`}</div>
      </article>`).join("") : '<p class="muted">No roles match your search.</p>';
  }
  $("#jList").addEventListener("click", (e) => {
    const card = e.target.closest("[data-job], .job");
    if (!card) return;
    const id = card.dataset.job || (card.querySelector("[data-job]") || {}).dataset?.job;
    if (id) openJob(id);
  });

  // Job description before applying
  const jobModal = $("#jobModal"), jobApply = $("#jobApply");
  let jobOpen = null;
  function openJob(id) {
    const j = JOBS.find((x) => x.id === id); if (!j) return;
    jobOpen = j;
    const list = (arr) => (arr && arr.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
    $("#jobBody").innerHTML = `
      <p class="eyebrow">Job description</p>
      <h3 class="cand-name" id="jobTitle">${esc(j.title)}</h3>
      <div class="tags"><span class="tag">${esc(j.dept)}</span><span class="tag">${esc(j.location)}</span><span class="tag">${esc(j.type)}</span><span class="tag">${esc(j.exp)}</span></div>
      <p class="about" style="margin-top:12px">${esc(j.summary)}</p>
      ${j.responsibilities ? `<h5 class="sub small">Responsibilities</h5>${list(j.responsibilities)}` : ""}
      ${j.requirements ? `<h5 class="sub small">Requirements</h5>${list(j.requirements)}` : ""}
      ${user.completeness.complete ? `<p class="muted" style="margin-top:16px">Your submitted profile and resume (${esc(user.resume ? user.resume.name : "")}) will be sent with this application. Expected salary: ${API.aed(user.profile.expectedSalary)} / month.</p>` : '<p class="muted" style="margin-top:16px">You need to submit your profile and resume before applying.</p>'}`;
    const applied = apps.some((a) => a.jobId === j.id && a.status !== "Withdrawn");
    jobApply.disabled = applied;
    jobApply.textContent = applied ? "Already applied" : "Apply for this role";
    openModal(jobModal);
  }
  jobApply.addEventListener("click", () => {
    if (!jobOpen) return;
    jobApply.disabled = true;
    closeModals();
    applyTo(jobOpen.id);
  });

  async function applyTo(id) {
    sessionStorage.removeItem("nk_pending");
    const job = JOBS.find((j) => j.id === id); if (!job) return;
    if (!user.completeness.complete) {
      sessionStorage.setItem("nk_pending", id);
      showTab("profile");
      toast(`Please complete your profile and upload your resume first. We will submit your application for "${job.title}" right after you save.`, true);
      return;
    }
    try {
      await API.post("/api/me/applications", { jobId: id });
      toast("Application submitted for " + job.title + ".");
    } catch (ex) { toast(ex.message, true); }
    apps = await API.get("/api/me/applications").catch(() => apps);
    showTab("apps");
  }

  // Applications list (click a row to see its summary)
  function renderApps() {
    $("#aList").innerHTML = apps.length ? `
      <p class="muted">Click an application to see its details.</p>
      <table class="table clickable"><thead><tr><th>Role</th><th>Location</th><th>Applied on</th><th>Status</th><th>Action</th></tr></thead><tbody>
      ${apps.map((a) => {
        const withdrawn = a.status === "Withdrawn";
        return `<tr class="${withdrawn ? "withdrawn" : ""}" data-app="${esc(a.id)}" tabindex="0">
          <td data-label="Role"><strong>${esc(a.title)}</strong></td>
          <td data-label="Location">${esc(a.location)}</td>
          <td data-label="Applied on">${API.date(a.at)}</td>
          <td data-label="Status"><span class="${API.statusClass(a.status)}">${esc(a.status)}</span></td>
          <td data-label="Action"><button class="btn-link" data-view="${esc(a.id)}">View</button>${HR_STEPS.includes(a.status)
            ? ` · <a class="btn-link" href="candidate.html?app=${encodeURIComponent(a.id)}">Open candidate page</a>` : ""}${!CLOSED.includes(a.status)
            ? ` · <button class="btn-link" data-withdraw="${esc(a.id)}" data-title="${esc(a.title)}">Withdraw</button>` : ""}</td></tr>`;
      }).join("")}
      </tbody></table>` : '<p class="muted">You have not applied to any roles yet.</p>';
  }

  // Withdraw with a reason
  const wdModal = $("#wdModal"), wdForm = $("#wdForm");
  (cfg.withdrawReasons || []).forEach((r) => wdForm.reason.add(new Option(r, r)));
  wdForm.reason.addEventListener("change", () => {
    const other = wdForm.reason.value === "Other";
    wdForm.note.required = other;
    $("#wdNoteReq").textContent = other ? "*" : "(optional)";
  });
  let wdTarget = null;
  function withdraw(id, title) {
    wdTarget = { id, title };
    wdForm.reset(); wdForm.note.required = false; $("#wdNoteReq").textContent = "(optional)";
    wdForm.querySelector(".error").textContent = "";
    wdForm.querySelectorAll(".invalid").forEach((i) => i.classList.remove("invalid"));
    $("#wdTitle").textContent = title;
    closeModals(false);
    openModal(wdModal);
  }
  wdForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = wdForm.querySelector(".error"); err.textContent = "";
    wdForm.querySelectorAll(".invalid").forEach((i) => i.classList.remove("invalid"));
    const bad = [...wdForm.elements].filter((el) => el.willValidate && !el.checkValidity());
    if (bad.length) {
      bad.forEach((el) => el.classList.add("invalid"));
      err.textContent = wdForm.reason.value === "Other" ? "Please choose a reason and tell us more." : "Please choose a reason.";
      bad[0].focus(); return;
    }
    const btn = wdForm.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      await API.post(`/api/me/applications/${encodeURIComponent(wdTarget.id)}/withdraw`, { reason: wdForm.reason.value, note: wdForm.note.value });
      closeModals();
      toast("Application for " + wdTarget.title + " withdrawn.");
      apps = await API.get("/api/me/applications").catch(() => apps);
      renderApps();
    } catch (ex) { err.textContent = ex.message; }
    finally { btn.disabled = false; }
  });

  $("#aList").addEventListener("click", (e) => {
    if (e.target.closest("a[href]")) return; // e.g. "Open candidate page"
    const w = e.target.closest("[data-withdraw]");
    if (w) { withdraw(w.dataset.withdraw, w.dataset.title); return; }
    const row = e.target.closest("[data-app]");
    if (row) openApp(row.dataset.app);
  });
  $("#aList").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.dataset.app) openApp(e.target.dataset.app); });

  // Shared modal open/close
  let lastFocus = null;
  function openModal(m) {
    if (!document.querySelector(".modal:not([hidden])")) lastFocus = document.activeElement;
    m.hidden = false; document.body.style.overflow = "hidden";
    const f = m.querySelector("select, input, .close"); if (f) f.focus();
  }
  function closeModals(restoreFocus = true) {
    document.querySelectorAll(".modal").forEach((m) => (m.hidden = true));
    document.body.style.overflow = "";
    if (restoreFocus && lastFocus) lastFocus.focus();
  }
  document.querySelectorAll(".modal").forEach((m) => m.addEventListener("click", (e) => {
    if (e.target === m || e.target.closest("[data-close]")) closeModals();
  }));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModals(); });

  const modal = $("#appModal");

  async function openApp(id) {
    let a;
    try { a = await API.get("/api/me/applications/" + encodeURIComponent(id)); } catch (ex) { toast(ex.message, true); return; }
    const j = a.job || {}, s = a.snapshot || {};
    const list = (arr) => (arr && arr.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
    $("#appBody").innerHTML = `
      <p class="eyebrow">Application summary</p>
      <h3 class="cand-name" id="appTitle">${esc(a.title)}</h3>
      <div class="tags"><span class="tag">${esc(a.dept || j.dept || "")}</span><span class="tag">${esc(a.location)}</span>${j.type ? `<span class="tag">${esc(j.type)}</span>` : ""}${j.exp ? `<span class="tag">${esc(j.exp)}</span>` : ""}</div>
      <dl class="details">
        <div><dt>Status</dt><dd><span class="${API.statusClass(a.status)}">${esc(a.status)}</span>${a.hrMessage ? `<div class="muted hr-msg">${esc(a.hrMessage)}</div>` : ""}</dd></div>
        <div><dt>Applied on</dt><dd>${API.date(a.at)}</dd></div>
        <div><dt>Expected salary</dt><dd>${s.expectedSalary ? API.aed(s.expectedSalary) + " / month" : "—"}</dd></div>
        <div><dt>Experience</dt><dd>${esc(s.experience) || "—"}</dd></div>
        <div><dt>Notice period</dt><dd>${esc(s.notice) || "—"}</dd></div>
        <div><dt>Resume submitted</dt><dd>${s.resume ? `<a href="/api/me/applications/${encodeURIComponent(a.id)}/resume">${esc(s.resume.name)}</a>` : "—"}</dd></div>
      </dl>
      <h5 class="sub">Job description</h5>
      ${a.job ? `<p class="about">${esc(j.summary)}</p>
        ${j.responsibilities ? `<h5 class="sub small">Responsibilities</h5>${list(j.responsibilities)}` : ""}
        ${j.requirements ? `<h5 class="sub small">Requirements</h5>${list(j.requirements)}` : ""}`
        : '<p class="muted">This role is no longer listed.</p>'}
      <h5 class="sub">Progress</h5>
      <ol class="timeline">${(a.history || []).map((h) => `<li><span class="${API.statusClass(h.status)}">${esc(h.status)}</span> <span class="muted">${API.date(h.at)}</span>${h.reason
        ? `<div class="wd-reason"><strong>Reason:</strong> ${esc(h.reason)}${h.note ? ` – ${esc(h.note)}` : ""}</div>` : ""}</li>`).join("")}</ol>
      ${a.canWithdraw ? `<button class="btn btn-outline dark" id="mWithdraw" style="margin-top:20px">Withdraw application</button>` : ""}`;
    const mw = $("#mWithdraw");
    if (mw) mw.addEventListener("click", () => withdraw(a.id, a.title));
    openModal(modal);
  }

  $("#logout").addEventListener("click", async () => {
    await API.post("/api/logout").catch(() => {});
    location.href = "index.html";
  });

  refreshSide(); renderProfile();
  const pending = sessionStorage.getItem("nk_pending");
  if (pending) applyTo(pending); else showTab(user.locked ? "jobs" : "profile");
})();
