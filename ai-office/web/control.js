"use strict";
// AI 사무실 업무 패널 — 승인함·업무 요청·작업 현황·연결 상태.
// 서버에서 받은 글은 전부 textContent 로만 넣는다(HTML 로 해석하지 않는다).

(() => {
  const $ = (id) => document.getElementById(id);
  const S = { token: null, csrf: null, me: null, types: [], apSig: "", jobSig: "", open: new Set(), status: null };
  // 사무실 PC 는 토큰, 공유 주소로 로그인한 사람은 쿠키 + 확인값(CSRF)
  const authHeaders = () => (S.token ? { "x-office-token": S.token } : S.csrf ? { "x-office-csrf": S.csrf } : {});
  const TAB_KEY = "aiOffice.tab";

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return e;
  }
  const when = (iso) => (iso ? new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  let flashTimer;
  function flash(msg, bad = false) {
    const f = $("flash");
    f.textContent = msg; f.className = "flash" + (bad ? " bad" : ""); f.hidden = false;
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { f.hidden = true; }, bad ? 9000 : 4500);
  }

  async function api(method, path, body) {
    const res = await fetch(path, {
      method, cache: "no-store",
      headers: { ...authHeaders(), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !S.token) { location.replace("login.html?next=/control.html"); throw new Error("로그인이 필요합니다"); }
    if (!res.ok) throw new Error(data.error || `오류 ${res.status}`);
    return data;
  }

  // ---------- 탭 ----------
  function showTab(name) {
    for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
    for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== "tab-" + name;
    try { localStorage.setItem(TAB_KEY, name); } catch { /* 저장 못 해도 됨 */ }
    if (name === "status") loadStatus();
    if (name === "people") loadUsers();
  }
  for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));

  // ---------- 승인함 ----------
  const KIND = {
    "proposal.draft.confirm": { ok: "초안 만들기 시작", no: "만들지 않음" },
    "chief.dispatch": { ok: "실행 승인", no: "실행 안 함" },
    "chief.reply": { ok: "확인", no: "닫기", revise: "답장 보내기" },
    "proposal.review": { ok: "검토 완료", no: "반려(다시 검토)" },
    "design.review": { ok: "확인 완료", no: "반려" },
    "instructor.update": { ok: "강사풀에 반영", no: "반영 안 함" },
    "cardnews.approve": { ok: "승인하고 완성하기", no: "이 초안 쓰지 않음", revise: "수정 요청 보내기" },
    "instagram.publish": { ok: "게시 승인", no: "게시 안 함" },
    "deck.update": { ok: "새 버전으로 저장", no: "저장 안 함" },
  };
  async function openFile(body) {
    try {
      const r = await api("POST", "/api/open", body);
      flash(r.opened ? "탐색기에서 열었습니다" : `위치: ${r.path}`);
    } catch (e) { flash(e.message, true); }
  }
  // 결과 파일 내려받기 — 토큰·로그인 확인값을 실어 받은 뒤 브라우저 저장
  async function download(q, name) {
    try {
      const res = await fetch(`/api/download?${new URLSearchParams(q)}`, { headers: authHeaders(), cache: "no-store" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `오류 ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const a = el("a", { href: url, download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { flash(`내려받기 실패: ${e.message}`, true); }
  }
  function fileList(files, mk) {
    if (!files?.length) return null;
    const local = !!S.me?.local;
    return el("div", { class: "files" }, ...files.map((f, i) => {
      const name = f.split(/[\\/]/).pop();
      return el("div", { class: "row" },
        el("span", { class: "fname", title: f, text: name }),
        el("button", { class: "btn small", type: "button", text: "내려받기", onclick: () => download(mk(i), name) }),
        local ? el("button", { class: "btn link", type: "button", text: "폴더에서 보기", onclick: () => openFile(mk(i)) }) : null);
    }));
  }
  // 승인함 미리보기 그림 — 토큰을 실어 받아 화면에 바로 보여 준다
  function previews(a) {
    const idx = (a.files || []).map((f, i) => (/\.png$/i.test(f) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return null;
    const box = el("div", { class: "previews" });
    for (const i of idx) {
      const img = el("img", { alt: "미리보기", loading: "lazy" });
      box.append(img);
      fetch(`/api/preview?approvalId=${encodeURIComponent(a.id)}&index=${i}`, { headers: authHeaders() })
        .then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b) img.src = URL.createObjectURL(b); else img.remove(); }).catch(() => img.remove());
    }
    return box;
  }
  function approvalCard(a) {
    const k = a.kind === "chief.diagnosis" ? { ok: a.data?.retry ? "다시 요청" : "확인", no: "닫기" } : (KIND[a.kind] || { ok: "승인", no: "반려" });
    const note = el("textarea", { class: "note", placeholder: k.revise ? "수정할 점을 적고 '수정 요청 보내기'를 누르세요" : "의견(선택)" });
    const buttons = el("div", { class: "row" });
    const go = async (decision) => {
      if (decision === "revise" && !note.value.trim()) { flash("수정할 점을 적어 주세요", true); return; }
      for (const b of buttons.querySelectorAll("button")) b.disabled = true;
      try {
        const r = await api("POST", `/api/approvals/${a.id}`, { decision, note: note.value });
        flash(r.outcome || "처리했습니다");
        S.apSig = ""; await loadApprovals(); loadJobs();
      } catch (e) { flash(e.message, true); for (const b of buttons.querySelectorAll("button")) b.disabled = false; }
    };
    buttons.append(el("button", { class: "btn ok", type: "button", text: k.ok, onclick: () => go("approve") }));
    if (k.revise) buttons.append(el("button", { class: "btn soft", type: "button", text: k.revise, onclick: () => go("revise") }));
    buttons.append(el("button", { class: "btn bad", type: "button", text: k.no, onclick: () => go("reject") }));
    return el("li", { class: "card" },
      el("h3", { text: a.title }),
      el("p", { class: "meta", text: `${workerName(a.worker)} · ${when(a.createdAt)} · 작업 ${a.jobId || "-"}` }),
      a.detail ? el("pre", { class: "detail", text: a.detail }) : null,
      previews(a),
      fileList(a.files, (i) => ({ approvalId: a.id, index: i })),
      note, buttons);
  }
  async function loadApprovals() {
    const list = await api("GET", "/api/approvals");
    const c = $("ap-count"); c.textContent = String(list.length); c.hidden = !list.length;
    document.title = (list.length ? `(${list.length}) ` : "") + "AI 사무실 업무 패널";
    const sig = list.map((a) => a.id).join(",");
    if (sig === S.apSig) return;
    S.apSig = sig;
    const ul = $("approvals");
    ul.replaceChildren(...(list.length ? list.map(approvalCard) : [el("li", { class: "empty", text: "승인할 일이 없습니다" })]));
    const past = (await api("GET", "/api/approvals?all=1")).filter((a) => a.status !== "pending").slice(0, 30);
    $("approvals-past").replaceChildren(...past.map((a) => el("li", { class: "card" },
      el("h3", { text: `${{ approved: "✔ 승인", rejected: "✖ 반려", revised: "✎ 수정 요청" }[a.status] || a.status} · ${a.title}` }),
      el("p", { class: "meta", text: `${when(a.decidedAt)}${a.decidedBy ? ` · ${a.decidedBy}` : ""} — ${a.outcome || ""}${a.note ? ` / 의견: ${a.note}` : ""}` }))));
  }

  // ---------- 업무 요청 ----------
  const workerName = (key) => S.status?.workers?.[key]?.name || S.types.find((t) => t.worker === key)?.workerName || key || "";
  function field(f) {
    const id = `f-${Math.random().toString(36).slice(2)}`;
    if (f.kind === "checkbox") return el("label", { class: "check", for: id }, el("input", { type: "checkbox", id, name: f.name }), f.label);
    const input = f.kind === "textarea"
      ? el("textarea", { id, name: f.name, rows: 5, maxlength: f.max || 8000, required: f.required, placeholder: f.placeholder })
      : el("input", { id, name: f.name, type: f.kind === "number" ? "number" : "text", maxlength: f.max || 400, required: f.required, placeholder: f.placeholder });
    if (f.kind !== "file") return el("div", { class: "form" }, el("label", { for: id, text: f.label + (f.required ? " *" : "") }), input);
    // 파일: 내 컴퓨터에서 올리기(누구나) 또는 사무실 PC 의 경로 붙여 넣기
    input.readOnly = !S.me?.local;
    input.placeholder = S.me?.local ? "올리기 버튼을 누르거나, 사무실 PC 파일 경로를 붙여 넣으세요" : "오른쪽 '파일 올리기'를 눌러 고르세요";
    const state = el("small", { class: "meta" });
    const picker = el("input", { type: "file", hidden: true, accept: ".pptx,.ppt,.pdf,.docx,.doc,.txt,.md" });
    picker.addEventListener("change", async () => {
      const file = picker.files[0]; picker.value = "";
      if (!file) return;
      const max = (S.status?.uploadMB || 200) * 1024 * 1024;
      if (file.size > max) { flash(`파일이 너무 큽니다 (최대 ${S.status?.uploadMB || 200}MB)`, true); return; }
      state.textContent = `올리는 중… ${file.name}`;
      try {
        const res = await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { ...authHeaders(), "content-type": "application/octet-stream" }, body: file });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `오류 ${res.status}`);
        input.value = data.path; input.dataset.name = file.name;
        state.textContent = `올렸습니다: ${file.name} (${Math.max(1, Math.round(file.size / 1024))}KB)`;
      } catch (e) { state.textContent = ""; flash(`올리기 실패: ${e.message}`, true); }
    });
    return el("div", { class: "form" }, el("label", { for: id, text: f.label + (f.required ? " *" : "") }),
      el("div", { class: "upload" }, input, el("button", { class: "btn soft", type: "button", text: "파일 올리기", onclick: () => picker.click() }), picker),
      state);
  }
  function jobForm(t) {
    const form = el("form", { class: "form" }, ...t.fields.map(field), el("button", { class: "btn", type: "submit", text: t.fields.length ? "요청하기" : "지금 실행" }));
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const params = {};
      for (const f of t.fields) {
        const i = form.elements[f.name];
        params[f.name] = f.kind === "checkbox" ? i.checked : i.value;
      }
      const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
      try {
        const j = await api("POST", "/api/jobs", { type: t.type, params });
        flash(`접수했습니다 — ${j.title} (작업 현황에서 진행을 봅니다)`);
        form.reset(); for (const m of form.querySelectorAll(".form > small.meta")) m.textContent = ""; S.jobSig = ""; loadJobs();
      } catch (e) { flash(e.message, true); } finally { btn.disabled = false; }
    });
    return el("div", { class: "card" },
      el("h3", {}, t.label, " ", t.heavy ? el("span", { class: "pill heavy", text: "오래 걸림 · 사용량 큼" }) : null),
      el("p", { class: "meta", text: `${t.workerName} · ${t.desc}` }), form);
  }
  function renderForms() {
    const teams = {};
    for (const t of S.types) {
      if (t.team === "chief" && t.type === "chief.request") continue;
      if (t.internal) continue;
      (teams[t.teamLabel] ||= []).push(t);
    }
    $("team-forms").replaceChildren(...Object.entries(teams).map(([label, ts]) =>
      el("section", { class: "team" }, el("h2", { text: label }), el("div", { class: "grid2" }, ...ts.map(jobForm)))));
  }
  $("chief-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget; const btn = f.querySelector("button"); btn.disabled = true;
    try {
      await api("POST", "/api/jobs", { type: "chief.request", params: { text: f.elements.text.value } });
      flash("비서실장에게 보냈습니다. 작업 현황과 승인함을 확인하세요."); f.reset(); S.jobSig = ""; loadJobs();
    } catch (e) { flash(e.message, true); } finally { btn.disabled = false; }
  });

  // ---------- 작업 현황 ----------
  const ST = { queued: "대기", running: "진행 중", done: "완료", failed: "실패", canceled: "취소됨" };
  function jobItem(j) {
    const body = el("div", { class: "jobbody" }, el("p", { class: "meta", text: "불러오는 중…" }));
    const det = el("details", { ontoggle: () => { if (det.open) { S.open.add(j.id); fillJob(j.id, body); } else S.open.delete(j.id); } },
      el("summary", {}, el("span", { class: `st ${j.status}`, text: ST[j.status] || j.status }), el("span", { class: "title", text: j.title }),
        el("span", { class: "meta", text: `${j.teamLabel} · ${j.workerName} · ${when(j.createdAt)}${j.by ? ` · 요청 ${j.by}` : ""} · ${j.source === "n8n" ? "n8n 요청" : j.source === "approval" ? "승인 후" : j.source === "chain" ? "이어서" : j.source === "schedule" ? "예약" : "패널"}` })),
      el("p", { text: j.error ? `⚠ ${j.error}` : j.summary || "" }), body);
    if (S.open.has(j.id)) { det.open = true; fillJob(j.id, body); }
    return el("li", {}, det);
  }
  async function fillJob(id, box) {
    try {
      const j = await api("GET", `/api/jobs/${id}`);
      const kids = [];
      if (j.outputs?.length) kids.push(el("p", { class: "meta", text: "결과 파일" }), fileList(j.outputs, (i) => ({ jobId: j.id, index: i })));
      if (j.status === "queued" || j.status === "running") kids.push(el("button", { class: "btn bad", type: "button", text: "작업 취소", onclick: async () => { try { await api("POST", `/api/jobs/${id}/cancel`); flash("취소를 요청했습니다"); S.jobSig = ""; loadJobs(); } catch (e) { flash(e.message, true); } } }));
      if ((j.status === "failed" || j.status === "canceled") && j.type !== "chief.diagnose") kids.push(el("button", { class: "btn soft", type: "button", text: "비서실장에게 원인 묻기", onclick: async () => { try { await api("POST", "/api/jobs", { type: "chief.diagnose", params: { jobId: id } }); flash("비서실장에게 물었습니다 — 잠시 뒤 승인함에 진단이 올라옵니다"); S.jobSig = ""; loadJobs(); } catch (e) { flash(e.message, true); } } }));
      if (j.status === "failed" || j.status === "canceled") kids.push(el("button", { class: "btn", type: "button", text: "다시 요청", onclick: async () => { try { const n = await api("POST", `/api/jobs/${id}/retry`); flash(`다시 접수했습니다 — ${n.title}`); S.jobSig = ""; loadJobs(); } catch (e) { flash(e.message, true); } } }));
      kids.push(el("pre", { class: "detail", text: (j.log || []).map((l) => `${when(l.at)}  ${l.line}`).join("\n") || "기록 없음" }));
      box.replaceChildren(...kids);
    } catch (e) { box.replaceChildren(el("p", { class: "meta", text: e.message })); }
  }
  async function loadJobs() {
    const list = await api("GET", "/api/jobs?limit=60");
    const run = list.find((j) => j.status === "running");
    const q = list.filter((j) => j.status === "queued").length;
    $("run-chip").textContent = run ? `진행 중: ${run.title}${q ? ` · 대기 ${q}건` : ""}` : q ? `대기 ${q}건` : "쉬는 중";
    const sig = list.map((j) => j.id + j.status).join(",");
    if (sig === S.jobSig) { for (const id of S.open) { const box = document.querySelector(`[data-job="${id}"] .jobbody`); if (box) fillJob(id, box); } return; }
    S.jobSig = sig;
    $("jobs").replaceChildren(...(list.length ? list.map((j) => { const li = jobItem(j); li.dataset.job = j.id; return li; }) : [el("li", { class: "empty", text: "아직 작업이 없습니다" })]));
  }

  // ---------- 연결 상태 ----------
  function stateCell(kind, text) { return el("td", {}, el("span", { class: `state ${kind}`, text })); }
  async function loadStatus() {
    try {
      const s = await api("GET", "/api/status");
      S.status = s;
      const rn = $("restart-note");
      rn.hidden = !s.restartNeeded;
      rn.textContent = S.me?.local
        ? "새 기능을 받아 두었지만 AI 사무실이 아직 예전 상태로 켜져 있습니다 — RESTART-AI-OFFICE.bat 을 더블클릭해 다시 켜 주세요."
        : "사무실 PC 에서 AI 사무실을 다시 켜야 새 기능이 반영됩니다 — 관리자에게 알려 주세요.";
      $("demo-chip").hidden = !s.demo;
      const rows = [
        ["실행 모드", s.demo ? ["warn", "데모 — 가짜 Claude 로 화면과 흐름만 시험합니다"] : ["ok", "실제 업무 모드"]],
        ["Claude Code (claude -p)", s.claude?.ok ? ["ok", `연결됨 · ${s.claude.version}`] : ["bad", "찾지 못함 — 설치·로그인 확인, 설정 claudePath"]],
        ["Claude 로그인 방식", s.claude?.longToken ? ["ok", "장기 토큰(SET-CLAUDE-TOKEN) — 로그인 만료로 멈추지 않음"] : ["warn", "일반 로그인 — 가끔 만료되면 claude 를 실행해 다시 로그인 (SET-CLAUDE-TOKEN.bat 으로 장기 토큰 설정 가능)"]],
        ["PPT 디자인 에이전트 (slide-svg 복사본)", s.agents.slideSvg.ok ? ["ok", `사용 가능 · ${s.agents.slideSvg.msg}`] : [s.demo ? "warn" : "bad", s.agents.slideSvg.msg]],
        ["카드뉴스 에이전트 (insight1 복사본)", s.agents.cardnews.ok ? ["ok", `사용 가능 · ${s.agents.cardnews.msg}`] : [s.demo ? "warn" : "bad", s.agents.cardnews.msg]],
        ["n8n (이 PC → n8n)", s.n8n.reachable ? ["ok", `연결됨 · ${s.n8n.baseUrl}`] : ["bad", `응답 없음 · ${s.n8n.baseUrl}`]],
        ["n8n → AI 사무실 접속", s.n8n.lastRequestFromDocker ? ["ok", `확인됨 · 마지막 ${when(s.n8n.lastRequestFromDocker)}`] : ["warn", "미확인 — n8n 에서 아직 요청이 온 적 없습니다(연결테스트 스크립트로 확인)"]],
        ["사무실 공유 (로그인)", s.share?.enabled ? (s.share.listening.every((x) => x.ok) ? ["ok", `켜짐 · 계정 ${s.share.users}개 · ${s.share.urls.join("  ")}`] : ["bad", `일부 주소가 열리지 않음 — 와이파이·Tailscale 연결 확인 · ${s.share.listening.filter((x) => !x.ok).map((x) => x.bind).join(", ")}`]) : ["warn", "꺼짐 — 이 PC 에서만 사용 (SHARE-OFFICE.bat 으로 켤 수 있음)"]],
        ["작업 완료 알림 (n8n 웹훅)", s.webhooks.events ? ["ok", "설정됨(발송 결과는 n8n 실행 기록에서 확인)"] : ["warn", "미설정 — 패널에서만 확인"]],
        ["인스타그램 게시", s.instagram.enabled ? ["warn", "n8n 흐름으로 넘김(실제 게시는 n8n 에서 확인)"] : ["warn", "미연동 — 승인 후 압축 파일로 직접 게시"]],
        ["고객사 메일 발송", ["ok", "자동 발송 없음(항상 사람이 직접 보냄)"]],
        ["작업 대기", [s.queue.running ? "ok" : "ok", s.queue.running ? `진행 중: ${s.queue.running.title} · 대기 ${s.queue.queued}건` : `쉬는 중 · 대기 ${s.queue.queued}건`]],
        ["강사풀 PPT (새 강사 추가 기준)", s.instructorDeck.path ? (s.instructorDeck.exists ? ["ok", s.instructorDeck.path] : ["bad", `파일 없음 · ${s.instructorDeck.path}`]) : ["warn", "미설정 — config.json 의 instructorDeck"]],
        ["폴더 감시", s.watch.length ? [s.watch.every((w) => w.exists) ? "ok" : "bad", s.watch.map((w) => `${w.enabled ? "켜짐" : "꺼짐"} · ${w.exists ? "" : "폴더 없음 · "}${w.folder}${w.last ? ` · 마지막 확인 ${when(w.last.at)}${w.last.waiting ? ` · 크기 확인 중 ${w.last.waiting}개` : ""}` : ""}`).join(" / ")] : ["warn", "없음 — config.json 의 watch"]],
        ["내장 예약", s.schedule.length ? ["ok", s.schedule.map((x) => `${x.type} ${x.days?.join(",") || "매일"} ${x.time}`).join(" / ")] : ["warn", "없음(n8n 예약 흐름 사용 또는 설정 schedule)"]],
        ["데이터 폴더", ["ok", s.dataDir]],
        ["파일을 받을 수 있는 폴더", ["ok", s.inputRoots.join(", ")]],
      ];
      $("status-rows").replaceChildren(...rows.map(([k, [kind, v]]) => el("tr", {}, el("th", { text: k }), stateCell(kind, v))));
      const folders = [["inquiry", "교육문의"], ["review", "제안서 검토대기"], ["approved", "제안서 검토완료"], ["instructors", "강사관리"], ["instructorInbox", "신규 강사 프로필 넣는 곳"], ["designInbox", "디자인 수정 넣는 곳"], ["design", "디자인 수정 결과"], ["trends", "트렌드"], ["cardnews", "카드뉴스"], ["reports", "보고서"], ["backups", "백업"]];
      if (s.share?.enabled) $("share-urls").textContent = `접속 주소(로그인 필요): ${s.share.urls.join("   ")}${s.share.names?.length ? `   · Tailscale 이름: ${s.share.names.map((n) => `http://${n}:${location.port || 8765}/`).join("  ")}` : ""}`;
      if (!S.me?.local) { $("folders").replaceChildren(el("p", { class: "meta", text: "폴더 열기는 사무실 PC 에서만 됩니다." })); return; }
      $("folders").replaceChildren(...folders.map(([key, label]) => el("button", { class: "btn ghost", type: "button", text: `📂 ${label}`, onclick: () => openFile({ folder: key }) })));
    } catch (e) { flash(e.message, true); }
  }

  // ---------- 사람 관리(관리자) ----------
  const ROLE = { admin: "관리자", member: "담당자", viewer: "보기 전용" };
  async function loadUsers() {
    try {
      const list = await api("GET", "/api/users");
      $("users").replaceChildren(...(list.length ? list.map((u) => {
        const role = el("select", { "aria-label": `${u.name} 역할` }, ...Object.entries(ROLE).map(([v, t]) => el("option", { value: v, selected: v === u.role, text: t })));
        role.addEventListener("change", async () => { try { await api("POST", `/api/users/${u.id}`, { role: role.value }); flash(`${u.name}: ${ROLE[role.value]}`); } catch (e) { flash(e.message, true); } });
        const act = (text, cls, fn) => el("button", { class: `btn ${cls}`, type: "button", text, onclick: fn });
        return el("li", {}, el("div", { class: "user-row" },
          el("span", { class: "name", text: `${u.name}${u.disabled ? " (꺼짐)" : ""}` }), el("span", { class: "meta", text: `아이디 ${u.login} · 마지막 로그인 ${u.lastLoginAt ? when(u.lastLoginAt) : "없음"}` }), role,
          act("비밀번호 재설정", "ghost", async () => { try { const r = await api("POST", `/api/users/${u.id}/reset`); showPw(r); } catch (e) { flash(e.message, true); } }),
          act(u.disabled ? "다시 켜기" : "끄기", "ghost", async () => { try { await api("POST", `/api/users/${u.id}`, { disabled: !u.disabled }); loadUsers(); } catch (e) { flash(e.message, true); } }),
          act("삭제", "bad", async () => { if (!confirm(`${u.name} 계정을 지울까요?`)) return; try { await api("POST", `/api/users/${u.id}/delete`); loadUsers(); } catch (e) { flash(e.message, true); } })));
      }) : [el("li", { class: "empty", text: "아직 계정이 없습니다" })]));
    } catch (e) { flash(e.message, true); }
  }
  function showPw(r) {
    const box = $("new-pw");
    box.textContent = `${r.user.name} (아이디 ${r.user.login})\n임시 비밀번호: ${r.password}\n\n지금 한 번만 보입니다. 본인에게 전하고, 첫 로그인 뒤 '내 계정'에서 바꾸게 하세요.`;
    box.hidden = false;
  }
  $("user-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    try { const r = await api("POST", "/api/users", { name: f.elements.name.value, login: f.elements.login.value, role: f.elements.role.value }); showPw(r); f.reset(); loadUsers(); }
    catch (e) { flash(e.message, true); }
  });
  $("pw-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    try { await api("POST", "/api/me/password", { current: f.elements.current.value, next: f.elements.next.value }); f.reset(); flash("비밀번호를 바꿨습니다"); }
    catch (e) { flash(e.message, true); }
  });
  $("logout").addEventListener("click", async () => { try { await api("POST", "/api/logout"); } catch { /* 이미 끝남 */ } location.replace("login.html?next=/control.html"); });

  // ---------- 시작 ----------
  async function start() {
    try {
      const r = await fetch("/api/session", { cache: "no-store" });
      if (r.ok) S.token = (await r.json()).token;
    } catch { /* 공유 주소에서는 토큰을 주지 않는다 → 로그인 */ }
    try {
      const r = await fetch("/api/me", { cache: "no-store" });
      if (r.status === 401) { location.replace("login.html?next=/control.html"); return; }
      if (!r.ok) throw new Error("서버에 연결하지 못했습니다");
      S.me = await r.json(); S.csrf = S.me.csrf;
    } catch (e) { flash(`${e.message} — AI 사무실이 켜져 있는지 확인하세요`, true); return; }
    $("me-chip").textContent = `${S.me.name} · ${S.me.roleLabel || S.me.role}`;
    $("logout").hidden = !!S.me.local;
    $("people-tab").hidden = S.me.role !== "admin";
    $("account-tab").hidden = !!S.me.local;
    if (S.me.mustChange) flash("처음 로그인했습니다 — '내 계정' 탭에서 비밀번호를 바꿔 주세요", true);
    try { S.types = await api("GET", "/api/job-types"); } catch (e) { flash(e.message, true); }
    await loadStatus();
    renderForms();
    let tab = "approvals";
    try { tab = localStorage.getItem(TAB_KEY) || tab; } catch { /* 기본값 */ }
    const tabs = ["approvals", "request", "jobs", "status", ...(S.me.role === "admin" ? ["people"] : []), ...(!S.me.local ? ["account"] : [])];
    showTab(tabs.includes(tab) ? tab : "approvals");
    // 4초마다 새로 받기. 한두 번 연결이 끊기는 건(PC 가 바쁠 때 등) 조용히 다시 시도하고, 계속 끊길 때만 알린다
    let fails = 0;
    const tick = async () => {
      if (document.hidden) return;
      try {
        await Promise.all([loadApprovals(), loadJobs()]);
        if (fails >= 3) flash("AI 사무실과 다시 연결됐습니다");
        fails = 0;
      } catch (e) {
        const network = e instanceof TypeError; // "Failed to fetch" = 응답을 못 받음
        if (!network) { flash(e.message, true); return; }
        fails += 1;
        if (fails === 3) flash(S.me?.local ? "AI 사무실과 연결이 끊겼습니다 — 꺼졌으면 START-AI-OFFICE.bat 을 실행하세요. 다시 연결되면 저절로 돌아옵니다." : "AI 사무실과 연결이 끊겼습니다 — 사무실 PC 가 켜져 있는지 확인해 주세요. 다시 연결되면 저절로 돌아옵니다.", true);
      }
    };
    await tick();
    setInterval(tick, 4000);
    setInterval(() => { if (!document.hidden && !$("tab-status").hidden) loadStatus(); }, 30000);
  }
  start();
})();
