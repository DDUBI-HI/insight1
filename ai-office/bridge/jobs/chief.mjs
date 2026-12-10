// AI 비서실장 — 자연어 요청을 팀 작업으로 나누고, 하루 업무를 정리한다.
import path from 'node:path';
import { cleanText, extractJson, today, writeNoOverwrite, asData, InputError } from '../util.mjs';
import { COMMON_RULES, TEAMS, WORKERS } from './common.mjs';

// 진단용 참고 — 사용 설명서 '안 될 때'와 같은 내용
const DIAG_KB = [
  '- "Claude 로그인이 만료" / OAuth / authenticate → PowerShell 에서 claude 실행해 /login, 또는 SET-CLAUDE-TOKEN.bat 로 장기 토큰. 그 뒤 다시 요청.',
  '- "사용량 한도" / usage limit / 429 → 몇 시간 뒤 다시 요청.',
  '- 카드뉴스 "렌더된 카드(PNG)가 없습니다" → GitHub Actions 카드뉴스 렌더 실패(대개 Unsplash 시간당 사진 한도). 1시간 뒤 GitHub Actions → 카드뉴스 렌더 → Run workflow(브랜치 cardnews/<덱>, deck <덱>) 또는 다시 요청.',
  '- 인스타그램 "n8n 인스타그램 흐름에 닿지 못했습니다" → Docker Desktop·n8n 꺼짐, 또는 config 의 instagramPublish 주소가 틀림(set-config.mjs --instagram <Production URL>).',
  '- 인스타그램 "HTTP 401/403" (AI 사무실 → n8n) → n8n 게시 워크플로의 Webhook 노드 자격증명(X-Office-Secret)이 COPY-TOKEN.bat n8n 값과 다름.',
  '- 인스타그램 "HTTP 404" → n8n 게시 워크플로가 Publish(Active) 안 됨, 또는 주소 오타(webhook-test 주소를 넣음).',
  '- 인스타그램 "HTTP 500" / "Workflow execution failed" / 인스타그램 오류 문구 → n8n Executions 에서 빨간 노드 확인: 설정 노드 IG_ID, HTTP 노드 4개가 Query Auth(access_token) 자격증명인지, 토큰 권한(instagram_content_publish), 이미지 주소 접근.',
  '- "git … 실패" / push 거부 → 카드뉴스 복사본 폴더에서 GitHub 로그인 필요(git push 한 번 실행해 로그인).',
  '- "가상환경(.venv)이 없습니다" / slide-svg 관련 → SETUP-AI-OFFICE.bat 다시 실행해 복사본 만들기.',
  '- "허용된 폴더 안의 파일만" → 파일을 C:\\AI-OFFICE 아래로 옮기거나 경로 확인.',
  '- "거부된 도구" → 그 작업에 허락되지 않은 도구를 쓰려 함 — 코드 수정 필요(developer).',
].join('\n');

