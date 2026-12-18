(async function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = API.esc;
  let JOBS = [], me = null, myApps = [], cfg = { hrEmail: "", passwordResetByEmail: false };

  $("#year").textContent = new Date().getFullYear();

  // Mobile nav
  const nav = $("#nav"), burger = $("#burger");
  burger.addEventListener("click", () => burger.setAttribute("aria-expanded", nav.classList.toggle("open")));
  nav.addEventListener("click", (e) => { if (e.target.tagName === "A") { nav.classList.remove("open"); burger.setAttribute("aria-expanded", "false"); } });

  // Back to top
  const toTop = $("#toTop");
  addEventListener("scroll", () => toTop.classList.toggle("show", scrollY > 500), { passive: true });
  toTop.addEventListener("click", () => scrollTo({ top: 0, behavior: "smooth" }));

  // Count-up stats
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      const el = en.target, end = +el.dataset.count, t0 = performance.now();
      const tick = (t) => { const p = Math.min((t - t0) / 1200, 1); el.textContent = Math.round(end * p); if (p < 1) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      io.unobserve(el);
    });
  });
  document.querySelectorAll("[data-count]").forEach((el) => io.observe(el));

  function renderAuthLinks() {
    $("#authLinks").innerHTML = me
      ? `<a class="auth-link" href="dashboard.html"><span class="hide-sm">Hi, ${esc(me.name.split(" ")[0])} · </span>Dashboard</a>`
      : `<a class="auth-link" href="#" data-auth="login">Login<span class="hide-sm"> / Register</span></a>`;
  }

  // Modal helpers
  let lastFocus = null;
  const openModal = (m) => { lastFocus = document.activeElement; m.hidden = false; document.body.style.overflow = "hidden"; const f = m.querySelector("input,button.close"); if (f) f.focus(); };
  const closeModals = () => { document.querySelectorAll(".modal").forEach((m) => (m.hidden = true)); document.body.style.overflow = ""; if (lastFocus) lastFocus.focus(); };
  document.querySelectorAll(".modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) closeModals(); }));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModals(); });

  // Auth modal
  const authModal = $("#authModal"), loginForm = $("#loginForm"), regForm = $("#regForm"), forgotForm = $("#forgotForm");
  function showAuth(tab) {
    $("#authBody").hidden = false; $("#creds").hidden = true;
    authModal.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab || (tab === "forgot" && b.dataset.tab === "login")));
    loginForm.hidden = tab !== "login"; regForm.hidden = tab !== "register"; forgotForm.hidden = tab !== "forgot";
    [loginForm, regForm, forgotForm].forEach((f) => { f.querySelector(".error").textContent = ""; });
    forgotForm.querySelector(".ok-msg").hidden = true;
    if (authModal.hidden) openModal(authModal);
    const first = { login: loginForm, register: regForm, forgot: forgotForm }[tab].querySelector("input");
    if (first) first.focus();
  }
  $("#forgotLink").addEventListener("click", (e) => {
    e.preventDefault();
    forgotForm.email.value = loginForm.id.value.includes("@") ? loginForm.id.value : "";
    showAuth("forgot");
  });
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-auth]"); if (!a) return;
    e.preventDefault();
    if (me) { location.href = afterLogin(); return; }
    showAuth(a.dataset.auth);
  });
  // After logging in, go back to the candidate page the invitation e-mail opened (only our own candidate page), else the dashboard
  function afterLogin() {
    const next = sessionStorage.getItem("nk_next") || "";
    sessionStorage.removeItem("nk_next");
    return /^\/candidate\.html(\?[\w=&%-]*)?$/.test(next) ? next : "dashboard.html";
  }
  authModal.querySelector(".tabs").addEventListener("click", (e) => { const t = e.target.dataset.tab; if (t) showAuth(t); });

  function validate(form) {
    form.querySelectorAll(".invalid").forEach((i) => i.classList.remove("invalid"));
    const bad = [...form.elements].filter((el) => el.willValidate && !el.checkValidity());
    bad.forEach((el) => el.classList.add("invalid"));
    if (bad.length) { form.querySelector(".error").textContent = "Please complete the highlighted fields."; bad[0].focus(); }
    return !bad.length;
  }
  async function submit(form, fn) {
    const err = form.querySelector(".error"), btn = form.querySelector("button[type=submit]"), label = btn.textContent;
    err.textContent = ""; if (!validate(form)) return;
    btn.disabled = true; btn.textContent = "Please wait...";
    try { await fn(); } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; btn.textContent = label; }
  }

  loginForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(loginForm, async () => {
      await API.post("/api/login", { identifier: loginForm.id.value, password: loginForm.password.value });
      location.href = afterLogin();
    });
  });
  regForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(regForm, async () => {
      if (regForm.password.value !== regForm.confirm.value) { regForm.confirm.classList.add("invalid"); throw new Error("Passwords do not match."); }
      me = await API.post("/api/register", {
        name: regForm.name.value, email: regForm.email.value, phone: regForm.phone.value,
        password: regForm.password.value, consent: regForm.consent.checked
      });
      $("#cName").textContent = me.name.split(" ")[0]; $("#cId").textContent = me.id; $("#cEmail").textContent = me.email;
      $("#authBody").hidden = true; $("#creds").hidden = false; renderAuthLinks();
    });
  });
  forgotForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const ok = forgotForm.querySelector(".ok-msg");
    ok.hidden = true;
    submit(forgotForm, async () => {
      const r = await API.post("/api/forgot-password", { email: forgotForm.email.value });
      ok.textContent = cfg.passwordResetByEmail ? r.message
        : "Password reset by email is not switched on yet. Please contact HR at " + cfg.hrEmail + " to reset your password.";
      ok.hidden = false;
    });
  });
  $("#cGo").addEventListener("click", () => { location.href = "dashboard.html"; });
  $("#cCopy").addEventListener("click", (e) => {
    if (navigator.clipboard) navigator.clipboard.writeText($("#cId").textContent).then(() => { e.target.textContent = "Copied"; });
  });

  // Load data
  renderAuthLinks();
  try {
    const [jobs, user, config] = await Promise.all([API.get("/api/jobs"), API.me(), API.get("/api/config")]);
    JOBS = jobs; me = user; cfg = config;
    if (me) myApps = await API.get("/api/me/applications");
    $("#hrMail").innerHTML = 'Questions? <a href="mailto:' + esc(cfg.hrEmail) + '">' + esc(cfg.hrEmail) + "</a>";
  } catch (ex) {
    $("#count").textContent = ex.message;
  }
  renderAuthLinks();
  // Links such as index.html?login=1 (after a password reset) open the right form
  const qs = new URLSearchParams(location.search);
  if (!me && (qs.has("login") || qs.has("forgot"))) {
    history.replaceState(null, "", location.pathname);
    showAuth(qs.has("forgot") ? "forgot" : "login");
  }

  // Filters + job list
  const fDept = $("#fDept"), fLoc = $("#fLoc"), fType = $("#fType"), search = $("#search");
  const fill = (sel, key) => [...new Set(JOBS.map((j) => j[key]))].sort().forEach((v) => sel.add(new Option(v, v)));
  fill(fDept, "dept"); fill(fLoc, "location"); fill(fType, "type");

  function render() {
    const q = search.value.trim().toLowerCase();
    const list = JOBS.filter((j) =>
      (!fDept.value || j.dept === fDept.value) && (!fLoc.value || j.location === fLoc.value) &&
      (!fType.value || j.type === fType.value) &&
      (!q || (j.title + " " + j.dept + " " + j.summary).toLowerCase().includes(q))
    ).sort((a, b) => String(b.posted).localeCompare(String(a.posted)));
    $("#count").textContent = list.length + (list.length === 1 ? " role found" : " roles found");
    $("#empty").hidden = list.length > 0;
    $("#jobs").innerHTML = list.map((j) => `
      <article class="job" data-id="${esc(j.id)}" tabindex="0">
        <div>
          <h4>${esc(j.title)}</h4>
          <div class="tags"><span class="tag">${esc(j.dept)}</span><span class="tag">${esc(j.location)}</span><span class="tag">${esc(j.type)}</span><span class="tag">${esc(j.exp)}</span></div>
          <p>${esc(j.summary)}</p>
        </div>
        <div class="job-actions"><button class="btn btn-outline dark">View &amp; Apply</button></div>
      </article>`).join("");
  }
  [fDept, fLoc, fType].forEach((el) => el.addEventListener("change", render));
  search.addEventListener("input", render);
  $("#reset").addEventListener("click", () => { fDept.value = fLoc.value = fType.value = search.value = ""; render(); });
  if (JOBS.length) render();

  // Job modal
  const jobModal = $("#jobModal"), applyBtn = $("#applyBtn");
  let currentJob = null;
  $("#jobs").addEventListener("click", (e) => {
    const card = e.target.closest(".job"); if (!card) return;
    const job = (currentJob = JOBS.find((j) => j.id === card.dataset.id));
    $("#mDetail").innerHTML = `<h3 id="mTitle">${esc(job.title)}</h3>
      <div class="tags"><span class="tag">${esc(job.dept)}</span><span class="tag">${esc(job.location)}</span><span class="tag">${esc(job.type)}</span><span class="tag">${esc(job.exp)}</span></div>
      <p>${esc(job.summary)}</p>
      <h5>Responsibilities</h5><ul>${(job.responsibilities || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      <h5>Requirements</h5><ul>${(job.requirements || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`;
    const applied = myApps.some((a) => a.jobId === job.id && a.status !== "Withdrawn");
    applyBtn.disabled = applied;
    applyBtn.textContent = !me ? "Login to Apply" : applied ? "Already Applied" : "Apply Now";
    openModal(jobModal);
  });
  $("#jobs").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("job")) e.target.click(); });
  applyBtn.addEventListener("click", () => {
    sessionStorage.setItem("nk_pending", currentJob.id);
    if (!me) { closeModals(); showAuth("login"); return; }
    location.href = "dashboard.html";
  });
  // A shared apply link (/apply/<id> → /?job=<id>) opens that job straight away
  const wanted = qs.get("job");
  if (wanted) {
    history.replaceState(null, "", location.pathname);
    const card = [...document.querySelectorAll("#jobs .job")].find((c) => c.dataset.id === wanted);
    if (card) card.click();
    else if (JOBS.length) alert("This position is no longer open. Please look at our other openings.");
  }
})();
