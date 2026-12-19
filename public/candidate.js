// The candidate's page for one application handled in Nishka One HR: details, documents, interviews and the offer.
// Opened from the invitation e-mail (candidate.html?job=<id>) or from My Applications (candidate.html?app=<id>).
(async function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = API.esc;
  const DOC_TYPES = [["passport", "Passport"], ["visa", "Visa"], ["emirates_id", "Emirates ID"], ["photo", "Passport-size photo"], ["certificate", "Certificate"],
    ["experience_letter", "Experience letter"], ["other", "Other document"]];
  const VISA = ["none", "visit", "employment", "residence", "cancelled", "other"];
  const CLOSED_STAGES = ["rejected", "withdrawn", "joined"];
  const when = (s) => (s ? new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Dubai", weekday: "long", day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" }) + " (Dubai time)" : "");
  const qs = new URLSearchParams(location.search);
  let user, app, data, tab = qs.get("tab") || "details";

  function toast(msg, isErr) {
    const t = $("#toast"); t.textContent = msg; t.className = "toast" + (isErr ? " bad" : ""); t.hidden = false;
    scrollTo({ top: 0, behavior: "smooth" });
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 7000);
  }
  const fail = (msg) => { $("#cTitle").textContent = "Candidate page"; $("#cBody").innerHTML = `<p class="cand-note">${esc(msg)}</p><p><a class="btn btn-outline dark" href="dashboard.html">Go to my dashboard</a></p>`; };

  // ---------- who and which application
  try { user = await API.me(); } catch (ex) { fail(ex.message); return; }
  if (!user) {
    sessionStorage.setItem("nk_next", location.pathname + location.search);   // come back here after logging in
    location.replace("index.html?login=1");
    return;
  }
  $("#who").textContent = user.name;
  $("#logout").addEventListener("click", async () => { try { await API.post("/api/logout"); } catch (_) { /* ignore */ } location.replace("index.html"); });
  let apps;
  try { apps = await API.get("/api/me/applications"); } catch (ex) { fail(ex.message); return; }
  app = apps.find((a) => a.id === qs.get("app")) || apps.find((a) => a.jobId === qs.get("job") && a.status !== "Withdrawn");
  if (!app) { fail("We could not find this application in your account. Please log in with the e-mail address you applied with."); return; }

  async function load() {
    try { data = await API.get(`/api/me/applications/${encodeURIComponent(app.id)}/hr`); }
    catch (ex) { fail(ex.message); return false; }
    render();
    return true;
  }

  // ---------- screens
  function render() {
    $("#cTitle").textContent = data.title || app.title;
    $("#cSub").textContent = [data.department, app.location].filter(Boolean).join(" · ");
    const st = data.status || {};
    const box = $("#cStatus");
    box.hidden = !st.label;
    box.innerHTML = `<span class="${API.statusClass(st.label)}">${esc(st.label)}</span><p>${esc(st.message || "")}</p>`;
    const tabs = [["details", "My details"], ["documents", "Documents"], ["interviews", "Interviews"]].concat(data.offer ? [["offer", "Offer"]] : [], [["messages", "Messages"]]);
    if (!tabs.some(([k]) => k === tab)) tab = "details";
    const pend = (data.documents_pending || []).length;
    const unread = tab === "messages" ? 0 : data.messages_unread || 0;
    const count = (k) => (k === "documents" && pend ? pend : k === "messages" && unread ? unread : 0);
    $("#cBody").innerHTML = `<nav class="cand-tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? "active" : ""}">${esc(l)}${count(k) ? ` <span class="dot-count">${count(k)}</span>` : ""}</button>`).join("")}</nav>
      <section class="cand-card">${tab === "details" ? details() : tab === "documents" ? documents() : tab === "interviews" ? interviews() : tab === "messages" ? messages() : offer()}</section>`;
    if (tab === "messages") {
      const list = $("#mList"); if (list) list.scrollTop = list.scrollHeight;
      if (data.messages_unread) { data.messages_unread = 0; API.post(`${base()}/messages/read`).catch(() => {}); }   // HR's messages are read now
    }
  }

  function messages() {
    const list = data.messages || [];
    const at = (s) => new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    return `<h3>Messages</h3><p class="muted">Write to the HR team about this application. HR answers here.</p>
      <div class="msg-list" id="mList">${list.length ? list.map((m) => `<div class="msg ${m.from === "hr" ? "msg-hr" : "msg-me"}">
          <div class="msg-who">${esc(m.from === "hr" ? "Nishka HR" : "You")} · ${esc(at(m.at))}</div><div class="msg-text">${esc(m.text)}</div></div>`).join("")
        : '<p class="muted">No messages yet.</p>'}</div>
      ${data.can_message === false ? "" : `<form id="mForm" class="msg-form"><textarea name="text" rows="3" maxlength="2000" placeholder="Write your message…" required></textarea>
        <button class="btn btn-solid" type="submit">Send</button></form>`}`;
  }
  const closed = () => CLOSED_STAGES.includes(data.stage);
  const formLocked = () => closed() || data.stage === "offered";

  function field(k, label, type = "text", extra = "") {
    const v = (data.application || {})[k];
    const val = Array.isArray(v) ? v.join(", ") : v ?? "";
    if (type === "textarea") return `<label class="full">${esc(label)}<textarea name="${k}" rows="3" ${extra}>${esc(val)}</textarea></label>`;
    return `<label>${esc(label)}<input name="${k}" type="${type}" value="${esc(val)}" ${extra}></label>`;
  }
  function details() {
    const ro = formLocked() ? "disabled" : "";
    const sent = data.application_submitted_at;
    return `<h3>My details ${sent ? '<span class="badge st-details-submitted">Sent to HR</span>' : ""}</h3>
      <p class="muted">Fields marked * are needed before you can send. ${sent ? "You can still correct and send again until an offer is made." : ""}</p>
      <form id="dForm" class="profile" novalidate><div class="grid">
        ${field("phone", "Mobile number *", "tel", ro)}${field("nationality", "Nationality *", "text", ro)}
        ${field("date_of_birth", "Date of birth *", "date", ro)}${field("current_location", "Where do you live now? *", "text", ro)}
        ${field("current_employer", "Current employer", "text", ro)}${field("notice_period", "Notice period *", "text", ro + ' placeholder="e.g. 30 days"')}
        ${field("expected_salary", "Expected salary (AED per month)", "number", ro + ' min="0" step="100"')}
        ${field("passport_number", "Passport number", "text", ro)}${field("passport_expiry", "Passport expiry", "date", ro)}
        <label>Visa status<select name="visa_status" ${ro}><option value="">Select</option>${VISA.map((v) => `<option${(data.application || {}).visa_status === v ? " selected" : ""}>${v}</option>`).join("")}</select></label>
        ${field("emergency_contact_name", "Emergency contact name", "text", ro)}${field("emergency_contact_phone", "Emergency contact phone", "tel", ro)}
        ${field("languages", "Languages (comma separated)", "text", ro)}
      </div>
      ${field("address", "Address", "textarea", ro)}
      ${field("education", "Education (degrees, schools, years)", "textarea", ro)}
      ${field("work_experience", "Work experience (employers, roles, years)", "textarea", ro)}
      ${formLocked() ? "" : `<div class="cand-actions"><button class="btn btn-outline dark" type="button" id="dSave">Save</button>
        <button class="btn btn-solid" type="button" id="dSend">Save and send to HR</button></div>`}
      </form>`;
  }
  function formBody() {
    const b = {};
    new FormData($("#dForm")).forEach((v, k) => { if (String(v).trim() !== "") b[k] = String(v).trim(); });
    if (b.expected_salary) b.expected_salary = Number(b.expected_salary);
    if (b.languages) b.languages = b.languages.split(",").map((x) => x.trim()).filter(Boolean);
    return b;
  }

  function documents() {
    const pend = data.documents_pending || [];
    const docs = data.documents || [];
    const stateTxt = { pending: ["Being checked", "st-under-review"], approved: ["Approved", "st-hired"], reupload: ["Upload again", "st-not-selected"] };
    return `<h3>Documents</h3><p class="muted">PDF, JPG or PNG, up to 5 MB each. Passport and photo are required.</p>
      ${pend.length ? `<div class="cand-pending"><strong>Still needed</strong><ul>${pend.map((p) => `<li>${esc(p.label)}: ${p.reason === "missing" ? "not uploaded yet" : `please upload again. ${esc(p.remark || "")}`}</li>`).join("")}</ul></div>` : ""}
      ${closed() ? "" : `<form id="upForm" class="cand-upload"><select name="doc_type" aria-label="Document type">${DOC_TYPES.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
        <input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required><button class="btn btn-solid" type="submit">Upload</button></form>`}
      ${docs.length ? docs.map((d) => `<div class="cand-doc"><div><a href="/api/me/applications/${encodeURIComponent(app.id)}/hr/documents/${encodeURIComponent(d.doc_id)}">${esc(d.label)} · ${esc(d.filename)}</a>
          ${d.state === "reupload" && d.remark ? `<p class="cand-remark">HR: ${esc(d.remark)}</p>` : ""}</div>
          <div class="cand-doc-side"><span class="badge ${stateTxt[d.state][1]}">${stateTxt[d.state][0]}</span>
          ${d.state === "reupload" && !closed() ? `<label class="btn btn-outline dark btn-small">Upload again<input type="file" hidden accept=".pdf,.jpg,.jpeg,.png" data-redo="${esc(d.doc_id)}" data-type="${esc(d.type)}"></label>` : ""}</div></div>`).join("")
        : '<p class="muted">Nothing uploaded yet.</p>'}`;
  }

  let openStep = null;   // the interview whose details are open
  function interviews() {
    const steps = data.interviews || [];
    if (!steps.length) return '<h3>Interview steps</h3><p class="muted">HR will set up your interviews after checking your details and documents.</p>';
    const txt = (i) => (i.status === "done" ? "Completed" : i.status === "skipped" ? "Not needed" : i.status === "scheduled"
      ? `${when(i.at)} · ${esc(MODE[i.mode] || String(i.mode || "").replace("_", " "))}` : i.status === "to_schedule" ? "HR will confirm the time" : "Comes later");
    return `<h3>Interview steps</h3><p class="muted">Tap a scheduled interview to see where to go and whom to ask for.</p>
      <ol class="cand-steps">${steps.map((i) => {
        const can = i.status === "scheduled", open = can && openStep === i.seq;
        return `<li class="s-${esc(i.status)}${can ? " s-click" : ""}${open ? " s-open" : ""}" ${can ? `data-step="${i.seq}" role="button" tabindex="0" aria-expanded="${open}"` : ""}>
          <strong>${esc(i.label)}</strong><span class="muted">${txt(i)}</span>${can ? `<span class="s-more">${open ? "Hide details ▴" : "View details ▾"}</span>` : ""}
          ${open ? stepDetails(i) : ""}</li>`;
      }).join("")}</ol>`;
  }
  const MODE = { in_person: "In person", video: "Video call", phone: "Phone call" };
  function stepDetails(i) {
    const co = data.company || {};
    const inPerson = i.mode === "in_person";
    const map = inPerson ? i.map_url || co.map_url || (i.place ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(i.place)}` : "") : "";
    const link = !inPerson && /^https?:\/\//i.test(i.place || "") ? i.place : "";
    const row = (k, v) => (v ? `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>` : "");
    return `<div class="step-detail" data-nostep>
      <dl class="details">
        ${row("Date and time", esc(when(i.at)))}
        ${row("How", esc(MODE[i.mode] || i.mode || ""))}
        ${row(inPerson ? "Location" : i.mode === "video" ? "Video link" : "Phone", link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a>` : esc(i.place || "HR will confirm"))}
        ${row("Ask for", esc([i.contact_name, i.contact_phone].filter(Boolean).join(" · ")))}
        ${row("Please note", esc(i.directions || ""))}
      </dl>
      ${map || link ? `<p class="cand-actions">${map ? `<a class="btn btn-solid" href="${esc(map)}" target="_blank" rel="noopener">Open in Google Maps</a>` : ""}${link ? `<a class="btn btn-solid" href="${esc(link)}" target="_blank" rel="noopener">Join the call</a>` : ""}</p>` : ""}
      <div class="company-box"><strong>${esc(co.name || "Nishka Jewellery")}</strong>
        ${co.address ? `<div>${esc(co.address)}</div>` : ""}${co.phone ? `<div>Phone: <a href="tel:${esc(co.phone.replace(/\s+/g, ""))}">${esc(co.phone)}</a></div>` : ""}
        ${co.website ? `<div><a href="${esc(co.website)}" target="_blank" rel="noopener">${esc(co.website.replace(/^https?:\/\//, ""))}</a></div>` : ""}
        <div class="muted">Please arrive 10 minutes early and bring your passport or Emirates ID. Questions? Use the Messages tab.</div></div>
    </div>`;
  }

  // a clear confirmation after the candidate sends something important
  function showDone(title, text) {
    const d = document.createElement("div");
    d.className = "done-overlay";
    d.innerHTML = `<div class="done-box" role="dialog" aria-modal="true" aria-labelledby="doneT"><div class="done-tick" aria-hidden="true">✓</div>
      <h3 id="doneT">${esc(title)}</h3><p>${esc(text)}</p><button class="btn btn-solid" type="button">OK</button></div>`;
    const close = () => d.remove();
    d.addEventListener("click", (e) => { if (e.target === d || e.target.tagName === "BUTTON") close(); });
    document.addEventListener("keydown", function esc1(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc1); } });
    document.body.appendChild(d);
    d.querySelector("button").focus();
  }

  function offer() {
    const o = data.offer;
    const rows = [["Position", o.position_title], ["Monthly salary", API.aed(o.salary_monthly)], ["Allowances", o.allowances], ["Start date", o.start_date],
      ["Probation", `${o.probation_months} month(s)`], ["Valid until", o.valid_until]].filter(([, v]) => v);
    const open = o.status === "sent" && !closed();
    return `<h3>Your offer</h3><dl class="details">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
      <p><a class="btn btn-outline dark" href="/api/me/applications/${encodeURIComponent(app.id)}/hr/offer/letter">Download the offer letter</a></p>
      ${open ? `<div class="cand-actions"><button class="btn btn-solid" id="oAccept">Accept the offer</button><button class="btn btn-outline dark" id="oDecline">I do not accept</button></div>` : ""}
      ${o.status === "accepted" ? `<p class="cand-ok">You accepted this offer${o.accepted_at ? " on " + esc(when(o.accepted_at)) : ""}. HR will confirm your joining.</p>` : ""}
      ${["signed_uploaded", "signed"].includes(o.status) ? '<p class="cand-ok">We have your signed offer. HR will confirm your joining.</p>' : ""}
      ${["sent", "accepted"].includes(o.status) && !closed() ? `<p class="muted">You can also sign the letter and upload it (PDF, JPG or PNG).</p>
        <label class="btn btn-outline dark">Upload the signed offer<input type="file" hidden accept=".pdf,.jpg,.jpeg,.png" id="oSigned"></label>` : ""}`;
  }

  // ---------- actions
  const base = () => `/api/me/applications/${encodeURIComponent(app.id)}/hr`;
  async function act(fn, ok, nextTab) {   // resolves true when the step worked
    try { await fn(); if (nextTab) tab = nextTab; await load(); if (ok) toast(ok); return true; } catch (ex) { toast(ex.message, true); return false; }
  }
  const sendFile = (url, file, extra = {}) => { const f = new FormData(); Object.entries(extra).forEach(([k, v]) => f.append(k, v)); f.append("file", file); return API.post(url, f); };

  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]");
    if (t) { tab = t.dataset.tab; render(); return; }
    if (e.target.id === "dSave") act(() => API.put(`${base()}/application`, formBody()), "Saved.");
    const step = e.target.closest("[data-step]");
    if (step && !e.target.closest("[data-nostep]")) { const n = Number(step.dataset.step); openStep = openStep === n ? null : n; render(); return; }
    if (e.target.id === "dSend") act(async () => { await API.put(`${base()}/application`, formBody()); await API.post(`${base()}/submit`); }, null, "documents")
      .then((ok) => ok && showDone("Submitted successfully", "Thank you. HR has received your details and documents and will check them. You will see the next step here on this page."));
    if (e.target.id === "oAccept" && confirm("Accept this offer?")) act(() => API.post(`${base()}/offer/accept`), null)
      .then((ok) => ok && showDone("Offer accepted", "Thank you for accepting. HR will confirm your joining date here on this page."));
    if (e.target.id === "oDecline") {
      const reason = prompt("We are sorry to hear that. Please tell us briefly why:");
      if (reason && reason.trim().length >= 3) act(() => API.post(`${base()}/offer/decline`, { reason: reason.trim() }), "Thank you for letting us know.");
    }
  });
  document.addEventListener("keydown", (e) => {
    const step = (e.key === "Enter" || e.key === " ") && e.target.closest && e.target.closest("[data-step]");
    if (step && e.target === step) { e.preventDefault(); step.click(); }
  });
  document.addEventListener("submit", (e) => {
    if (e.target.id === "mForm") {
      e.preventDefault();
      const text = e.target.text.value.trim();
      if (text.length < 2) { toast("Please write your message first.", true); return; }
      act(() => API.post(`${base()}/messages`, { text }), "Message sent to HR.", "messages");
      return;
    }
    if (e.target.id !== "upForm") return;
    e.preventDefault();
    const f = e.target.file.files[0];
    if (!f) { toast("Please choose a file.", true); return; }
    act(() => sendFile(`${base()}/documents`, f, { doc_type: e.target.doc_type.value }), "Document uploaded. HR will check it.");
  });
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (el.dataset && el.dataset.redo && el.files[0]) act(() => sendFile(`${base()}/documents`, el.files[0], { doc_type: el.dataset.type, replaces: el.dataset.redo }), "Uploaded again. HR will check it.");
    if (el.id === "oSigned" && el.files[0]) act(() => sendFile(`${base()}/offer/signed`, el.files[0]), "Thank you. HR received your signed offer.");
  });

  await load();
})();
