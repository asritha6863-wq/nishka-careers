(async function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = API.esc;
  const FIELDS = ["phone", "dob", "gender", "city", "qualification", "experience", "company", "expectedSalary", "notice", "link", "skills", "about"];
  const CLOSED = ["Withdrawn", "Hired", "Rejected"];

  let user, JOBS = [], apps = [];
  try {
    user = await API.me();
    if (!user) { location.replace("index.html"); return; }
    [JOBS, apps] = await Promise.all([API.get("/api/jobs"), API.get("/api/me/applications")]);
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
    $("#bar").style.width = pct + "%"; $("#pctText").textContent = "Profile " + pct + "% complete";
  }

  function loadForm() {
    form.name.value = user.name; form.email.value = user.email;
    FIELDS.forEach((f) => { if (form[f]) form[f].value = user.profile[f] || ""; });
    form.resume.value = "";
    $("#resumeName").innerHTML = user.resume
      ? `Current resume: <a href="/api/me/resume">${esc(user.resume.name)}</a> (uploaded ${API.date(user.resume.uploadedAt)})`
      : "No resume uploaded yet.";
  }

  // Tabs
  function showTab(name) {
    document.querySelectorAll("#tabnav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    ["profile", "jobs", "apps"].forEach((t) => ($("#tab-" + t).hidden = t !== name));
    if (name === "jobs") renderJobs();
    if (name === "apps") renderApps();
  }
  $("#tabnav").addEventListener("click", (e) => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); });

  // Profile save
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
    const fd = new FormData(form);
    if (!file) fd.delete("resume");
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Saving...";
    try {
      user = await API.put("/api/me/profile", fd);
      refreshSide(); loadForm();
      const pending = sessionStorage.getItem("nk_pending");
      if (pending && user.completeness.complete) await applyTo(pending);
      else toast("Profile saved.");
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false; btn.textContent = "Save Profile";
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
          ? '<button class="btn btn-outline dark" disabled>Applied</button>'
          : `<button class="btn btn-small" data-apply="${esc(j.id)}">Apply</button>`}</div>
      </article>`).join("") : '<p class="muted">No roles match your search.</p>';
  }
  $("#jList").addEventListener("click", (e) => { const b = e.target.closest("[data-apply]"); if (b) { b.disabled = true; applyTo(b.dataset.apply); } });

  async function applyTo(id) {
    sessionStorage.removeItem("nk_pending");
    const job = JOBS.find((j) => j.id === id); if (!job) return;
    if (!user.completeness.complete) {
      sessionStorage.setItem("nk_pending", id);
      showTab("profile");
      toast(`Please complete your profile first. We will submit your application for "${job.title}" right after you save.`, true);
      return;
    }
    try {
      await API.post("/api/me/applications", { jobId: id });
      toast("Application submitted for " + job.title + ".");
    } catch (ex) { toast(ex.message, true); }
    apps = await API.get("/api/me/applications").catch(() => apps);
    showTab("apps");
  }

  // Applications
  function renderApps() {
    $("#aList").innerHTML = apps.length ? `
      <table class="table"><thead><tr><th>Role</th><th>Location</th><th>Applied on</th><th>Status</th><th>Action</th></tr></thead><tbody>
      ${apps.map((a) => {
        const withdrawn = a.status === "Withdrawn";
        return `<tr class="${withdrawn ? "withdrawn" : ""}"><td data-label="Role">${esc(a.title)}</td><td data-label="Location">${esc(a.location)}</td><td data-label="Applied on">${API.date(a.at)}</td><td data-label="Status"><span class="${API.statusClass(a.status)}">${esc(a.status)}</span></td><td data-label="Action">${!CLOSED.includes(a.status)
          ? `<button class="btn-link" data-withdraw="${esc(a.id)}" data-title="${esc(a.title)}">Withdraw</button>`
          : withdrawn ? `<span class="muted">${API.date(a.withdrawnAt)}</span>` : "—"}</td></tr>`;
      }).join("")}
      </tbody></table>` : '<p class="muted">You have not applied to any roles yet.</p>';
  }
  $("#aList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-withdraw]"); if (!b) return;
    if (!confirm(`Withdraw your application for "${b.dataset.title}"? You can apply again later if the role is still open.`)) return;
    b.disabled = true;
    try { await API.post(`/api/me/applications/${encodeURIComponent(b.dataset.withdraw)}/withdraw`); toast("Application for " + b.dataset.title + " withdrawn."); }
    catch (ex) { toast(ex.message, true); }
    apps = await API.get("/api/me/applications").catch(() => apps);
    renderApps();
  });

  $("#logout").addEventListener("click", async () => {
    await API.post("/api/logout").catch(() => {});
    location.href = "index.html";
  });

  refreshSide(); loadForm();
  const pending = sessionStorage.getItem("nk_pending");
  if (pending) applyTo(pending); else showTab("profile");
})();
