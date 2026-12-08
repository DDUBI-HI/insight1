#!/usr/bin/env node
// config.json 의 강사풀 PPT·폴더 감시 설정을 바꾼다(바꾸기 전 config.json.bak-<시각> 으로 백업).
//   node bridge/set-config.mjs --deck "C:\...\강사풀.pptx" --watch "C:\...\05. AI.AX.DX 신규 강사"
//   node bridge/set-config.mjs --watch-off        (폴더 감시 끄기)
//   node bridge/set-config.mjs --instagram "http://localhost:5678/webhook/ai-office-instagram"   (인스타그램 게시 켜기)
//   node bridge/set-config.mjs --instagram-off
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';

const file = path.join(ROOT, 'config.json');
const src = fs.existsSync(file) ? file : path.join(ROOT, 'config.example.json');
const cfg = JSON.parse(fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, ''));
const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const clean = (p) => String(p || '').trim().replace(/^"+|"+$/g, '');
const msgs = [];

const deck = arg('--deck');
if (deck !== undefined) {
  const p = clean(deck);
  if (!/\.pptx$/i.test(p) || !fs.existsSync(p)) { console.error(`[실패] PPTX 파일을 찾지 못했습니다: ${p}`); process.exit(1); }
  cfg.instructorDeck = p; msgs.push(`강사풀 PPT: ${p}`);
}
const watch = arg('--watch');
if (watch !== undefined) {
  const p = clean(watch);
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) { console.error(`[실패] 폴더를 찾지 못했습니다: ${p}`); process.exit(1); }
  const list = (Array.isArray(cfg.watch) ? cfg.watch : []).filter((w) => w.type !== 'instructor.deck_add');
  list.push({ enabled: true, folder: p, type: 'instructor.deck_add', exts: ['.pdf', '.pptx', '.docx'], intervalSec: 120 });
  cfg.watch = list; msgs.push(`폴더 감시(2분마다): ${p}`);
}
const ig = arg('--instagram');
if (ig !== undefined) {
  const u = clean(ig);
  if (!/^https?:\/\/[^\s]+\/webhook\/[^\s]+$/.test(u)) { console.error(`[실패] n8n 웹훅 Production URL 형식이 아닙니다(…/webhook/…): ${u}`); process.exit(1); }
  cfg.n8n = cfg.n8n || {}; cfg.n8n.webhooks = cfg.n8n.webhooks || {};
  cfg.n8n.webhooks.instagramPublish = u;
  cfg.instagram = { ...(cfg.instagram || {}), enabled: true };
  msgs.push(`인스타그램 게시 켬: ${u}`);
}
if (process.argv.includes('--instagram-off')) {
  cfg.instagram = { ...(cfg.instagram || {}), enabled: false };
  msgs.push('인스타그램 게시를 껐습니다(승인해도 자동 게시 안 함)');
}
if (process.argv.includes('--share-on')) {
  const binds = String(arg('--binds') || '').split(',').map((x) => clean(x)).filter((x) => /^(\d{1,3}\.){3}\d{1,3}$/.test(x) && !x.startsWith('127.') && x !== '0.0.0.0');
  if (!binds.length) { console.error('[실패] 공유할 주소(사무실 와이파이·Tailscale IP)가 없습니다'); process.exit(1); }
  const hosts = String(arg('--hosts') || '').split(',').map((h) => clean(h).toLowerCase().replace(/\.$/, '')).filter((h) => /^[a-z0-9.-]{1,120}$/.test(h));
  cfg.share = { enabled: true, binds, hosts };
  cfg.remote = { ...(cfg.remote || {}), enabled: false };
  msgs.push(`사무실 공유 켬(로그인 필요): ${binds.map((b) => `http://${b}:${cfg.port || 8765}/`).join('  ')}`);
}
if (process.argv.includes('--share-off')) {
  cfg.share = { ...(cfg.share || {}), enabled: false };
  cfg.remote = { ...(cfg.remote || {}), enabled: false };
  msgs.push('사무실 공유를 껐습니다(이 PC 에서만 사용)');
}
if (process.argv.includes('--remote-on')) {
  const bind = clean(arg('--bind'));
  if (!/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(bind)) { console.error(`[실패] Tailscale 주소(100.64~100.127.x.x)가 아닙니다: ${bind}`); process.exit(1); }
  const hosts = String(arg('--hosts') || '').split(',').map((h) => clean(h).toLowerCase().replace(/\.$/, '')).filter((h) => /^[a-z0-9.-]{1,120}$/.test(h));
  cfg.remote = { enabled: true, bind, hosts };
  msgs.push(`밖에서 보기 켬(보기 전용): http://${hosts[0] || bind}:${cfg.port || 8765}/`);
}
if (process.argv.includes('--remote-off')) {
  cfg.remote = { ...(cfg.remote || {}), enabled: false };
  msgs.push('밖에서 보기를 껐습니다');
}
if (process.argv.includes('--watch-off')) {
  cfg.watch = (Array.isArray(cfg.watch) ? cfg.watch : []).map((w) => (w.type === 'instructor.deck_add' ? { ...w, enabled: false } : w));
  msgs.push('강사 폴더 감시를 껐습니다');
}
if (!msgs.length) { console.log('바꿀 것이 없습니다. --deck "<PPTX 경로>" --watch "<폴더 경로>" 를 넣어 주세요.'); process.exit(0); }
if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
for (const m of msgs) console.log(`[완료] ${m}`);
console.log('STOP-AI-OFFICE.bat → START-AI-OFFICE.bat 로 다시 켜면 적용됩니다.');
