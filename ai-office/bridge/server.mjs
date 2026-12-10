#!/usr/bin/env node
// AI 사무실 로컬 브리지 — n8n(Docker)·업무 패널·3D 화면과 Windows 의 Claude Code 를 잇는다.
//
// 안전 규칙
//  1) 정해진 작업(jobs/index.mjs 허용 목록)만 실행한다. 명령을 그대로 실행하는 통로는 없다.
//  2) /api/health·/api/config·/api/office(보기 전용)를 뺀 모든 API 는 토큰(X-Office-Token)이 필요하다.
//  3) Host 헤더를 확인한다(127.0.0.1·localhost·host.docker.internal 만) — 다른 웹사이트가 읽어 가지 못하게(DNS 리바인딩 방어).
//  4) 토큰은 이 PC 의 브라우저(127.0.0.1)에서만 받아 갈 수 있다(/api/session).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { APP, IS_WIN, ROOT, VERSION, ensureDirs, loadConfig, loadN8nSecret, loadToken } from './config.mjs';
import { Store } from './store.mjs';
import { Runner } from './runner.mjs';
import { registry } from './jobs/index.mjs';
import { cardnewsState, slideSvgState, TEAMS, WORKERS } from './jobs/common.mjs';
import { officeSnapshot } from './office.mjs';
import { Auth, ROLES, clearCookie, sessionCookie } from './auth.mjs';
import { startWatch } from './watch.mjs';
import { currentDeck } from './jobs/team2.mjs';
import { claudeVersion, readLongToken } from './claude.mjs';
import { ID_RE, InputError, isInside, newId, safeName, today } from './util.mjs';

const WEB = path.join(ROOT, 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
// 업무 패널로 올릴 수 있는 파일 — 확장자와 파일 앞부분(형식 표시)을 같이 본다
const UPLOAD_EXTS = { '.pptx': 'PK', '.docx': 'PK', '.pdf': '%PDF', '.ppt': '\xD0\xCF\x11\xE0', '.doc': '\xD0\xCF\x11\xE0', '.txt': '', '.md': '' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

// 켜진 뒤에 브리지 코드가 바뀌었나(git pull 등) — 바뀌었으면 다시 켜야 새 기능이 반영된다
const BOOT = Date.now();
let codeCheck = { at: 0, changed: false };
export function codeChangedSinceStart() {
  if (Date.now() - codeCheck.at < 5000) return codeCheck.changed;
  let changed = false;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (changed) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.mjs') && fs.statSync(p).mtimeMs > BOOT + 1000) changed = true;
    }
  };
  try { walk(path.join(ROOT, 'bridge')); } catch { /* 못 읽으면 바뀌지 않은 것으로 */ }
  codeCheck = { at: Date.now(), changed };
  return changed;
}

function listWeb() {
  const out = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (MIME[path.extname(e.name).toLowerCase()]) out.set('/' + path.relative(WEB, p).split(path.sep).join('/'), p);
    }
  };
  walk(WEB);
  return out;
}

