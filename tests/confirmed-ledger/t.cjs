// node tests/confirmed-ledger/t.cjs — 공용 확정 원장(hong 12-31 B안) Playwright 조작 시험. 가짜 엔진(confirmed-check/engine.html)·가짜 Supabase(two-window/mock.js), 실데이터 없음
// APP=<파일> 을 주면 그 app.js 로 시험한다(이전 판으로 돌리면 올리기·받기가 없어 실패해야 한다). SHOT=폴더 면 받기 창·올리기 창 화면을 남긴다
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { chromium } = require('playwright');
const REPO = path.resolve(__dirname, '../..'), MOCK = path.join(REPO, 'tests/two-window/mock.js'), ME = 'a@example.com', PORT = 8831;
const APP = process.env.APP ? path.resolve(process.env.APP) : path.join(REPO, 'app.js');
const now = () => new Date().toISOString();
const DB = { sk_members: [{ email: ME, name: '가', role: 'admin' }], sk_engines: [], sk_snapshots: [], sk_snapshot_revs: [], sk_log: [], sk_confirmed: [], sk_confirmed_hist: [] };
const FILES = {}; let NOTABLE = true, putFail = 0;
const eng = fs.readFileSync(path.join(REPO, 'tests/confirmed-check/engine.html'), 'utf8');
FILES['engines/e.html.gz'] = zlib.gzipSync(eng);
DB.sk_engines.push({ ver: 'v415-1', storage_path: 'engines/e.html.gz', sha256: crypto.createHash('sha256').update(eng).digest('hex'), is_current: true, uploaded_at: now() });
const S0 = { session: { name: 't', baseYm: '2026-11', baseYear: 2026, months: [{ ym: '2026-11', type: 'estimate', active: true }] },
  onsan: { sales: { '2026-11': [{ prod: 'MEG', qty: 20 }] }, purchase: {}, prices: { fx: 1400 } }, ulsan: { sales: {}, purchase: {} }, sysLog: [] };
const C0 = { onsan: { confirmedPrice: { '2026-01': { mopj: 700 }, '2026-10': { mopj: 800 } } },
  ulsan: { confirmedSales: { '2026-01': { HDPE: { dom: { qty: 13374.825, amt: 18990.06, unitKrw: 1419836, unitUsd: 976.08 } } }, '2026-10': { HDPE: { dom: { qty: 9463.525, amt: 13100.5, unitKrw: 1384315, unitUsd: 968.05 } } } } }, head: {} };
