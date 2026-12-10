"use strict";
// [AI-OFFICE] 공유 주소(와이파이·Tailscale)로 3D 사무실을 열면 로그인부터 — 사무실 PC 에서는 그대로 열린다
fetch("/api/me", { cache: "no-store" }).then((r) => {
  if (r.status === 401) location.replace("login.html?next=" + encodeURIComponent(location.pathname));
}).catch(() => { /* 서버가 꺼져 있으면 화면이 따로 알려 준다 */ });