export function createApp(cfgIn) {
  const cfg = cfgIn || loadConfig();
  const paths = ensureDirs(cfg);
  const token = loadToken(cfg);
  loadN8nSecret(cfg); // 처음 실행 때 n8n 알림 비밀값 파일을 만들어 둔다
  const store = new Store(paths);
  const runner = new Runner({ cfg, paths, store, registry });
  const files = listWeb();
  const started = Date.now();
  const info = { lastDocker: null, claude: null, n8n: { at: 0, ok: null } };
  const app = {};
  const allowedHosts = new Set([`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, `host.docker.internal:${cfg.port}`, ...(cfg.extraHosts || []).map((h) => `${h}:${cfg.port}`)].map((h) => h.toLowerCase()));
  // 사무실 공유(와이파이·Tailscale): 따로 연 주소(binds)로 받고, 로그인한 사람만 쓴다.
  // (예전 설정 remote{bind} 도 같은 방식으로 받아 준다)
  const share = cfg.share?.enabled ? cfg.share
    : (cfg.remote?.enabled && cfg.remote?.bind ? { enabled: true, binds: [cfg.remote.bind], hosts: cfg.remote.hosts || [] } : null);
  const shareBinds = share ? [...new Set((share.binds || []).map(String).filter(Boolean))] : [];
  const sharedHosts = new Set([...shareBinds, ...(share?.hosts || [])].flatMap((h) => [String(h), `${h}:${cfg.port}`]).map((h) => h.toLowerCase()));
  const auth = new Auth(paths.secret);
  const LOCAL_ADMIN = { id: 'local', name: '사무실 PC', role: 'admin', roleLabel: ROLES.admin, local: true };
  const N8N = { id: 'n8n', name: 'n8n', role: 'member', roleLabel: 'n8n' };
  const clientIp = (req) => String(req.socket.remoteAddress || '');

  const send = (res, code, body, headers = {}) => {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(code, {
      'content-type': isJson ? 'application/json; charset=utf-8' : headers['content-type'] || 'text/plain; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  };
  const tokenOk = (req) => {
    const got = String(req.headers['x-office-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    const a = Buffer.from(got); const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 1024 * 1024) { reject(new InputError('요청이 너무 큽니다')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new InputError('JSON 형식이 아닙니다')); }
    });
    req.on('error', reject);
  });

  async function n8nReachable() {
    if (Date.now() - info.n8n.at < 30000) return info.n8n.ok;
    info.n8n.at = Date.now();
    try {
      const r = await fetch(new URL('/healthz', cfg.n8n.baseUrl), { signal: AbortSignal.timeout(2500) });
      info.n8n.ok = r.ok;
    } catch { info.n8n.ok = false; }
    return info.n8n.ok;
  }

  function publicJob(j, full = false) {
    const o = { by: j.by || null, id: j.id, type: j.type, team: j.team, teamLabel: TEAMS[j.team], worker: j.worker, workerName: WORKERS[j.worker]?.name, title: j.title, status: j.status, source: j.source, heavy: j.heavy, createdAt: j.createdAt, startedAt: j.startedAt, finishedAt: j.finishedAt, summary: j.summary, error: j.error, outputs: j.outputs, parentId: j.parentId };
    if (full) { o.params = j.params; o.log = j.log.slice(-120); o.result = j.result; }
    return o;
  }

  const fileRoots = () => [paths.root, cfg.agents?.slideSvg, cfg.agents?.cardnews].filter(Boolean);
  function openPath(p) {
    if (!p || !fileRoots().some((r) => isInside(r, p)) || !fs.existsSync(p)) throw new InputError('열 수 없는 경로입니다');
    if (!IS_WIN) return { opened: false, path: p };
    const isFile = fs.statSync(p).isFile();
    spawn('explorer.exe', isFile ? [`/select,${p}`] : [p], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { opened: true, path: p };
  }

  /** 업무 패널에서 올린 파일을 <dataDir>/uploads/<날짜>/ 에 새 이름으로 저장(덮어쓰기 없음) */
  async function saveUpload(req, rawName) {
    const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
    const ext = path.extname(base).toLowerCase();
    if (!Object.hasOwn(UPLOAD_EXTS, ext)) throw new InputError(`올릴 수 있는 파일: ${Object.keys(UPLOAD_EXTS).join(' ')}`);
    const mb = Number(cfg.limits?.uploadMB) || 200;
    const max = mb * 1024 * 1024;
    if (Number(req.headers['content-length'] || 0) > max) throw new InputError(`파일이 너무 큽니다 (최대 ${mb}MB)`);
    const dir = path.join(paths.uploads, today());
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${newId('U')}_${safeName(path.basename(base, path.extname(base)), 60)}${ext}`);
    const tmp = `${dest}.part`;
    const fh = await fs.promises.open(tmp, 'wx');
    let size = 0; let head = Buffer.alloc(0);
    try {
      for await (const c of req) {
        size += c.length;
        if (size > max) throw new InputError(`파일이 너무 큽니다 (최대 ${mb}MB)`);
        if (head.length < 8) head = Buffer.concat([head, c]).subarray(0, 8);
        await fh.write(c);
      }
      await fh.close();
      const magic = UPLOAD_EXTS[ext];
      if (!size) throw new InputError('빈 파일입니다');
      if (magic && head.subarray(0, magic.length).toString('latin1') !== magic) throw new InputError(`${ext} 파일 형식이 아닙니다. 파일이 깨졌거나 확장자가 바뀌었는지 확인하세요`);
    } catch (e) {
      await fh.close().catch(() => {});
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    fs.renameSync(tmp, dest);
    return { path: dest, name: base, size };
  }

  async function api(req, res, url, shared) {
    const m = (re) => url.pathname.match(re);
    const method = req.method;
    const host = String(req.headers.host || '').toLowerCase();
    const localBrowser = !shared && isLoopback(req) && (host === `127.0.0.1:${cfg.port}` || host === `localhost:${cfg.port}`);

    if (url.pathname === '/api/health') return send(res, 200, { ok: true, app: APP, version: VERSION, demo: !!cfg.demo, restartNeeded: codeChangedSinceStart(), busy: !!runner.current });
    if (url.pathname === '/api/config') return send(res, 200, { lang: cfg.lang || 'ko' });
    if (url.pathname === '/api/login' && method === 'POST') {
      const b = await readBody(req);
      const r = auth.login(clientIp(req), b.login, b.password);
      return send(res, 200, { user: r.user, csrf: r.csrf }, { 'set-cookie': sessionCookie(r.sid) });
    }
    if (url.pathname === '/api/logout' && method === 'POST') {
      const s = auth.fromRequest(req);
      if (s) auth.logout(s.sid);
      return send(res, 200, { ok: true }, { 'set-cookie': clearCookie() });
    }
    if (url.pathname === '/api/office' && !shared && !req.headers.cookie) return send(res, 200, officeSnapshot({ store, runner, cfg }));
    if (url.pathname === '/api/session') {
      if (shared) return send(res, 403, { error: '이 PC 의 브라우저에서만 열 수 있습니다' });
      const host = String(req.headers.host || '').toLowerCase();
      const origin = req.headers.origin;
      const localHost = host === `127.0.0.1:${cfg.port}` || host === `localhost:${cfg.port}`;
      const originOk = !origin || origin === `http://${host}`;
      if (!isLoopback(req) || !localHost || !originOk) return send(res, 403, { error: '이 PC 의 브라우저에서만 열 수 있습니다' });
      return send(res, 200, { token });
    }

    // 누가 요청했나: 사무실 PC(토큰) · n8n(토큰, Docker) · 로그인한 사람(쿠키)
    let who = null; let viaToken = false;
    if (!shared && tokenOk(req)) { viaToken = true; who = host.startsWith('host.docker.internal') ? N8N : LOCAL_ADMIN; }
    else { const s = auth.fromRequest(req); if (s) who = { ...s.user, csrf: s.csrf, sid: s.sid }; }
    if (url.pathname === '/api/me' && method === 'GET') {
      if (!who && localBrowser) return send(res, 200, { ...LOCAL_ADMIN });
      if (!who) return send(res, 401, { error: '로그인이 필요합니다', login: true });
      return send(res, 200, { id: who.id, name: who.name, role: who.role, roleLabel: who.roleLabel, local: !!who.local, csrf: who.csrf || null, mustChange: !!who.mustChange });
    }
    if (url.pathname === '/api/office' && !who && !shared) return send(res, 200, officeSnapshot({ store, runner, cfg }));
    if (!who) return send(res, 401, { error: shared ? '로그인이 필요합니다' : '토큰이 없거나 틀렸습니다', login: shared });
    if (!viaToken && method !== 'GET' && method !== 'HEAD' && req.headers['x-office-csrf'] !== who.csrf) return send(res, 403, { error: '요청 확인값이 맞지 않습니다. 화면을 새로 고침해 주세요' });
    if (url.pathname === '/api/office' && method === 'GET') return send(res, 200, officeSnapshot({ store, runner, cfg }));
    if (url.pathname === '/api/me/password' && method === 'POST') {
      if (!who.sid) return send(res, 400, { error: '로그인한 계정만 바꿀 수 있습니다' });
      const b = await readBody(req);
      auth.changePassword(who.id, b.current, b.next);
      return send(res, 200, { ok: true });
    }
    if (who.role === 'viewer' && method !== 'GET') return send(res, 403, { error: '보기 전용 계정입니다' });
    if (url.pathname.startsWith('/api/users')) {
      if (who.role !== 'admin') return send(res, 403, { error: '관리자만 할 수 있습니다' });
      if (url.pathname === '/api/users' && method === 'GET') return send(res, 200, auth.list());
      if (url.pathname === '/api/users' && method === 'POST') return send(res, 201, auth.create(await readBody(req)));
      const um = m(/^\/api\/users\/([0-9a-f]{12})(?:\/(reset|delete))?$/);
      if (um && method === 'POST') {
        if (um[2] === 'reset') return send(res, 200, auth.reset(um[1]));
        if (um[2] === 'delete') { auth.remove(um[1]); return send(res, 200, { ok: true }); }
        const b = await readBody(req);
        return send(res, 200, auth.update(um[1], { role: b.role, disabled: b.disabled }));
      }
      return send(res, 404, { error: '없는 주소입니다' });
    }

    if (url.pathname === '/api/status' && method === 'GET') {
      if (!info.claude?.ok) info.claude = claudeVersion(cfg); // 못 찾았으면 매번 다시 찾는다
      const cur = runner.current ? store.jobs.get(runner.current.jobId) : null;
      return send(res, 200, {
        app: APP, version: VERSION, demo: !!cfg.demo, restartNeeded: codeChangedSinceStart(), dataDir: paths.root, configFile: cfg.configFile, uptimeSec: Math.round((Date.now() - started) / 1000),
        claude: { ...info.claude, longToken: !!readLongToken(cfg) },
        agents: { slideSvg: slideSvgState(cfg), cardnews: cardnewsState(cfg) },
        n8n: { baseUrl: cfg.n8n.baseUrl, reachable: await n8nReachable(), lastRequestFromDocker: info.lastDocker },
        webhooks: { events: !!cfg.n8n.webhooks?.events, instagramPublish: !!cfg.n8n.webhooks?.instagramPublish },
        instagram: { enabled: !!cfg.instagram?.enabled && !!cfg.n8n.webhooks?.instagramPublish },
        queue: { running: cur ? publicJob(cur) : null, queued: runner.queued().length },
        inputRoots: cfg.inputRoots,
        uploadMB: Number(cfg.limits?.uploadMB) || 200,
        schedule: (cfg.schedule || []).filter((s) => s && s.enabled !== false).map((s) => ({ type: s.type, days: s.days, time: s.time })),
        watch: (app.watch?.list || (Array.isArray(cfg.watch) ? cfg.watch : [])).filter((w) => w && w.folder).map((w) => ({ folder: w.folder, type: w.type, enabled: w.enabled !== false, exists: fs.existsSync(w.folder), last: app.watch?.status?.[w.folder] || null })),
        share: { enabled: !!share, urls: shareBinds.map((b) => `http://${b}:${cfg.port}/`), names: share?.hosts || [], listening: sharedServers.map((x) => ({ bind: x.bind, ok: !!x.listening })), users: auth.list().filter((u) => !u.disabled).length },
        me: { name: who.name, role: who.role, local: !!who.local },
        instructorDeck: (() => { const d = currentDeck(cfg, paths); return { path: d, exists: !!d && fs.existsSync(d) }; })(),
        teams: TEAMS, workers: WORKERS,
      });
    }
    if (url.pathname === '/api/job-types' && method === 'GET') return send(res, 200, registry.publicList());
    if (url.pathname === '/api/jobs' && method === 'GET') return send(res, 200, store.listJobs(Number(url.searchParams.get('limit')) || 60).map((j) => publicJob(j)));
    if (url.pathname === '/api/jobs' && method === 'POST') {
      const b = await readBody(req);
      const viaDocker = String(req.headers.host || '').toLowerCase().startsWith('host.docker.internal');
      const job = runner.enqueue(String(b.type || ''), b.params || {}, { source: viaDocker ? 'n8n' : (b.source === 'n8n' ? 'n8n' : 'panel'), by: who.name });
      return send(res, 201, publicJob(job));
    }
    let mm = m(/^\/api\/jobs\/([^/]+)$/);
    if (mm && method === 'GET') {
      if (!ID_RE.test(mm[1]) || !store.jobs.has(mm[1])) return send(res, 404, { error: '작업이 없습니다' });
      return send(res, 200, publicJob(store.jobs.get(mm[1]), true));
    }
    mm = m(/^\/api\/jobs\/([^/]+)\/retry$/);
    if (mm && method === 'POST') {
      if (!ID_RE.test(mm[1]) || !store.jobs.has(mm[1])) return send(res, 404, { error: '작업이 없습니다' });
      return send(res, 201, publicJob(runner.retry(mm[1], who.name)));
    }
    mm = m(/^\/api\/jobs\/([^/]+)\/cancel$/);
    if (mm && method === 'POST') {
      if (!ID_RE.test(mm[1]) || !store.jobs.has(mm[1])) return send(res, 404, { error: '작업이 없습니다' });
      return send(res, 200, publicJob(runner.cancel(mm[1])));
    }
    if (url.pathname === '/api/approvals' && method === 'GET') {
      const all = url.searchParams.get('all') === '1';
      const list = all ? [...store.approvals.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 100) : store.pendingApprovals();
      return send(res, 200, list);
    }
    mm = m(/^\/api\/approvals\/([^/]+)$/);
    if (mm && method === 'POST') {
      if (!ID_RE.test(mm[1])) return send(res, 404, { error: '승인 항목이 없습니다' });
      const b = await readBody(req);
      const note = String(b.note || '').slice(0, 2000);
      return send(res, 200, await runner.decideApproval(mm[1], String(b.decision || ''), note, who.name));
    }
    if (url.pathname === '/api/preview' && method === 'GET') {
      // 승인함 미리보기 그림(PNG)만, 데이터 폴더 안의 파일만 보낸다
      const a = store.approvals.get(String(url.searchParams.get('approvalId') || ''));
      const f = a?.files?.[Number(url.searchParams.get('index')) || 0];
      if (!f || !/\.png$/i.test(f) || !isInside(paths.root, f) || !fs.existsSync(f)) return send(res, 404, { error: '그림이 없습니다' });
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(fs.readFileSync(f));
    }
    if (url.pathname === '/api/upload' && method === 'POST') {
      const r = await saveUpload(req, url.searchParams.get('name'));
      store.event('chief', 'text', `파일 받음: ${r.name} (${who.name})`);
      return send(res, 201, r);
    }
    if (url.pathname === '/api/download' && method === 'GET') {
      // 작업 결과·승인 파일만, 허용된 폴더 안의 것만 내려보낸다(공유 주소로 들어온 사람도 결과를 받을 수 있게)
      const idx = Number(url.searchParams.get('index')) || 0;
      const jid = String(url.searchParams.get('jobId') || ''); const aid = String(url.searchParams.get('approvalId') || '');
      const f = ID_RE.test(jid) ? store.jobs.get(jid)?.outputs?.[idx] : ID_RE.test(aid) ? store.approvals.get(aid)?.files?.[idx] : null;
      if (!f || !fileRoots().some((r) => isInside(r, f)) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, { error: '파일이 없습니다' });
      const name = path.basename(f);
      res.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': fs.statSync(f).size, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename="download${path.extname(name).replace(/[^.\w]/g, '')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      });
      return fs.createReadStream(f).pipe(res);
    }
    if (url.pathname === '/api/open' && method === 'POST') {
      if (!who.local) return send(res, 403, { error: '파일 열기는 사무실 PC 에서만 됩니다' });
      const b = await readBody(req);
      let target = null;
      if (ID_RE.test(String(b.jobId || ''))) target = store.jobs.get(b.jobId)?.outputs?.[Number(b.index) || 0];
      else if (ID_RE.test(String(b.approvalId || ''))) target = store.approvals.get(b.approvalId)?.files?.[Number(b.index) || 0];
      else if (b.folder && Object.prototype.hasOwnProperty.call(paths, b.folder)) target = paths[b.folder];
      return send(res, 200, openPath(target));
    }
    return send(res, 404, { error: '없는 주소입니다' });
  }

  async function handle(req, res, shared) {
    const host = String(req.headers.host || '').toLowerCase();
    if (!(shared ? sharedHosts : allowedHosts).has(host)) return send(res, 421, { error: 'Host 헤더가 허용되지 않습니다' });
    if (host.startsWith('host.docker.internal')) info.lastDocker = new Date().toISOString();
    let url;
    try { url = new URL(req.url, `http://${host}`); } catch { return send(res, 400, { error: '주소 오류' }); }
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url, shared);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: '허용되지 않는 방법' });
      const key = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const file = files.get(key);
      if (!file) return send(res, 404, '없는 파일입니다');
      const headers = { 'content-type': MIME[path.extname(file).toLowerCase()], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['content-security-policy'] = CSP;
      res.writeHead(200, headers);
      return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
    } catch (e) {
      const code = e instanceof InputError ? 400 : 500;
      if (code === 500) console.error(`[ai-office] ${req.method} ${url?.pathname}:`, e);
      return send(res, code, { error: String(e.message || e) });
    }
  }
  const server = http.createServer((req, res) => handle(req, res, false));
  const sharedServers = shareBinds.map((bind) => Object.assign(http.createServer((req, res) => handle(req, res, true)), { bind }));
  // 화면이 4초마다 묻는다 → 연결 유지 시간을 넉넉히(기본 5초면 끊기는 순간과 겹쳐 "Failed to fetch" 가 가끔 난다)
  for (const s of [server, ...sharedServers]) { s.keepAliveTimeout = 65000; s.headersTimeout = 66000; }

  app.sharedServers = sharedServers;
  app.remoteServer = sharedServers[0] || null; // 예전 이름(시험 호환)
  app.cfg = cfg; app.paths = paths; app.store = store; app.runner = runner; app.server = server; app.token = () => token;
  return app;
}