const mk = (id, memo, extra) => {
  const db = { format: 'pnl-db/1', scope: 'all', sysVer: 'v415-1', mode: 'sonik', baseYm: '2026-11', months: S0.session.months, payload: S0, confirmed: C0, plan: null };
  FILES['snapshots/' + id + '/r1.json.gz'] = zlib.gzipSync(JSON.stringify(db));
  DB.sk_snapshots.push(Object.assign({ id, base_ym: '2026-11', engine_ver: 'v415-1', mode: 'sonik', source: 'web', author_email: ME, author_name: '가', memo, storage_path: 'snapshots/' + id + '/r1.json.gz', size_bytes: 1, rev: 1, created_at: now(), updated_at: now() }, extra || {}));
};
mk('w1', '11월 추정'); mk('w2', '11월 추정 B안'); mk('w3', '11월 보고본', { report_at: now() });
function srv(j) {
  const m = JSON.parse(j);
  if (m.kind === 'up') { if (FILES[m.path] && !m.upsert) return { error: { message: 'exists' } }; FILES[m.path] = Buffer.from(m.data, 'base64'); return { error: null }; }
  if (m.kind === 'down') return FILES[m.path] ? { data: FILES[m.path].toString('base64') } : { error: { message: 'missing ' + m.path } };
  if (m.kind === 'rm') { m.paths.forEach((p) => delete FILES[p]); return { error: null }; }
  if (m.kind === 'rpc') {
    const a = m.a;
    if (m.fn === 'sk_confirmed_put') { // supabase/030 과 같은 규칙
      if (NOTABLE) return { error: { message: 'function not found' } };
      if (putFail > 0) { putFail--; const c = DB.sk_confirmed.find((r) => r.ym === a.p_ym); return { error: { message: 'CONFLICT:' + (c ? c.rev : 0) } }; }
      const c = DB.sk_confirmed.find((r) => r.ym === a.p_ym);
      if (!c) { if (a.p_expected_rev !== 0) return { error: { message: 'CONFLICT:0' } };
        DB.sk_confirmed.push({ ym: a.p_ym, data: a.p_data, hash: a.p_hash, rev: 1, updated_by: m.me, updated_name: '가', updated_at: now(), src_snapshot: a.p_snapshot, note: a.p_note }); return { data: { rev: 1 }, error: null }; }
      if (c.rev !== a.p_expected_rev) return { error: { message: 'CONFLICT:' + c.rev } };
      DB.sk_confirmed_hist.push(Object.assign({}, c));
      Object.assign(c, { data: a.p_data, hash: a.p_hash, rev: c.rev + 1, updated_by: m.me, updated_name: '가', updated_at: now(), src_snapshot: a.p_snapshot, note: a.p_note });
      return { data: { rev: c.rev }, error: null };
    }
    if (m.fn !== 'sk_overwrite_snapshot') return { data: null, error: null };
    const s = DB.sk_snapshots.find((r) => r.id === a.p_id); if (!s) return { error: { message: 'NOT_FOUND' } };
    if (s.rev !== a.p_expected_rev) return { error: { message: 'CONFLICT:' + s.rev } };
    DB.sk_snapshot_revs.push({ snapshot_id: s.id, rev: s.rev, storage_path: s.storage_path, saved_at: s.updated_at });
    Object.assign(s, { storage_path: a.p_path, size_bytes: a.p_size, rev: s.rev + 1, updated_at: now(), last_saved_by: m.me, last_saved_name: '가' });
    return { data: { rev: s.rev, prune: [] }, error: null };
  }
  if (m.table === 'sk_confirmed' && NOTABLE) return { data: null, error: { message: 'relation "public.sk_confirmed" does not exist' } };
  const T = DB[m.table] || (DB[m.table] = []); let op = 'select', payload = null, single = false, lim = null, ord = null; const f = [];
  for (const [k, a] of m.ops) { if (k === 'insert' || k === 'update' || k === 'upsert') { op = k; payload = a[0]; } else if (k === 'delete') op = 'delete'; else if (k === 'eq') f.push((r) => r[a[0]] === a[1]); else if (k === 'in') f.push((r) => a[1].includes(r[a[0]])); else if (k === 'neq') f.push((r) => r[a[0]] !== a[1]); else if (k === 'maybeSingle' || k === 'single') single = true; else if (k === 'limit') lim = a[0]; else if (k === 'order') ord = [a[0], a[1] && a[1].ascending]; }
  if (op === 'insert' || op === 'upsert') { (Array.isArray(payload) ? payload : [payload]).forEach((p) => { const r = Object.assign({ created_at: now() }, p); if (m.table === 'sk_snapshots') { r.rev = r.rev || 1; r.updated_at = r.created_at; } T.push(r); }); return { data: null, error: null }; }
  if (op === 'update') { T.filter((r) => f.every((g) => g(r))).forEach((r) => Object.assign(r, payload)); return { data: null, error: null }; }
  if (op === 'delete') { DB[m.table] = T.filter((r) => !f.every((g) => g(r))); return { data: null, error: null }; }
  let out = T.filter((r) => f.every((g) => g(r))).map((r) => Object.assign({}, r)); if (ord) out.sort((a, b) => (a[ord[0]] < b[ord[0]] ? -1 : a[ord[0]] > b[ord[0]] ? 1 : 0) * (ord[1] ? 1 : -1)); if (lim) out = out.slice(0, lim);
  return { data: single ? (out[0] || null) : out, error: null };
}
const server = http.createServer((req, res) => {
  let u = decodeURIComponent(req.url.split('?')[0]); if (u === '/') u = '/index.html';
  const fp = u === '/mock.js' ? MOCK : u === '/app.js' ? APP : REPO + u; if (!fs.existsSync(fp)) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(fp); if (u === '/index.html') body = Buffer.from(body.toString().replace(/<script src="vendor\/supabase-js[^"]*"><\/script>/, '<script src="mock.js"></script>'));
  const ct = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.txt': 'text/plain' }[path.extname(fp)] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': ct + '; charset=utf-8' }); res.end(body);
}).listen(PORT);
const snap = (id) => DB.sk_snapshots.find((x) => x.id === id);
const stored = (id) => { const s = snap(id); return JSON.parse(zlib.gunzipSync(FILES[s.storage_path])); };
const led = (ym) => DB.sk_confirmed.find((r) => r.ym === ym);
const logs = (a) => DB.sk_log.filter((l) => l.action === a);
let pass = 0, fail = 0; const ok = (c, m, x) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m, x !== undefined ? JSON.stringify(x).slice(0, 700) : ''); } };
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage(); const errs = [];
  await p.exposeFunction('__srv', (j) => JSON.stringify(srv(j)));
  p.on('pageerror', (e) => errs.push(e.message));
  const idle = async () => { await p.waitForTimeout(100); await p.waitForFunction(() => document.getElementById('busy').hidden, null, { timeout: 30000 }); };
  const fr = () => p.frames().find((f) => f !== p.mainFrame());
  const T = (fn, arg) => fr().evaluate(fn, arg);
  const modal = () => p.evaluate(() => (document.getElementById('modal').hidden ? null : { title: document.getElementById('mTitle').textContent, body: document.getElementById('mBody').innerText, ok: document.getElementById('mOk').textContent, cancel: document.getElementById('mCancel').textContent }));
  const btn = (id) => p.evaluate((i) => { const b = document.getElementById(i); return b ? { hidden: b.hidden, text: b.textContent, title: b.title } : null; }, id);
  const toastT = () => p.evaluate(() => { const t = document.getElementById('toast'); return t.hidden ? '' : t.textContent; });
  const save = async () => { await p.click('#btnSave'); await p.waitForTimeout(500); return modal(); };
  const open = async (id) => { await p.click('[data-open="' + id + '"]'); await idle(); await p.waitForTimeout(2600); await idle(); };
  const back = async () => { await p.click('#btnBack'); await p.waitForTimeout(300); const m = await modal(); if (m) { await p.click('#mOk'); } await p.waitForSelector('[data-open="w1"]', { timeout: 20000 }); await p.waitForTimeout(200); };
  const shot = async (n) => { if (process.env.SHOT) await p.screenshot({ path: path.join(process.env.SHOT, n) }); };
  const qty = (ym) => T((y) => T.C().ulsan.confirmedSales[y].HDPE.dom.qty, ym);
  await p.goto('http://127.0.0.1:' + PORT + '/index.html?me=' + encodeURIComponent(ME)); await p.waitForSelector('[data-open="w1"]', { timeout: 20000 });

  // ⓪ 서버 표가 아직 없음(SQL 030 실행 전) → 조용히 꺼져 있고 저장은 평소대로
  await open('w1');
  let b = await btn('btnLedger'), u = await btn('btnLedgerUp');
  ok((await modal()) === null && b && b.hidden && u && u.hidden, '⓪ 표가 없으면 알림·단추 없음', { b, u });
  await T(() => T.price('2026-10', 'mopj', 801));
  let md = await save(); ok(!!md && /확정 자료가 바뀌었습니다/.test(md.title), '⓪ 확정 변경 확인 창은 그대로');
  if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(400);
  ok(snap('w1').rev === 2 && DB.sk_confirmed.length === 0 && !errs.length, '⓪ 표가 없어도 저장됨, 오류 없음', { rev: snap('w1').rev, errs });
  await T(() => T.price('2026-10', 'mopj', 800)); md = await save(); if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(300); // 원래 값으로
  await back(); NOTABLE = false;

  // ① 관리자 「공용 확정 올리기」: 원장이 비어 있으면 알림 없음 → 올리면 달마다 한 줄
  await open('w1');
  b = await btn('btnLedger'); u = await btn('btnLedgerUp');
  ok((await modal()) === null && b.hidden && u && !u.hidden, '① 원장이 비어 있으면 받기 알림 없음, 관리자 올리기 단추 보임', { b, u });
  await p.evaluate(() => document.getElementById('btnLedgerUp').click()); await p.waitForTimeout(600);
  md = await modal(); await shot('1_올리기창.png');
  ok(!!md && /공용 확정 올리기/.test(md.title) && /11월 추정/.test(md.body) && /2026-01 ~ 2026-10 \(2개 달\)/.test(md.body), '① 올리기 창: 저장본 이름·새로 올릴 달 2개', md);
  ok(DB.sk_confirmed.length === 0, '① 묻는 동안에는 올리지 않음');
  if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(400);
  ok(DB.sk_confirmed.length === 2 && led('2026-01') && led('2026-01').rev === 1 && led('2026-01').data.ulsan.confirmedSales.HDPE.dom.qty === 13374.825 && led('2026-10').data.onsan.confirmedPrice.mopj === 800 && /^[0-9a-f]{64}$/.test(led('2026-01').hash), '① 원장에 2개 달(값·지문·수정자)', DB.sk_confirmed);
  ok(logs('conf_seed').length === 1 && (await btn('btnLedger')).hidden, '① 올린 기록, 올린 저장본은 다른 달 없음');
  // 확정에 저장 안 한 수정이 있으면 올리기 막음(추정 입력만 고친 상태는 괜찮다)
  await T(() => { T.est('MEG', 21); T.price('2026-10', 'mopj', 899); }); await p.evaluate(() => document.getElementById('btnLedgerUp').click()); await p.waitForTimeout(500);
  ok((await modal()) === null && /확정 자료에 저장하지 않은 수정/.test(await toastT()) && led('2026-10').data.onsan.confirmedPrice.mopj === 800, '① 확정에 저장하지 않은 수정이 있으면 올리지 않음', await toastT());
  await T(() => T.price('2026-10', 'mopj', 800)); await p.evaluate(() => document.getElementById('btnLedgerUp').click()); await p.waitForTimeout(500);
  ok((await modal()) === null && /이미 같습니다/.test(await toastT()), '① 추정 입력만 고친 상태에서는 올리기 가능(이미 같으면 안내)', await toastT());
  md = await save(); await idle();
  await back();

  // ② 확정이 같은 다른 저장본 → 알림 없음. 확정 칸을 고쳐 저장 → 원장의 그 달에 고친 칸만 얹힘
  await open('w2');
  ok((await modal()) === null && (await btn('btnLedger')).hidden, '② 원장과 같으면 알림·단추 없음');
  await T(() => T.conf('2026-01', 'HDPE', 'dom', 'qty', 13000));
  md = await save();
  ok(!!md && /확정 자료가 바뀌었습니다/.test(md.title), '② 확정 변경 확인 창');
  if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(500);
  const l1 = led('2026-01');
  ok(snap('w2').rev === 2 && l1.rev === 2 && l1.data.ulsan.confirmedSales.HDPE.dom.qty === 13000 && l1.data.ulsan.confirmedSales.HDPE.dom.amt === 18990.06 && l1.data.onsan.confirmedPrice.mopj === 700 && led('2026-10').rev === 1, '② 「이대로 저장」 → 원장 2026-01 만 갱신(고친 칸만, 나머지 칸·다른 달 그대로)', DB.sk_confirmed);
  ok(DB.sk_confirmed_hist.length === 1 && DB.sk_confirmed_hist[0].data.ulsan.confirmedSales.HDPE.dom.qty === 13374.825, '② 고치기 전 값이 이력에 남음');
  ok(/공용 확정 1개 달\(2026-01\)도 갱신/.test(await toastT()) && logs('conf_push').length === 1, '② 안내·기록(conf_push)', await toastT());
  ok((await btn('btnLedger')).hidden, '② 고친 저장본은 원장과 같음');
  await back();

  // ③ 다른 저장본을 열면 알림 → 「이번엔 그대로」
  await open('w1');
  md = await modal(); await shot('2_받기창.png');
  ok(!!md && /공용 확정과 다른 달 1개/.test(md.title) && md.ok === '받기' && md.cancel === '이번엔 그대로', '③ 열 때 알림 창(받기 / 이번엔 그대로)', md);
  ok(!!md && /울산 · 확정 판매 · 2026-01 · HDPE · 내수/.test(md.body) && /수량 13,374\.825/.test(md.body) && /수량 13,000/.test(md.body) && /2026-01 — 마지막 수정 가/.test(md.body) && !/2026-10/.test(md.body), '③ 다른 칸: 위치·이 저장본 값·공용 확정 값·마지막 수정자', md && md.body);
  if (md) await p.click('#mCancel'); await idle(); await p.waitForTimeout(300);
  b = await btn('btnLedger');
  ok((await qty('2026-01')) === 13374.825 && !b.hidden && /확정 받기 1/.test(b.text) && /2026-01/.test(b.title), '③ 그대로 두면 값 불변, 위에 「확정 받기 1」 단추', b);
  ok(logs('conf_recv_skip').length === 1 && (await p.evaluate(() => document.getElementById('mCancel').textContent)) === '취소', '③ 기록, 단추 글자 원래대로');

  // ④ 「확정 받기」 단추 → 받기 → 화면 값이 원장 값, 저장 전에는 파일 그대로 → 저장하면 묻지 않고 저장, 원장은 다시 안 올림
  await p.click('#btnLedger'); await idle(); await p.waitForTimeout(400);
  md = await modal();
  ok(!!md && md.cancel === '취소' && /공용 확정과 다른 달 1개/.test(md.title), '④ 단추로 연 창은 「취소」');
  const rev0 = snap('w1').rev;
  if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(500);
  ok((await qty('2026-01')) === 13000 && (await T(() => T.C().ulsan.confirmedSales['2026-01'].HDPE.dom.amt)) === 18990.06 && (await T(() => T.S().onsan.sales['2026-11'][0].qty)) === 21, '④ 받은 뒤 화면 확정 = 원장 값, 추정 입력은 그대로');
  ok(snap('w1').rev === rev0 && stored('w1').confirmed.ulsan.confirmedSales['2026-01'].HDPE.dom.qty === 13374.825 && (await btn('btnLedger')).hidden && /저장.*해야/.test(await toastT()), '④ 저장 전에는 파일 그대로, 단추 사라짐, 저장 안내', await toastT());
  md = await save(); await idle(); await p.waitForTimeout(300);
  ok(md === null && snap('w1').rev === rev0 + 1 && stored('w1').confirmed.ulsan.confirmedSales['2026-01'].HDPE.dom.qty === 13000 && led('2026-01').rev === 2 && logs('conf_push').length === 1, '④ 저장: 확인 창 없이 저장, 원장은 다시 올리지 않음', { md, rev: snap('w1').rev, lrev: led('2026-01').rev });
  ok(logs('conf_recv').length === 1 && /2026-01/.test(logs('conf_recv')[0].detail || ''), '④ 받은 기록(conf_recv)');

  // ⑤ 새로 들어온 달(월 마감) → 원장에 없던 달은 통째로 올라감. 그사이 남이 먼저 고쳤으면 다시 읽어 얹음
  await T(() => T.addMonth('2026-09'));
  md = await save(); ok(!!md && /새로 들어온 달 1/.test(md.body), '⑤ 새 달 확인 창');
  if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(500);
  ok(!!led('2026-09') && led('2026-09').rev === 1 && led('2026-09').data.ulsan.confirmedSales.HDPE.dom.qty === 9000 && led('2026-09').data.ulsan.confirmedSales.PP.exp.qty === 500 && led('2026-09').data.onsan.confirmedPrice.mopj === 790, '⑤ 새 달이 원장에 통째로', led('2026-09'));
  putFail = 1; await T(() => T.price('2026-09', 'mopj', 795));
  md = await save(); if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(500);
  ok(led('2026-09').rev === 2 && led('2026-09').data.onsan.confirmedPrice.mopj === 795 && putFail === 0, '⑤ 충돌이 나면 다시 읽어 얹음', led('2026-09'));
  // 원장에 없는(올린 적 없는) 기존 달을 고치면 올리지 않고 알림
  DB.sk_confirmed = DB.sk_confirmed.filter((r) => r.ym !== '2026-10');
  await T(() => T.price('2026-10', 'mopj', 802));
  md = await save(); if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(500);
  ok(!led('2026-10') && /2026-10 은 공용 확정에 아직 없는 달/.test(await toastT()), '⑤ 원장에 없는 기존 달은 올리지 않고 안내', await toastT());
  u = await btn('btnLedgerUp'); await p.evaluate(() => document.getElementById('btnLedgerUp').click()); await p.waitForTimeout(600);
  md = await modal(); ok(!!md && /새로 올릴 달: 2026-10 \(1개 달\)/.test(md.body.replace(/\s+/g, ' ')), '⑤ 올리기 창에 그 달이 새로 올릴 달로', md && md.body);
  if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(400);
  ok(!!led('2026-10') && led('2026-10').data.onsan.confirmedPrice.mopj === 802, '⑤ 올린 뒤 원장에 있음');
  await back();

  // ⑥ 보고본: 원장과 달라도 열 때 묻지 않음(단추만). 옛 값이 남은 달이 있어도, 고친 칸만 원장에 얹힘
  await open('w3');
  b = await btn('btnLedger');
  ok((await modal()) === null && !b.hidden && /확정 받기 3/.test(b.text) && /보고본/.test(b.title), '⑥ 보고본은 열 때 묻지 않고 단추만(다른 달 3개)', b);
  await T(() => T.conf('2026-10', 'HDPE', 'dom', 'amt', 13200));
  md = await save(); if (md) await p.click('#mOk'); await idle(); await p.waitForTimeout(500);
  ok(led('2026-10').data.ulsan.confirmedSales.HDPE.dom.amt === 13200 && led('2026-10').data.onsan.confirmedPrice.mopj === 802 && led('2026-01').data.ulsan.confirmedSales.HDPE.dom.qty === 13000 && led('2026-01').rev === 2, '⑥ 고친 칸만 얹힘: 원장의 다른 칸(802)·다른 달(13,000)은 옛 값으로 덮이지 않음', { o: led('2026-10').data, j: led('2026-01').rev });
  await p.click('#btnLedger'); await idle(); await p.waitForTimeout(400);
  md = await modal(); await shot('3_보고본받기창.png');
  ok(!!md && /이 저장본은 보고본입니다/.test(md.body) && /이 저장본에 없는 달 1/.test(md.body) && /2026-09/.test(md.body), '⑥ 보고본 받기 창: 경고 + 원장에만 있는 달', md && md.body);
  if (md) await p.click('#mCancel'); await idle();
  ok(!errs.length, '실행 오류 없음', errs);
  await br.close(); server.close();
  console.log('SUM', JSON.stringify({ PASS: pass, FAIL: fail }));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
