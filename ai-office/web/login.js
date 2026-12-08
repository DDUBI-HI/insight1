"use strict";
(() => {
  const f = document.getElementById("login");
  const msg = document.getElementById("flash");
  const next = (() => { const n = new URLSearchParams(location.search).get("next") || "/"; return /^\/[A-Za-z0-9._/-]*$/.test(n) ? n : "/"; })();
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = f.querySelector("button"); btn.disabled = true; msg.hidden = true;
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login: f.elements.login.value, password: f.elements.password.value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "로그인하지 못했습니다");
      location.replace(next);
    } catch (e) { msg.textContent = e.message; msg.hidden = false; } finally { btn.disabled = false; }
  });
})();