async function main() {
  const demo = process.argv.includes('--demo');
  const cfg = loadConfig(demo ? { override: { demo: true } } : {});
  if (process.argv.includes('--port')) cfg.port = Number(process.argv[process.argv.indexOf('--port') + 1]);
  const app = createApp(cfg);
  app.runner.startScheduler();
  app.watch = startWatch(app);
  const pidFile = path.join(app.paths.run, 'bridge.pid');
  app.server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `[ai-office] ${cfg.port} 포트를 이미 쓰고 있습니다. 이미 켜져 있는지 확인하세요.` : e);
    process.exit(1);
  });
  app.server.listen(cfg.port, cfg.bindHost, () => {
    fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port: cfg.port, startedAt: new Date().toISOString() }));
    console.log(`[ai-office] ${cfg.demo ? '데모 모드 ' : ''}http://127.0.0.1:${cfg.port}/ 에서 실행 중 (데이터: ${app.paths.root})`);
    setImmediate(() => app.runner.kick());
  });
  for (const srv of app.sharedServers) {
    srv.on('error', (e) => console.error(`[ai-office] 공유 주소(${srv.bind})를 열지 못했습니다: ${e.code || e.message} — 와이파이·Tailscale 연결을 확인하세요`));
    srv.listen(cfg.port, srv.bind, () => console.log(`[ai-office] 사무실 공유(로그인 필요): http://${srv.bind}:${cfg.port}/`));
  }
  const stop = () => { try { fs.rmSync(pidFile, { force: true }); } catch { /* 무시 */ } process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