export const chiefJobs = [
  {
    type: 'chief.request',
    team: 'chief', worker: 'chief', label: '비서실장에게 요청', heavy: false,
    desc: '하고 싶은 일을 평소 말투로 적으면 비서실장이 맞는 팀 작업으로 나눕니다. 무거운 작업은 승인함에 올립니다.',
    fields: [{ name: 'text', label: '요청 내용', kind: 'textarea', required: true, max: 3000, placeholder: '예) 이번 주 카드뉴스 주제 좀 찾아줘' }],
    validate: (p) => ({ text: cleanText(p.text, { max: 3000, required: true, label: '요청 내용' }) }),
    title: (p) => `요청 정리: ${p.text.slice(0, 30)}`,
    async run(ctx) {
      const list = ctx.registry.list().filter((d) => d.chiefCallable !== false && !d.type.startsWith('chief.'));
      const catalog = list.map((d) => ({
        type: d.type, team: TEAMS[d.team], worker: WORKERS[d.worker].name, what: d.desc, heavy: !!d.heavy,
        params: (d.fields || []).map((f) => `${f.name}${f.required ? '(필수)' : ''}: ${f.label}${f.kind === 'file' ? ' — C:\\ 로 시작하는 파일 전체 경로' : ''}`),
      }));
      const prompt = [
        '너는 인싸이트러닝 AI 사무실의 비서실장이다. 사용자의 요청을 읽고, 아래 작업 목록 중에서 실행할 작업을 고른다.',
        '목록에 없는 일은 만들지 않는다. 할 수 있는 첫 단계가 있으면 반드시 그 작업을 고른다. 정말 시작할 수 없을 때만(예: 파일 경로가 꼭 필요한 일) 작업을 고르지 말고 무엇이 필요한지 reply 에 구체적으로 묻는다.',
        '최대 3개까지 고른다. 도구는 쓰지 않는다. 대답은 아래 JSON 하나만 출력한다.',
        ['## 자주 하는 일 — 이렇게 나눈다',
          '- 카드뉴스 만들기·인스타그램 올리기: 주제가 있으면 cardnews.draft {topic}, 주제가 없으면 trend.research {autoDraft: true}(트렌드 조사 → 1번 주제로 초안까지 이어짐).',
          '  사진 선정·렌더·인스타그램 게시는 사용자가 승인함에서 초안과 게시를 승인하면 저절로 이어진다. 따로 고르지 말고, reply 에 "초안이 승인함에 올라오면 승인해 주세요"라고 알린다.',
          '- 트렌드·주제 찾기: trend.research {focus}',
          '- 교육 문의 분석: inquiry.analyze {title, body} (글이 요청에 있어야 함). 인사쟁이 대기 건 처리: 고르지 않는다(n8n·예약이 맡음).',
          '- 강사 프로필 정리·강사풀 PPT 추가: instructor.deck_add {file} 또는 instructor.intake {file} (파일 경로 필요). 강사풀 점검: instructor.verify',
          '- 고객사 제안서 범용화: proposal.generic {file} (파일 경로 필요)',
          '- 오늘 한 일 정리: chief.briefing 은 고르지 않는다(사용자가 직접 누름).'].join('\n'),
        '```json\n{"reply":"사용자에게 할 말(한국어, 2문장 이내)","actions":[{"type":"작업 type","params":{},"reason":"고른 이유"}]}\n```',
        COMMON_RULES,
        '## 작업 목록', JSON.stringify(catalog, null, 1),
        '## 사용자 요청', asData('request', ctx.job.params.text),
      ].join('\n\n');
      const r = await ctx.claude({ prompt, cwd: ctx.emptyDir(), allow: [], deny: ['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch'], timeoutMin: 10 });
      if (!r.ok) throw new Error(r.error);
      const out = extractJson(r.result);
      if (!out) throw new Error('비서실장 답을 읽지 못했습니다: ' + r.result.slice(0, 200));
      const notes = [];
      const next = []; const approvals = [];
      for (const a of (Array.isArray(out.actions) ? out.actions : []).slice(0, 3)) {
        const def = ctx.registry.get(a?.type);
        if (!def || def.type.startsWith('chief.')) { notes.push(`모르는 작업은 건너뜀: ${a?.type}`); continue; }
        let params;
        try { params = def.validate(a.params || {}, ctx.cfg, ctx.store); } catch (e) { notes.push(`${def.label}: ${e.message}`); continue; }
        if (def.heavy) {
          approvals.push({
            kind: 'chief.dispatch', worker: def.worker,
            title: `비서실장 제안 — ${def.label} 실행`,
            detail: `${a.reason || ''}\n\n이 작업은 오래 걸리고 Claude 사용량이 많습니다. 승인하면 바로 시작합니다.\n\n${JSON.stringify(params, null, 2)}`,
            data: { type: def.type, params },
          });
        } else next.push({ type: def.type, params });
      }
      const reply = String(out.reply || '').slice(0, 600);
      const summary = [`비서실장: ${reply || '(답 없음)'}`, ...notes].filter(Boolean).join(' / ');
      // 아무 일도 나누지 못했으면 질문을 승인함에 올려 사용자가 답할 수 있게 한다(작업 현황 한 줄로 묻히지 않게)
      if (!next.length && !approvals.length) {
        approvals.push({
          kind: 'chief.reply', worker: 'chief', title: '비서실장 질문 — 답장을 기다립니다',
          detail: `${reply || '요청을 어느 팀 일로 나눌지 정하지 못했습니다.'}${notes.length ? `\n\n참고: ${notes.join(' / ')}` : ''}\n\n아래 칸에 보충할 내용을 적고 '답장 보내기'를 누르면 다시 나눠서 시작합니다.`,
          data: { text: ctx.job.params.text },
        });
      }
      return { summary, next, approvals, result: out };
    },
  },
  {
    type: 'chief.diagnose',
    team: 'chief', worker: 'chief', label: '실패 원인 진단', heavy: false, chiefCallable: false,
    desc: '실패한 작업의 기록을 읽고 원인과 해결 방법을 한국어로 정리합니다. 다시 하면 되는 경우 [다시 요청] 승인을 올립니다. 설정·코드는 고치지 않습니다(안전 규칙).',
    fields: [{ name: 'jobId', label: '실패한 작업 번호', kind: 'text', required: true }],
    validate(p, cfg, store) {
      const id = cleanText(p.jobId, { max: 40, required: true, label: '작업 번호', multiline: false });
      const j = store?.jobs.get(id);
      if (!j || !['failed', 'canceled'].includes(j.status)) throw new InputError('실패하거나 취소된 작업 번호를 넣어 주세요');
      return { jobId: id };
    },
    title: (p) => `실패 원인 진단: ${p.jobId}`,
    async run(ctx) {
      const j = ctx.store.jobs.get(ctx.job.params.jobId);
      const params = Object.fromEntries(Object.entries(j.params || {}).map(([k, v]) => [k, typeof v === 'string' && v.length > 300 ? v.slice(0, 300) + '…' : v]));
      const cfg = ctx.cfg;
      const env = {
        demo: !!cfg.demo, instagramEnabled: !!cfg.instagram?.enabled, instagramWebhookSet: !!cfg.n8n?.webhooks?.instagramPublish,
        slideSvg: !!cfg.agents?.slideSvg, cardnews: !!cfg.agents?.cardnews, instructorDeck: !!cfg.instructorDeck,
      };
      const prompt = [
        '너는 인싸이트러닝 AI 사무실의 비서실장이다. 아래 실패한 작업의 기록을 읽고 원인과 해결 방법을 비개발자도 따라 할 수 있게 한국어로 정리한다. 도구는 쓰지 않는다.',
        '규칙: 기록에 근거해서만 말한다. 모르면 모른다고 하고, 확인할 곳(어느 화면의 무엇)을 알려 준다. 비밀번호·토큰 값을 요구하거나 적지 않는다.',
        'retry 는 "아무것도 바꾸지 않고 다시 하면 될 가능성이 큰가"(일시 장애·한도 해제·사용자가 방금 고친 경우)이다. 설정을 먼저 바꿔야 하면 false.',
        'owner: "ai"(다시 요청으로 해결) | "user"(사용자가 화면에서 할 일) | "developer"(코드 수정이 필요 — Claude Code 대화창에 이 진단을 보여 주라고 안내).',
        '```json\n{"cause":"원인 한두 문장","steps":["할 일 1","할 일 2"],"retry":false,"owner":"user"}\n```',
        COMMON_RULES,
        '## 흔한 원인(참고)',
        DIAG_KB,
        '## 실패한 작업', asData('external', JSON.stringify({ type: j.type, title: j.title, team: TEAMS[j.team], params, error: j.error, env }, null, 1)),
        '## 작업 기록(최근)', asData('external', (j.log || []).slice(-80).map((l) => `${l.at} ${l.line}`).join('\n')),
      ].join('\n\n');
      const r = await ctx.claude({ prompt, cwd: ctx.emptyDir(), allow: [], deny: ['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch'], timeoutMin: ctx.cfg.limits.lightJobTimeoutMinutes });
      if (!r.ok) throw new Error(r.error);
      const d = extractJson(r.result);
      if (!d?.cause) throw new Error('진단 결과를 읽지 못했습니다');
      const steps = (Array.isArray(d.steps) ? d.steps : []).slice(0, 8).map((x, i) => `${i + 1}. ${String(x).slice(0, 300)}`);
      const who = { ai: '다시 요청하면 해결될 가능성이 큽니다', user: '사용자가 화면에서 할 일이 있습니다', developer: '코드 수정이 필요합니다 — Claude Code 대화창에 이 진단을 보여 주세요' }[d.owner] || '';
      return {
        summary: `비서실장 진단: ${String(d.cause).slice(0, 200)}`,
        approvals: [{
          kind: 'chief.diagnosis', worker: 'chief', title: `실패 원인 — ${j.title}`.slice(0, 120),
          detail: [`원인: ${d.cause}`, '', '해결 방법:', ...(steps.length ? steps : ['(제안 없음)']), '', who, d.retry ? '\n[다시 요청]을 누르면 같은 작업을 다시 시작합니다.' : ''].join('\n').trim(),
          data: { retry: !!d.retry, type: j.type, params: j.params, failedJobId: j.id },
        }],
        result: d,
      };
    },
  },
  {
    type: 'chief.briefing',
    team: 'chief', worker: 'chief', label: '오늘 업무 브리핑', heavy: false,
    desc: '최근 24시간 작업 결과와 승인 대기 목록을 한 장으로 정리합니다(Claude 사용량 없음).',
    fields: [],
    validate: () => ({}),
    title: () => '오늘 업무 브리핑',
    async run(ctx) {
      const since = Date.now() - 24 * 3600 * 1000;
      const jobs = ctx.store.listJobs(500).filter((j) => Date.parse(j.createdAt) >= since && j.id !== ctx.job.id);
      const pend = ctx.store.pendingApprovals();
      const by = (s) => jobs.filter((j) => j.status === s);
      const line = (j) => `- [${TEAMS[j.team]}] ${j.title} — ${j.summary || j.error || j.status}`;
      const md = [
        `# 비서실장 브리핑 (${new Date().toLocaleString('ko-KR')})`, '',
        `- 최근 24시간 작업 ${jobs.length}건: 완료 ${by('done').length}, 실패 ${by('failed').length}, 진행·대기 ${by('running').length + by('queued').length}`,
        `- 승인 대기 ${pend.length}건`, '',
        '## 승인 대기', ...(pend.length ? pend.map((a) => `- ${a.title} (${new Date(a.createdAt).toLocaleString('ko-KR')})`) : ['- 없음']), '',
        '## 완료', ...(by('done').length ? by('done').map(line) : ['- 없음']), '',
        '## 실패 — 확인 필요', ...(by('failed').length ? by('failed').map(line) : ['- 없음']), '',
      ].join('\n');
      const file = writeNoOverwrite(path.join(ctx.paths.reports, `비서실장_브리핑_${today()}.md`), md);
      return { summary: `작업 ${jobs.length}건, 승인 대기 ${pend.length}건을 정리했습니다`, outputs: [file] };
    },
  },
];

