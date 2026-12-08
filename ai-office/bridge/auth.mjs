// 사무실 사람 계정·로그인.
// - 계정: <dataDir>/secret/users.json (비밀번호는 scrypt 로 바꾼 값만 저장)
// - 로그인 상태: <dataDir>/secret/sessions.json + 쿠키 aio_sid (HttpOnly, SameSite=Strict), 14일
// - 바꾸는 요청에는 x-office-csrf 머리글이 로그인 때 받은 값과 같아야 한다
// - 역할: admin(계정 관리까지) / member(요청·승인) / viewer(보기만)
import path from 'node:path';
import crypto from 'node:crypto';
import { InputError, readJsonSafe, writeJsonAtomic } from './util.mjs';

export const ROLES = { admin: '관리자', member: '담당자', viewer: '보기 전용' };
const SESSION_DAYS = 14;
const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`;
function checkPw(pw, stored) {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(crypto.scryptSync(String(pw), salt, 32).toString('hex'));
  const b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export const tempPassword = () => crypto.randomBytes(9).toString('base64url');

export class Auth {
  constructor(secretDir) {
    this.usersFile = path.join(secretDir, 'users.json');
    this.sessFile = path.join(secretDir, 'sessions.json');
    this.users = readJsonSafe(this.usersFile, []);
    this.sessions = readJsonSafe(this.sessFile, {});
    this.fails = new Map(); // ip → [시각…]
    this.purge();
  }

  save() { writeJsonAtomic(this.usersFile, this.users); }
  saveSessions() { writeJsonAtomic(this.sessFile, this.sessions); }
  purge() {
    const now = Date.now();
    let changed = false;
    for (const [sid, s] of Object.entries(this.sessions)) if (!s || s.exp < now || !this.users.some((u) => u.id === s.userId && !u.disabled)) { delete this.sessions[sid]; changed = true; }
    if (changed) this.saveSessions();
  }

  publicUser(u) { return u && { id: u.id, name: u.name, login: u.login, role: u.role, roleLabel: ROLES[u.role], disabled: !!u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null, mustChange: !!u.mustChange }; }
  list() { return this.users.map((u) => this.publicUser(u)); }

  create({ name, login, role }) {
    const n = String(name || '').trim().slice(0, 30);
    const l = String(login || '').trim().toLowerCase();
    if (!n) throw new InputError('이름을 넣어 주세요');
    if (!LOGIN_RE.test(l)) throw new InputError('아이디는 영문 소문자·숫자·. _ - 로 2~32자');
    if (!ROLES[role]) throw new InputError('역할이 올바르지 않습니다');
    if (this.users.some((u) => u.login === l)) throw new InputError('이미 있는 아이디입니다');
    const pw = tempPassword();
    const u = { id: crypto.randomBytes(6).toString('hex'), name: n, login: l, role, pw: hashPw(pw), mustChange: true, createdAt: new Date().toISOString() };
    this.users.push(u); this.save();
    return { user: this.publicUser(u), password: pw };
  }

  update(id, { role, disabled }) {
    const u = this.users.find((x) => x.id === id);
    if (!u) throw new InputError('없는 계정입니다');
    if (role !== undefined) { if (!ROLES[role]) throw new InputError('역할이 올바르지 않습니다'); u.role = role; }
    if (disabled !== undefined) u.disabled = !!disabled;
    this.save(); this.purge();
    return this.publicUser(u);
  }

  reset(id) {
    const u = this.users.find((x) => x.id === id);
    if (!u) throw new InputError('없는 계정입니다');
    const pw = tempPassword();
    u.pw = hashPw(pw); u.mustChange = true; this.save();
    for (const [sid, s] of Object.entries(this.sessions)) if (s.userId === id) delete this.sessions[sid];
    this.saveSessions();
    return { user: this.publicUser(u), password: pw };
  }

  remove(id) {
    const before = this.users.length;
    this.users = this.users.filter((x) => x.id !== id);
    if (this.users.length === before) throw new InputError('없는 계정입니다');
    this.save(); this.purge();
  }

  changePassword(userId, current, next) {
    const u = this.users.find((x) => x.id === userId);
    if (!u || !checkPw(current, u.pw)) throw new InputError('지금 비밀번호가 틀렸습니다');
    if (String(next || '').length < 8) throw new InputError('새 비밀번호는 8자 이상');
    u.pw = hashPw(next); u.mustChange = false; this.save();
  }

  /** 로그인 시도 — 같은 주소에서 10분에 10번 넘게 틀리면 잠시 막는다 */
  login(ip, login, password) {
    const now = Date.now();
    const f = (this.fails.get(ip) || []).filter((t) => now - t < 10 * 60000);
    if (f.length >= 10) throw new InputError('로그인을 너무 많이 틀렸습니다. 10분 뒤 다시 해 주세요');
    const u = this.users.find((x) => x.login === String(login || '').trim().toLowerCase() && !x.disabled);
    if (!u || !checkPw(password, u.pw)) { f.push(now); this.fails.set(ip, f); throw new InputError('아이디나 비밀번호가 틀렸습니다'); }
    this.fails.delete(ip);
    const sid = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(18).toString('base64url');
    this.sessions[sid] = { userId: u.id, csrf, exp: now + SESSION_DAYS * 86400000 };
    u.lastLoginAt = new Date().toISOString(); this.save(); this.saveSessions();
    return { sid, csrf, user: this.publicUser(u) };
  }

  logout(sid) { if (sid && this.sessions[sid]) { delete this.sessions[sid]; this.saveSessions(); } }

  /** 쿠키의 세션 → { user, csrf } 또는 null */
  fromRequest(req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)aio_sid=([A-Za-z0-9_-]{20,})/);
    if (!m) return null;
    const s = this.sessions[m[1]];
    if (!s || s.exp < Date.now()) return null;
    const u = this.users.find((x) => x.id === s.userId && !x.disabled);
    return u ? { sid: m[1], user: this.publicUser(u), csrf: s.csrf } : null;
  }

  static cookie(sid, maxAgeSec) { return `aio_sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`; }
}

export function sessionCookie(sid) { return Auth.cookie(sid, SESSION_DAYS * 86400); }
export const clearCookie = () => Auth.cookie('x', 0);
