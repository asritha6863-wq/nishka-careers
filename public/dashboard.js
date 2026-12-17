(async function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = API.esc;
  const FIELDS = ["city", "qualification", "experience", "company", "expectedSalary", "notice", "link", "skills", "about", "heardFrom", "heardFromOther", "employeeId"];
  const CLOSED = ["Withdrawn", "Hired", "Rejected"];
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  let user, JOBS = [], apps = [], cfg = { hrEmail: "", withdrawReasons: [], linkedinEnabled: false, minAge: 16 };
  try {
    user = await API.me();
    if (!user) { location.replace("index.html"); return; }
    [JOBS, apps, cfg] = await Promise.all([API.get("/api/jobs"), API.get("/api/me/applications"), API.get("/api/config")]);
  } catch (ex) {
    $(".panel").innerHTML = `<p class="toast bad">${esc(ex.message)}</p>`;
    return;
  }
  API.fillCountryCodes();

  const form = $("#profileForm");

  function toast(msg, isErr) {
    const t = $("#toast"); t.textContent = msg; t.className = "toast" + (isErr ? " bad" : ""); t.hidden = false;
    scrollTo({ top: 0, behavior: "smooth" });
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 8000);
  }

  function refreshSide() {
    const { pct } = user.completeness;
    $("#who").textContent = user.id;
    $("#avatar").textContent = user.name.trim().charAt(0).toUpperCase();
    $("#sName").textContent = user.name; $("#sId").textContent = user.id;
    $("#bar").style.width = pct + "%";
    $("#pctText").textContent = user.locked ? "Profile submitted" : "Profile " + pct + "% complete";
  }

  /* ---------- Date of birth: separate day / month / year with age ---------- */
  const dDay = form.dobDay, dMonth = form.dobMonth, dYear = form.dobYear;
  const thisYear = new Date().getFullYear();
  MONTHS.forEach((m, i) => dMonth.add(new Option(m, String(i + 1).padStart(2, "0"))));
  for (let y = thisYear - (cfg.minAge || 16); y >= thisYear - 80; y--) dYear.add(new Option(String(y), String(y)));
  function fillDays() {
    const keep = dDay.value;
    const n = dMonth.value && dYear.value ? new Date(+dYear.value, +dMonth.value, 0).getDate() : dMonth.value ? new Date(2000, +dMonth.value, 0).getDate() : 31;
    dDay.length = 1;
    for (let d = 1; d <= n; d++) dDay.add(new Option(String(d), String(d).padStart(2, "0")));
    if (keep && +keep <= n) dDay.value = keep;
  }
  function updateDob() {
    const dob = dDay.value && dMonth.value && dYear.value ? `${dYear.value}-${dMonth.value}-${dDay.value}` : "";
    form.dob.value = dob;
    const age = API.ageFrom(dob), out = $("#ageOut");
    out.classList.toggle("bad", age !== null && age < (cfg.minAge || 16));
    out.textContent = age === null ? "" : age < (cfg.minAge || 16) ? `Age ${age}. You must be at least ${cfg.minAge || 16} to apply.` : `Age: ${age} years`;
  }
  [dMonth, dYear].forEach((s) => s.addEventListener("change", () => { fillDays(); updateDob(); }));
  dDay.addEventListener("change", updateDob);
  function setDob(dob) {
    const m = String(dob || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    dYear.value = m ? m[1] : ""; dMonth.value = m ? m[2] : ""; fillDays(); dDay.value = m ? m[3] : "";
    updateDob();
  }
  fillDays();

  /* ---------- How did you hear about us / former employee ---------- */
  function syncExtraFields() {
    const other = form.heardFrom.value === "Other";
    $("#heardOtherWrap").hidden = !other;
    form.heardFromOther.required = other;
    const yes = form.formerEmployee.value === "Yes";
    $("#empIdWrap").hidden = !yes;
    form.employeeId.required = yes;
  }
  form.heardFrom.addEventListener("change", syncExtraFields);
  form.querySelectorAll('input[name="formerEmployee"]').forEach((r) => r.addEventListener("change", syncExtraFields));
  const heardText = (p) => (p.heardFrom === "Other" ? `Other: ${p.heardFromOther || ""}` : p.heardFrom);
  const formerText = (p) => (p.formerEmployee === "Yes" ? `Yes (employee ID ${p.employeeId})` : p.formerEmployee);

  function setPhone(phone) {
    const p = API.splitPhone(phone);
    form.phoneCode.value = p.code; form.phoneNumber.value = p.number;
  }

  /* ---------- Profile ---------- */
  function renderProfile() {
    const locked = user.locked;
    $("#profileView").hidden = !locked;
    form.hidden = locked;
    $("#profileIntro").hidden = locked;
    if (locked) {
      const p = user.profile || {};
      const row = (k, v) => `<div><dt>${k}</dt><dd>${v || "—"}</dd></div>`;
      const dobText = p.dob ? `${API.date(p.dob + "T00:00:00")}${user.age != null ? ` (age ${user.age})` : ""}` : "";
      $("#profileDl").innerHTML =
        row("Full name", esc(user.name)) + row("Email", esc(user.email)) + row("Mobile number", esc(p.phone)) +
        row("Date of birth", esc(dobText)) + row("Gender", esc(p.gender)) + row("Current city", esc(p.city)) +
        row("Qualification", esc(p.qualification)) + row("Experience", esc(p.experience)) + row("Current company", esc(p.company)) +
        row("Expected salary", p.expectedSalary ? API.aed(p.expectedSalary) + " / month" : "") + row("Notice period", esc(p.notice)) +
        row("Link", p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener noreferrer">${esc(p.link)}</a>` : "") +
        row("Key skills", esc(p.skills)) + row("About", esc(p.about)) +
        row("How you heard about us", esc(heardText(p))) + row("Worked at Nishka before", esc(formerText(p))) +
        row("Resume", user.resume ? `<a href="/api/me/resume">${esc(user.resume.name)}</a>` : "");
      const hr = $("#hrLink"); hr.textContent = cfg.hrEmail; hr.href = "mailto:" + cfg.hrEmail;
      return;
    }
    form.name.value = user.name; form.email.value = user.email;
    setPhone(user.profile.phone);
    setDob(user.profile.dob);
    form.gender.value = user.profile.gender || "";
    FIELDS.forEach((f) => { if (form[f]) form[f].value = user.profile[f] || ""; });
    form.querySelectorAll('input[name="formerEmployee"]').forEach((r) => { r.checked = r.value === user.profile.formerEmployee; });
    syncExtraFields();
    form.resume.value = "";
    renderResumeNote();
  }
  function renderResumeNote() {
    form.resume.required = !user.resume;
    $("#resumeName").innerHTML = user.resume
      ? `Current resume: <a href="/api/me/resume">${esc(user.resume.name)}</a> (uploaded ${API.date(user.resume.uploadedAt)}). Choose a file only to replace it.`
      : "Please upload your resume.";
  }

  // Put resume / LinkedIn suggestions into empty fields only
  function fillSuggestions(f) {
    let n = 0;
    const set = (el, v) => {
      if (!el || !v || String(el.value).trim()) return;
      if (el.tagName === "SELECT" && ![...el.options].some((o) => o.value === v)) return;
      el.value = v; n++;
      el.classList.add("filled");
    };
    if (f.name && (!form.name.value.trim() || form.name.value.trim().toLowerCase() === user.name.toLowerCase())) {
      if (form.name.value !== f.name) { form.name.value = f.name; form.name.classList.add("filled"); n++; }
    }
    if (f.phoneNumber && !form.phoneNumber.value.trim()) { form.phoneCode.value = f.phoneCode || "+971"; set(form.phoneNumber, f.phoneNumber); }
    if (f.dob && !form.dob.value) { setDob(f.dob); n++; }
    ["city", "qualification", "experience", "link", "skills"].forEach((k) => set(form[k], f[k]));
    return n;
  }

  /* ---------- Tabs ---------- */
  function showTab(name) {
    document.querySelectorAll("#tabnav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    ["profile", "jobs", "apps"].forEach((t) => ($("#tab-" + t).hidden = t !== name));
    if (name === "jobs") renderJobs();
    if (name === "apps") renderApps();
  }
  $("#tabnav").addEventListener("click", (e) => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); });

  /* ---------- Profile submit ---------- */
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    updateDob();
    const err = $("#pErr"); err.textContent = "";
    form.querySelectorAll(".invalid").forEach((i) => i.classList.remove("invalid"));
    const bad = [...form.elements].filter((el) => el.willValidate && !el.checkValidity());
    const file = form.resume.files[0];
    if (file && file.size > 5 * 1024 * 1024) { bad.push(form.resume); err.textContent = "Resume must be 5 MB or smaller."; }
    const age = API.ageFrom(form.dob.value);
    if (form.dob.value && (age === null || age < (cfg.minAge || 16))) { bad.push(dDay, dMonth, dYear); err.textContent = `You must be at least ${cfg.minAge || 16} years old to apply.`; }
    if (bad.length) {
      bad.forEach((el) => el.classList.add("invalid"));
      if (!err.textContent) err.textContent = "Please complete the highlighted fields.";
      bad[0].focus(); return;
    }
    if (!confirm("Submit your profile? After submitting you won't be able to edit it. Please check all details first.")) return;
    const fd = new FormData(form);
    ["dobDay", "dobMonth", "dobYear"].forEach((k) => fd.delete(k));
    if (!file) fd.delete("resume");
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Saving...";
    try {
      user = await API.put("/api/me/profile", fd);
      refreshSide(); renderProfile();
      const pending = sessionStorage.getItem("nk_pending");
      if (pending && user.completeness.complete) await submitApplication(pending);
      else toast("Profile submitted.");
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false; btn.textContent = "Submit Profile";
    }
  });

  /* ---------- Jobs ---------- */
  const jDept = $("#jDept"), jSearch = $("#jSearch");
  [...new Set(JOBS.map((j) => j.dept))].sort().forEach((d) => jDept.add(new Option(d, d)));
  jDept.addEventListener("change", renderJobs); jSearch.addEventListener("input", renderJobs);
  const hasActive = (jobId) => apps.some((a) => a.jobId === jobId && a.status !== "Withdrawn");

  function renderJobs() {
    const q = jSearch.value.trim().toLowerCase();
    const list = JOBS.filter((j) => (!jDept.value || j.dept === jDept.value) && (!q || (j.title + " " + j.summary).toLowerCase().includes(q)));
    $("#jList").innerHTML = list.length ? list.map((j) => `
      <article class="job" data-job="${esc(j.id)}">
        <div>
          <h4>${esc(j.title)}</h4>
          <div class="tags"><span class="tag">${esc(j.dept)}</span><span class="tag">${esc(j.location)}</span><span class="tag">${esc(j.type)}</span><span class="tag">${esc(j.exp)}</span></div>
          <p>${esc(j.summary)}</p>
        </div>
        <div class="job-actions">${hasActive(j.id)
          ? '<button class="btn btn-outline dark">Applied · View</button>'
          : '<button class="btn btn-small">View &amp; Apply</button>'}</div>
      </article>`).join("") : '<p class="muted">No roles match your search.</p>';
  }
  $("#jList").addEventListener("click", (e) => { const c = e.target.closest("[data-job]"); if (c) openJob(c.dataset.job); });

  /* ---------- Shared modal open / close ---------- */
  let lastFocus = null;
  function openModal(m) {
    if (!document.querySelector(".modal:not([hidden])")) lastFocus = document.activeElement;
    document.querySelectorAll(".modal").forEach((x) => { if (x !== m) x.hidden = true; });
    m.hidden = false; document.body.style.overflow = "hidden";
    const f = m.querySelector("select, input:not([type=hidden]):not([hidden]), .close"); if (f) f.focus();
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

  /* ---------- Job description ---------- */
  const jobApply = $("#jobApply");
  let jobOpen = null;
  const bullets = (arr) => (arr && arr.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  function openJob(id) {
    const j = JOBS.find((x) => x.id === id); if (!j) return;
    jobOpen = j;
    $("#jobBody").innerHTML = `
      <p class="eyebrow">Job description</p>
      <h3 class="cand-name" id="jobTitle">${esc(j.title)}</h3>
      <div class="tags"><span class="tag">${esc(j.dept)}</span><span class="tag">${esc(j.location)}</span><span class="tag">${esc(j.type)}</span><span class="tag">${esc(j.exp)}</span></div>
      <p class="about" style="margin-top:12px">${esc(j.summary)}</p>
      ${j.responsibilities ? `<h5 class="sub small">Responsibilities</h5>${bullets(j.responsibilities)}` : ""}
      ${j.requirements ? `<h5 class="sub small">Requirements</h5>${bullets(j.requirements)}` : ""}`;
    const applied = hasActive(j.id);
    jobApply.disabled = applied;
    jobApply.textContent = applied ? "Already applied" : "Apply for this role";
    openModal($("#jobModal"));
  }
  jobApply.addEventListener("click", () => { if (jobOpen) startApplication(jobOpen.id); });

  /* ---------- Start Your Application ---------- */
  const LI_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect width="24" height="24" rx="3" fill="#fff"/><path fill="#333" d="M5.3 9h2.9v9.5H5.3zM6.8 4.5a1.7 1.7 0 110 3.4 1.7 1.7 0 010-3.4zM10 9h2.8v1.3h.1c.4-.7 1.3-1.5 2.8-1.5 3 0 3.5 2 3.5 4.5v5.2h-2.9V14c0-1.1 0-2.5-1.5-2.5s-1.8 1.2-1.8 2.4v4.6H10z"/></svg>';
  function startApplication(id) {
    sessionStorage.removeItem("nk_pending");
    const job = JOBS.find((j) => j.id === id); if (!job) return;
    if (hasActive(id)) { toast("You have already applied for " + job.title + ".", true); return; }
    $("#startJob").textContent = job.title;
    const body = $("#startBody");
    if (user.completeness.complete) {
      const label = apps.length ? "Use My Last Application" : "Use My Submitted Profile";
      body.innerHTML = `
        <button class="start-btn primary" data-start="last" data-job="${esc(id)}">${label}</button>
        <p class="start-note">Your profile is submitted, so your saved details and resume are used. To change them, contact HR at ${esc(cfg.hrEmail)}.</p>`;
    } else {
      body.innerHTML = `
        <button class="start-btn primary" data-start="resume" data-job="${esc(id)}">Autofill with Resume</button>
        <button class="start-btn" data-start="manual" data-job="${esc(id)}">Apply Manually</button>
        <hr class="start-sep">
        <button class="start-btn li" data-start="linkedin" data-job="${esc(id)}">${LI_ICON}<span>Apply With LinkedIn</span></button>
        ${cfg.linkedinEnabled ? "" : '<p class="start-note">Apply With LinkedIn is not switched on yet.</p>'}`;
    }
    openModal($("#startModal"));
  }

  function confirmView(id) {
    const job = JOBS.find((j) => j.id === id), p = user.profile || {};
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v || "—"}</dd></div>`;
    $("#startBody").innerHTML = `
      <p class="muted" style="margin-bottom:6px">Please check the details that will be sent with your application.</p>
      <dl class="details">
        ${row("Name", esc(user.name))}${row("Email", esc(user.email))}${row("Mobile", esc(p.phone))}
        ${row("Age", user.age != null ? user.age + " years" : "")}${row("Experience", esc(p.experience))}${row("Notice period", esc(p.notice))}
        ${row("Expected salary", p.expectedSalary ? API.aed(p.expectedSalary) + " / month" : "")}${row("Resume", user.resume ? esc(user.resume.name) : "")}
        ${row("How you heard about us", esc(heardText(p)))}${row("Worked at Nishka before", esc(formerText(p)))}
      </dl>
      <button class="start-btn primary" data-start="submit" data-job="${esc(id)}">Submit Application</button>
      <button class="start-btn" data-start="back" data-job="${esc(id)}">Back</button>`;
    $("#startJob").textContent = job ? job.title : "";
  }

  const autofillFile = $("#autofillFile");
  let autofillJob = null;
  $("#startBody").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-start]"); if (!b) return;
    const id = b.dataset.job, kind = b.dataset.start;
    if (kind === "last") return confirmView(id);
    if (kind === "back") return startApplication(id);
    if (kind === "submit") { b.disabled = true; closeModals(false); return submitApplication(id); }
    if (kind === "manual") {
      sessionStorage.setItem("nk_pending", id);
      closeModals(false); showTab("profile");
      toast("Fill in your details and upload your resume, then click Submit Profile. Your application is sent straight after.");
      return;
    }
    if (kind === "resume") { autofillJob = id; autofillFile.value = ""; autofillFile.click(); return; }
    if (kind === "linkedin") {
      if (!cfg.linkedinEnabled) { toast("Apply With LinkedIn is not switched on yet. Please use Autofill with Resume or Apply Manually.", true); return; }
      sessionStorage.setItem("nk_pending", id);
      location.href = "/auth/linkedin";
    }
  });

  autofillFile.addEventListener("change", async () => {
    const file = autofillFile.files[0]; if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast("Resume must be 5 MB or smaller.", true); return; }
    const btn = $('#startBody [data-start="resume"]');
    if (btn) { btn.disabled = true; btn.textContent = "Reading your resume..."; }
    try {
      const fd = new FormData(); fd.append("resume", file);
      const r = await API.post("/api/me/resume/autofill", fd);
      user = r.user;
      sessionStorage.setItem("nk_pending", autofillJob);
      closeModals(false); showTab("profile");
      refreshSide(); renderResumeNote();
      const n = fillSuggestions(r.fields || {});
      toast(!r.readable
        ? "Your resume is saved, but we couldn't read details from this file. Please fill in the form, then click Submit Profile."
        : n ? `We filled in ${n} field${n === 1 ? "" : "s"} from your resume (highlighted). Please check them, complete the rest, then click Submit Profile.`
          : "Your resume is saved. We couldn't find details to fill in, so please complete the form, then click Submit Profile.");
    } catch (ex) {
      toast(ex.message, true);
      if (btn) { btn.disabled = false; btn.textContent = "Autofill with Resume"; }
    }
  });

  async function submitApplication(id) {
    sessionStorage.removeItem("nk_pending");
    const job = JOBS.find((j) => j.id === id); if (!job) return;
    if (!user.completeness.complete) { startApplication(id); return; }
    try {
      await API.post("/api/me/applications", { jobId: id });
      toast("Application submitted for " + job.title + ".");
    } catch (ex) { toast(ex.message, true); }
    apps = await API.get("/api/me/applications").catch(() => apps);
    showTab("apps");
  }

  /* ---------- Applications ---------- */
  function renderApps() {
    $("#aList").innerHTML = apps.length ? `
      <p class="muted">Click an application to see its details.</p>
      <table class="table clickable"><thead><tr><th>Role</th><th>Location</th><th>Applied on</th><th>Status</th><th>Action</th></tr></thead><tbody>
      ${apps.map((a) => `<tr class="${a.status === "Withdrawn" ? "withdrawn" : ""}" data-app="${esc(a.id)}" tabindex="0">
          <td data-label="Role"><strong>${esc(a.title)}</strong></td>
          <td data-label="Location">${esc(a.location)}</td>
          <td data-label="Applied on">${API.date(a.at)}</td>
          <td data-label="Status"><span class="${API.statusClass(a.status)}">${esc(a.status)}</span></td>
          <td data-label="Action"><button class="btn-link">View</button>${!CLOSED.includes(a.status)
            ? ` · <button class="btn-link" data-withdraw="${esc(a.id)}" data-title="${esc(a.title)}">Withdraw</button>` : ""}</td></tr>`).join("")}
      </tbody></table>` : '<p class="muted">You have not applied to any roles yet.</p>';
  }
  $("#aList").addEventListener("click", (e) => {
    const w = e.target.closest("[data-withdraw]");
    if (w) { withdraw(w.dataset.withdraw, w.dataset.title); return; }
    const row = e.target.closest("[data-app]");
    if (row) openApp(row.dataset.app);
  });
  $("#aList").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.dataset.app) openApp(e.target.dataset.app); });

  /* ---------- Withdraw with reason ---------- */
  const wdForm = $("#wdForm");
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
    openModal($("#wdModal"));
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

  /* ---------- Application summary ---------- */
  async function openApp(id) {
    let a;
    try { a = await API.get("/api/me/applications/" + encodeURIComponent(id)); } catch (ex) { toast(ex.message, true); return; }
    const j = a.job || {}, s = a.snapshot || {};
    $("#appBody").innerHTML = `
      <p class="eyebrow">Application summary</p>
      <h3 class="cand-name" id="appTitle">${esc(a.title)}</h3>
      <div class="tags"><span class="tag">${esc(a.dept || j.dept || "")}</span><span class="tag">${esc(a.location)}</span>${j.type ? `<span class="tag">${esc(j.type)}</span>` : ""}${j.exp ? `<span class="tag">${esc(j.exp)}</span>` : ""}</div>
      <dl class="details">
        <div><dt>Status</dt><dd><span class="${API.statusClass(a.status)}">${esc(a.status)}</span></dd></div>
        <div><dt>Applied on</dt><dd>${API.date(a.at)}</dd></div>
        <div><dt>Expected salary</dt><dd>${s.expectedSalary ? API.aed(s.expectedSalary) + " / month" : "—"}</dd></div>
        <div><dt>Experience</dt><dd>${esc(s.experience) || "—"}</dd></div>
        <div><dt>Notice period</dt><dd>${esc(s.notice) || "—"}</dd></div>
        <div><dt>Resume submitted</dt><dd>${s.resume ? `<a href="/api/me/applications/${encodeURIComponent(a.id)}/resume">${esc(s.resume.name)}</a>` : "—"}</dd></div>
        ${s.heardFrom ? `<div><dt>How you heard about us</dt><dd>${esc(s.heardFrom)}</dd></div>` : ""}
        ${s.formerEmployee ? `<div><dt>Worked at Nishka before</dt><dd>${esc(s.formerEmployee === "Yes" ? `Yes (employee ID ${s.employeeId})` : s.formerEmployee)}</dd></div>` : ""}
      </dl>
      <h5 class="sub">Job description</h5>
      ${a.job ? `<p class="about">${esc(j.summary)}</p>
        ${j.responsibilities ? `<h5 class="sub small">Responsibilities</h5>${bullets(j.responsibilities)}` : ""}
        ${j.requirements ? `<h5 class="sub small">Requirements</h5>${bullets(j.requirements)}` : ""}`
        : '<p class="muted">This role is no longer listed.</p>'}
      <h5 class="sub">Progress</h5>
      <ol class="timeline">${(a.history || []).map((h) => `<li><span class="${API.statusClass(h.status)}">${esc(h.status)}</span> <span class="muted">${API.date(h.at)}</span>${h.reason
        ? `<div class="wd-reason"><strong>Reason:</strong> ${esc(h.reason)}${h.note ? ` – ${esc(h.note)}` : ""}</div>` : ""}</li>`).join("")}</ol>
      ${a.canWithdraw ? `<button class="btn btn-outline dark" id="mWithdraw" style="margin-top:20px">Withdraw application</button>` : ""}`;
    const mw = $("#mWithdraw");
    if (mw) mw.addEventListener("click", () => withdraw(a.id, a.title));
    openModal($("#appModal"));
  }

  $("#logout").addEventListener("click", async () => {
    await API.post("/api/logout").catch(() => {});
    location.href = "index.html";
  });

  /* ---------- Start ---------- */
  refreshSide(); renderProfile();
  const qs = new URLSearchParams(location.search);
  const li = qs.get("linkedin");
  if (li) history.replaceState(null, "", location.pathname);
  const pending = sessionStorage.getItem("nk_pending");
  if (li === "ok" && user.linkedin && !user.locked) {
    showTab("profile");
    const n = fillSuggestions({ name: user.linkedin.name });
    toast(`Connected to LinkedIn as ${user.linkedin.name}.${n ? " We filled in your name." : ""} LinkedIn only shares your name and email, so please complete the rest and click Submit Profile.`);
  } else if (li === "error") {
    showTab("profile");
    toast("LinkedIn sign-in didn't work. Please try again, or use Autofill with Resume or Apply Manually.", true);
  } else if (pending) {
    showTab(user.locked ? "jobs" : "profile");
    startApplication(pending);
  } else {
    showTab(user.locked ? "jobs" : "profile");
  }
})();
