// 손익추정 웹 — 로그인 · 추정자료 목록 · 엔진 열기/저장 · 관리자(빈 엔진 올리기, 명단)
(function () {
  const C = window.SONIK_CONFIG, E = window.SonikEngine, B = window.SonikBizplan;
  // 만료된 확인 메일 링크 등으로 주소 끝에 #error=… 가 남아 있으면, supabase-js 가 새로고침할 때마다
  // 저장된 로그인을 지운다. 클라이언트를 만들기 전에 그런 주소 조각을 걷어낸다.
  if (/(^#|&)error(_code)?=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  // 전송량 세기(hong 11-07): Supabase 는 파일뿐 아니라 DB 조회 응답·실시간 알림까지 모두 「Egress」로 센다.
  // 이 브라우저가 받은 응답 크기(+머리글 어림 400B)를 모아 5분마다 sk_egress 에 한 줄로 적는다. 파일 내려받기는 fetchStored 등이 따로 적으므로 뺀다
  const NET = { bytes: 0, n: 0 };
  const HDR = 400;
  const netAdd = (b) => { NET.bytes += (b || 0) + HDR; NET.n++; };
  const countFetch = async (input, init) => {
    const r = await fetch(input, init);
    try {
      const url = typeof input === 'string' ? input : input.url;
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (method === 'GET' && /\/storage\/v1\/object\/(?!list\/|sign\/|info\/)/.test(url)) return r; // 파일 본문: 따로 적음
      const len = +r.headers.get('content-length');
      if (len >= 0 && r.headers.has('content-length')) netAdd(len);
      else r.clone().blob().then((b) => netAdd(b.size), () => netAdd(0));
    } catch (_) { /* 세기 실패는 무시 */ }
    return r;
  };
  const WS = window.WebSocket;
  class CountWS extends WS {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => { const d = e.data; NET.bytes += typeof d === 'string' ? new Blob([d]).size : (d && (d.size || d.byteLength)) || 0; });
    }
  }
  window.WebSocket = CountWS; // realtime 의 transport 옵션은 연결 준비(setupConnection)를 건너뛰어(2.45.4) 전역을 바꿔 끼운다
  const sb = window.supabase.createClient(C.url, C.key, { global: { fetch: countFetch } });
  const $ = (id) => document.getElementById(id);
  const ROLE = { admin: '관리자', writer: '작성자', viewer: '열람자' };
  const st = { user: null, me: null, engine: null, snaps: [], open: null, mounted: null, tab: 'sonik', link: null };
  try { if (localStorage.getItem('sk_tab') === 'bizplan') st.tab = 'bizplan'; } catch (_) { /* 기본 손익추정 */ }
  const modeOf = (s) => (s && s.mode) || 'sonik';
  const KIND = (s) => modeOf(s) === 'bizplan' ? '사업계획' : '추정자료';
  const RO = (k) => k + (k === '사업계획' ? '으로' : '로');

  // ── 화면 도우미 ─────────────────────────────────────
  const views = ['vLogin', 'vReset', 'vDenied', 'vList', 'vEngine'];
  // 비밀번호 재설정 메일의 링크로 들어오면 주소에 type=recovery 가 붙는다(boot 가 주소를 지우기 전에 기억)
  let RECOVERY = /type=recovery/.test(location.hash);
  function show(v) { views.forEach((x) => { $(x).hidden = x !== v; }); }
  function toast(t, ms) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { el.hidden = true; }, ms || 3500); }
  function busy(t) { $('busy').hidden = !t; $('busyText').textContent = t || ''; }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 웹 시험판(vNNN-n)과 오프라인(vNNN)은 같은 계산이므로 -n을 떼고 비교
  const sameBase = (v) => String(v || '').replace(/-\d+$/, '');
  const fmtT = (s) => { const d = new Date(s); return d.toLocaleString('ko-KR', { year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); };
  function ask(title, bodyHtml) {
    return new Promise((res) => {
      $('mTitle').textContent = title; $('mBody').innerHTML = bodyHtml; $('modal').hidden = false;
      const done = (v) => { $('modal').hidden = true; $('mOk').onclick = $('mCancel').onclick = null; res(v); };
      $('mOk').onclick = () => done(true); $('mCancel').onclick = () => done(false);
    });
  }
  async function log(action, snapshotId, detail) {
    try { await sb.from('sk_log').insert({ email: st.me.email, action, snapshot_id: snapshotId || null, detail: detail || '' }); } catch (_) { /* 기록 실패는 무시 */ }
  }
  const canWrite = () => st.me && (st.me.role === 'admin' || st.me.role === 'writer');
  // 덮어쓸 수 있는 추정자료 = 웹 저장본(hong 11/04: 작성자 누구나, 남이 만든 것도). PC 원본·백업본은 첫 저장 때 새 추정자료.
  // 그사이 다른 사람이 저장했으면 저장할 때 최신 판에 내가 바꾼 칸만 얹는다(아래 「동시 작업 합치기」)
  const isOwnWeb = (s) => s && !s.backupOf && s.source === 'web' && canWrite();

  // ── 로그인 ─────────────────────────────────────────
  async function boot() {
    const { data } = await sb.auth.getSession();
    // 확인 메일로 들어온 #access_token=… 은 한 번 쓰고 나면 주소에서 지운다(새로고침·공유 때 다시 쓰이지 않게)
    if (/access_token=|refresh_token=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    st.user = data.session ? data.session.user : null;
    if (!st.user) { renderBar(); return show('vLogin'); }
    if (RECOVERY) { renderBar(); return showReset(); }
    const email = (st.user.email || '').toLowerCase();
    const { data: me } = await sb.from('sk_members').select('*').eq('email', email).maybeSingle();
    st.me = me;
    renderBar();
    if (!me) { $('deniedEmail').textContent = email; return show('vDenied'); }
    await loadList();
  }
  function renderBar() {
    $('who').textContent = st.user ? (st.user.email + (st.me ? ' · ' + ROLE[st.me.role] : '')) : '';
    $('btnLogout').hidden = !st.user;
    $('btnPw').hidden = !st.user || !$('vEngine').hidden;
    $('btnMore').hidden = !st.user;
    const inEngine = !$('vEngine').hidden;
    $('btnBack').hidden = !inEngine;
    $('btnSave').hidden = $('btnSaveNew').hidden = !(inEngine && canWrite());
    $('btnReq').hidden = !inEngine;
    $('btnLink').hidden = !(inEngine && st.open && modeOf(st.open) === 'bizplan' && canWrite());
    const bizOpen = !!(inEngine && st.open && modeOf(st.open) === 'bizplan' && !st.open.preview), pyB = bizOpen && st.mounted && st.mounted.win && st.mounted.win.__BIZPLAN__ ? +st.mounted.win.__BIZPLAN__.planYear : 0;
    const pre = $('btnPrevRe'); pre.hidden = !bizOpen;
    const yN = pyB ? '’' + String(pyB - 1).slice(2) + '년' : '전년';
    pre.textContent = '⟳ ' + yN + ' 다시 받기';
    $('btnLink').textContent = '🔗 ' + yN + ' 연동자료 변경';
    pre.classList.toggle('warn', !!st.prevNewer); pre.classList.toggle('more', !st.prevNewer); // 다시 저장됐으면 눈에 띄게(좁은 화면에서도 ⋯ 밖)
    pre.title = st.prevNewer ? '연동 손익추정이 ' + (st.prevNewer.name ? st.prevNewer.name + ' · ' : '') + (st.prevNewer.at ? fmtT(st.prevNewer.at) + ' ' : '') + '다시 저장됐습니다. 누르면 그 저장본의 12월 값(1월 기초재고·12월 가격·12월 입력)과 「당해」 비교자료를 다시 받습니다(저장해야 남음)'
      : canWrite() ? '연동해 둔 손익추정의 최신 저장본에서 12월 값(1월 기초재고·12월 가격·12월 입력)과 「당해」 비교자료(전년 실적·추정)를 다시 받습니다(저장해야 남음). 다른 손익추정으로 바꿀 때는 「🔗 연동자료 변경」'
        : '연동 손익추정의 최신 저장본에서 「당해」 비교자료(전년 실적·추정)를 다시 받아 지금 화면을 다시 그립니다(보기 전용 — 1월 기초·12월 값은 바꾸지 않음)';
    $('btnOffline').hidden = !inEngine;
    $('btnZoom').hidden = !inEngine;
    $('btnMerge').hidden = !(inEngine && st.newer && !(st.open && st.open.preview));
    // 공용 확정 원장: 원장과 다른 달이 있으면 「확정 받기 N」, 관리자는 「공용 확정 올리기」(⋯ 안)
    const ledOk = !!(inEngine && st.led && st.open && modeOf(st.open) === 'sonik' && !st.open.preview), ledN = ledOk ? st.led.diff.length : 0;
    $('btnLedger').hidden = !ledN;
    if (ledN) { $('btnLedger').textContent = '⇩ 확정 받기 ' + ledN; $('btnLedger').title = '공용 확정과 다른 달 ' + ledN + '개(' + st.led.diff.map((r) => r.ym).join(', ') + '). 누르면 차이를 보고 받을 수 있습니다' + (st.open.report_at ? ' (보고본이라 열 때 자동으로 묻지 않습니다)' : ''); }
    $('btnLedgerUp').hidden = !(ledOk && st.me && st.me.role === 'admin');
    if (st.newer) $('btnMerge').title = (st.newer.name ? st.newer.name + ' · ' : '') + (st.newer.at ? fmtT(st.newer.at) + ' 저장본을 지금 화면에 합칩니다' : '최신 저장본을 지금 화면에 합칩니다');
    const K = st.open ? KIND(st.open) : '';
    // 사업계획을 열었거나 사업계획 목록을 보고 있으면 제목도 「사업계획 시스템」(hong 11/05)
    const bizView = inEngine ? !!(st.open && modeOf(st.open) === 'bizplan') : st.tab === 'bizplan';
    const brand = bizView ? '사업계획 시스템' : '손익추정 웹';
    const bEl = document.querySelector('#bar .brand'); if (bEl && bEl.textContent !== brand) bEl.textContent = brand;
    document.title = brand;
    $('ctx').textContent = inEngine && st.open ? ((K === '사업계획' ? '📘 ' : '') + st.open.base_ym + ' · ' + (st.open.memo || '(이름 없음)') + (K === '사업계획' && st.link ? ' · 🔗 ' + (st.link.memo || '') : '') + (st.open.preview ? ' · 저장 안 됨' : st.open.backupOf ? ' · 백업본' : isOwnWeb(st.open) ? ' · 저장하면 이 ' + K + '에 덮어씀' : ' · 첫 저장은 새 ' + K)
      + (st.peers && st.peers.length ? ' · 👥 ' + st.peers.join(', ') + ' 함께 여는 중' : '')) : '';
  }
  $('btnLogin').onclick = async () => {
    $('loginMsg').textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('pw').value });
    if (error) { $('loginMsg').textContent = '로그인 실패: ' + error.message; return; }
    boot();
  };
  $('btnSignup').onclick = async () => {
    $('loginMsg').textContent = '';
    const email = $('email').value.trim(), password = $('pw').value;
    if (!email || password.length < 8) { $('loginMsg').textContent = '이메일과 8자 이상 비밀번호를 입력하세요.'; return; }
    const { error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
    $('loginMsg').textContent = error ? ('가입 실패: ' + error.message) : '확인 메일을 보냈습니다. 메일의 링크를 누른 뒤 여기서 로그인하세요.';
  };
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnLogin').click(); });
  // ── 비밀번호 재설정(hong 11/03) ── 로그인 화면 「비밀번호를 잊었어요」 → 메일 링크 → 이 사이트로 돌아와 새 비밀번호를 정한다.
  // 로그인한 사람은 위쪽 「🔑 비밀번호」로 바로 바꾼다
  $('btnForgot').onclick = async () => {
    const email = $('email').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $('loginMsg').textContent = '위 칸에 가입한 이메일을 먼저 입력하세요.'; return; }
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    $('loginMsg').textContent = error ? '보내지 못했습니다: ' + error.message : '비밀번호 재설정 메일을 보냈습니다. 메일의 링크를 누르면 이 사이트에서 새 비밀번호를 정합니다(스팸함도 확인하세요).';
  };
  function showReset() {
    $('resetWho').textContent = st.user ? st.user.email : '';
    $('pw1').value = $('pw2').value = ''; $('resetMsg').textContent = '';
    $('btnPw').hidden = true;
    show('vReset'); $('pw1').focus();
  }
  $('btnPw').onclick = showReset;
  $('btnSetPw').onclick = async () => {
    const a = $('pw1').value, b = $('pw2').value;
    if (a.length < 8) { $('resetMsg').textContent = '8자 이상으로 정하세요.'; return; }
    if (a !== b) { $('resetMsg').textContent = '두 칸이 다릅니다.'; return; }
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) { $('resetMsg').textContent = '바꾸지 못했습니다: ' + error.message; return; }
    RECOVERY = false;
    toast('비밀번호를 바꿨습니다. 다음 로그인부터 새 비밀번호를 쓰세요.', 5000);
    boot();
  };
  $('btnResetCancel').onclick = () => { RECOVERY = false; boot(); };
  $('pw2').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnSetPw').click(); });
  $('btnLogout').onclick = async () => { await E.LocalCache.clear(); await sb.auth.signOut(); location.reload(); };

  // ── 목록 ───────────────────────────────────────────
  async function loadList() {
    unmount();
    show('vList'); renderBar();
    $('adminCard').hidden = st.me.role !== 'admin';
    const [{ data: eng }, { data: snaps, error }] = await Promise.all([
      sb.from('sk_engines').select('*').eq('is_current', true).maybeSingle(),
      sb.from('sk_snapshots').select('*').order('updated_at', { ascending: false }).limit(200),
    ]);
    if (error) { toast('목록을 읽지 못했습니다: ' + error.message); return; }
    st.engine = eng; st.snaps = snaps || [];
    // 보고본(hong 11/25 「1안 하되 보고본이 항상 젤 위로 고정」): 탭마다 하나, 관리자만 ☆ 로 지정·해제, 늘 첫 줄
    const biz = st.tab === 'bizplan', rows = st.snaps.filter((s) => modeOf(s) === st.tab).sort((a, b) => (b.report_at ? 1 : 0) - (a.report_at ? 1 : 0));
    document.querySelectorAll('#listTabs button').forEach((b) => b.classList.toggle('on', b.getAttribute('data-t') === st.tab));
    $('lblUpSnap').hidden = !canWrite();
    $('btnNewBiz').hidden = !biz || !canWrite();
    $('btnNewBiz').disabled = !eng;
    $('listHint').hidden = biz; $('bizHint').hidden = !biz;
    $('snapHead').textContent = biz ? '사업계획명' : '추정자료명';
    $('sumHead').hidden = false; // 개요: 사업계획(계획 12개월) · 손익추정(추정월별 + 누계, hong 11/20)
    $('engineLine').innerHTML = eng
      ? '웹 엔진: <b>' + esc(eng.ver) + '</b> · ' + esc(fmtT(eng.uploaded_at)) + ' 올림'
      : '<span class="tag old">웹 엔진이 아직 없습니다</span> 관리자가 빈 엔진을 올려야 열 수 있습니다.';
    $('snapRows').innerHTML = rows.length ? rows.map((s) => {
      const ren = canRename(s) ? ' <button class="ren" data-ren="' + s.id + '" title="이름 바꾸기">✏️</button>' : '';
      // hong 11/20: 출처·작성자·마지막 저장 열은 숨기고 자료명에 마우스를 올리면 보이게, 자료명 옆에 설명 칸
      const meta = (s.source === 'pc' ? 'PC 원본' : '웹 저장') + ' · 작성자 ' + (s.author_name || s.author_email || '') + ' · 마지막 저장 ' + fmtT(s.updated_at || s.created_at) + (s.rev > 1 ? ' (' + s.rev + '회 저장)' : '');
      const dsc = canRename(s) ? ' <button class="ren" data-dsc="' + s.id + '" title="설명 고치기">✏️</button>' : '';
      const isRep = !!s.report_at;
      const star = st.me.role === 'admin' ? '<button class="star' + (isRep ? ' on' : '') + '" data-rep="' + s.id + '" title="' + (isRep ? '보고본 지정 풀기' : '보고본으로 지정 (탭마다 하나, 목록 맨 위에 고정)') + '">' + (isRep ? '★' : '☆') + '</button>' : '';
      const badge = isRep ? '<span class="repw"><span class="repb">★ 보고본</span><span class="repd">' + (() => { const d = new Date(s.report_at); return (d.getMonth() + 1) + '/' + d.getDate(); })() + ' 지정</span></span>' : '';
      return '<tr' + (isRep ? ' class="rep"' : '') + '><td>' + esc(s.base_ym) + '</td><td class="memo" title="' + esc(meta) + '">' + star + '<b>' + esc(s.memo || '(이름 없음)') + '</b>' + badge + ren + '</td>'
        + '<td class="memo descr' + (s.descr ? '' : ' empty') + '" data-l="설명">' + (s.descr ? '<span class="dt" title="' + esc(s.descr) + '">' + esc(s.descr) + '</span>' : '<span class="hint">—</span>') + dsc + '</td>'
        + (() => { const sh = sumHtml(s.summary), kh = sparkHtml(s.summary), no = (h) => /^<span class="hint">/.test(h) ? ' none' : ''; // none = 휴대폰에서 칸 숨김
          return '<td class="psum' + no(sh) + '" data-l="개요">' + sh + '</td><td class="spk' + no(kh) + '" data-l="추이">' + kh + '</td>'; })()
        // 단추(hong 11/20): 같은 크기·작게 3+2 두 줄(가로 스크롤 없게), 「열기」만 테두리 진하게
        + '<td class="acts"><div class="bt"><button class="open" data-open="' + s.id + '"' + (eng ? '' : ' disabled') + '>열기</button>'
        + '<button data-dl="' + s.id + '" title="DB 내보내기 ▸ 전체와 같은 .json (PC에서 DB 불러오기)">JSON</button>'
        + '<button data-html="' + s.id + '"' + (eng ? '' : ' disabled') + ' title="오프라인 파일: 웹 엔진 + 이 추정자료를 합친 HTML 한 파일. PC에서 바로 열립니다">오프라인</button>'
        + (s.rev > 1 ? '<button data-bk="' + s.id + '" title="덮어쓰기 전 판(최근 3개)을 엽니다. 열어서 저장하면 새 자료로 남습니다">이전 저장</button>' : '') // 11-03 뺐다가 11-17 되살림(잘못 저장한 판 되돌리기)
        + (st.me.role === 'admin' ? '<button data-del="' + s.id + '" class="danger">삭제</button>' : '') + '</div></td></tr>';
    }).join('') : '<tr><td colspan="6" class="hint">' + (biz ? '아직 웹 사업계획이 없습니다. 「📘 새 사업계획」으로 손익추정 자료에서 만듭니다.' : '아직 추정자료가 없습니다.') + '</td></tr>';
    $('snapRows').querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => openSnap(b.getAttribute('data-open')); });
    $('snapRows').querySelectorAll('[data-dl]').forEach((b) => { b.onclick = () => downloadSnap(b.getAttribute('data-dl')); });
    $('snapRows').querySelectorAll('[data-html]').forEach((b) => { b.onclick = () => offlineFromList(b.getAttribute('data-html')); });
    $('btnEngDl').disabled = !eng;
    $('snapRows').querySelectorAll('[data-bk]').forEach((b) => { b.onclick = () => showBackups(b.getAttribute('data-bk')); });
    $('snapRows').querySelectorAll('[data-ren]').forEach((b) => { b.onclick = () => renameSnap(b.getAttribute('data-ren')); });
    $('snapRows').querySelectorAll('[data-dsc]').forEach((b) => { b.onclick = () => editDescr(b.getAttribute('data-dsc')); });
    $('snapRows').querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => deleteSnap(b.getAttribute('data-del')); });
    $('snapRows').querySelectorAll('[data-rep]').forEach((b) => { b.onclick = () => setReport(b.getAttribute('data-rep')); });
    if (st.me.role === 'admin') loadMembers();
    loadUsage();
    loadRequests();
    if (window.SonikChannel) window.SonikChannel.mount(sb, st.me);
    if (window.SonikOffice) window.SonikOffice.mount(sb, st.me); // 사무실: 관리자(hong)에게만 단추가 생긴다
  }

  // ── 메뉴 접기(hong 11/03) ── 저장소 한도·자료 목록·수정요청·관리자 카드 제목을 누르면 접고 편다. 접힘 상태는 이 브라우저에 기억
  (function setupFold() {
    const KEY = 'sk_fold';
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { saved = {}; }
    document.querySelectorAll('section[data-fold]').forEach((sec) => {
      const k = sec.getAttribute('data-fold');
      const h2 = sec.querySelector('.fhead h2') || sec.querySelector('h2.fhead');
      if (!h2) return;
      h2.classList.add('fold-t');
      h2.setAttribute('role', 'button'); h2.tabIndex = 0;
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'fold-btn'; btn.textContent = '▾'; btn.tabIndex = -1;
      sec.appendChild(btn);
      const set = (f) => { sec.classList.toggle('folded', f); h2.title = btn.title = f ? '눌러서 펴기' : '눌러서 접기'; };
      set(!!saved[k]);
      const flip = () => { const f = !sec.classList.contains('folded'); set(f); saved[k] = f; try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (_) {} };
      h2.onclick = flip;
      btn.onclick = flip;
      h2.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } };
    });
  })();

  // ── 사용량·한도 현황(hong 11/03) ── 파일 보관·DB 는 실제 크기, 내려받기(egress)는 사이트·중계가 받은 파일 크기를 적어 둔 추정치(sk_egress)
  // 2026-11-26 조직 Pro 전환(hong): 전송량 250GB(조직), 파일 100GB(조직), DB 디스크 8GB(프로젝트마다). 실제 값이 있으면 Usage 화면의 한도(pricing_free_units)를 먼저 쓴다
  const LIMIT = { egress: 250e9, storage: 100e9, db: 8e9 }; // Supabase Usage 화면은 10진 GB(1GB = 10억 바이트)
  function egress(bytes, what) {
    if (!st.me || !bytes) return;
    sb.from('sk_egress').insert({ email: st.me.email, bytes: Math.round(bytes), what: what || '' }).then(() => loadUsage(), () => {});
  }
  // 모아 둔 응답 크기를 5분마다(또는 화면을 떠날 때) 한 줄로 적는다. 적는 요청도 다음 묶음에 들어간다
  async function netFlush() {
    if (!st.me || NET.bytes < 1024) return;
    const b = Math.round(NET.bytes), n = NET.n; NET.bytes = 0; NET.n = 0;
    const { error } = await sb.from('sk_egress').insert({ email: st.me.email, bytes: b, what: 'api ' + n });
    if (error) NET.bytes += b; // 못 적었으면 다음에 다시
  }
  setInterval(netFlush, 300000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) netFlush(); });
  const fmtB = (b) => b >= 1e11 ? Math.round(b / 1e9) + 'GB' : b >= 1e9 ? (b / 1e9).toFixed(2) + 'GB' : Math.round(b / 1e6) + 'MB';
  async function loadUsage() {
    clearTimeout(loadUsage.t); loadUsage.t = setTimeout(loadUsage, 60000);
    if ($('vList').hidden || document.hidden) return;
    const [{ data: u, error }, { data: real }] = await Promise.all([sb.rpc('sk_usage'), sb.from('sk_usage_real').select('egress,cached_egress,egress_free,period_start,period_end,fetched_at,error,raw').eq('id', 1).maybeSingle().then((r) => r, () => ({ data: null }))]);
    if (error || !u) { $('usageCard').hidden = true; return; }
    const bar = (label, v, lim, sub) => {
      const p = Math.min(100, v / lim * 100), c = p >= 90 ? 'bad' : p >= 70 ? 'warn' : 'ok';
      return '<div class="u-item"><div class="u-top"><b>' + label + '</b><span>' + fmtB(v) + ' / ' + fmtB(lim) + ' · ' + (p < 1 ? p.toFixed(1) : Math.round(p)) + '%</span></div>'
        + '<div class="u-bar"><i class="' + c + '" style="width:' + Math.max(p, 0.5) + '%"></i></div>' + (sub ? '<div class="hint">' + sub + '</div>' : '') + '</div>';
    };
    // Supabase 결제 주기(매월 7일 시작, UTC)에 맞춰 센다(migration 024). 024 전이면 예전처럼 이번 달
    const md = (d) => (d.getUTCMonth() + 1) + '/' + d.getUTCDate();
    const cs = u.cycle_start ? new Date(u.cycle_start) : null, ce = cs && new Date(Date.UTC(cs.getUTCFullYear(), cs.getUTCMonth() + 1, cs.getUTCDate()));
    const egLabel = cs ? '전송량 (' + md(cs) + '~' + md(ce) + ')' : '내려받기 (이번 달)';
    const by = u.egress_by, byTxt = by ? '<br>웹 조회·알림 ' + fmtB(by.web_api) + ' · 웹 파일 ' + fmtB(by.web_file) + ' · 중계 조회 ' + fmtB(by.relay_api) + ' · 중계 파일 ' + fmtB(by.relay_file) : '';
    const egSub = '오늘 ' + fmtB(u.egress_today) + ' · 파일·DB 조회·실시간 알림 포함 추정. 같은 조직의 다른 앱은 빠짐' + byTxt
      + (st.me && st.me.role === 'admin' ? ' · <a href="https://supabase.com/dashboard/org/_/usage" target="_blank" rel="noopener">Supabase 실제 값</a>' : '');
    // 프로젝트별(Usage 화면 원문 project_allocations): 이 사이트 / 다른 앱
    const realSplit = (r) => { try {
      const eg = ((r.raw && r.raw.usage && r.raw.usage.usages) || []).find((x) => x.metric === 'EGRESS');
      const al = (eg && eg.project_allocations) || []; if (!al.length) return '(다른 앱 포함)';
      const me = al.filter((a) => a.ref === 'znqaxyqayxkgqnqnwyez').reduce((t, a) => t + (+a.usage || 0), 0);
      return ' (이 사이트 ' + fmtB(me) + ' · 다른 앱 ' + fmtB(al.reduce((t, a) => t + (+a.usage || 0), 0) - me) + ')';
    } catch (_) { return '(다른 앱 포함)'; } };
    // Supabase 실제 값(PC 중계가 1시간마다, migration 024 sk_usage_real). 3시간 넘게 안 바뀌었거나 오류면 그 사실을 적는다
    let realRow = '';
    if (real && real.egress != null) {
      const ago = Math.round((Date.now() - new Date(real.fetched_at).getTime()) / 60000);
      const rs = real.period_start ? new Date(real.period_start) : null, re = real.period_end ? new Date(real.period_end) : null;
      realRow = bar('전송량', real.egress, real.egress_free || LIMIT.egress,
        (rs && re ? md(rs) + '~' + md(re) + ' · ' : '') + (ago < 60 ? ago + '분' : Math.round(ago / 60) + '시간') + ' 전 Usage 화면 값 · 조직 전체' + realSplit(real) + (real.cached_egress != null ? ' · 캐시 ' + fmtB(real.cached_egress) + '(별도 한도)' : '')
        + (real.error ? ' · <span style="color:#C83C52">최근 가져오기 실패: ' + esc(real.error) + '</span>' : ago > 180 ? ' · <span style="color:#C83C52">3시간 넘게 갱신 안 됨(PC 중계 확인)</span>' : ''));
    } else if (real && real.error && st.me && st.me.role === 'admin') realRow = '<div class="hint">Supabase 실제 값을 가져오지 못했습니다: ' + esc(real.error) + '</div>';
    // Supabase 실제 값이 최신(오류 없음·3시간 이내)이면 추정 막대는 숨기고, 파일 보관·DB 도 Usage 화면 값으로(hong 11-08)
    const fresh = realRow && !real.error && (Date.now() - new Date(real.fetched_at).getTime()) < 3 * 3600000;
    const metric = (name) => fresh ? ((real.raw && real.raw.usage && real.raw.usage.usages) || []).find((x) => x.metric === name) : null;
    const split = (m) => { const al = (m && m.project_allocations) || []; const me = al.filter((a) => a.ref === 'znqaxyqayxkgqnqnwyez').reduce((t, a) => t + (+a.usage || 0), 0);
      return '이 사이트 ' + fmtB(me) + ' · 다른 앱 ' + fmtB(al.filter((a) => a.ref !== 'znqaxyqayxkgqnqnwyez').reduce((t, a) => t + (+a.usage || 0), 0)); };
    const rs = metric('STORAGE_SIZE'), rd = metric('DATABASE_SIZE');
    $('usageRows').innerHTML = realRow + (fresh ? '' : bar(realRow ? '추정 (이 사이트·중계)' : egLabel, u.egress_month, LIMIT.egress, egSub))
      + (rs ? bar('파일 보관', +rs.usage_original, (+rs.pricing_free_units ? +rs.pricing_free_units * 1e9 : LIMIT.storage), 'Usage 화면 값 · 조직 전체 · 기간 평균 (' + split(rs) + ')')
        : bar('파일 보관', u.storage, LIMIT.storage, '추정자료·엔진·챗봇 첨부'))
      + (rd ? bar('데이터베이스', +rd.usage_original, (+rd.pricing_free_units ? +rd.pricing_free_units * 1e9 : LIMIT.db), 'Usage 화면 값 · 가장 큰 프로젝트 기준(한도는 프로젝트마다) (' + split(rd) + ')')
        : bar('데이터베이스', u.db, LIMIT.db, '목록·요청·챗봇 글 · 한도는 프로젝트마다(Pro 디스크 8GB)'));
    // 한도를 넘으면: 지출 한도(Spend Cap) 켜짐 = 제한(추가 요금 없음), 꺼짐 = 넘은 만큼 요금. Usage 화면의 구독 정보로 판단
    const sub = real && real.raw && real.raw.sub, plan = sub && sub.plan && sub.plan.name;
    $('usagePlan').textContent = plan ? plan + ' 플랜' + (sub.usage_billing_enabled === false ? ' · 지출 한도 켜짐: 한도를 넘으면 추가 요금 없이 사용이 제한됩니다' : sub.usage_billing_enabled === true ? ' · 지출 한도 꺼짐: 한도를 넘은 만큼 추가 요금(전송량 GB당 $0.09)' : '') : '';
    $('usageAt').textContent = fmtT(u.at) + ' 기준';
    $('btnClean').hidden = !(st.me && st.me.role === 'admin');
    $('usageCard').hidden = false;
  }

  // ── 저장소 정리(hong 11/05, 반자동) ── 관리자가 후보를 보고 골라서 지운다. 지우면 되돌릴 수 없으므로 자동 삭제는 하지 않는다.
  // 후보: ① 웹 엔진 — 현재 + 직전 2개(되돌리기용)를 뺀 옛 엔진(파일 + sk_engines 행) ② 목록·이전 저장 어디에도 안 쓰이는 저장 파일
  //       ③ 챗봇 첨부 — N일 지난 것. 단 끝나지 않은 수정요청이 가리키는 파일과 아직 「대기」인 글의 첨부는 빼고, 처음엔 체크하지 않는다(PC 소통\첨부 에 사본)
  const CLEAN = { keepEngines: 2, keepRevs: 1, days: 30, doneReq: ['반영', '완료', '반려', '취소'] };
  async function listAll(bucket, prefix) {
    const out = [];
    for (let off = 0; ; off += 1000) {
      const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 1000, offset: off });
      if (error) throw new Error(bucket + '/' + prefix + ' 목록: ' + error.message);
      for (const o of data || []) {
        const p = prefix ? prefix + '/' + o.name : o.name;
        if (o.id === null) out.push(...await listAll(bucket, p)); // 폴더
        else out.push({ bucket, path: p, size: (o.metadata && o.metadata.size) || 0, at: o.created_at });
      }
      if (!data || data.length < 1000) return out;
    }
  }
  async function cleanCandidates(days) {
    const [eng, snaps, revs, reqs, waits, engFiles, snapFiles, chFiles] = await Promise.all([
      sb.from('sk_engines').select('ver,storage_path,is_current,uploaded_at').order('uploaded_at', { ascending: false }),
      sb.from('sk_snapshots').select('id,storage_path,memo,base_ym'),
      sb.from('sk_snapshot_revs').select('id,snapshot_id,rev,storage_path,size_bytes,saved_at').order('rev', { ascending: false }),
      sb.from('sk_requests').select('status,items'),
      sb.from('sk_channel').select('files').eq('status', '대기'),
      listAll(C.bucket, 'engines'), listAll(C.bucket, 'snapshots'),
      Promise.all(['hong', 'member', 'Claude', 'Codex', '담당'].map((d) => listAll('sonik-channel', d).catch(() => []))).then((a) => a.flat()),
    ]);
    for (const r of [eng, snaps, revs, reqs, waits]) if (r.error) throw new Error(r.error.message);
    const out = [], size = new Map(engFiles.concat(snapFiles).map((f) => [f.path, f.size]));
    // ① 엔진
    const rows = eng.data || [], keep = new Set(rows.filter((r) => r.is_current).map((r) => r.storage_path));
    rows.filter((r) => !r.is_current).slice(0, CLEAN.keepEngines).forEach((r) => keep.add(r.storage_path));
    const known = new Set(rows.map((r) => r.storage_path));
    rows.filter((r) => !keep.has(r.storage_path)).forEach((r) => out.push({ kind: 'engine', bucket: C.bucket, path: r.storage_path, ver: r.ver, size: size.get(r.storage_path) || 0, at: r.uploaded_at, label: '웹 엔진 ' + r.ver, on: true }));
    engFiles.filter((f) => !known.has(f.path)).forEach((f) => out.push({ kind: 'file', bucket: f.bucket, path: f.path, size: f.size, at: f.at, label: '목록에 없는 엔진 파일', on: true }));
    // ② 안 쓰이는 저장 파일
    const used = new Set((snaps.data || []).concat(revs.data || []).map((r) => r.storage_path));
    snapFiles.filter((f) => !used.has(f.path)).forEach((f) => out.push({ kind: 'file', bucket: f.bucket, path: f.path, size: f.size, at: f.at, label: '쓰이지 않는 저장 파일', on: true }));
    // ②-1 추정자료 이전 저장본(되돌리기용, hong 11/08) — 자료마다 가장 최근 1개는 남기고(체크 안 함) 더 옛것은 체크. 지금 저장본은 후보가 아님
    const snapName = new Map((snaps.data || []).map((r) => [r.id, (r.memo || '이름 없음') + (r.base_ym ? ' (' + r.base_ym + ')' : '')])), seen = new Map();
    (revs.data || []).forEach((r) => { const n = (seen.get(r.snapshot_id) || 0) + 1; seen.set(r.snapshot_id, n);
      out.push({ kind: 'rev', id: r.id, bucket: C.bucket, path: r.storage_path, size: size.get(r.storage_path) || r.size_bytes || 0, at: r.saved_at, label: (snapName.get(r.snapshot_id) || '추정자료') + ' · 저장 ' + r.rev + '번', on: n > CLEAN.keepRevs }); });
    // ③ 챗봇 첨부
    const hold = JSON.stringify((reqs.data || []).filter((r) => !CLEAN.doneReq.includes(r.status)).map((r) => r.items)) + JSON.stringify((waits.data || []).map((r) => r.files));
    const cut = Date.now() - days * 86400000;
    chFiles.filter((f) => new Date(f.at).getTime() < cut && !hold.includes(f.path))
      .forEach((f) => out.push({ kind: 'file', bucket: f.bucket, path: f.path, size: f.size, at: f.at, label: '챗봇 첨부', on: false }));
    return out;
  }
  async function storageClean() {
    let days = CLEAN.days, list = [];
    const draw = async () => {
      $('mBody').innerHTML = '<p class="hint">찾는 중…</p>';
      try { list = await cleanCandidates(days); } catch (e) { $('mBody').innerHTML = '<p>후보를 찾지 못했습니다: ' + esc(e.message) + '</p>'; return; }
      const row = (c, i) => '<label class="cl-row"><input type="checkbox" data-ci="' + i + '"' + (c.on ? ' checked' : '') + '><span>' + esc(c.label) + '</span><span class="mono">' + esc(c.path.split('/').pop()) + '</span><span>' + fmtB(c.size) + '</span><span class="hint">' + esc(fmtT(c.at)) + '</span></label>';
      // 묶음마다 [전체 선택]·[해제] (hong 11/08)
      const tog = (gk) => ' <span class="cl-tog"><a href="#" data-cg="' + gk + '" data-on="1">전체 선택</a> · <a href="#" data-cg="' + gk + '" data-on="0">해제</a></span>';
      const grp = (t, gk, f) => { const g = list.map((c, i) => [c, i]).filter(([c]) => f(c)); return '<h4>' + t + ' <span class="hint">' + g.length + '개 · ' + fmtB(g.reduce((s, [c]) => s + c.size, 0)) + '</span>' + (g.length ? tog(gk) : '') + '</h4>' + (g.length ? '<div data-g="' + gk + '">' + g.map(([c, i]) => row(c, i)).join('') + '</div>' : '<p class="hint">없음</p>'); };
      const chat = list.some((c) => c.label === '챗봇 첨부');
      $('mBody').innerHTML = '<p class="hint">지우면 되돌릴 수 없습니다. 웹 엔진은 현재 + 직전 ' + CLEAN.keepEngines + '개를 남기고, 추정자료는 지금 저장본은 그대로 두고 이전 저장본(되돌리기용)만 후보로 — 자료마다 가장 최근 ' + CLEAN.keepRevs + '개는 처음엔 체크하지 않습니다. 챗봇 첨부도 처음엔 체크하지 않습니다(PC <span class="mono">소통\\첨부</span>에 사본이 있음).</p>'
        + '<p class="cl-tog">모두 <a href="#" data-cg="*" data-on="1">전체 선택</a> · <a href="#" data-cg="*" data-on="0">전체 해제</a></p>'
        + grp('웹 엔진(옛 버전)', 'eng', (c) => c.kind === 'engine' || c.label === '목록에 없는 엔진 파일')
        + grp('추정자료 이전 저장본(되돌리기용)', 'rev', (c) => c.kind === 'rev')
        + grp('쓰이지 않는 저장 파일', 'file', (c) => c.label === '쓰이지 않는 저장 파일')
        + '<h4>챗봇 첨부 <select id="clDays">' + [7, 14, 30, 60, 90].map((d) => '<option value="' + d + '"' + (d === days ? ' selected' : '') + '>' + d + '일 지난 것</option>').join('') + '</select>' + (chat ? tog('chat') : '') + '</h4>'
        + (chat ? '<div data-g="chat">' + list.map((c, i) => c.label === '챗봇 첨부' ? row(c, i) : '').join('') + '</div>' : '<p class="hint">없음 (끝나지 않은 수정요청·대기 글의 첨부는 뺐습니다)</p>')
        + '<p><b id="clSum"></b></p>';
      const sum = () => { const sel = list.filter((c, i) => $('mBody').querySelector('[data-ci="' + i + '"]').checked); $('clSum').textContent = '고른 것 ' + sel.length + '개 · ' + fmtB(sel.reduce((s, c) => s + c.size, 0)) + ' 지움'; };
      $('mBody').querySelectorAll('[data-ci]').forEach((x) => { x.onchange = sum; }); sum();
      $('mBody').querySelectorAll('[data-cg]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); const g = a.dataset.cg, on = a.dataset.on === '1';
        $('mBody').querySelectorAll((g === '*' ? '' : '[data-g="' + g + '"] ') + '[data-ci]').forEach((x) => { x.checked = on; }); sum(); }; });
      $('clDays').onchange = () => { days = +$('clDays').value; draw(); };
    };
    const okP = ask('🧹 저장소 정리', '');
    const card = document.querySelector('#modal .modal-card'); card.classList.add('wide');
    $('mOk').textContent = '고른 것 지우기';
    await draw();
    const ok = await okP;
    $('mOk').textContent = '확인'; card.classList.remove('wide');
    if (!ok) return;
    const sel = list.filter((c, i) => { const x = document.querySelector('#mBody [data-ci="' + i + '"]'); return x && x.checked; });
    if (!sel.length) return toast('고른 것이 없습니다.');
    busy('지우는 중… (' + sel.length + '개)');
    const fail = [];
    try {
      for (const b of [...new Set(sel.map((c) => c.bucket))]) {
        const ps = sel.filter((c) => c.bucket === b).map((c) => c.path);
        for (let i = 0; i < ps.length; i += 100) { const r = await sb.storage.from(b).remove(ps.slice(i, i + 100)); if (r.error) fail.push(b + ': ' + r.error.message); }
      }
      for (const c of sel.filter((c) => c.kind === 'engine')) { const r = await sb.from('sk_engines').delete().eq('ver', c.ver).eq('is_current', false); if (r.error) fail.push(c.ver + ': ' + r.error.message); }
      const revIds = sel.filter((c) => c.kind === 'rev').map((c) => c.id);
      if (revIds.length) { const r = await sb.from('sk_snapshot_revs').delete().in('id', revIds); if (r.error) fail.push('이전 저장본 목록: ' + r.error.message); }
    } finally { busy(''); }
    const freed = sel.reduce((s, c) => s + c.size, 0);
    await log('storage_clean', null, sel.length + '개 ' + fmtB(freed) + ' · ' + sel.map((c) => c.bucket + '/' + c.path).join(', ').slice(0, 1800));
    toast(fail.length ? '일부 실패: ' + fail.join(' / ') : sel.length + '개 · ' + fmtB(freed) + ' 지웠습니다.', 6000);
    loadUsage();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && st.me) loadUsage(); });
  $('btnClean').onclick = (e) => { e.stopPropagation(); storageClean(); };

  // 기기 보관(hong 11/03): 경로가 같으면 이 브라우저에 둔 것을 쓴다(서버에서 받지 않음 → 내려받기 사용량 0)
  const snapCacheOn = () => true; // hong 11/03: 끄기 설정 없이 늘 보관(개수 제한·로그아웃 시 삭제)
  async function fetchStored(path, kind, what) {
    const on = kind === 'engine' || snapCacheOn();
    if (on) { const hit = await E.LocalCache.get(path); if (hit) return hit; }
    const { data, error } = await sb.storage.from(C.bucket).download(path);
    if (error) throw new Error((kind === 'engine' ? '엔진을' : '추정자료를') + ' 받지 못했습니다: ' + error.message);
    egress(data.size, what);
    if (on) E.LocalCache.put(path, data, kind);
    return data;
  }
  async function fetchSnapDb(snap) {
    const data = await fetchStored(snap.storage_path, 'snap', 'snapshot ' + snap.id);
    return JSON.parse(await E.gunzipToText(data));
  }
  // 받는 파일 이름에 추정자료명(사업계획명)을 넣는다(hong 11-18). 파일 이름에 못 쓰는 글자는 빼고 공백은 _, 너무 길면 40자까지.
  function memoPart(s) {
    const m = String((s && s.memo) || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 40);
    return m ? '_' + m : '';
  }
  async function downloadSnap(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s) return;
    busy('추정자료 받는 중…');
    try {
      const db = await fetchSnapDb(s);
      saveBlob(new Blob([JSON.stringify(db)], { type: 'application/json' }),
        (modeOf(s) === 'bizplan' ? '사업계획DB_전체_' : '손익추정DB_전체_') + s.base_ym + memoPart(s) + '_' + (s.source === 'pc' ? 'PC' : '웹') + '_' + (s.updated_at || s.created_at).slice(0, 16).replace(/[-:T]/g, '') + '.json');
      log('download', s.id);
    } catch (e) { toast(e.message, 6000); }
    busy(null);
  }

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()); };
  // 빈 엔진(데이터 없음) 받기 — 웹에 올라간 그대로
  async function downloadEngine() {
    if (!st.engine) return;
    busy('빈 엔진 받는 중…');
    try {
      const html = await getEngineHtml();
      saveBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), '손익추정_빈엔진_' + st.engine.ver + '.html');
      log('download_engine', null, st.engine.ver);
    } catch (e) { toast(e.message, 6000); }
    busy(null);
  }
  // 오프라인 파일: 열린 엔진이 자기 자신을 데이터째 HTML 로 만든다(엔진의 「HTML 저장」과 같은 함수, 빈 엔진 표시는 빠짐).
  // 결과는 PC 에서 그냥 열면 되는 손익추정 파일(웹 시험판 엔진 vNNN-n + 이 추정자료 데이터).
  function offlineHtml(win) {
    if (typeof win.__buildEngineHtml !== 'function') throw new Error('이 엔진은 HTML 만들기 기능이 없습니다');
    try { if (typeof win.commitActiveEditBeforeSave === 'function') win.commitActiveEditBeforeSave(); } catch (_) { /* 무시 */ }
    // 엔진은 지금 화면(DOM)을 복제해 HTML 을 만든다. 웹 화면 정리(머리줄 숨김·옮긴 버튼)를 잠시 되돌려야 PC 에서 원래 화면으로 열린다
    let undo = null;
    try { if (typeof win.__skWebUnTrim === 'function') undo = win.__skWebUnTrim(); } catch (_) { undo = null; }
    let html;
    try { html = E.inMain(win, () => win.__buildEngineHtml({ embedData: true, emptyEngine: false, stripAdminBar: false })); }
    finally { if (undo) try { undo(); } catch (_) { /* 무시 */ } }
    if (!/id=["']__SAVED_DATA__["']/.test(html)) throw new Error('데이터를 넣지 못했습니다');
    if (B.isBiz(win)) html = B.offlineFlag(win, html); // 사업계획 모드 표시를 다시 넣어야 PC에서도 사업계획으로 열린다
    return html;
  }
  const offlineName = (s, ver) => (modeOf(s) === 'bizplan' ? '사업계획시스템_웹받음_' : '손익추정_웹받음_') + (ver || 'v') + '_' + (s.base_ym || '') + memoPart(s) + '_' + stamp() + '.html';
  async function downloadOffline() {
    if (!st.mounted || !st.open) return;
    busy('오프라인 파일 만드는 중…');
    try {
      await new Promise((r) => setTimeout(r, 30));
      const html = offlineHtml(st.mounted.win);
      saveBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), offlineName(st.open, st.engine && st.engine.ver));
      log('download_html', st.open.backupOf || st.open.id, '열린 화면(저장 안 한 작업 포함)');
      toast('오프라인 파일을 받았습니다. 저장하지 않은 작업도 들어 있습니다.', 5000);
    } catch (e) { toast(e.message, 8000); }
    busy(null);
  }
  // 목록에서 바로: 화면 밖에서 엔진을 열어 추정자료를 넣고 HTML 로 만든 뒤 닫는다
  async function offlineFromList(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s || !st.engine) return;
    const box = document.createElement('div');
    box.className = 'offscreen-engine';
    document.body.appendChild(box);
    let m = null;
    busy('엔진과 추정자료를 받는 중…');
    try {
      const [html, db] = await Promise.all([getEngineHtml(), fetchSnapDb(s)]);
      busy('오프라인 파일 만드는 중… (10~30초)');
      m = await E.mount(box, engineFor(s, html, db), () => {});
      m.bridge.applyDb(db);
      await new Promise((r) => setTimeout(r, 300));
      saveBlob(new Blob([offlineHtml(m.win)], { type: 'text/html;charset=utf-8' }), offlineName(s, st.engine.ver));
      log('download_html', s.id, '목록');
    } catch (e) { toast(e.message, 8000); }
    finally { if (m) m.dispose(); box.remove(); busy(null); }
  }

  // ── 추정자료 올리기(PC 원본 .json) ──────────────────
  async function putSnapshot(db, meta) {
    const id = crypto.randomUUID();
    // 웹 저장본은 snapshots/<id>/ 아래(덮어쓸 때 옛 백업을 작성자가 정리), PC 원본은 snapshots/<id>.json.gz(관리자만 삭제)
    const path = meta.source === 'web' ? 'snapshots/' + id + '/r1.json.gz' : 'snapshots/' + id + '.json.gz';
    const gz = await E.gzip(JSON.stringify(db));
    const up = await sb.storage.from(C.bucket).upload(path, gz, { contentType: 'application/gzip', upsert: false });
    if (up.error) throw new Error('파일 올리기 실패: ' + up.error.message);
    if (snapCacheOn()) E.LocalCache.put(path, gz, 'snap');
    const row = Object.assign({ id, base_ym: db.baseYm || '', engine_ver: db.sysVer || null, mode: db.mode || 'sonik', scope: 'all',
      author_email: st.me.email, author_name: st.me.name || '', storage_path: path, size_bytes: gz.size }, meta);
    const ins = await sb.from('sk_snapshots').insert(row);
    if (ins.error) { await sb.storage.from(C.bucket).remove([path]); throw new Error('목록 등록 실패: ' + ins.error.message); }
    return id;
  }
  // 추정자료명(필수). 같은 이름이 있으면 알리고, 그래도 쓰겠다면 그대로 저장한다(hong 2026-10-30)
  async function askName(title, bodyHtml, label) {
    label = label || '추정자료명';
    for (;;) {
      const ok = await ask(title, bodyHtml + '<label>' + esc(label) + '<textarea id="memoIn" placeholder="' + (label === '사업계획명' ? '예: 2027 사업계획 1차' : '예: 10월 가마감') + '"></textarea></label>');
      if (!ok) return null;
      const name = (($('memoIn') || {}).value || '').trim();
      if (!name) { toast(label + '을 적어 주세요.'); continue; }
      if (st.snaps.some((s) => (s.memo || '').trim() === name)) {
        const go = await ask('같은 이름이 있습니다', '<p>「' + esc(name) + '」 ' + esc(label.replace(/명$/, '')) + '가 이미 있습니다. 그래도 이 이름으로 저장할까요?</p><p class="hint">목록에서 구분하기 어려우니 다른 이름을 권합니다.</p>');
        if (!go) continue;
      }
      return name;
    }
  }
  $('upSnap').onchange = async (ev) => {
    const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
    let db;
    try { db = JSON.parse(await f.text()); } catch (e) { toast('JSON을 읽지 못했습니다: ' + e.message); return; }
    const biz = st.tab === 'bizplan';
    const bad = E.checkSnapshot(db, biz ? 'bizplan' : 'sonik'); if (bad) { toast(bad, 6000); return; }
    // 사업계획: 다시 열 때 사업계획 모드로 띄울 계획연도(없으면 기준월의 해)·동봉 전년자료(있으면)를 웹 저장본과 같은 자리에 둔다
    if (biz && !db.bizplanYear) db.bizplanYear = +String(db.baseYm || '').slice(0, 4) || null;
    const memo = await askName(biz ? '사업계획 올리기' : 'PC 파일 올리기', '<p>' + esc(f.name) + '</p><p class="hint">' + (biz ? '계획연도 ' + esc(db.bizplanYear) + ' · ' : '') + '기준월 ' + esc(db.baseYm) + ' · ' + esc(db.author || '') + '</p>', biz ? '사업계획명' : undefined);
    if (memo === null) return;
    busy('올리는 중…');
    try { const id = await putSnapshot(db, { source: 'pc', memo }); log('upload_pc', id, f.name); toast('올렸습니다.'); await loadList(); }
    catch (e) { toast(e.message, 6000); }
    busy(null);
  };

  // ── 엔진 열기 ──────────────────────────────────────
  async function getEngineHtml() {
    const key = 'engine:' + st.engine.ver + ':' + st.engine.sha256;
    if (getEngineHtml.cache && getEngineHtml.cache.key === key) return getEngineHtml.cache.html;
    const data = await fetchStored(st.engine.storage_path, 'engine', 'engine ' + st.engine.ver);
    const html = await E.gunzipToText(data);
    if (st.engine.sha256 && (await E.sha256(html)) !== st.engine.sha256) { E.LocalCache.clear('engine'); throw new Error('엔진 파일 해시가 목록과 다릅니다'); }
    getEngineHtml.cache = { key, html };
    return html;
  }
  // 사업계획 저장본은 웹 엔진에 사업계획 표시를 넣어 연다(계획연도·동봉 전년자료는 저장본에 함께 있다)
  function engineFor(s, html, db) {
    if (modeOf(s) !== 'bizplan') return html;
    return B.shell(html, db.bizplanYear || +String(s.base_ym || db.baseYm || '').slice(0, 4), db.bizPrev);
  }
  // 열고 나서 상대편 웹 저장본의 자료를 넣는다: 손익추정 ← 최신 사업계획 DB, 사업계획 ← 연동 손익추정(고른 것, 없으면 최신)의 연간 비교자료
  const bizSrcs = (py) => st.snaps.filter((x) => modeOf(x) === 'sonik' && String(x.base_ym || '').slice(0, 4) === String(py - 1))
    .sort((a, b) => String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)));
  // 연동할 손익추정 행은 목록에 기억해 둔 것 대신 서버에서 다시 읽는다. 목록을 띄운 뒤 다른 창·다른 사람이 그 손익추정을 다시 저장했으면
  // 기억한 행은 이전 저장본 파일을 가리켜 예전 값이 들어갔다(hong 11-13 「26년 손익을 수정하면 곧바로 연동이 안 되고 시차」).
  // 표의 행 몇 줄만 읽고(파일 아님) 실패하면 기억한 행을 그대로 쓴다
  async function freshBizSrcs(py) {
    try {
      const yr = String(py - 1), { data, error } = await sb.from('sk_snapshots').select('*').eq('mode', 'sonik').like('base_ym', yr + '%');
      if (!error && Array.isArray(data)) {
        const ids = new Set(data.map((r) => r.id));
        st.snaps = st.snaps.filter((x) => !(modeOf(x) === 'sonik' && String(x.base_ym || '').slice(0, 4) === yr) || ids.has(x.id));
        data.forEach((r) => { const i = st.snaps.findIndex((x) => x.id === r.id); if (i >= 0) st.snaps[i] = r; else st.snaps.push(r); });
      }
    } catch (_) { /* 기억한 행 */ }
    return bizSrcs(py);
  }
  // 열어 둔 사업계획: 연동 손익추정이 다시 저장되면 바로 알리고 「⟳ 다시 받기」 단추를 띄운다(자료는 누를 때 바꾼다 — 입력 중인 화면을 갑자기 다시 그리지 않음).
  // 그 손익추정 저장본의 실시간 통로에서 「저장」 알림만 듣는다(함께 여는 사람 명단에는 안 들어감). 통로가 막혀도 1분 확인(pollRev)이 잡는다
  const PREV = { ch: null, id: null };
  function prevWatchStop() { const ch = PREV.ch; PREV.ch = null; PREV.id = null; if (ch) { try { sb.removeChannel(ch); } catch (_) { /* 무시 */ } } }
  function prevWatchStart() {
    const id = st.prevSrc && st.prevSrc.id;
    if (!id || PREV.id === id) return;
    prevWatchStop();
    try {
      const ch = sb.channel('sk-snap-' + id);
      ch.on('broadcast', { event: 'saved' }, (m) => { if (PREV.ch === ch) onPrevNewer(id, (m && m.payload) || {}); });
      ch.subscribe();
      PREV.ch = ch; PREV.id = id;
    } catch (_) { PREV.ch = null; PREV.id = null; }
  }
  function onPrevNewer(id, p) {
    if (!st.prevSrc || st.prevSrc.id !== id || !st.open || modeOf(st.open) !== 'bizplan' || !(+p.rev > +st.prevSrc.rev)) return;
    if (st.prevNewer && st.prevNewer.rev >= +p.rev) return;
    const name = p.email && st.me && p.email === st.me.email ? '내 다른 창' : (p.name || '');
    st.prevNewer = { rev: +p.rev, at: p.at || null, name };
    renderBar();
    toast('연동 손익추정 「' + (st.prevSrc.memo || '') + '」을 ' + (name ? name + (name === '내 다른 창' ? '에서 ' : '님이 ') : '') + (p.at ? fmtT(p.at) + '에 ' : '') + '다시 저장했습니다. 「' + $('btnPrevRe').textContent + '」를 누르면 「당해」 비교자료를 새 값으로 바꿉니다.', 9000);
  }
  async function linkAfterOpen(s, again) {
    const win = st.mounted && st.mounted.win; if (!win) return;
    const biz = modeOf(s) === 'bizplan';
    const py = biz ? +win.__BIZPLAN__.planYear : 0;
    let src = null, note = '';
    if (biz) {
      const cand = await freshBizSrcs(py);
      src = st.link && st.snaps.find((x) => x.id === st.link.id && modeOf(x) === 'sonik');
      if (st.link && !src) note = ' (연동해 둔 손익추정 「' + (st.link.memo || '') + '」이 목록에 없어 최신 것을 썼습니다)';
      if (!src) src = cand[0];
    } else {
      src = st.snaps.filter((x) => x.id !== s.id && modeOf(x) === 'bizplan')
        .sort((a, b) => String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)))[0];
    }
    if (!src) return;
    busy('연동 자료 받는 중…');
    try {
      const db = await fetchSnapDb(src), when = fmtT(src.updated_at || src.created_at), name = '「' + (src.memo || src.base_ym) + '」(' + when + ')';
      if (biz) {
        if (db.annual && B.applyAnnual(win, db.annual)) {
          st.prevNewer = null;
          toast('손익추정 ' + name + '의 ' + (py - 1) + '년 실적·추정을 「당해」 비교자료로 ' + (again ? '다시 받았습니다.' : '넣었습니다.') + note, 6000); log(again ? 'link_annual_again' : 'link_annual', s.id, src.id);
        } else toast('손익추정 ' + name + '에 연간 비교자료가 없어 넣지 않았습니다. 그 자료를 웹에서 한 번 저장하면 생깁니다.' + note, 7000);
        st.prevSrc = { id: src.id, memo: src.memo || src.base_ym, rev: +src.rev || 1 }; prevWatchStart(); renderBar(); // 지금 「당해」로 쓴 손익추정(그 판 번호)을 지켜본다
        // 연동 손익추정이 마지막으로 이어받은 뒤 다시 저장됐으면 알린다(1월 기초·12월 기준은 자동으로 바꾸지 않는다)
        if (!again && st.link && st.link.id === src.id && st.link.synced && String(src.updated_at || '') > String(st.link.synced)) {
          setTimeout(() => toast('연동 손익추정 ' + name + '이 이 사업계획이 12월 값을 이어받은 뒤에 다시 저장됐습니다. 「' + $('btnPrevRe').textContent + '」를 누르면 12월 값을 다시 이어받습니다.', 9000), 6200);
        }
      } else if (db.planDb) {
        const r = B.applyPlan(win, db.planDb), y = B.planYearOf(db.planDb);
        if (r === 'ok') log('link_plan', s.id, src.id); // 알림은 띄우지 않는다(hong 11/03). 엔진 기록에만 남김
        else if (r === 'other-year') toast('이 엔진은 계획을 한 해만 보관해서 ' + y + '년 사업계획을 넣지 않았습니다(v312 이후 엔진부터 연도별 보관).', 7000);
      }
    } catch (e) { toast('연동 자료를 넣지 못했습니다: ' + e.message, 7000); }
    busy(null);
  }
  // 🔗 연동 손익추정: 사업계획이 이어받을 손익추정을 고르고(저장하면 기억), 원하면 그 12월 값으로 다시 이어받는다
  async function linkDialog() {
    const win = st.mounted && st.mounted.win; if (!win || !B.isBiz(win)) return;
    const py = +win.__BIZPLAN__.planYear;
    busy('손익추정 목록 확인 중…'); const cand = await freshBizSrcs(py); busy(null);
    if (!cand.length) { toast((py - 1) + '년 기준 손익추정 자료가 웹에 없습니다.', 6000); return; }
    const cur = st.link && st.link.id;
    const ok = await ask('🔗 ' + (py - 1) + '년 연동자료 변경', '<p class="hint">이 ' + py + '년 사업계획이 이어받을 ' + (py - 1) + '년 손익추정을 고릅니다. 저장하면 기억해서, 다음에 열 때도 이 손익추정의 연간 실적·추정을 「당해」 비교자료로 넣습니다.</p>'
      + '<label>손익추정<select id="lnkSrc">' + cand.map((x) => '<option value="' + x.id + '"' + (x.id === cur ? ' selected' : '') + '>' + esc(x.base_ym + ' · ' + (x.memo || '(이름 없음)') + ' · ' + fmtT(x.updated_at || x.created_at) + (x.id === cur ? ' (지금 연동)' : '')) + '</option>').join('') + '</select></label>'
      + (st.link && st.link.synced ? '<p class="hint">지금 연동: 「' + esc(st.link.memo || '') + '」 · 12월 값 이어받은 때 그 자료 저장시각 ' + esc(fmtT(st.link.synced)) + '</p>' : '')
      + '<label style="display:flex;gap:6px;align-items:flex-start;margin-top:8px"><input type="checkbox" id="lnkSeed" checked style="width:auto;margin-top:3px"><span>이 손익추정의 <b>' + (py - 1) + '년 12월 값으로 다시 이어받기</b><br><span class="hint">12월 기말재고 → ' + py + '년 1월 기초재고(온산·울산 수불부·생산월보·기초재공·울산 원단위), 12월 추정 입력 → 손익시뮬레이션 기준, 연간 실적·추정 → 「당해」 열을 새 값으로 바꿉니다. 계획 1~12월 입력은 그대로입니다(기준가격은 빈 달만 채움). 저장해야 남고, 저장 전이면 「목록으로」로 되돌릴 수 있습니다.</span></span></label>');
    if (!ok) return;
    const src = cand.find((x) => x.id === ($('lnkSrc') || {}).value) || cand[0];
    const seed = !!($('lnkSeed') || {}).checked;
    const name = '「' + (src.memo || src.base_ym) + '」(' + fmtT(src.updated_at || src.created_at) + ')';
    if (!seed) {
      busy('연동 자료 받는 중…');
      try {
        const db = await fetchSnapDb(src);
        st.link = { id: src.id, memo: src.memo || src.base_ym, synced: st.link && st.link.id === src.id ? st.link.synced : null };
        const a = db.annual && B.applyAnnual(win, db.annual);
        if (a) { st.prevSrc = { id: src.id, memo: src.memo || src.base_ym, rev: +src.rev || 1 }; st.prevNewer = null; prevWatchStart(); }
        toast('연동 손익추정을 ' + name + '으로 바꿨습니다' + (a ? '(「당해」 비교자료도 이 자료로 바꿈)' : '') + '. 저장하면 기억합니다.', 7000);
        log('link_set', st.open.id, src.id);
      } catch (e) { toast('연동 자료를 받지 못했습니다: ' + e.message, 8000); }
      busy(null); renderBar(); return;
    }
    await reseedFrom(win, py, src, name);
  }
  // 고른 ’전년 손익추정의 12월 값(1월 기초재고·12월 가격·12월 입력)과 연간 비교자료를 사업계획에 다시 이어받는다(저장해야 남음).
  // 「⟳ ’26년 다시 받기」(지금 연동한 자료의 최신 저장본)와 「🔗 ’26년 연동자료 변경」(다른 자료 고르기)이 같이 쓴다(hong 11-23)
  async function reseedFrom(win, py, src, name) {
    const box = document.createElement('div'); box.className = 'offscreen-engine'; document.body.appendChild(box);
    let m = null, pk = null;
    busy('손익추정 자료를 여는 중… (10~30초)');
    try {
      const [eh, db] = await Promise.all([getEngineHtml(), fetchSnapDb(src)]);
      m = await E.mount(box, eh, () => {});
      m.bridge.applyDb(db);
      busy(py - 1 + '년 12월 값 모으는 중…');
      pk = await B.seedPack(m.win, py);
    } catch (e) { toast('손익추정 자료를 열지 못했습니다: ' + e.message, 8000); }
    finally { if (m) m.dispose(); box.remove(); }
    if (!pk) { busy(null); return; }
    busy('사업계획에 넣는 중…');
    try {
      const r = B.applySeedPack(win, pk, '웹 손익추정 ' + name);
      st.link = { id: src.id, memo: src.memo || src.base_ym, synced: src.updated_at || src.created_at };
      if (r.annual) { st.prevSrc = { id: src.id, memo: src.memo || src.base_ym, rev: +src.rev || 1 }; st.prevNewer = null; prevWatchStart(); }
      toast(name + '의 ' + (py - 1) + '년 12월 값으로 다시 이어받았습니다: 1월 기초 ' + r.inv + '개 항목'
        + (r.dec ? ' · 12월 추정 입력 ' + r.dec + '건(손익시뮬레이션 기준)' : ' · 12월 판매·구매가 비어 있어 손익시뮬레이션 기준은 그대로')
        + (r.annual ? ' · 「당해」 비교자료' : '') + '. 저장하면 남습니다.', 10000);
      log('link_reseed', st.open.id, src.id + ' inv=' + r.inv + ' dec=' + r.dec);
      if (st.conf0 != null) confRebase(); // 이어받으며 바뀐 직전 12월 확정 값은 저장 때 다시 묻지 않는다
    } catch (e) { toast('이어받지 못했습니다: ' + e.message, 9000); }
    busy(null); renderBar();
  }
  $('btnLink').onclick = linkDialog;
  // ⟳ 전년 다시 받기: 사업계획을 닫지 않고 연동해 둔 손익추정의 최신 저장본에서 12월 값(1월 기초재고·12월 가격·12월 입력)과
  // 「당해」 비교자료를 함께 다시 받는다(저장해야 남음). 예전에는 비교자료만 받아 손익이 안 바뀌었다(hong 11-23 「직관적으로 그게 낫지」).
  // 보기 전용이면 화면 확인용으로 비교자료만 받는다(이어받은 값을 저장할 수 없으므로)
  $('btnPrevRe').onclick = async () => {
    const win = st.mounted && st.mounted.win; if (!win || !B.isBiz(win) || !st.open) return;
    if (!canWrite()) { await linkAfterOpen(st.open, true); return; }
    const py = +win.__BIZPLAN__.planYear;
    busy('연동 자료 확인 중…'); const cand = await freshBizSrcs(py); busy(null);
    const want = (st.link && st.link.id) || (st.prevSrc && st.prevSrc.id);
    const src = (want && cand.find((x) => x.id === want)) || cand[0];
    if (!src) { toast((py - 1) + '년 기준 손익추정 자료가 웹에 없습니다.', 6000); return; }
    const name = '「' + (src.memo || src.base_ym) + '」(' + fmtT(src.updated_at || src.created_at) + ')';
    await reseedFrom(win, py, src, name);
  };
  // 새 사업계획: 고른 손익추정 자료를 화면 밖에서 열어 「📘 사업계획 시스템 다운로드」와 같은 결과를 받아 바로 연다
  async function newBizplan() {
    const srcs = st.snaps.filter((x) => modeOf(x) === 'sonik');
    if (!srcs.length || !st.engine) { toast('먼저 손익추정 자료가 있어야 합니다.'); return; }
    const ok = await ask('새 사업계획', '<p class="hint">고른 손익추정 자료의 기말재고·12월 추정·올해 연간 실적을 넣어 사업계획 시스템을 만듭니다(「📘 사업계획 시스템 다운로드」와 같은 내용). 첫 저장 때 사업계획 목록에 올라갑니다.</p>'
      + '<label>바탕 손익추정 자료<select id="bizSrc">' + srcs.map((x) => '<option value="' + x.id + '">' + esc(x.base_ym + ' · ' + (x.memo || '(이름 없음)') + ' · ' + fmtT(x.updated_at || x.created_at)) + '</option>').join('') + '</select></label>');
    if (!ok) return;
    const s = srcs.find((x) => x.id === ($('bizSrc') || {}).value) || srcs[0];
    const box = document.createElement('div'); box.className = 'offscreen-engine'; document.body.appendChild(box);
    let m = null, html = null;
    busy('손익추정 자료를 여는 중… (10~30초)');
    try {
      const [eh, db] = await Promise.all([getEngineHtml(), fetchSnapDb(s)]);
      m = await E.mount(box, eh, () => {});
      m.bridge.applyDb(db);
      busy('사업계획 시스템 만드는 중…');
      html = await B.makeHtml(m.win);
    } catch (e) { toast(e.message, 8000); }
    finally { if (m) m.dispose(); box.remove(); }
    if (!html) { busy(null); return; }
    try {
      st.link = { id: s.id, memo: s.memo || s.base_ym, synced: s.updated_at || s.created_at };
      st.prevSrc = { id: s.id, memo: s.memo || s.base_ym, rev: +s.rev || 1 }; st.prevNewer = null;
      show('vEngine'); st.open = { id: null, srcId: s.id, mode: 'bizplan', memo: '새 사업계획', base_ym: '', source: 'new', rev: 0 }; renderBar(); fitEngine();
      busy('사업계획 여는 중… (10~30초)');
      st.mounted = await E.mount($('engineBox'), html, onEngineMsg);
      try { B.patchEmpty(st.mounted.win); } catch (e) { console.warn('사업계획 빈 엔진 버튼 연결 실패', e); }
      if (window.SonikChannel && window.SonikChannel.setContext) window.SonikChannel.setContext(chatContext);
      const info = st.mounted.bridge.info();
      st.open.base_ym = info.baseYm || ''; st.open.memo = '새 사업계획 ' + String(info.baseYm || '').slice(0, 4); renderBar();
      trimHeader(st.mounted.win); hookPrint(st.mounted.win); navStart(); prevWatchStart(); renderBar();
      log('bizplan_new', null, 'from=' + s.id);
    } catch (e) { toast(e.message, 8000); await loadList(); }
    busy(null);
  }
  $('btnNewBiz').onclick = newBizplan;
  document.querySelectorAll('#listTabs button').forEach((b) => { b.onclick = () => { st.tab = b.getAttribute('data-t'); try { localStorage.setItem('sk_tab', st.tab); } catch (_) { /* 무시 */ } renderBar(); loadList(); }; });

  // 요약·손익 시뮬레이션의 「조정 전」 기준 = 파일을 연 시점. 엔진은 페이지가 열릴 때(웹에서는 빈 엔진일 때) 기준을 잡으므로,
  // 자료를 넣은 직후 엔진의 「DB 불러오기」와 똑같이 기준을 새로 잡는다(cpOpenReset). 없던 엔진이면 그냥 둔다
  function rebase(win) { try { if (win && typeof win.cpOpenReset === 'function') win.cpOpenReset(); } catch (_) { /* 무시 */ } }
  // 웹에서는 엔진 둘째 줄(손익추정 시스템 제목줄)이 필요 없다: 저장은 사이트 저장 버튼, 파일 연결·다른 이름으로 저장·모바일 내보내기는 PC 파일용.
  // 되돌리기·다시 실행·인쇄만 관리자 도구 줄 오른쪽으로 옮기고 제목줄은 숨긴다. 브라우저 임시저장(저장 상세)·HTML 파일 저장 상태 표시도 웹에선 뜻이 없어 숨긴다.
  // 엔진 파일은 그대로 두고 화면에 띄울 때만 정리한다(웹 전용 표시)
  // ── 인쇄(웹) ── 엔진 「🖨 인쇄」는 화면 안 틀(iframe)에서 인쇄해서 브라우저에 따라 한 장만 나오거나 잘린다.
  // 엔진이 인쇄 준비(대상 화면·머리말·폭 맞춤)를 마친 순간 그 모습을 새 창에 그대로 옮겨 인쇄한다(본문 전체가 여러 장으로 나뉘어 나온다).
  // 머리말에 자료명·기준월을 더한다. Ctrl+P 도 같은 인쇄로 돌린다. 새 창이 막히면 엔진 원래 인쇄를 쓴다
  function printTitle() {
    const o = st.open || {};
    return (o.memo || '(이름 없음)') + ' · 기준월 ' + (o.base_ym || '-') + ' · ' + (o.source === 'pc' ? 'PC 원본' : o.source === 'new' ? '새 ' + KIND(o) : '웹 저장') + ' · 출력 ' + fmtT(new Date().toISOString());
  }
  function printCopy(win) {
    const d = win.document;
    const hdr = d.getElementById('printHeader');
    if (hdr && !hdr.querySelector('.sk-print-src')) {
      const p = d.createElement('div'); p.className = 'sk-print-src';
      p.style.cssText = 'font-size:12px;color:#555;margin:0 0 4px;font-weight:600;';
      p.textContent = printTitle(); hdr.insertBefore(p, hdr.firstChild);
    }
    const clone = d.documentElement.cloneNode(true);
    // 입력칸 값·선택은 속성이 아니라서 복사본에 따로 적는다
    const a = d.querySelectorAll('input,select,textarea'), b = clone.querySelectorAll('input,select,textarea');
    a.forEach((el, i) => {
      const c = b[i]; if (!c) return;
      if (el.tagName === 'SELECT') Array.from(c.options).forEach((op, j) => { if (el.options[j] && el.options[j].selected) op.setAttribute('selected', ''); else op.removeAttribute('selected'); });
      else if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) c.setAttribute('checked', ''); else c.removeAttribute('checked'); }
      else if (el.tagName === 'TEXTAREA') c.textContent = el.value;
      else c.setAttribute('value', el.value);
    });
    // 그래프(canvas)는 그림으로 바꿔 넣는다
    const ca = d.querySelectorAll('canvas'), cb = clone.querySelectorAll('canvas');
    ca.forEach((el, i) => { const c = cb[i]; if (!c) return; try { const img = d.createElement('img'); img.src = el.toDataURL('image/png'); img.style.cssText = el.style.cssText; img.width = el.width; img.height = el.height; img.style.width = el.getBoundingClientRect().width + 'px'; c.replaceWith(img); } catch (_) { /* 무시 */ } });
    clone.querySelectorAll('script,iframe').forEach((n) => n.remove());
    // 인쇄 대상이 아닌 화면은 빼서 가볍게(인쇄 CSS도 어차피 숨긴다)
    const tgt = clone.querySelector('.print-target');
    // 본문(인쇄 대상)과 그 위 줄기만 남기고 나머지(메뉴·창·확인 팝업 등)는 뺀다. 스타일은 남긴다
    if (tgt) for (let n = tgt; n && n.parentElement && n !== clone; n = n.parentElement) {
      Array.from(n.parentElement.children).forEach((sib) => { if (sib !== n && !/^(STYLE|LINK|HEAD|META|TITLE)$/.test(sib.tagName)) sib.remove(); });
    }
    const tl = clone.querySelector('title'); if (tl) tl.textContent = (st.open && st.open.memo) || '손익추정';
    return '<!doctype html>\n' + clone.outerHTML;
  }
  // 새 창에서 A4 가로 폭에 맞춰 줄인다. 엔진은 표를 감싼 상자(가로 스크롤) 폭으로 재서 긴 표(생산월보·제품수불부)가 오른쪽에서 잘렸다.
  // 상자를 펼쳐 표 전체 폭을 재고, 인쇄 폭(1040px)과 같은 폭에서 배율을 정한다
  const PRINT_W = 1040;
  function fitPrint(doc) {
    const t = doc.querySelector('.print-target'); if (!t) return;
    if (!doc.getElementById('skPrintFit')) {
      const css = doc.createElement('style'); css.id = 'skPrintFit';
      css.textContent = '@page{size:A4 landscape;margin:8mm}html,body{margin:0!important;padding:0!important}'
        + '.print-target{margin:0!important;padding-left:0!important;padding-right:0!important;width:auto!important;max-width:none!important}'
        + '.print-target *{overflow:visible!important;max-height:none!important}'
        + '.print-target th,.print-target td{transform:none!important}';
      doc.head.appendChild(css);
    }
    doc.documentElement.style.width = PRINT_W + 'px';
    t.style.setProperty('zoom', '1', 'important'); // 엔진 CSS(body.layout-notion #content_…{zoom:1!important})가 보통 배율을 덮어쓰므로 important 로 준다
    const left = t.getBoundingClientRect().left;
    let w = t.scrollWidth;
    t.querySelectorAll('table').forEach((tb) => { const r = tb.getBoundingClientRect(); if (r.width) w = Math.max(w, r.right - left); });
    if (w > PRINT_W) t.style.setProperty('zoom', String(Math.max(0.3, PRINT_W / w)), 'important');
  }
  function hookPrint(win) {
    try {
      if (win.__skPrintHooked) return; win.__skPrintHooked = true;
      const orig = win.print.bind(win);
      win.print = function () {
        let w = null;
        try {
          const html = printCopy(win);
          w = window.open('', '_blank');
          if (w) {
            w.document.open(); w.document.write(html); w.document.close();
            const go = () => { try { fitPrint(w.document); w.focus(); w.print(); } catch (_) { /* 무시 */ } };
            w.addEventListener('afterprint', () => { try { w.close(); } catch (_) { /* 무시 */ } });
            if (w.document.readyState === 'complete') setTimeout(go, 300); else w.addEventListener('load', () => setTimeout(go, 300));
          }
        } catch (e) { w = null; }
        try { const h = win.document.querySelector('#printHeader .sk-print-src'); if (h) h.remove(); } catch (_) { /* 무시 */ }
        if (w) { try { win.dispatchEvent(new win.Event('afterprint')); } catch (_) { /* 무시 */ } } // 엔진 인쇄 준비 원상복구
        else orig();
      };
      const ctrlP = (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'p' || e.key === 'P')) {
          if (!st.mounted || st.mounted.win !== win || typeof win.printCurrentMenu !== 'function') return;
          e.preventDefault(); e.stopPropagation(); win.printCurrentMenu();
        }
      };
      win.document.addEventListener('keydown', ctrlP, true);
      if (!hookPrint.top) { hookPrint.top = true; document.addEventListener('keydown', (e) => { if (st.mounted && !$('vEngine').hidden && st.mounted.win.__skPrintHooked) { const f = st.mounted.win; if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'p' || e.key === 'P') && typeof f.printCurrentMenu === 'function') { e.preventDefault(); f.printCurrentMenu(); } } }, true); }
    } catch (_) { /* 엔진 구조가 다르면 그대로 둔다 */ }
  }
  function trimHeader(win) {
    try {
      const d = win.document, bar = d.getElementById('dbAdminBar'), head = d.getElementById('appHeader');
      if (!bar || !head || head.dataset.skTrim) return;
      const undo = d.getElementById('undoBtn'), redo = d.getElementById('redoBtn'), print = head.querySelector('[onclick^="printCurrentMenu"]');
      const undoList = d.getElementById('undoListBtn400'); // 엔진 v400 되돌리기 목록 ▾ — 같이 옮기지 않으면 숨긴 머리줄에 남는다(hong 11/19)
      const at = bar.querySelector('span[style*="flex:1"]');
      const box = d.createElement('span'); box.id = 'skWebBox'; box.style.cssText = 'display:inline-flex;gap:6px;align-items:center;';
      const homes = [];   // 옮긴 엔진 버튼의 원래 자리 [버튼, 부모, 다음 형제]
      [undo, redo, undoList, print].forEach((b) => { if (b) { homes.push([b, b.parentNode, b.nextSibling]); box.appendChild(b); } });
      // PC 파일 저장·연결 버튼(웹 요청 #9)은 뺐다(hong 11/03): 웹에서는 파일 연결이 필요 없고 헷갈린다.
      // 파일 받기는 사이트 위쪽 「오프라인 파일」 하나로 하고, 받은 HTML 에는 PC 원래 머리줄(파일 연결·저장)이 그대로 들어간다
      if (at) at.after(box); else bar.appendChild(box);
      head.dataset.skTrim = '1';
      const css = d.createElement('style'); css.id = 'skWebTrim'; // 엔진이 배지를 다시 보이게 해도 숨김 유지
      css.textContent = '#appHeader,#lsUsageBadge,#autoSaveBadge{display:none!important}';
      d.head.appendChild(css);
      // [웹 요청 #9] 엔진 buildSaveHtml 이 HTML 저장 동안 부른다: 웹 화면 정리(숨김·옮긴 버튼·PC 버튼)를 잠시 되돌려
      // 저장 파일이 PC에서 원래 화면으로 열리게 하고, 되돌림 함수를 돌려준다
      win.__skWebUnTrim = function () {
        if (!head.dataset.skTrim) return function () {}; // 이미 되돌린 상태면 아무것도 안 한다
        const back = homes.slice().reverse().map(([b, p, s]) => { const now = [b, b.parentNode, b.nextSibling]; p.insertBefore(b, s && s.parentNode === p ? s : null); return now; });
        const bp = box.parentNode, bs = box.nextSibling; box.remove();
        const cp = css.parentNode; css.remove(); delete head.dataset.skTrim;
        return function () {
          if (bp) bp.insertBefore(box, bs && bs.parentNode === bp ? bs : null);
          back.reverse().forEach(([b, p, s]) => p.insertBefore(b, s && s.parentNode === p ? s : null));
          if (cp) cp.appendChild(css); head.dataset.skTrim = '1';
        };
      };
    } catch (_) { /* 엔진 구조가 다르면 그대로 둔다 */ }
  }
  // 챗봇 「📄 지금 화면 기준」: 열린 자료 이름·저장본과 보이는 표(full 일 때만)를 질문에 붙인다(hong 11/03)
  function chatContext(full) {
    if (!st.open || !st.mounted || !st.mounted.win || !window.SonikRequest) return null;
    let sc = { loc: '', ym: null, text: '', cut: false };
    try { sc = window.SonikRequest.screenText(st.mounted.win, full ? 20000 : 0); } catch (e) { console.warn('화면 읽기 실패', e); }
    const o = st.open;
    const c = { snap_id: o.id || null, snap_memo: (modeOf(o) === 'bizplan' ? '📘 ' : '') + (o.memo || o.base_ym || ''), kind: modeOf(o), base_ym: o.base_ym || '', rev: o.rev || null,
      engine_ver: o.engine_ver || '', saved_at: o.updated_at || o.created_at || null, loc: sc.loc || '', ym: sc.ym || null };
    if (full) { c.screen = sc.text; c.cut = sc.cut; c.dirty = !!st.dirty; }
    return c;
  }
  function unmount() { presStop(); prevWatchStop(); st.prevSrc = null; st.prevNewer = null; st.base = null; st.conf0 = null; st.led = null; st.newer = null; st.peers = []; if (window.SonikChannel && window.SonikChannel.setContext) window.SonikChannel.setContext(null); navStop(); try { rqClose(true); } catch (e) { console.warn('수정요청 패널 정리 실패', e); } if (st.mounted) { st.mounted.dispose(); st.mounted = null; } $('engineBox').innerHTML = ''; st.open = null; }
  // 추정자료 삭제(관리자만): 저장 파일·이전 저장(백업)까지 지운다. 되돌릴 수 없다
  // 추정자료명 바꾸기(hong 11/03): 관리자는 모든 자료, 작성자는 내가 웹에 만든 자료만(DB 함수 sk_rename_snapshot 이 다시 확인)
  const canRename = (s) => !!st.me && (st.me.role === 'admin' || (st.me.role === 'writer' && s.source === 'web' && s.author_email === st.me.email));
  async function renameSnap(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s) return;
    const go = await ask('이름 바꾸기', '<label>' + (modeOf(s) === 'bizplan' ? '사업계획명' : '추정자료명') + '<input id="renMemo" maxlength="120" value="' + esc(s.memo || '') + '"></label><p class="hint">이름만 바뀌고 자료 내용·저장 이력은 그대로입니다.</p>');
    if (!go) return;
    const memo = (($('renMemo') || {}).value || '').trim();
    if (!memo || memo === s.memo) return;
    const { error } = await sb.rpc('sk_rename_snapshot', { p_id: id, p_memo: memo });
    if (error) { toast('이름 바꾸기 실패: ' + error.message, 7000); return; }
    log('rename', id, (s.memo || '') + ' → ' + memo);
    s.memo = memo;
    if (st.open && st.open.id === id) { st.open.memo = memo; renderBar(); }
    toast('이름을 「' + memo + '」로 바꿨습니다.');
    loadList();
  }
  // 자료별 핵심 숫자(hong 11/20 「버전 개요 정도만 대기실에서도」 → 카드 「자료별 핵심 숫자」): 사업계획을 저장한 직후 엔진에서
  // 계획 12개월 재무·관리 영업이익 합(억원), NCC 상업수율, 나프타 MOPJ 첫 달→끝 달, 평균 환율을 계산해 sk_snapshots.summary 에 둔다(1초 안팎).
  // 손익추정 자료(hong 11/20 「추정구간 월별로 평균MOPJ, 재무, 관리 … (누계)」): 추정월마다 MOPJ·재무·관리 영업이익(억원), 그리고 누계 =
  // 첫 추정월 연도 1월 ~ 추정 끝(그해 12월까지, 엔진 보고서 2p 누계와 같은 범위)의 재무·관리 합과 월 MOPJ 단순평균. 값은 보고서와 같은 reportMonthMetric(확정월은 확정DB).
  // 계산·기록이 실패해도 저장에는 영향 없음
  // 표시(hong 11/20 1안 「작은 표」·정수): 칸 맞춘 미니 표 납사·재무·관리(사업계획은 + 수율·환율), 누계·연간 줄 굵게 + 위 선, 음수 Δ·빨강
  const ri = (v) => { const x = +v || 0; return x < 0 ? -Math.round(-x) : Math.round(x); }; // 반올림은 부호 대칭(Δ105.5 → Δ106)
  const sgn = (v) => { const r = ri(v); return (r > 0 ? '+' : r < 0 ? 'Δ' : '') + Math.abs(r).toLocaleString('ko-KR'); };
  const n0 = (v) => (v == null ? '—' : ri(v).toLocaleString('ko-KR'));
  const vc = (v) => '<td' + (ri(v) < 0 ? ' class="neg"' : '') + '>' + sgn(v) + '</td>';
  const mo = (ym) => +String(ym || '').slice(5, 7);
  function sumHtml(m) {
    if (m && m.kind === 'est' && Array.isArray(m.m)) {
      const row = (l, x, cls) => '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td class="l">' + l + '</td><td>' + n0(x.nap) + '</td>' + vc(x.fin) + vc(x.mg) + '</tr>';
      const c = m.cum, cl = c ? (mo(c.ym1) === 12 ? '연간' : mo(c.ym1) + '월 누계') : '';
      return '<table class="mt"><tr><th></th><th>납사</th><th>재무</th><th>관리</th></tr>'
        + m.m.map((x) => row(mo(x.ym) + '월', x)).join('')
        + (m.q ? row(m.q.q + 'Q', m.q, 'qtr') : '')
        + (c ? row(cl, c, 'cum') : '') + '</table>';
    }
    if (!m || m.fin == null) return '<span class="hint">—</span>';
    const nap = m.nap0 != null ? (m.nap0 === m.nap1 || m.nap1 == null ? n0(m.nap0) : n0(m.nap0) + '→' + n0(m.nap1)) : '—';
    return '<table class="mt"><tr><th></th><th>납사</th><th>재무</th><th>관리</th></tr><tr class="cum"><td class="l">연간</td><td>' + nap + '</td>'
      + vc(m.fin) + vc(m.mg) + '</tr></table>'; // 수율·환율은 기록만 하고 표시 안 함(hong 11/20)
  }
  // 월별 추이(hong 11/20 A안): 재무(남색)·관리(주황) 두 선, 점선 = 0, 끝 점 = 마지막 달, 손익추정 추정월은 노란 띠.
  // 손익추정 = 첫 추정월 직전 6개월 + 추정 구간, 사업계획 = 계획 12개월. summary.sp = [[ym, 재무, 관리, 추정?1:0], …] (억원)
  function sparkHtml(m) {
    const sp = m && Array.isArray(m.sp) ? m.sp.filter((x) => Array.isArray(x) && x.length >= 3) : [];
    if (sp.length < 2) return '<span class="hint">—</span>';
    const W = 150, H = 40, vals = sp.flatMap((x) => [+x[1] || 0, +x[2] || 0]), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), rg = (hi - lo) || 1;
    const step = (W - 8) / (sp.length - 1), X = (i) => 4 + i * step, Y = (v) => 3 + (hi - v) * (H - 6) / rg, f1 = (v) => v.toFixed(1);
    const ei = sp.findIndex((x) => x[3]);
    let g = '<svg class="spark" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img">';
    g += '<title>' + esc(sp.map((x) => mo(x[0]) + '월 ' + sgn(x[1]) + '/' + sgn(x[2]) + (x[3] ? '(E)' : '')).join(' · ')) + ' (재무/관리, 억원)</title>';
    if (ei >= 0) { const x0 = Math.max(0, X(ei) - step / 2); g += '<rect class="est" x="' + f1(x0) + '" y="0" width="' + f1(W - x0) + '" height="' + H + '"/>'; }
    g += '<line class="zero" x1="2" x2="' + (W - 2) + '" y1="' + f1(Y(0)) + '" y2="' + f1(Y(0)) + '"/>';
    [[1, 'fin'], [2, 'mg']].forEach(([k, c]) => {
      g += '<polyline class="' + c + '" points="' + sp.map((x, i) => f1(X(i)) + ',' + f1(Y(+x[k] || 0))).join(' ') + '"/>';
      g += '<circle class="' + c + '" cx="' + f1(X(sp.length - 1)) + '" cy="' + f1(Y(+sp[sp.length - 1][k] || 0)) + '" r="2.2"/>';
    });
    return g + '</svg>';
  }
  function planSummary(win) {
    planSummary.err = null;
    if (!win) { planSummary.err = '열린 엔진 없음'; return null; }
    if (!B.isBiz(win)) {
      try {
        return E.inMain(win, () => JSON.parse(win.eval(`(()=>{ if(typeof reportMonthMetric!=='function'||typeof estimateYms!=='function') return 'null';
          if(typeof __perfV17Bust==='function') __perfV17Bust();
          const est=estimateYms(); if(!est.length) return 'null';
          const r1=v=>Math.round((+v||0)*10)/10, M={}, get=ym=>M[ym]||(M[ym]=reportMonthMetric(ym));
          const m=est.map(ym=>{const o=get(ym);return {ym,nap:r1(o.nap),fin:r1(o.opTotal),mg:r1(o.mgOpTotal)};});
          const agg=yms=>{let fin=0,mg=0,ns=0,nn=0; for(const ym of yms){const o=get(ym); fin+=+o.opTotal||0; mg+=+o.mgOpTotal||0; if(o.nap>0){ns+=+o.nap;nn++;}} return {ym0:yms[0],ym1:yms[yms.length-1],nap:nn?r1(ns/nn):null,fin:r1(fin),mg:r1(mg)};};
          let qy=+est[0].slice(0,4), qn=Math.floor((+est[0].slice(5,7)-1)/3)+1;
          try{ const rp=typeof reportPeriods==='function'?reportPeriods():null; if(rp&&rp.qCur_y&&rp.qCur_q){qy=+rp.qCur_y;qn=+rp.qCur_q;} }catch(e){}
          const qYms=[0,1,2].map(k=>qy+'-'+String((qn-1)*3+1+k).padStart(2,'0'));
          const y=String(qy); let end=est[est.length-1]; if(end>y+'-12') end=y+'-12'; if(end<y+'-01') end=qYms[2];
          const cYms=[]; for(let i=1;i<=+end.slice(5,7);i++) cYms.push(y+'-'+String(i).padStart(2,'0'));
          const add=(ym,k)=>{let yy=+ym.slice(0,4),mm=+ym.slice(5,7)-1+k; yy+=Math.floor(mm/12); mm=((mm%12)+12)%12; return yy+'-'+String(mm+1).padStart(2,'0');};
          const sp=[-6,-5,-4,-3,-2,-1].map(k=>add(est[0],k)).concat(est).map(ym=>{const o=get(ym);return [ym,r1(o.opTotal),r1(o.mgOpTotal),est.includes(ym)?1:0];});
          return JSON.stringify({kind:'est',m,q:Object.assign({y:qy,q:qn},agg(qYms)),cum:agg(cYms),sp});})()`))) || ((planSummary.err = '추정월 없음'), null);
      } catch (e) { console.warn('개요 계산 실패', e); planSummary.err = String((e && e.message) || e).slice(0, 160); return null; }
    }
    try {
      return E.inMain(win, () => JSON.parse(win.eval(`(()=>{ if(typeof __perfV17Bust==='function') __perfV17Bust();
        const yms=_bvPlanYms().slice().sort(); let fin=0,mg=0,num=0,den=0; const sp=[];
        for(const ym of yms){ const f=calcFinPnL(ym).opIncome.total, g=calcMgmtAll(ym).pnl.opD; fin+=f; mg+=g; sp.push([ym,Math.round(f/10)/10,Math.round(g/10)/10,0]); const c=cpNccBasis142(ym); if(c&&c.num!=null&&c.den>0){num+=c.num;den+=c.den;} }
        const P=S.onsan.prices||{}, nap=yms.map(y=>+((P[y]||{}).nap)||null), fx=yms.map(y=>+((P[y]||{}).fx)||0).filter(Boolean);
        const r1=(v)=>Math.round(v*10)/10;
        return JSON.stringify({fin:r1(fin/100),mg:r1(mg/100),cy:den>0?Math.round(num/den*1e4)/100:null,nap0:nap[0],nap1:nap[nap.length-1],fx:fx.length?Math.round(fx.reduce((a,b)=>a+b,0)/fx.length):null,ym0:yms[0]||null,ym1:yms[yms.length-1]||null,sp});})()`)));
    } catch (e) { console.warn('개요 계산 실패', e); planSummary.err = String((e && e.message) || e).slice(0, 160); return null; }
  }
  // 목록 「개요」 기록. why = 'save'(저장 직후) · 'open'(열었는데 개요가 마지막 저장보다 오래됨 → 다시 채움, hong 11/21)
  // 계산이 안 되면 1.5초 뒤 한 번 더, 그래도 안 되거나 기록이 안 되면 sk_log 'summary_fail' 에 사유를 남긴다(예전: 콘솔에만 → 원인을 못 찾음)
  async function saveSummary(id, why) {
    if (!id) return false;
    why = why || 'save';
    let m = planSummary(st.mounted && st.mounted.win);
    if (!m && planSummary.err !== '추정월 없음') {
      await new Promise((r) => setTimeout(r, 1500));
      if (!st.open || st.open.id !== id) { log('summary_fail', id, why + ': 다시 계산하기 전에 다른 자료로 바뀜 (' + (planSummary.err || '') + ')'); return false; }
      m = planSummary(st.mounted && st.mounted.win);
    }
    if (!m) { if (planSummary.err !== '추정월 없음') log('summary_fail', id, why + ': 계산 실패 ' + (planSummary.err || '')); return false; }
    m.ver = st.engine ? st.engine.ver : null; m.at = new Date().toISOString();
    const { error } = await sb.rpc('sk_set_snapshot_summary', { p_id: id, p_summary: m });
    if (error) { console.warn('개요 기록 실패', error.message); log('summary_fail', id, why + ': 기록 실패 ' + error.message); return false; }
    const x = (st.snaps || []).find((y) => y.id === id); if (x) x.summary = m;
    if (st.open && st.open.id === id) st.open.summary = m;
    return true;
  }
  // 판매 요약(hong 11-22 「판매담당 시험」): 저장 직후 엔진에서 추정월(사업계획 = 계획 12개월)의 온산·울산 판매를 품목·내수/수출별로 묶어
  // 수량·금액(백만원)·포뮬러/직접 행 수와 직전 확정월 판매, 달별 납사·환율을 sk_digest 에 둔다(수 KB). PC 판매담당이 이것만 읽어 1차 점검한다.
  // 목록(sk_snapshots select *)에 붙지 않게 따로 둔 표라 전송량이 늘지 않는다. 계산·기록이 실패해도 저장에는 영향 없음(표가 없으면 조용히 건너뜀)
  function salesDigest(win) {
    if (!win) return null;
    const biz = B.isBiz(win);
    try {
      return E.inMain(win, () => JSON.parse(win.eval(`(()=>{ if(typeof calcRowP!=='function'||typeof SD!=='function'||typeof withSite!=='function') return 'null';
        const yms=(${biz ? "typeof _bvPlanYms==='function'?_bvPlanYms():[]" : "typeof estimateYms==='function'?estimateYms():[]"}).slice().sort(); if(!yms.length) return 'null';
        const add=(ym,k)=>{let y=+ym.slice(0,4),m=+ym.slice(5,7)-1+k; y+=Math.floor(m/12); m=((m%12)+12)%12; return y+'-'+String(m+1).padStart(2,'0');};
        const prev=add(yms[0],-1), r1=v=>Math.round((+v||0)*10)/10, P=(S.onsan&&S.onsan.prices)||{};
        const amtOnly=p=>typeof isAmtOnlySale==='function'&&isAmtOnlySale(p);
        let bad=0; const out={v:1,biz:${biz ? 1 : 0},yms,prev,px:{},sd:[],s:{}};
        for(const ym of [prev].concat(yms)){const p=P[ym]||{}; out.px[ym]=[r1(p.nap),r1(p.fx)];}
        try{ if(typeof __sd313==='function') out.sd=yms.filter(ym=>!!__sd313(ym)); }catch(e){}
        for(const site of ['onsan','ulsan']) withSite(site,()=>{
          const o=out.s[site]={};
          for(const ym of yms){ const rows=((SD().sales)||{})[ym]||[], g={};
            for(const r of rows){ if(!r||!r.prod) continue; const k=r.prod+'|'+(r.salesType==='수출'?'x':'d');
              let c={}; try{ c=calcRowP(Object.assign({},r),ym,'sales')||{}; }catch(e){ bad++; }
              const x=g[k]||(g[k]=[r.prod,r.salesType==='수출'?'x':'d',0,0,0,0,0]);
              x[2]+=amtOnly(r.prod)?0:(+r.qty||0); x[3]+=(+c.amt||0)/1e6;
              const um=r.usdMode==='expr'?'formula':r.usdMode; x[4]+=um==='formula'?1:0; x[5]+=(um==='direct'||r.krwMode==='direct'||r.amtMode==='direct')?1:0; x[6]++; }
            o[ym]=Object.values(g).map(x=>[x[0],x[1],r1(x[2]),r1(x[3]),x[4],x[5],x[6]]); }
          const cs=((typeof CD==='function'&&CD())||{}).confirmedSales||{}, cm=cs[prev]||{}, pv=[];
          for(const prod of Object.keys(cm)) for(const sd of ['dom','exp']){ const z=cm[prod]&&cm[prod][sd]; if(z&&(+z.qty||+z.amt)) pv.push([prod,sd==='exp'?'x':'d',r1(z.qty),r1(z.amt)]); }
          o['c:'+prev]=pv;
        });
        return bad?'null':JSON.stringify(out);})()`)));  // 한 행이라도 계산이 안 되면 기록하지 않는다(금액 0 으로 잘못 알리지 않게)
    } catch (e) { console.warn('판매 요약 계산 실패', e); return null; }
  }
  async function saveDigest(id) {
    if (!id || saveDigest.off) return;
    const d = salesDigest(st.mounted && st.mounted.win); if (!d) return;
    d.ver = st.engine ? st.engine.ver : null; d.at = new Date().toISOString();
    const { error } = await sb.rpc('sk_set_digest', { p_id: id, p_kind: 'sales', p_digest: d });
    if (error) { if (/sk_set_digest|function|schema cache/i.test(error.message)) saveDigest.off = true; else console.warn('판매 요약 기록 실패', error.message); }
  }
  // 저장본의 개요가 비었거나 마지막 저장보다 오래됐는가(개요 기록 시각 < 저장 시각). 1초 여유
  const summaryStale = (s) => { const at = s && s.summary && Date.parse(s.summary.at), up = s && Date.parse(s.updated_at || s.created_at || ''); return !at || (up > 0 && at < up - 1000); };
  window.__sonikPlanSummary = () => planSummary(st.mounted && st.mounted.win); // 콘솔 점검용(저장 안 함)
  window.__sonikFillSummary = () => (st.open && st.open.id ? saveSummary(st.open.id) : null); // 이미 저장된 자료의 개요 채우기(자료 파일은 저장하지 않음)
  // 자료 설명 고치기(hong 11/20): 이름 바꾸기와 같은 권한(DB 함수 sk_set_snapshot_descr 가 다시 확인). 비우면 설명을 지운다
  async function editDescr(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s) return;
    const go = await ask('설명 고치기', '<p><b>' + esc(s.memo || '') + '</b></p><label>설명<textarea id="dscIn" maxlength="300" rows="3" style="width:100%">' + esc(s.descr || '') + '</textarea></label><p class="hint">목록에서 자료명 옆에 보이는 한 줄 설명입니다. 비우면 지웁니다. 자료 내용은 그대로입니다.</p>');
    if (!go) return;
    const v = (($('dscIn') || {}).value || '').trim();
    if (v === (s.descr || '')) return;
    const { data, error } = await sb.rpc('sk_set_snapshot_descr', { p_id: id, p_descr: v });
    if (error) { toast('설명 저장 실패: ' + error.message, 7000); return; }
    log('descr', id, v);
    s.descr = data || null;
    toast(v ? '설명을 저장했습니다.' : '설명을 지웠습니다.');
    loadList();
  }
  async function setReport(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s) return;
    const on = !s.report_at;
    const { error } = await sb.rpc('sk_set_report', { p_id: id, p_on: on });
    if (error) { toast('보고본 지정 실패: ' + (/function|schema cache/i.test(error.message) ? 'DB 준비(SQL 029)가 아직 안 됐습니다.' : error.message), 7000); return; }
    log('report', id, on ? 'on' : 'off');
    toast(on ? '「' + (s.memo || '') + '」을 보고본으로 지정했습니다. 목록 맨 위에 고정됩니다.' : '보고본 지정을 풀었습니다.');
    loadList();
  }
  async function deleteSnap(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s) return;
    const go = await ask('추정자료 삭제', '<p><b>' + esc(s.base_ym) + ' · ' + esc(s.memo || '') + '</b> (' + (s.source === 'pc' ? 'PC 원본' : '웹 저장') + ', ' + esc(s.author_name || s.author_email) + ')</p>'
      + '<p>이 추정자료와 이전 저장(백업) ' + Math.max(0, (s.rev || 1) - 1) + '개까지 지웁니다. <b>되돌릴 수 없습니다.</b></p><p class="hint">PC 원본 파일은 PC에 그대로 있습니다. 이 추정자료로 접수한 수정요청은 남고 추정자료 연결만 빠집니다.</p>');
    if (!go) return;
    busy('삭제 중…');
    try {
      const paths = new Set([s.storage_path]);
      const { data: revs } = await sb.from('sk_snapshot_revs').select('storage_path').eq('snapshot_id', id);
      (revs || []).forEach((r) => paths.add(r.storage_path));
      const { data: inDir } = await sb.storage.from('sonik').list('snapshots/' + id, { limit: 1000 });
      (inDir || []).forEach((f) => paths.add('snapshots/' + id + '/' + f.name));
      // 이 추정자료에서 갈라져 나온 추정자료는 남기고 연결만 끊는다
      let r = await sb.from('sk_snapshots').update({ parent_id: null }).eq('parent_id', id);
      if (r.error) throw r.error;
      r = await sb.from('sk_snapshots').delete().eq('id', id);
      if (r.error) throw r.error;
      const rm = await sb.storage.from('sonik').remove(Array.from(paths).filter(Boolean));
      if (rm.error) toast('추정자료는 지웠지만 저장 파일 일부를 지우지 못했습니다: ' + rm.error.message, 7000);
      else toast('추정자료를 삭제했습니다.');
      log('delete', null, id + ' ' + s.base_ym + ' ' + (s.memo || '') + ' files=' + paths.size);
    } catch (e) { toast('삭제하지 못했습니다: ' + (e.message || e), 7000); }
    busy(null);
    await loadList();
  }
  async function openSnap(id, backup, pv) {
    const s0 = st.snaps.find((x) => x.id === id); if (!s0 || !st.engine) return;
    st.cleanSig = null; st.conf0 = null;
    let s = backup ? Object.assign({}, s0, { storage_path: backup.storage_path, backupOf: s0.id, memo: s0.memo + ' (' + backup.rev + '번째 저장)', updated_at: backup.saved_at }) : s0;
    if (pv) s = Object.assign({}, s0, { preview: true, memo: (s0.memo || '') + ' · ' + pv.label });
    if (!pv && s.engine_ver && sameBase(s.engine_ver) !== sameBase(st.engine.ver)) {
      const go = await ask('엔진 버전이 다릅니다', '<p>이 추정자료는 <b>' + esc(s.engine_ver) + '</b>에서 만들었고 웹 엔진은 <b>' + esc(st.engine.ver) + '</b>입니다.</p><p class="hint">계산 로직이 바뀐 버전이면 재현검증에서 차이가 표시될 수 있습니다. 열까요?</p>');
      if (!go) return;
    }
    busy('엔진과 추정자료를 받는 중…');
    try {
      const [html, db] = await Promise.all([pv ? Promise.resolve(pv.html) : getEngineHtml(), fetchSnapDb(s)]);
      st.link = modeOf(s) === 'bizplan' ? (db.linkSonik || null) : null;
      show('vEngine'); st.open = s; renderBar(); fitEngine();
      busy('엔진 여는 중… (10~30초)');
      st.mounted = await E.mount($('engineBox'), engineFor(s, html, db), onEngineMsg);
      try { B.patchEmpty(st.mounted.win); } catch (e) { console.warn('사업계획 빈 엔진 버튼 연결 실패', e); }
      if (window.SonikChannel && window.SonikChannel.setContext) window.SonikChannel.setContext(chatContext);
      busy(KIND(s) + ' 불러오는 중…');
      await new Promise((r) => setTimeout(r, 50));
      if (MG && !pv) MG.stamp(db.payload, true); // 같은 판을 연 사람끼리 같은 행 번호(합치기용, 엔진은 모르는 칸이라 계산과 무관)
      const r = st.mounted.bridge.applyDb(db);
      if (MG && !pv) { const S = engS(st.mounted.win); if (S) MG.stamp(S, 'a'); } // 엔진이 열면서 저절로 만든 행
      rebase(st.mounted.win);
      trimHeader(st.mounted.win); hookPrint(st.mounted.win); navStart();
      quietVerify(st.mounted.win, r.verify);
      markClean(1500, !pv && !backup ? s.rev : null);
      if (!pv && !backup) presStart(s);
      const n = r.verify ? r.verify.diffs.length : null;
      log('open', s.id, (backup ? 'rev=' + backup.rev + ' ' : '') + (n == null ? 'verify 없음' : ('diffs=' + n)));
      if (!backup && !pv) await linkAfterOpen(s);
      if (!pv) setTimeout(() => { if (st.open === s || (st.open && st.open.id === s.id)) ledgerOpen(!backup); }, 1700); // 공용 확정과 다른 달이 있으면 알림(확정 비교 기준을 잡은 뒤)
      // 개요가 비었거나 마지막 저장보다 오래됐으면(저장 때 기록이 빠짐·PC 파일 올리기) 연 김에 다시 채운다 — 자료 파일은 저장하지 않음(hong 11/21)
      if (!backup && !pv && canWrite() && summaryStale(s)) setTimeout(() => { if (st.open && st.open.id === s.id && !st.open.backupOf) saveSummary(s.id, 'open').then((ok) => { if (ok) log('summary_heal', s.id, '개요 ' + ((s.summary && s.summary.at) || '없음') + ' < 저장 ' + (s.updated_at || '')); }); }, 1500);
      if (pv) toast('수정 엔진 미리보기입니다. 저장되지 않습니다.', 6000);
    } catch (e) { toast(e.message, 8000); await loadList(); }
    busy(null);
  }
  // ── 휴대폰 보기 ─────────────────────────────────
  // 엔진은 PC 화면 폭(1280px)으로 그린다. 좁은 화면에서는 폭에 맞춰 줄여 보거나(맞춤), 더 크게 키워 옆으로 밀어 본다.
  // 확대 단계는 「맞춤 배율 → 원래 크기(100%)」 사이를 나눈 자리: 1단계 45%, 2단계 80% 지점(hong 11/05: 1단계가 너무 작고 2단계가 너무 커서 조정).
  // 예) 태블릿(맞춤 62%) 79%·93%, 휴대폰(맞춤 32%) 63%·86%. 예전에는 고정 60%·100%라 태블릿에서는 1단계가 오히려 맞춤보다 작았다.
  const ENGINE_W = 1280, ZOOMS = [0, 0.45, 0.8]; // 0 = 화면 폭 맞춤
  st.zoom = 0;
  function fitEngine() {
    document.documentElement.style.setProperty('--barh', $('bar').offsetHeight + 'px');
    const box = $('engineBox'), f = box.querySelector('iframe');
    const narrow = window.innerWidth < 900, z = ZOOMS[st.zoom];
    box.classList.toggle('mob', narrow); box.classList.toggle('z1', narrow && z > 0);
    $('btnZoom').textContent = st.zoom === ZOOMS.length - 1 ? '🔍 맞춤' : st.zoom ? '🔍 더 확대' : '🔍 확대';
    if (!f) return;
    if (!narrow) { f.removeAttribute('style'); return; }
    const fit = box.clientWidth / ENGINE_W, k = z ? Math.min(1, fit + (1 - fit) * z) : fit;
    f.style.cssText = 'width:' + ENGINE_W + 'px;height:' + Math.floor(box.clientHeight / k) + 'px;zoom:' + k; // zoom은 배치 크기도 줄여 옆 스크롤이 실제 폭만큼만 생긴다
  }
  $('btnZoom').onclick = () => { st.zoom = (st.zoom + 1) % ZOOMS.length; fitEngine(); };
  // 메뉴 줄 숨기기(본문 위주로 보기). 화면 위 가운데 「▾ 메뉴」로 다시 연다. 내 브라우저에 기억
  function setBarHidden(v) {
    document.body.classList.toggle('nobar', v); $('btnShowBar').hidden = !v;
    try { localStorage.setItem('sk_nobar', v ? '1' : ''); } catch (_) { /* 무시 */ }
    fitEngine();
  }
  $('btnHideBar').onclick = () => setBarHidden(true);
  // 좁은 화면: 덜 쓰는 단추(새 버전으로 저장·오프라인 파일·로그아웃)는 「⋯」 안에
  $('btnMore').onclick = () => { $('bar').classList.toggle('open-more'); fitEngine(); };
  $('btnShowBar').onclick = () => setBarHidden(false);
  try { if (localStorage.getItem('sk_nobar') === '1') setBarHidden(true); } catch (_) { /* 무시 */ }
  new MutationObserver(fitEngine).observe($('engineBox'), { childList: true });
  window.addEventListener('resize', fitEngine);
  new MutationObserver(fitEngine).observe($('rqPanel'), { attributes: true, attributeFilter: ['hidden'] });
  // 좁은 화면에서 표는 줄마다 카드처럼 쌓는다: 칸마다 머리글 이름(data-l)을 달아 둔다
  function labelGrid(tb) {
    const heads = Array.from(tb.closest('table').querySelectorAll('thead th')).map((th) => th.textContent.trim());
    Array.from(tb.rows).forEach((tr) => Array.from(tr.cells).forEach((td, i) => { if (td.colSpan === 1 && heads[i]) td.setAttribute('data-l', heads[i]); }));
  }
  document.querySelectorAll('table.grid tbody').forEach((tb) => { new MutationObserver(() => labelGrid(tb)).observe(tb, { childList: true }); labelGrid(tb); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  function onEngineMsg(m) { if (m.type === 'sonik:save') saveFromEngine(false); }
  // 저장: 내 웹 추정자료가면 덮어쓰기(직전 3개는 숨은 백업으로 남음), 아니면 첫 저장만 새 추정자료. asNew = 「새 버전으로 저장」
  async function saveFromEngine(asNew) {
    if (!st.mounted || !st.open || saveFromEngine.busy) return;
    if (!canWrite()) { toast('열람 권한이라 저장할 수 없습니다.'); return; }
    if (st.open.preview) { toast('수정 엔진 미리보기는 저장할 수 없습니다.', 5000); return; }
    let memo = null;
    if (asNew || !isOwnWeb(st.open)) {
      const K = KIND(st.open);
      const why = st.open.source === 'new' ? '새로 만든 사업계획입니다. 저장하면 사업계획 목록에 올라가고, 그다음 저장부터는 거기에 덮어씁니다.'
        : (asNew ? '현재 작업을 새 ' + RO(K) + ' 따로 남깁니다.' : (st.open.backupOf ? '백업본을 열었으므로' : st.open.source === 'pc' ? 'PC 원본을 열었으므로' : '다른 사람의 ' + K + '이므로') + ' 첫 저장은 새 ' + RO(K) + ' 만들고, 그다음 저장부터는 거기에 덮어씁니다.')
          + ' 원래 ' + K + '(' + (st.open.memo || st.open.base_ym) + ', ' + fmtT(st.open.updated_at || st.open.created_at) + ')는 그대로 남습니다.';
      memo = await askName(asNew ? '새 버전으로 저장' : '저장', '<p class="hint">' + esc(why) + '</p>', K + '명');
      if (memo === null) return;
    }
    saveFromEngine.busy = true; busy('저장하는 중…');
    try {
      // 연동 자료도 함께 싣는다(손익추정: 올해 연간 비교자료 / 사업계획: 사업계획 DB) — 상대편이 열 때 자동으로 넣는다
      const buildFull = async () => {
        if (MG) E.inMain(st.mounted.win, () => { const S = engS(st.mounted.win); if (S) MG.stamp(S, false); }); // 새로 넣은 행에 숨은 번호(중장기 화면이면 차년도 자료에)
        const d = Object.assign(st.mounted.bridge.buildDb(), await B.extras(st.mounted.win));
        if (B.isBiz(st.mounted.win)) d.linkSonik = st.link || null; // 이 사업계획이 이어받는 손익추정(다시 열 때 그것을 쓴다)
        return d;
      };
      let db = await buildFull();
      // 두 번째 안전장치(2026-11-17): 사업계획의 기준월은 바뀌지 않는다. 다르면 다른 기간 자료(예: 중장기 2028-12)가 들어온 것이므로 덮어쓰지 않는다
      if (memo === null && B.isBiz(st.mounted.win) && st.open.base_ym && db.baseYm && db.baseYm !== st.open.base_ym) {
        toast('저장하지 않았습니다: 저장할 자료의 기준월(' + db.baseYm + ')이 이 사업계획(' + st.open.base_ym + ')과 다릅니다. 차년도계획 화면으로 돌아와 다시 저장하세요.', 12000);
        log('save_block', st.open.id, 'baseYm ' + db.baseYm + ' ≠ ' + st.open.base_ym);
        return;
      }
      // 확정 자료가 바뀌었으면 저장 전에 바뀐 칸을 보여 주고 묻는다(hong 11-27). 취소하면 저장하지 않고 화면은 그대로 둔다
      const cc = confChanges(db);
      let confNote = '', ledCh = null;
      if (cc) {
        busy(null);
        if (!(await askConfChange(cc))) { toast('저장하지 않았습니다. 화면은 그대로입니다.', 6000); log('conf_cancel', st.open.id || null, cc.note); return; }
        confNote = ' ' + cc.note; busy('저장하는 중…');
        try { const c0 = JSON.parse(st.conf0); ledCh = { conf0: c0, list: CC.diff(c0, db.confirmed == null ? null : db.confirmed), mine: db.confirmed, baseYm: db.baseYm, mode: db.mode }; } catch (_) { ledCh = null; } // 내가 고친 확정 칸(공용 확정에 얹을 것)
      }
      if (memo === null) {
        // 그사이 다른 창·다른 사람이 저장했으면(CONFLICT) 최신 판에 내가 바꾼 칸만 얹어 다시 저장한다(hong 11/04, 최대 3번)
        let merged = null;
        for (let tries = 0; ; tries++) {
          const s = st.open, path = 'snapshots/' + s.id + '/r' + (s.rev + 1) + '_' + crypto.randomUUID().slice(0, 8) + '.json.gz';
          const gz = await E.gzip(JSON.stringify(db));
          const up = await sb.storage.from(C.bucket).upload(path, gz, { contentType: 'application/gzip', upsert: false });
          if (up.error) throw new Error('파일 올리기 실패: ' + up.error.message);
          const r = await sb.rpc('sk_overwrite_snapshot', { p_id: s.id, p_expected_rev: s.rev, p_path: path, p_size: gz.size, p_engine_ver: db.sysVer || null });
          if (r.error) {
            await sb.storage.from(C.bucket).remove([path]);
            if (/CONFLICT/.test(r.error.message) && tries < 3) {
              busy(null);
              const m = await mergeLatest(db, true);
              if (!m) return; // 취소·합칠 수 없음(안내는 mergeLatest 가 했다)
              merged = merged ? Object.assign(m, { auto: merged.auto + m.auto, picked: merged.picked + m.picked, warns: merged.warns.concat(m.warns) }) : m;
              db = m.db; busy('합친 자료를 저장하는 중…');
              continue;
            }
            if (/NOT_OWN/.test(r.error.message)) { toast('이 저장본은 덮어쓸 수 없어(서버 설정 전) 새 버전으로 저장합니다.', 6000); setTimeout(() => saveFromEngine(true), 0); return; }
            if (/CONFLICT/.test(r.error.message)) { toast('다른 창이나 다른 사람이 계속 저장하고 있어 덮어쓰지 않았습니다. 잠시 뒤 다시 저장하거나 「새 버전으로 저장」을 쓰세요.', 9000); return; }
            throw new Error('저장 실패: ' + r.error.message);
          }
          if (snapCacheOn()) E.LocalCache.put(path, gz, 'snap'); // 방금 저장한 것은 다시 열 때 받지 않는다
          if (r.data && r.data.prune && r.data.prune.length) await sb.storage.from(C.bucket).remove(r.data.prune);
          st.open = Object.assign({}, s, { rev: r.data.rev, storage_path: path, size_bytes: gz.size, updated_at: new Date().toISOString(), engine_ver: db.sysVer || s.engine_ver, last_saved_by: st.me.email, last_saved_name: st.me.name || '' });
          st.base = baseOf(db, r.data.rev); st.newer = null;
          log('save_web', s.id, 'rev=' + r.data.rev + (merged ? ' ' + merged.note : '') + confNote);
          presSaved();
          break;
        }
        markClean(0);
        if (merged) { toast('최신 저장본과 합쳐 저장했습니다. ' + merged.note, 7000); if (merged.warns.length) showWarns(merged.warns); }
        else toast('저장했습니다.');
      } else {
        const parent = st.open.backupOf || st.open.id || st.open.srcId || null;
        const id = await putSnapshot(db, { source: 'web', memo, parent_id: parent });
        log('save_web_new', id, 'parent=' + parent + confNote);
        markClean(0);
        const now = new Date().toISOString();
        st.open = Object.assign({}, st.open, { id, memo, rev: 1, created_at: now, updated_at: now, source: 'web', author_email: st.me.email, author_name: st.me.name || '', engine_ver: db.sysVer, backupOf: null });
        st.base = baseOf(db, 1); st.newer = null; presStart(st.open);
        toast('새 ' + RO(KIND(st.open)) + ' 저장했습니다. 다음 저장부터는 여기에 덮어씁니다.', 5000);
      }
      renderBar();
      // 확정을 고쳐 저장했으면 공용 확정(원장)의 그 달에도 고친 칸을 얹는다(hong 12-31). 실패해도 저장은 끝난 상태
      if (ledCh && st.open && st.open.id) { busy('공용 확정 갱신 중…'); try { const ln = await ledgerPush(ledCh, st.open.id); if (ln) toast('저장했습니다. ' + ln, 9000); } catch (e) { toast('저장은 했지만 공용 확정은 갱신하지 못했습니다: ' + (e.message || e), 9000); } }
      ledgerScan();
      if (st.open && st.open.id) saveSummary(st.open.id, 'save'); // 목록 「개요」 (기다리지 않음)
      if (st.open && st.open.id) { const did = st.open.id; setTimeout(() => { if (st.open && st.open.id === did) saveDigest(did); }, 300); } // 판매 요약(판매담당 점검용, 기다리지 않음)
    } catch (e) { toast(e.message, 8000); }
    finally { saveFromEngine.busy = false; busy(null); }
  }
  $('btnSave').onclick = () => saveFromEngine(false);
  $('btnSaveNew').onclick = () => saveFromEngine(true);
  $('btnMerge').onclick = () => applyLatest();
  $('btnLedger').onclick = () => ledgerReceive(false);
  $('btnLedgerUp').onclick = () => ledgerUpload();
  $('btnOffline').onclick = downloadOffline;
  $('btnEngDl').onclick = downloadEngine;

  // 이전 저장(숨은 백업 최대 3개) — 열면 백업본으로 열리고, 저장하면 새 추정자료가 된다
  async function showBackups(id) {
    const s = st.snaps.find((x) => x.id === id); if (!s) return;
    const { data, error } = await sb.from('sk_snapshot_revs').select('*').eq('snapshot_id', id).order('rev', { ascending: false });
    if (error) { toast(error.message); return; }
    if (!data || !data.length) { toast('남아 있는 이전 저장이 없습니다.'); return; }
    const pick = await new Promise((res) => {
      ask('이전 저장 — ' + s.base_ym + ' ' + (s.memo || ''), '<p class="hint">덮어쓰기 전 내용을 최근 3개까지 남겨 둡니다. 열어서 저장하면 새 추정자료로 저장됩니다.</p><table class="grid"><tbody>'
        + data.map((b) => '<tr><td>' + b.rev + '번째 저장</td><td>' + esc(fmtT(b.saved_at)) + '</td><td><button data-rev="' + b.rev + '">열기</button></td></tr>').join('') + '</tbody></table>').then(() => res(null));
      $('mBody').querySelectorAll('[data-rev]').forEach((btn) => { btn.onclick = () => { $('mOk').click(); res(data.find((b) => String(b.rev) === btn.getAttribute('data-rev'))); }; });
    });
    if (pick) openSnap(id, pick);
  }
  // ── 확정 자료 변경 확인(hong 11-27 「확정이 바뀌는 경우 저장 전에 확인 요청을 띄우도록 하자」) ──────────────────
  // 확정 자료(저장본의 confirmed)는 한 번 넣으면 잘 바꾸지 않는다. 연 직후·저장 직후의 확정 자료를 글자로 남겨 두고(st.conf0, markClean),
  // 저장할 때 지금 것과 칸마다 비교해(confirmed-check.js) 다르면 바뀐 칸을 한 창에 보여 주고 묻는다. 「⤵ 반영」으로 받은 남의 수정과
  // 사업계획 「⟳ 전년 다시 받기」로 바뀐 12월 확정 값은 묻지 않는다(그때 기준을 새로 잡는다). 새 사업계획·미리보기처럼 기준이 없으면 묻지 않는다
  const CC = window.SonikConfCheck;
  const confStr = (c) => { try { return JSON.stringify(c == null ? null : c); } catch (_) { return null; } };
  function confRebase() { try { st.conf0 = st.mounted ? confStr(st.mounted.bridge.buildDb().confirmed) : null; } catch (_) { st.conf0 = null; } }
  function confChanges(db) {
    if (!CC || st.conf0 == null) return null;
    try { return CC.check(JSON.parse(st.conf0), db.confirmed == null ? null : db.confirmed); } catch (_) { return null; }
  }
  async function askConfChange(cc) {
    const MAXR = 40, lines = [];
    cc.rows.slice(0, MAXR).forEach((r) => lines.push('<tr><td class="memo">' + esc(CC.label(r.path)) + '</td><td>' + esc(CC.fieldsText(r.fields, 'before')) + '</td><td><b>' + esc(CC.fieldsText(r.fields, 'after')) + '</b></td></tr>'));
    cc.removed.slice(0, Math.max(0, MAXR - lines.length)).forEach((r) => lines.push('<tr><td class="memo">' + esc(CC.label(r.path)) + '</td><td>' + r.n + '칸</td><td><b>(없어짐)</b></td></tr>'));
    const more = cc.rows.length + cc.removed.length - lines.length;
    const added = cc.added.map((a) => '<li><b>' + esc(a.ym) + '</b> — ' + esc(a.where.join(', ')) + ' <span class="hint">(' + a.n + '칸)</span></li>').join('');
    const card = document.querySelector('#modal .modal-card'); card.classList.add('wide');
    $('mOk').textContent = '이대로 저장';
    const p = ask('확정 자료가 바뀌었습니다 — 저장 전 확인',
      '<p>연 뒤(또는 마지막으로 저장한 뒤) <b>확정 자료 ' + cc.total + '칸</b>이 바뀌었습니다. 확정 자료는 한 번 넣으면 잘 바꾸지 않으므로, 의도한 수정인지 확인하세요.</p>'
      + (lines.length ? '<p><b>값이 바뀐 곳 ' + (cc.rows.length + cc.removed.length) + '</b></p><div class="mgwrap"><table class="grid mg cc"><thead><tr><th>위치</th><th>이전</th><th>지금</th></tr></thead><tbody>' + lines.join('') + '</tbody></table></div>'
        + (more > 0 ? '<p class="hint">외 ' + more + '곳</p>' : '') : '')
      + (added ? '<p><b>새로 들어온 달 ' + cc.added.length + '</b> <span class="hint">(전에는 없던 달의 확정 자료)</span></p><ul class="ccadd">' + added + '</ul>' : '')
      + '<p class="hint">「이대로 저장」을 누르면 저장합니다. 잘못 바뀐 칸이 있으면 「취소」하고 그 칸을 고친 뒤 다시 저장하세요(취소해도 화면은 그대로입니다).</p>');
    const tb = $('mBody').querySelector('table.cc tbody'); if (tb) labelGrid(tb);
    const go = await p;
    $('mOk').textContent = '확인'; card.classList.remove('wide');
    return go;
  }
  // ── 공용 확정 원장(hong 12-31 B안) ──────────────────
  // 서버 표 sk_confirmed 에 달마다 확정 자료 한 벌(원장)을 둔다. 손익추정 저장본만 대상(사업계획은 「전년 다시 받기」가 따로 있다).
  //  · 열 때: 원장과 지문이 다른 달이 있으면 차이를 보여 주고 「받기」/「이번엔 그대로」(보고본은 묻지 않고 위 단추만). 받아도 저장해야 남는다
  //  · 저장: 확정 변경 확인 창에서 「이대로 저장」한 칸을 원장의 그 달에 얹는다. 원장에 아직 없는 달은 새로 들어온 달일 때만 통째로 올린다
  //  · 관리자 「공용 확정 올리기」: 지금 연 저장본의 확정을 원장으로 올린다(처음 한 번, 또는 원장을 통째로 맞출 때)
  // 표가 없으면(SQL 030 실행 전) 아무것도 하지 않는다. 달 떼기·붙이기·지문 = confirmed-ledger.js
  const LG = window.SonikLedger;
  const LED_COLS = 'ym,hash,rev,updated_by,updated_name,updated_at';
  const ledgerOn = () => !!(LG && CC && st.mounted && st.open && modeOf(st.open) === 'sonik' && !st.open.preview);
  const ledWho = (r) => (r.updated_name || r.updated_by || '?') + ' · ' + fmtT(r.updated_at);
  // 원장과 지금 화면의 확정을 달마다 견준다 → st.led = {meta:{연-월:줄}, diff:[다른 달의 줄], miss:[원장에 없는 달], baseYm}. 표가 없으면 null
  async function ledgerScan() {
    const m = st.mounted;
    if (!ledgerOn()) { st.led = null; renderBar(); return null; }
    let meta = null;
    try { const r = await sb.from('sk_confirmed').select(LED_COLS); if (!r.error) meta = r.data || []; } catch (_) { meta = null; }
    if (st.mounted !== m) return null;
    if (!meta) { st.led = null; renderBar(); return null; }
    let db; try { db = m.bridge.buildDb(); } catch (_) { st.led = null; renderBar(); return null; }
    const c = db.confirmed || {}, base = db.baseYm || '', by = {}, diff = [];
    for (const r of meta) { by[r.ym] = r; if (base && !(r.ym < base)) continue; if ((await LG.hashOf(LG.month(c, r.ym), E.sha256)) !== r.hash) diff.push(r); }
    if (st.mounted !== m) return null;
    diff.sort((a, b) => (a.ym < b.ym ? -1 : 1));
    st.led = { meta: by, diff, miss: LG.months(c).filter((ym) => (!base || ym < base) && !by[ym]), baseYm: base };
    renderBar();
    return st.led;
  }
  async function ledgerOpen(auto) {
    const led = await ledgerScan();
    if (!led || !led.diff.length || !auto || !st.open || st.open.report_at || !canWrite()) return; // 보고본·열람 권한·백업본은 묻지 않는다(단추는 보임)
    if (!$('modal').hidden || saveFromEngine.busy) return; // 다른 창이 떠 있으면 끼어들지 않는다
    ledgerReceive(true);
  }
  // 원장과 다른 달을 받아 온다: 차이 표 → 「받기」면 그 달들을 원장 값으로 바꿔 다시 계산(저장은 사용자가)
  async function ledgerReceive(auto) {
    if (!ledgerOn() || saveFromEngine.busy) return;
    if (!st.led || !st.led.diff.length) { if (!auto) toast('공용 확정과 다른 달이 없습니다.'); return; }
    const m = st.mounted, yms = st.led.diff.map((r) => r.ym);
    saveFromEngine.busy = true; busy('공용 확정 받는 중…');
    try {
      const r = await sb.from('sk_confirmed').select(LED_COLS + ',data').in('ym', yms);
      if (r.error) { toast('공용 확정을 읽지 못했습니다: ' + r.error.message, 7000); return; }
      if (st.mounted !== m) return;
      const rows = (r.data || []).slice().sort((a, b) => (a.ym < b.ym ? -1 : 1));
      const db = m.bridge.buildDb(), mineC = db.confirmed || {}, ledC = JSON.parse(JSON.stringify(mineC));
      rows.forEach((x) => LG.setMonth(ledC, x.ym, x.data));
      const cc = CC.check(mineC, ledC); // 이 저장본 → 공용 확정
      busy(null);
      if (!cc) { st.led.diff = []; renderBar(); if (!auto) toast('공용 확정과 같습니다.'); return; }
      if (!(await askLedger(cc, rows, auto))) { log('conf_recv_skip', st.open.id || null, yms.join(',')); if (auto) toast('이번엔 그대로 둡니다. 위 「⇩ 확정 받기」로 언제든 받을 수 있습니다.', 7000); return; }
      if (st.mounted !== m) return;
      busy('받은 확정으로 다시 계산하는 중…');
      const ndb = Object.assign({}, m.bridge.buildDb(), { confirmed: ledC }); delete ndb.verify; // 받은 뒤 손익은 새로 계산(재현 확인 창 없음)
      m.bridge.applyDb(ndb);
      quietVerify(m.win, { diffs: [], skipped: [] });
      const S2 = engS(m.win); if (MG && S2) MG.stamp(S2, false);
      confRebase(); // 받은 값이 새 기준 → 저장할 때 이 칸들은 다시 묻지 않고, 원장에도 다시 올리지 않는다
      log('conf_recv', st.open.id || null, yms.join(',') + ' ' + cc.note);
      await ledgerScan();
      toast('공용 확정 ' + rows.length + '개 달을 받았습니다. 「저장」해야 이 저장본에 남습니다.', 8000);
    } catch (e) { toast('받은 확정을 넣지 못했습니다: ' + (e.message || e), 9000); }
    finally { saveFromEngine.busy = false; busy(null); }
  }
  async function askLedger(cc, rows, auto) {
    const MAXR = 40, lines = [];
    cc.rows.slice(0, MAXR).forEach((r) => lines.push('<tr><td class="memo">' + esc(CC.label(r.path)) + '</td><td>' + esc(CC.fieldsText(r.fields, 'before')) + '</td><td><b>' + esc(CC.fieldsText(r.fields, 'after')) + '</b></td></tr>'));
    cc.removed.slice(0, Math.max(0, MAXR - lines.length)).forEach((r) => lines.push('<tr><td class="memo">' + esc(CC.label(r.path)) + '</td><td>' + r.n + '칸</td><td><b>(없음)</b></td></tr>'));
    const more = cc.rows.length + cc.removed.length - lines.length;
    const added = cc.added.map((a) => '<li><b>' + esc(a.ym) + '</b> — ' + esc(a.where.join(', ')) + ' <span class="hint">(' + a.n + '칸)</span></li>').join('');
    const who = rows.map((x) => '<li><b>' + esc(x.ym) + '</b> — 마지막 수정 ' + esc(ledWho(x)) + '</li>').join('');
    const card = document.querySelector('#modal .modal-card'); card.classList.add('wide');
    $('mOk').textContent = '받기'; $('mCancel').textContent = auto ? '이번엔 그대로' : '취소';
    const p = ask('공용 확정과 다른 달 ' + rows.length + '개 — 확정 받기',
      '<p>이 저장본의 확정 자료가 공용 확정과 다릅니다. 「받기」를 누르면 아래 달의 확정 자료를 공용 확정 값으로 바꾸고 추정월을 다시 계산합니다. <b>「저장」해야 이 저장본에 남습니다.</b></p>'
      + (st.open && st.open.report_at ? '<p class="hint"><b>이 저장본은 보고본입니다.</b> 받으면 보고한 숫자와 달라질 수 있습니다.</p>' : '')
      + '<ul class="ccadd">' + who + '</ul>'
      + (lines.length ? '<p><b>값이 다른 곳 ' + (cc.rows.length + cc.removed.length) + '</b></p><div class="mgwrap"><table class="grid mg cc"><thead><tr><th>위치</th><th>이 저장본</th><th>공용 확정</th></tr></thead><tbody>' + lines.join('') + '</tbody></table></div>'
        + (more > 0 ? '<p class="hint">외 ' + more + '곳</p>' : '') : '')
      + (added ? '<p><b>이 저장본에 없는 달 ' + cc.added.length + '</b> <span class="hint">(공용 확정에만 있는 달)</span></p><ul class="ccadd">' + added + '</ul>' : '')
      + '<p class="hint">' + (auto ? '「이번엔 그대로」를 누르면 바꾸지 않습니다. 다음에 열 때 다시 알려 드리고, 위 「⇩ 확정 받기」로 언제든 받을 수 있습니다.' : '「취소」하면 아무것도 바꾸지 않습니다.') + '</p>');
    const tb = $('mBody').querySelector('table.cc tbody'); if (tb) labelGrid(tb);
    const go = await p;
    $('mOk').textContent = '확인'; $('mCancel').textContent = '취소'; card.classList.remove('wide');
    return go;
  }
  // 원장 한 달 쓰기. 그사이 남이 고쳤으면(CONFLICT) make 로 다시 만들어 최대 3번. make(지금 원장 줄|null) → 넣을 자료 | null(올리지 않음)
  async function ledgerPut(ym, make, snapId, note) {
    for (let t = 0; ; t++) {
      const cur = await sb.from('sk_confirmed').select('ym,data,rev').eq('ym', ym).maybeSingle();
      if (cur.error) throw new Error(cur.error.message);
      const data = make(cur.data || null);
      if (!data) return 'skip';
      const hash = await LG.hashOf(data, E.sha256);
      const r = await sb.rpc('sk_confirmed_put', { p_ym: ym, p_data: data, p_hash: hash, p_expected_rev: cur.data ? cur.data.rev : 0, p_snapshot: snapId || null, p_note: note || '' });
      if (!r.error) return 'ok';
      if (/CONFLICT/.test(r.error.message) && t < 2) continue;
      throw new Error(r.error.message);
    }
  }
  // 저장 때: 내가 고친 확정 칸을 원장에 얹는다. 반환 = 안내 글(없으면 '')
  async function ledgerPush(ch, snapId) {
    if (!LG || !ch || (ch.mode || 'sonik') !== 'sonik') return '';
    const by = LG.byMonth(ch.list, ch.baseYm), yms = Object.keys(by).sort();
    if (!yms.length) return '';
    const probe = await sb.from('sk_confirmed').select('ym').limit(1);
    if (probe.error) return ''; // 표 없음 = 기능 꺼짐
    const done = [], skip = [], bad = [];
    for (const ym of yms) {
      const isNew = CC.blank(LG.month(ch.conf0, ym)); // 전에는 없던 달(월 마감 업로드)
      try {
        const res = await ledgerPut(ym, (row) => (row ? LG.applyCells(JSON.parse(JSON.stringify(row.data || {})), by[ym]) : (isNew ? LG.month(ch.mine, ym) : null)), snapId, '저장 · ' + by[ym].length + '칸');
        (res === 'ok' ? done : skip).push(ym);
      } catch (e) { bad.push(ym + '(' + (e.message || e) + ')'); }
    }
    log('conf_push', snapId, '올림 ' + (done.join(',') || '없음') + (skip.length ? ' · 원장에 없는 달 ' + skip.join(',') : '') + (bad.length ? ' · 실패 ' + bad.join(',') : ''));
    return (done.length ? '공용 확정 ' + done.length + '개 달(' + done.join(', ') + ')도 갱신했습니다.' : '')
      + (skip.length ? ' ' + skip.join(', ') + ' 은 공용 확정에 아직 없는 달이라 올리지 않았습니다(관리자 「공용 확정 올리기」 필요).' : '')
      + (bad.length ? ' 공용 확정 갱신 실패: ' + bad.join(', ') : '');
  }
  // 관리자: 지금 연 저장본의 확정을 원장으로 올린다(원장에 없는 달 + 원장과 다른 달을 통째로). 확정이 저장된 상태에서만
  async function ledgerUpload() {
    if (!ledgerOn() || saveFromEngine.busy) return;
    if (!st.me || st.me.role !== 'admin') { toast('관리자만 할 수 있습니다.'); return; }
    if (!st.open.id || st.open.backupOf) { toast('저장된 손익추정을 연 상태에서만 올릴 수 있습니다.', 6000); return; }
    let cur = null; try { cur = st.mounted.bridge.buildDb(); } catch (_) { cur = null; }
    if (!cur || st.conf0 == null || confChanges(cur)) { toast('확정 자료에 저장하지 않은 수정이 있습니다. 먼저 저장한 뒤 올리세요.', 7000); return; } // 올리는 값 = 저장된 확정(추정 입력만 고친 상태는 괜찮다)
    const led = await ledgerScan();
    if (!led) { toast('공용 확정 표가 아직 없습니다(서버 설정 030 실행 전).', 7000); return; }
    const yms = led.miss.concat(led.diff.map((r) => r.ym)).sort();
    if (!yms.length) { toast('공용 확정과 이 저장본의 확정이 이미 같습니다.'); return; }
    const span = (a) => (a.length ? a[0] + (a.length > 1 ? ' ~ ' + a[a.length - 1] : '') + ' (' + a.length + '개 달)' : '없음');
    const go = await ask('공용 확정 올리기',
      '<p>지금 연 <b>' + esc(st.open.memo || st.open.base_ym) + '</b>의 확정 자료를 공용 확정으로 올립니다.</p>'
      + '<ul class="ccadd"><li>공용 확정에 없어 새로 올릴 달: <b>' + esc(span(led.miss)) + '</b></li>'
      + '<li>공용 확정과 달라 이 저장본 값으로 바꿀 달: <b>' + esc(span(led.diff.map((r) => r.ym))) + '</b>' + (led.diff.length ? '<br><span class="hint">' + led.diff.slice(0, 12).map((r) => esc(r.ym + ' — 마지막 수정 ' + ledWho(r))).join('<br>') + (led.diff.length > 12 ? '<br>외 ' + (led.diff.length - 12) + '개 달' : '') + '</span>' : '') + '</li></ul>'
      + '<p class="hint">올린 뒤에는 다른 손익추정을 열 때 이 값과 다른 달이 있으면 「확정 받기」 알림이 뜹니다. 바꾸기 전 값은 달마다 최근 5개까지 서버에 남습니다.</p>');
    if (!go) return;
    saveFromEngine.busy = true; busy('공용 확정 올리는 중…');
    const done = [], bad = [];
    try {
      const c = st.mounted.bridge.buildDb().confirmed || {};
      for (const ym of yms) {
        try { await ledgerPut(ym, () => LG.month(c, ym), st.open.id, '올리기 · ' + (st.open.memo || '')); done.push(ym); } catch (e) { bad.push(ym + '(' + (e.message || e) + ')'); }
        busy('공용 확정 올리는 중… ' + (done.length + bad.length) + '/' + yms.length);
      }
      log('conf_seed', st.open.id, '올림 ' + done.length + '개 달' + (bad.length ? ' · 실패 ' + bad.join(',') : ''));
    } finally { saveFromEngine.busy = false; busy(null); }
    await ledgerScan();
    toast('공용 확정 ' + done.length + '개 달을 올렸습니다.' + (bad.length ? ' 실패: ' + bad.join(', ') : ''), 9000);
  }
  // 저장 뒤 바뀐 게 있는지(hong 11/03): 엔진 자료(DB 내보내기와 같은 내용)에서 화면 위치 같은 보기 상태를 빼고 비교한다
  const VIEW_KEYS = ['_zone', '_zoneMode', '_siteMenu', '_zoneMenu', '_sub', '_sysLogReset', '_sysLogHideV2'];
  function dataSig(db) {
    try {
      const d = db || st.mounted.bridge.buildDb(), p = Object.assign({}, d.payload);
      VIEW_KEYS.forEach((k) => delete p[k]);
      if (p.menuMemoAttach) p.menuMemoAttach = Object.fromEntries(Object.entries(p.menuMemoAttach).filter(([, v]) => v && (v.memo || (v.files && v.files.length))));
      return JSON.stringify([d.baseYm, d.mode, d.months, p, d.confirmed, d.plan]);
    } catch (_) { return null; }
  }
  // baseRev 가 있으면 같은 순간의 자료를 합치기 기준본으로도 남긴다(내가 연·저장한 판 = 그 판 번호)
  function markClean(ms, baseRev) {
    const m = st.mounted;
    setTimeout(() => {
      if (st.mounted !== m) return;
      let d = null; try { d = m.bridge.buildDb(); } catch (_) { d = null; }
      st.cleanSig = d ? dataSig(d) : null;
      st.conf0 = d ? confStr(d.confirmed) : null; // 확정 자료 비교 기준(연 직후·저장 직후)
      if (d && baseRev != null && st.open && st.open.rev === baseRev) st.base = baseOf(d, baseRev);
    }, ms);
  }
  // 여는 순간의 「손익 완전 재현 확인」 팝업: 모두 일치하면 아무것도 띄우지 않고(hong 11/03), 차이가 있으면 그대로 둔다
  function quietVerify(win, v) {
    if (!v || (v.diffs || []).length || (v.skipped || []).length) return;
    const kill = () => { const el = win.document.getElementById('pnlVerifyModal'); if (el && /완전 재현 확인/.test(el.textContent)) { el.remove(); return true; } return false; };
    kill();
    let n = 0; const t = setInterval(() => { if (kill() || ++n > 20) clearInterval(t); }, 250);
  }
  // ── 동시 작업 합치기(hong 11/04) ──────────────────
  // 기준본(내가 연·마지막으로 저장한 판) · 내 판(지금 화면) · 상대 판(그사이 저장된 최신본)을 칸마다 비교해(merge.js)
  // 한쪽만 바꾼 칸은 그 값, 둘 다 다르게 바꾼 칸만 한 창에서 묻는다. 저장할 때(덮어쓰기 충돌)와 「⤵ 반영」을 눌렀을 때만 합친다.
  // 기준월·추정월 구성(롤오버)·엔진 버전이 다르면 합치지 않고 「새 버전으로 저장」을 권한다. 손익은 합친 입력값으로 엔진이 다시 계산한다
  const MG = window.SonikMerge;
  const MERGE_VIEW = ['site', 'menu', 'ym'].concat(VIEW_KEYS); // 화면 위치는 합치지 않고 지금 화면 것을 쓴다
  function engS(win) { try { return win.eval('S'); } catch (_) { return null; } }
  function mcore(db) {
    const p = Object.assign({}, db.payload); MERGE_VIEW.forEach((k) => delete p[k]);
    return { payload: p, confirmed: db.confirmed == null ? null : db.confirmed, plan: db.plan == null ? null : db.plan };
  }
  const monthsKey = (db) => JSON.stringify((db.months || []).map((m) => [m.ym, m.type]));
  function baseOf(db, rev) { return { rev, core: mcore(db), baseYm: db.baseYm, months: monthsKey(db), sysVer: db.sysVer, mode: db.mode }; }
  function cannotMerge(base, mine, th) {
    if (!MG) return '합치기 기능을 불러오지 못했습니다';
    if (!base) return '이 화면을 연 기준본이 없습니다(열고 바로 저장했거나 백업본·미리보기)';
    if ((th.mode || 'sonik') !== (mine.mode || 'sonik')) return '손익추정·사업계획 구분이 다릅니다';
    if (sameBase(th.sysVer) !== sameBase(mine.sysVer)) return '최신 저장본은 다른 엔진(' + (th.sysVer || '?') + ')으로 저장되었습니다. 목록으로 가서 다시 여세요';
    if (th.baseYm !== base.baseYm || mine.baseYm !== base.baseYm) return '기준월이 바뀌었습니다(롤오버)';
    if (monthsKey(th) !== base.months || monthsKey(mine) !== base.months) return '추정월 구성이 바뀌었습니다';
    if (MG.unstamped(th.payload)) return '최신 저장본이 합치기 전 화면(옛 사이트)에서 저장되어 판매·구매 행을 맞출 수 없습니다';
    return null;
  }
  // 최신 저장본에 지금 화면을 합쳐 화면에 넣는다. saving=true 면 저장 중(충돌 뒤). 반환 {db, auto, picked, warns, note} · 취소/불가 = null
  async function mergeLatest(mineDb, saving) {
    const s = st.open;
    const { data: row, error } = await sb.from('sk_snapshots').select('*').eq('id', s.id).maybeSingle();
    if (error || !row) { toast('최신 저장본을 읽지 못했습니다' + (error ? ': ' + error.message : ''), 7000); return null; }
    if (row.rev === s.rev) { st.newer = null; renderBar(); return saving ? null : { db: mineDb, auto: 0, picked: 0, warns: [], note: '', same: true }; }
    busy('최신 저장본 받는 중…');
    let th;
    try { th = await fetchSnapDb(row); } finally { busy(null); }
    const why = cannotMerge(st.base, mineDb, th);
    if (why) {
      const go = await ask('합칠 수 없습니다', '<p>' + esc(why) + '.</p><p class="hint">' + (saving ? '덮어쓰지 않았습니다. 「확인」을 누르면 지금 작업을 새 버전으로 따로 저장합니다.' : '지금 화면은 그대로입니다. 「확인」을 누르면 지금 작업을 새 버전으로 따로 저장합니다.') + '</p>');
      if (go) setTimeout(() => saveFromEngine(true), 0);
      return null;
    }
    const Bc = st.base.core, Mc = mcore(mineDb), Tc = mcore(th);
    let res = MG.merge(Bc, Mc, Tc);
    const who = (st.newer && st.newer.rev === row.rev && st.newer.name) || (row.last_saved_by && st.me && row.last_saved_by === st.me.email ? '내 다른 창' : row.last_saved_name || row.last_saved_by || '');
    let choice = {};
    if (res.conflicts.length) {
      choice = await askConflicts(res, row, who, saving);
      if (!choice) { toast(saving ? '저장하지 않았습니다.' : '반영하지 않았습니다.'); return null; }
      res = MG.merge(Bc, Mc, Tc, choice);
    }
    busy('합친 값으로 다시 계산하는 중…');
    try {
      const win = st.mounted.win;
      // 화면 위치는 차년도(본체) 자료의 것으로(중장기 화면이면 그 기간 ym 2028-12 등이 본체에 들어가면 안 된다). 합친 뒤엔 차년도 화면으로 돌아온다
      const view = E.inMain(win, () => { const S = engS(win) || {}, v = {}; MERGE_VIEW.forEach((k) => { if (S[k] !== undefined) v[k] = JSON.parse(JSON.stringify(S[k])); else if (mineDb.payload[k] !== undefined) v[k] = mineDb.payload[k]; }); return v; });
      const mdb = Object.assign({}, mineDb, { payload: Object.assign({}, res.result.payload, view), confirmed: res.result.confirmed, plan: res.result.plan });
      delete mdb.verify; // 합친 자료는 저장된 손익 숫자가 없으므로 재현 확인 창을 띄우지 않는다(새로 계산)
      st.mounted.bridge.applyDb(mdb);
      quietVerify(win, { diffs: [], skipped: [] });
      const S2 = engS(win); if (S2) MG.stamp(S2, false);
      const full = Object.assign(st.mounted.bridge.buildDb(), await B.extras(win));
      if (B.isBiz(win)) full.linkSonik = st.link || null;
      st.base = baseOf(th, row.rev); st.newer = null;
      st.conf0 = confStr(th.confirmed); // 확정 자료 비교 기준 = 받은 최신 저장본(남이 고친 확정 칸은 내 저장 때 다시 묻지 않는다)
      st.open = Object.assign({}, st.open, { rev: row.rev, storage_path: row.storage_path, size_bytes: row.size_bytes, updated_at: row.updated_at, engine_ver: row.engine_ver });
      const picked = Object.values(choice).filter((v) => v === 't').length;
      const note = (who ? who + (who === '내 다른 창' ? ' ' : '님 ') : '') + fmtT(row.updated_at) + ' 저장본과 합침 · 상대 ' + res.stats.theirs + '칸 · 내 ' + res.stats.mine + '칸'
        + (res.conflicts.length ? ' · 물은 칸 ' + res.conflicts.length + '(상대 값 ' + picked + ')' : '') + (res.warns.length ? ' · 확인 필요 ' + res.warns.length : '');
      renderBar();
      return { db: full, auto: res.stats.theirs, picked, warns: res.warns, note, mineN: res.stats.mine };
    } catch (e) {
      toast('합친 값을 넣지 못했습니다: ' + (e.message || e) + ' — 저장하지 않았습니다. 「새 버전으로 저장」을 쓰세요.', 9000);
      return null;
    } finally { busy(null); }
  }
  // 둘 다 다르게 바꾼 칸: 한 창에 표로(위치 · 내 값 · 상대 값). 반환 {key:'m'|'t'} · 취소 = null
  async function askConflicts(res, row, who, saving) {
    const cs = res.conflicts;
    const rows = cs.map((c, i) => '<tr><td class="memo">' + esc(MG.label(c)) + (c.kind === 'row' ? ' <span class="hint">(행)</span>' : '') + '</td>'
      + '<td><label class="mgpick"><input type="radio" name="mg' + i + '" value="m" checked> ' + esc(MG.show(c.mine)) + '</label></td>'
      + '<td><label class="mgpick"><input type="radio" name="mg' + i + '" value="t"> ' + esc(MG.show(c.theirs)) + '</label></td></tr>').join('');
    const p = ask(saving ? '저장 전에 합치기 — 고를 칸 ' + cs.length + '개' : '최신 저장본 반영 — 고를 칸 ' + cs.length + '개',
      '<p>' + esc((who ? who + (who === '내 다른 창' ? '에서 ' : '님이 ') : '그사이 ') + fmtT(row.updated_at) + '에 저장한 판이 있습니다.') + ' 아래 칸은 양쪽이 다른 값으로 고쳤습니다. 남길 값을 고르세요. 나머지 칸(상대 ' + res.stats.theirs + '칸 · 내 ' + res.stats.mine + '칸 중 겹치지 않는 것)은 자동으로 합칩니다.</p>'
      + '<div class="row"><button id="mgAllM" type="button">모두 내 값</button><button id="mgAllT" type="button">모두 상대 값</button></div>'
      + '<div class="mgwrap"><table class="grid mg"><thead><tr><th>위치</th><th>내 값</th><th>상대 값</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      + '<p class="hint">취소하면 아무것도 ' + (saving ? '저장하지' : '바꾸지') + ' 않습니다.</p>');
    const all = (v) => $('mBody').querySelectorAll('input[type=radio][value=' + v + ']').forEach((x) => { x.checked = true; });
    $('mgAllM').onclick = () => all('m'); $('mgAllT').onclick = () => all('t');
    const tb = $('mBody').querySelector('table.mg tbody'); if (tb) labelGrid(tb);
    if (!(await p)) return null;
    const out = {}; // 창은 닫혀도 내용은 다음 창 전까지 남아 있다
    cs.forEach((c, i) => { const x = $('mBody').querySelector('input[name=mg' + i + ']:checked'); out[c.key] = x ? x.value : 'm'; });
    return out;
  }
  function showWarns(ws) {
    const li = ws.slice(0, 30).map((w) => '<li>' + esc(MG.label({ path: w.path, row: w.row })) + (w.kind === 'added' ? ' — 양쪽에서 행을 더함' : ' — 같은 행의 다른 칸을 양쪽이 고침') + '</li>').join('');
    ask('확인 필요 ' + ws.length + '곳', '<p>자동으로 합쳤지만 한 번 보시면 좋은 곳입니다.</p><ul>' + li + '</ul>' + (ws.length > 30 ? '<p class="hint">외 ' + (ws.length - 30) + '곳</p>' : ''));
  }
  // 「⤵ 반영」: 저장하지 않고 최신 저장본을 지금 화면에 합친다(내가 바꾼 칸은 그대로 남고 저장 전 상태)
  async function applyLatest() {
    if (!st.mounted || !st.open || saveFromEngine.busy) return;
    saveFromEngine.busy = true;
    try {
      const mine = st.mounted.bridge.buildDb();
      const m = await mergeLatest(mine, false);
      if (!m) return;
      if (m.same) { toast('이미 최신 저장본입니다.'); return; }
      log('merge_web', st.open.id, 'rev=' + st.open.rev + ' ' + m.note);
      if (!m.mineN) markClean(0); // 내가 바꾼 게 없으면 지금 화면 = 최신 저장본
      toast('최신 저장본을 반영했습니다. ' + m.note + (m.mineN ? ' — 내 수정은 아직 저장 전입니다.' : ''), 8000);
      if (m.warns.length) showWarns(m.warns);
    } finally { saveFromEngine.busy = false; busy(null); }
  }
  // 함께 여는 사람·저장 알림: 저장본마다 실시간 통로 하나(같이 연 사람 이름, 저장하면 판 번호를 알림). 통로가 막혀도 1분마다 판 번호를 본다
  const PRES = { ch: null, timer: null, tab: Math.random().toString(36).slice(2, 8) };
  function presStart(s) {
    presStop();
    if (!s || !s.id || s.preview || s.backupOf || !st.me) return;
    const id = s.id;
    try {
      const ch = sb.channel('sk-snap-' + id, { config: { presence: { key: st.me.email + '#' + PRES.tab }, broadcast: { self: false } } });
      ch.on('presence', { event: 'sync' }, () => {
        if (PRES.ch !== ch) return;
        const ps = ch.presenceState(), names = [];
        Object.keys(ps).forEach((k) => { if (k === st.me.email + '#' + PRES.tab) return; const p = (ps[k] || [])[0] || {}; const n = p.email === st.me.email ? '내 다른 창' : (p.name || p.email || '?'); if (names.indexOf(n) < 0) names.push(n); });
        st.peers = names; renderBar();
      }).on('broadcast', { event: 'saved' }, (m) => { if (PRES.ch === ch && st.open && st.open.id === id) onNewer(m.payload || {}); });
      ch.subscribe((stt) => { if (stt === 'SUBSCRIBED') ch.track({ name: st.me.name || st.me.email, email: st.me.email, at: Date.now() }); });
      PRES.ch = ch;
    } catch (_) { PRES.ch = null; }
    PRES.timer = setInterval(() => pollRev(id), 60000);
  }
  function presStop() {
    clearInterval(PRES.timer); PRES.timer = null;
    const ch = PRES.ch; PRES.ch = null;
    if (ch) { try { sb.removeChannel(ch); } catch (_) { /* 무시 */ } }
  }
  function presSaved() {
    try { if (PRES.ch) PRES.ch.send({ type: 'broadcast', event: 'saved', payload: { rev: st.open.rev, name: st.me.name || st.me.email, email: st.me.email, tab: PRES.tab, at: new Date().toISOString() } }); } catch (_) { /* 무시 */ }
  }
  async function pollRev(id) {
    if (document.hidden || !st.open || st.open.id !== id) return;
    try {
      const pv = st.prevSrc && st.prevSrc.id !== id ? st.prevSrc.id : null; // 사업계획이면 연동 손익추정 판 번호도 같은 요청으로 본다
      const { data: rows } = await (pv ? sb.from('sk_snapshots').select('*').in('id', [id, pv]) : sb.from('sk_snapshots').select('*').eq('id', id));
      const who = (r) => ({ rev: r.rev, at: r.updated_at, email: r.last_saved_by || '', name: r.last_saved_name || r.last_saved_by || '' });
      (rows || []).forEach((data) => {
        if (data.id === id && st.open && st.open.id === id && data.rev > st.open.rev) onNewer(who(data));
        else if (pv && data.id === pv) onPrevNewer(pv, who(data));
      });
    } catch (_) { /* 다음 번에 */ }
  }
  function onNewer(p) {
    if (!st.open || !(p.rev > st.open.rev) || (st.newer && st.newer.rev >= p.rev)) return;
    const name = p.email && st.me && p.email === st.me.email ? '내 다른 창' : (p.name || '');
    st.newer = { rev: p.rev, name, at: p.at || null };
    renderBar();
    toast((name ? name + (name === '내 다른 창' ? '에서 ' : '님이 ') : '다른 창이나 다른 사람이 ') + (p.at ? fmtT(p.at) + '에 ' : '') + '이 ' + KIND(st.open) + (KIND(st.open) === '사업계획' ? '을' : '를') + ' 저장했습니다. 「⤵ 반영」을 누르면 지금 화면에 합칩니다(저장할 때도 자동으로 합칩니다).', 9000);
  }
  async function leaveOk() {
    const draft = RQ.items.length ? ' 접수하지 않은 수정요청 항목 ' + RQ.items.length + '개도 사라집니다.' : '';
    if (!draft && st.cleanSig && st.mounted && dataSig() === st.cleanSig) return true;
    return !(canWrite() || draft) || await ask('목록으로', '<p>저장하지 않은 작업은 사라집니다.' + draft + ' 목록으로 갈까요?</p>');
  }
  // 목록으로: 엔진에서 쌓인 브라우저 기록만큼 되돌아가 목록 자리로 간다(그래야 앞으로·뒤로가 꼬이지 않는다).
  // 엔진 안에서 주소 조각(#)이 바뀌어 기록이 더 쌓였거나 되돌아가기가 안 끝나도 반드시 목록으로 간다(hong 11-10 「간헐적으로 목록으로 무반응」)
  function finishLeave() {
    clearTimeout(NAV.leaveT); NAV.leaveT = null; NAV.leaving = false; NAV.depth = 0;
    try { history.replaceState({ sk: 'list' }, ''); } catch (_) { /* 무시 */ }
    loadList();
  }
  $('btnBack').onclick = async () => {
    if (NAV.leaving) return finishLeave(); // 되돌아가는 중에 또 누르면 바로 목록
    if (!(await leaveOk())) return;
    if (NAV.depth <= 0) return finishLeave();
    NAV.leaving = true; navStop(); // 되돌아가는 동안 메뉴 기록을 새로 쌓지 않는다
    NAV.leaveT = setTimeout(() => { if (NAV.leaving) finishLeave(); }, 800);
    history.go(-NAV.depth);
  };

  // ── 브라우저 뒤로·앞으로 = 엔진 안에서 직전·직후 메뉴로 ──
  // 엔진 메뉴(구역·사업장·메뉴·서브탭)가 바뀔 때마다 기록을 하나 쌓고, 뒤로·앞으로 하면 그 메뉴로 되돌린다.
  // 처음 연 메뉴에서 더 뒤로 가면 목록으로(저장 안 한 작업 확인). 월 이동은 기록하지 않는다
  const NAV = { timer: null, key: '', depth: 0, restoring: false, leaving: false, leaveT: null };
  function engLoc(win) {
    try { return win.eval('(function(){var s=S;return {zone:s._zone||"",site:s.site||"",menu:s.menu||"",sub:(s._sub&&s._sub[s.menu])||""};})()'); } catch (_) { return null; }
  }
  const locKey = (l) => l ? [l.zone, l.site, l.menu, l.sub].join('|') : '';
  function navPush(l) { NAV.depth++; NAV.key = locKey(l); history.pushState({ sk: 'eng', i: NAV.depth, loc: l }, ''); }
  function navStart() { navStop(); clearTimeout(NAV.leaveT); NAV.leaving = false; NAV.depth = 0; guardHash(st.mounted.win); navPush(engLoc(st.mounted.win)); NAV.timer = setInterval(navPoll, 400); }
  // 엔진의 <a href="#"> 는 이동용이 아니다: 기본 동작(맨 위로·브라우저 기록 한 칸)만 막고 엔진의 클릭 처리는 그대로 둔다
  function guardHash(win) {
    try {
      const d = win.document; if (d.__skHashGuard) return; d.__skHashGuard = true;
      d.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[href="#"]'); if (a) e.preventDefault(); }, true);
    } catch (_) { /* 엔진 구조가 다르면 그대로 둔다 */ }
  }
  function navStop() { clearInterval(NAV.timer); NAV.timer = null; }
  function navPoll() {
    if (!st.mounted || NAV.restoring) return;
    const l = engLoc(st.mounted.win);
    if (l && l.menu && locKey(l) !== NAV.key) navPush(l);
  }
  function navGo(l) {
    const w = st.mounted.win, cur = () => engLoc(w) || {};
    NAV.restoring = true;
    try {
      if (l.zone && cur().zone !== l.zone && typeof w.switchZone === 'function') w.switchZone(l.zone);
      if (l.site && cur().site !== l.site && typeof w.switchSite === 'function') w.switchSite(l.site);
      if (l.menu && cur().menu !== l.menu && typeof w.switchMenu === 'function') w.switchMenu(l.menu);
      if (l.sub && cur().sub !== l.sub && typeof w.switchSub === 'function') w.switchSub(l.menu, l.sub);
    } catch (_) { /* 엔진이 막으면 지금 메뉴에 둔다 */ }
    NAV.key = locKey(cur()); NAV.restoring = false;
  }
  window.addEventListener('popstate', async (e) => {
    const s = e.state || {}, inEngine = !$('vEngine').hidden && !!st.mounted;
    if (s.sk === 'eng') {
      if (inEngine && NAV.leaving) { finishLeave(); return; } // 엔진 안 기록 때문에 목록 자리까지 못 갔다: 여기서 끝낸다
      if (inEngine) { NAV.depth = s.i || 1; navGo(s.loc || {}); }
      else if (!inEngine) history.replaceState({ sk: 'list' }, '');
      return;
    }
    if (!inEngine) return;
    if (NAV.leaving || await leaveOk()) finishLeave();
    else navPush(engLoc(st.mounted.win)); // 취소: 엔진에 그대로 있고 기록을 다시 쌓는다
  });
  history.replaceState({ sk: 'list' }, '');
  window.addEventListener('beforeunload', (e) => { if (!$('vEngine').hidden && canWrite()) { e.preventDefault(); e.returnValue = ''; } });

  // ── 수정요청 모드 ─────────────────────────────────
  const RQ = window.SonikRequest.create({ onChange: () => renderRqCur() });
  const RQK = window.SonikRequest;
  function rqOpen() {
    if (!st.mounted) return;
    $('rqPanel').hidden = false; RQ.start(st.mounted.win); setRqMode('cell'); renderRqItems();
  }
  function rqClose(discard) {
    if (RQ.on) RQ.stop();
    $('rqPanel').hidden = true;
    if (discard) { RQ.reset(); $('rqTitle').value = $('rqBody').value = ''; $('rqKind').value = '기타'; renderRqItems(); }
  }
  $('btnReq').onclick = () => { if ($('rqPanel').hidden) rqOpen(); else rqClose(false); };
  $('rqClose').onclick = () => rqClose(false);
  const RQ_HINT = {
    cell: '표의 셀을 <b>클릭</b>하거나 <b>끌어서</b> 고르세요. Shift+클릭 범위, Ctrl+클릭 추가·빼기, Esc 선택 해제. 메뉴·탭은 그대로 옮겨 다닐 수 있습니다.',
    area: '셀로 고를 수 없는 곳(그래프·카드·안내문 등)은 화면을 <b>끌어서 사각형</b>으로 지정하세요. 이 동안에는 메뉴가 눌리지 않으니, 메뉴를 옮기려면 「셀 고르기」로 돌아가세요. 태블릿·휴대폰은 손가락으로 끌면 되고, 이 동안 화면이 밀리지 않으니 위치를 옮기려면 「셀 고르기」에서 스크롤한 뒤 다시 오세요.',
  };
  function setRqMode(m) {
    RQ.setMode(m);
    $('rqMode').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.getAttribute('data-m') === RQ.mode));
    $('rqHint').innerHTML = RQ_HINT[RQ.mode]; renderRqCur();
  }
  $('rqMode').querySelectorAll('button').forEach((b) => { b.onclick = () => setRqMode(b.getAttribute('data-m')); });
  const textsHtml = (t) => (t && t.length ? '<ul class="rq-texts">' + t.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '');
  function renderRqCur() {
    const box = $('rqCur');
    if (RQ.on && RQ.mode === 'area') {
      const a = RQ.currentArea();
      if (!a) { box.innerHTML = '<span class="hint">지정한 영역이 없습니다. 화면에서 끌어 사각형을 그리세요.</span>'; return; }
      const note = ($('rqItemNote') || {}).value || '';
      box.innerHTML = '<div class="loc">' + esc(RQK.locText(a.loc)) + '</div>'
        + (a.busy ? '<p class="hint">캡처 중…</p>' : a.image ? '<img src="' + a.image + '" alt="영역 캡처">' : '<p class="hint">캡처 실패: ' + esc(a.imageError || '') + '</p>')
        + (a.texts.length ? '<div class="hint">영역 안 글자 ' + a.texts.length + '줄</div>' + textsHtml(a.texts) : '')
        + '<textarea id="rqItemNote" placeholder="이 영역에 대한 설명(무엇이 어떻게 되어야 하는지)"></textarea>'
        + '<div class="row"><button id="rqTake" class="pri"' + (a.busy ? ' disabled' : '') + '>이 영역 담기</button><button id="rqClear">다시 지정</button></div>';
      $('rqItemNote').value = note;
      $('rqTake').onclick = rqTake; $('rqClear').onclick = () => RQ.clearSel();
      return;
    }
    const cur = RQ.on ? RQ.current() : null;
    if (!cur) { box.innerHTML = '<span class="hint">고른 셀이 없습니다.</span>'; return; }
    const many = cur.cells.length > 20;
    box.innerHTML = '<div class="loc">' + esc(RQK.locText(cur.loc)) + '</div>'
      + (many ? '<p>' + cur.cells.length + '개 셀 (' + esc(cur.cells[0].row) + ' ~ ' + esc(cur.cells[cur.cells.length - 1].row) + ')</p>'
        : '<table class="rq-cells">' + cur.cells.map((c, i) => '<tr><td>' + esc(c.row || ('행 ' + (c.r + 1))) + '<br><span class="hint">' + esc(c.col || ('열 ' + (c.c + 1))) + '</span></td><td class="v">' + esc(c.value) + '</td><td><input data-note="' + i + '" placeholder="기대값·메모"></td></tr>').join('') + '</table>')
      + '<textarea id="rqItemNote" placeholder="이 부분에 대한 설명(선택)"></textarea>'
      + '<div class="row"><button id="rqTake" class="pri">이 부분 담기</button><button id="rqClear">선택 해제</button></div>';
    $('rqTake').onclick = rqTake; $('rqClear').onclick = () => RQ.clearSel();
  }
  async function rqTake() {
    const notes = Array.from($('rqCur').querySelectorAll('[data-note]')).map((x) => x.value.trim());
    const itemNote = ($('rqItemNote') || {}).value || '';
    busy('화면 캡처 중…');
    try { const it = await RQ.take(notes, itemNote.trim()); if (it.imageError) toast('캡처는 실패했고 표 내용만 담았습니다: ' + it.imageError, 6000); }
    catch (e) { toast(e.message, 6000); }
    busy(null); renderRqItems();
    if (!$('rqTitle').value && RQ.items[0]) { const L = RQ.items[0].loc; $('rqTitle').value = [L.menu, L.table].filter(Boolean).join(' · ').slice(0, 60); }
  }
  function itemHtml(it, i, removable) {
    const notes = (it.cells || []).filter((c) => c.note).map((c) => '<li>' + esc(c.row) + ' / ' + esc(c.col) + ': <b>' + esc(c.value) + '</b> → ' + esc(c.note) + '</li>').join('');
    return '<div class="rq-item"><div class="row between"><b>항목 ' + (i + 1) + '</b>' + (removable ? '<button data-rm="' + i + '">빼기</button>' : '') + '</div>'
      + '<div class="loc">' + esc(RQK.locText(it.loc || {})) + (it.kind === 'area' ? ' · 영역 지정' : ' · 셀 ' + (it.cells || []).length + '개') + '</div>'
      + (notes ? '<ul>' + notes + '</ul>' : '') + (it.note ? '<p>' + esc(it.note) + '</p>' : '')
      + (!removable && it.kind === 'area' ? textsHtml(it.texts) : '')
      + (it.image ? '<img src="' + it.image + '" alt="화면 캡처">' : '') + '</div>';
  }
  function renderRqItems() {
    $('rqCount').textContent = RQ.items.length ? RQ.items.length + '개' : '';
    $('rqItems').innerHTML = RQ.items.length ? RQ.items.map((it, i) => itemHtml(it, i, true)).join('') : '<p class="hint">셀을 고르거나 영역을 끌어 지정한 뒤 「담기」를 누르면 여기에 쌓입니다. 여러 메뉴에서 담을 수 있습니다.</p>';
    $('rqItems').querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { RQ.remove(+b.getAttribute('data-rm')); renderRqItems(); }; });
  }
  function rqDraft() {
    const s = st.open || {};
    return { title: $('rqTitle').value.trim(), kind: $('rqKind').value, body: $('rqBody').value.trim(), items: RQ.items,
      snapshot_id: s.backupOf || s.id || null, base_ym: s.base_ym || null, engine_ver: st.engine ? st.engine.ver : null,
      author_email: st.me.email, author_name: st.me.name || '', created_at: new Date().toISOString() };
  }
  async function downloadXlsx(req) {
    busy('엑셀 만드는 중…');
    try {
      const blob = await RQK.toXlsx(req);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = '수정요청_' + (req.id ? '#' + req.id + '_' : '') + (req.title || '').replace(/[\\/:*?"<>|]/g, '').slice(0, 40) + '.xlsx';
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) { toast('엑셀을 만들지 못했습니다: ' + e.message, 7000); }
    busy(null);
  }
  $('rqXlsx').onclick = () => { if (!RQ.items.length) { toast('담은 항목이 없습니다.'); return; } downloadXlsx(rqDraft()); };
  $('rqSubmit').onclick = async () => {
    const d = rqDraft();
    if (!d.items.length && !d.body) { toast('셀을 하나 이상 담거나 설명을 적어 주세요.'); return; }
    if (!d.title) { toast('제목을 적어 주세요.'); $('rqTitle').focus(); return; }
    busy('접수하는 중…');
    try {
      const { data, error } = await sb.from('sk_requests').insert({ title: d.title, kind: d.kind, body: d.body, items: d.items, snapshot_id: d.snapshot_id,
        base_ym: d.base_ym, engine_ver: d.engine_ver, author_email: d.author_email, author_name: d.author_name }).select('id').single();
      if (error) throw new Error(error.message);
      log('request', d.snapshot_id, '#' + data.id);
      RQ.reset(); $('rqTitle').value = $('rqBody').value = ''; $('rqKind').value = '기타'; renderRqItems();
      toast(st.me.role === 'admin' ? '수정요청 #' + data.id + '을(를) 접수했습니다. 💬 챗봇으로 Claude에게 넘겼습니다.' : '수정요청 #' + data.id + '을(를) 올렸습니다. 관리자가 승인하면 Claude에게 넘어가 작업이 시작됩니다.', 7000);
    } catch (e) { toast('접수 실패: ' + e.message, 8000); }
    busy(null);
  };

  // ── 챗봇 답의 수정요청 초안 올리기(hong 11/04) ── 챗봇이 만든 초안을 담당자가 확인·고쳐서 「올리기」를 눌러야 접수된다.
  // 기준 자료 = 질문할 때 열려 있던 추정자료(질문 ctx), 없으면 지금 열린 자료. 담당자 요청은 DB 트리거가 승인대기로 바꾼다.
  async function fileChatDraft(d) {
    const q = d.question || {}, o = st.open || {};
    const snap = q.snap_id || o.backupOf || o.id || null, memo = q.memo || o.memo || o.base_ym || '';
    const html = '<label class="cd">제목<input id="cdTitle" maxlength="80"></label>'
      + '<label class="cd">구분<select id="cdKind">' + ['계산', '표시·서식', '기능 추가', '기타'].map((k) => '<option>' + k + '</option>').join('') + '</select></label>'
      + '<label class="cd">내용<textarea id="cdBody" rows="7"></textarea></label>'
      + '<p class="hint">' + (memo || q.loc ? '기준 자료: ' + esc([memo, q.loc].filter(Boolean).join(' · ')) + '<br>' : '')
      + (st.me.role === 'admin' ? '올리면 바로 접수되어 Claude에게 넘어갑니다.' : '올리면 관리자가 승인한 뒤 Claude가 작업합니다.') + ' 화면 셀·영역을 붙이려면 자료를 열고 「✏️ 수정요청」을 쓰세요.</p>';
    const p = ask('📝 챗봇 초안으로 수정요청 올리기', html);
    $('mOk').textContent = '올리기';
    $('cdTitle').value = d.title || ''; $('cdKind').value = d.kind || '기타'; $('cdBody').value = d.body || '';
    const ok = await p; $('mOk').textContent = '확인';
    if (!ok) return null;
    const title = ($('cdTitle').value || '').trim() || '챗봇에서 올린 요청', body = ($('cdBody').value || '').trim();
    const src = '\n\n— 챗봇 대화 #' + d.chat_id + '에서 올림' + (q.body ? '\n질문: ' + String(q.body).replace(/\s+/g, ' ').slice(0, 300) : '');
    busy('올리는 중…');
    try {
      const { data, error } = await sb.from('sk_requests').insert({ title, kind: $('cdKind').value || '기타', body: body + src, items: [], snapshot_id: snap,
        base_ym: q.base_ym || o.base_ym || null, engine_ver: q.engine_ver || (st.engine ? st.engine.ver : null), author_email: st.me.email, author_name: st.me.name || '', chat_id: d.chat_id }).select('id').single();
      if (error) throw new Error(error.message);
      log('request', snap, '#' + data.id + ' (챗봇 #' + d.chat_id + ')');
      busy(null);
      toast(st.me.role === 'admin' ? '수정요청 #' + data.id + '을(를) 접수했습니다. Claude에게 넘겼습니다.' : '수정요청 #' + data.id + '을(를) 올렸습니다. 관리자가 승인하면 작업이 시작됩니다.', 7000);
      try { loadRequests(); } catch (_) { /* 목록이 없는 화면 */ }
      return data.id;
    } catch (e) { busy(null); toast('올리기 실패: ' + e.message, 8000); return null; }
  }
  if (window.SonikChannel && window.SonikChannel.setDraftHandler) window.SonikChannel.setDraftHandler(fileChatDraft);

  // ── 수정 엔진 올리기(hong 11/03) ── 담당자가 직접 고친 엔진(빈 엔진)을 수정요청으로 올린다.
  // 실데이터 블록이 있으면 거부, 바탕 버전(SYS_CHANGELOG 첫 제목)과 웹 최신 엔진 대비 바뀐 줄 수를 기록한다.
  // 파일은 챗봇 첨부와 같은 비공개 저장소(sonik-channel, 담당자는 member/<이메일>/ 아래)에 gzip 으로 둔다
  const CH_BUCKET = 'sonik-channel';
  const chFolder = () => st.me.role === 'admin' ? 'hong' : 'member/' + String(st.me.email).toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  function lineDiff(a, b) { // 순서 무시, 줄 묶음 차이(대략적인 규모만)
    const cnt = new Map();
    for (const l of a.split('\n')) cnt.set(l, (cnt.get(l) || 0) + 1);
    let add = 0;
    for (const l of b.split('\n')) { const n = cnt.get(l) || 0; if (n) cnt.set(l, n - 1); else add++; }
    let del = 0; cnt.forEach((n) => { del += n; });
    return { add, del };
  }
  $('btnEngDl2').onclick = downloadEngine;
  $('btnEngUp').onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.html,text/html';
    inp.onchange = () => { if (inp.files[0]) submitEngine(inp.files[0]); };
    inp.click();
  };
  async function submitEngine(f) {
    busy('엔진 파일 확인 중…');
    let html, chk, sha, diff = null, same = false;
    try {
      html = await f.text();
      chk = E.checkEmptyEngine(html);
      chk.bridge = html.indexOf('__sonikWebBridge') >= 0;
      chk.errs = chk.errs.filter((e) => !/웹 연결 엔진/.test(e)); // 오프라인 운영본에서 고친 엔진도 받는다(웹 미리보기만 안 됨)
      sha = await E.sha256(html);
      if (!chk.errs.length && st.engine) {
        const base = await getEngineHtml();
        same = sha === st.engine.sha256;
        if (sameBase(chk.ver) === sameBase(st.engine.ver)) diff = lineDiff(base, html);
      }
    } catch (e) { busy(null); toast('파일을 읽지 못했습니다: ' + e.message, 8000); return; }
    busy(null);
    if (chk.errs.length) { toast('올릴 수 없습니다: ' + chk.errs.join(' / '), 9000); return; }
    if (same) { toast('웹 최신 엔진과 똑같은 파일입니다. 고친 파일인지 확인하세요.', 7000); return; }
    const old = st.engine && sameBase(chk.ver) !== sameBase(st.engine.ver);
    const go = await ask('수정 엔진 올리기', '<div class="eng-sub"><b>' + esc(f.name) + '</b> · ' + Math.round(html.length / 1048576 * 10) / 10 + 'MB · 데이터 없음<br>'
      + '바탕 버전 <b>' + esc(chk.ver || '알 수 없음') + '</b>' + (st.engine ? ' · 웹 최신 ' + esc(st.engine.ver) : '')
      + (old ? '<br><span class="bad">바탕 버전이 웹 최신과 다릅니다. 병합이 어려울 수 있으니 가능하면 「최신 엔진 받기」 파일에서 다시 고쳐 주세요.</span>' : '')
      + (diff ? '<br>최신 엔진 대비 바뀐 줄: 추가 ' + diff.add + ' · 삭제 ' + diff.del : '')
      + (chk.bridge ? '' : '<br><span class="hint">웹 연결 통로가 없는 오프라인 엔진이라 웹 미리보기는 안 됩니다(병합은 됩니다).</span>') + '</div>'
      + '<label>제목<input id="esTitle" maxlength="80" placeholder="예: 차이분석 신규 화면 1차"></label>'
      + '<label>무엇을 바꿨는지(메뉴·계산·화면)<textarea id="esBody" rows="5"></textarea></label>');
    if (!go) return;
    const title = (($('esTitle') || {}).value || '').trim() || ('수정 엔진 ' + (chk.ver || '') + ' · ' + f.name).slice(0, 80);
    const body = (($('esBody') || {}).value || '').trim();
    busy('엔진 올리는 중…');
    try {
      const gz = await E.gzip(html);
      const path = chFolder() + '/eng_' + new Date().toISOString().replace(/[-:.TZ]/g, '') + '_' + sha.slice(0, 8) + '.html.gz';
      const up = await sb.storage.from(CH_BUCKET).upload(path, gz, { contentType: 'application/gzip' });
      if (up.error) throw new Error(up.error.message);
      const item = { kind: 'engine', path, name: f.name, size: html.length, gz_size: gz.size, sha256: sha, base_ver: chk.ver, web_ver: st.engine ? st.engine.ver : null, bridge: chk.bridge, diff, old_base: !!old };
      const { data, error } = await sb.from('sk_requests').insert({ title, kind: '수정 엔진', body, items: [item], engine_ver: chk.ver,
        author_email: st.me.email, author_name: st.me.name || '' }).select('id').single();
      if (error) throw new Error(error.message);
      log('request_engine', null, '#' + data.id + ' ' + chk.ver + ' ' + sha.slice(0, 8));
      toast(st.me.role === 'admin' ? '수정 엔진 요청 #' + data.id + '을(를) 접수했습니다.' : '수정 엔진 요청 #' + data.id + '을(를) 올렸습니다. 관리자가 확인·승인하면 다음 운영본에 병합합니다.', 7000);
      loadRequests();
    } catch (e) { toast('올리기 실패: ' + e.message, 8000); }
    busy(null);
  }
  function engineItemHtml(it, rid) {
    const admin = st.me && st.me.role === 'admin';
    return '<div class="rq-item eng-sub"><b>🧩 수정 엔진</b> · ' + esc(it.name) + ' · ' + Math.round((it.size || 0) / 1048576 * 10) / 10 + 'MB<br>'
      + '바탕 버전 <b>' + esc(it.base_ver || '?') + '</b>' + (it.web_ver ? ' (올릴 때 웹 최신 ' + esc(it.web_ver) + ')' : '')
      + (it.old_base ? ' <span class="bad">· 옛 바탕</span>' : '') + (it.diff ? '<br>바뀐 줄: 추가 ' + it.diff.add + ' · 삭제 ' + it.diff.del : '')
      + '<div class="row" style="margin-top:6px"><button data-engdl="' + rid + '">⬇ 이 엔진 받기</button>'
      + (admin && it.bridge ? '<button data-engpv="' + rid + '">🧪 웹 자료로 미리 열기</button>' : '')
      + (admin && !it.bridge ? '<span class="hint">오프라인 엔진이라 웹 미리보기는 안 됩니다.</span>' : '') + '</div></div>';
  }
  async function fetchSubEngine(it) {
    const { data, error } = await sb.storage.from(CH_BUCKET).download(it.path);
    if (error) throw new Error('엔진을 받지 못했습니다: ' + error.message);
    egress(data.size, 'sub engine');
    const html = await E.gunzipToText(data);
    if (it.sha256 && (await E.sha256(html)) !== it.sha256) throw new Error('파일 해시가 기록과 다릅니다');
    return html;
  }
  async function subEngineDl(r) {
    const it = (r.items || []).find((x) => x.kind === 'engine'); if (!it) return;
    busy('엔진 받는 중…');
    try { const html = await fetchSubEngine(it); saveBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), '수정엔진_요청' + r.id + '_' + (it.base_ver || '') + '.html'); }
    catch (e) { toast(e.message, 8000); }
    busy(null);
  }
  // 관리자 미리보기: 웹 자료 하나를 이 수정 엔진으로 연다. 저장은 막는다(st.open.preview)
  async function subEnginePreview(r) {
    const it = (r.items || []).find((x) => x.kind === 'engine'); if (!it) return;
    const list = st.snaps.filter((x) => modeOf(x) === 'sonik');
    if (!list.length) { toast('미리 열 손익추정 자료가 없습니다.'); return; }
    const go = await ask('수정 엔진 미리보기 · 요청 #' + r.id, '<label>열 자료<select id="pvSnap">' + list.map((x) => '<option value="' + x.id + '">' + esc(x.base_ym + ' · ' + (x.memo || '')) + '</option>').join('') + '</select></label>'
      + '<p class="hint">이 수정 엔진으로 자료를 엽니다. 미리보기라 저장은 되지 않습니다. 확인이 끝나면 「목록으로」를 누르세요.</p>');
    if (!go) return;
    const sid = $('pvSnap').value;
    busy('수정 엔진 받는 중…');
    let html;
    try { html = await fetchSubEngine(it); } catch (e) { busy(null); toast(e.message, 8000); return; }
    busy(null);
    $('rqView').hidden = true;
    await openSnap(sid, null, { html, label: '🧪 요청 #' + r.id + ' 수정 엔진 미리보기' });
  }
  // 요청 목록·보기
  // 진행 단계는 사람이 고르지 않는다: Claude·Codex가 일하면서 PC 중계가 stage·progress·working 을 갱신한다
  // 단계는 셋(hong 11/02): 접수 › 작업중 › 완료. DB 값 0 = 접수, 1~3 = 작업중(옛 검토·수정·검증), 4 = 완료(옛 반영)
  const STAGES = ['접수', '작업중', '완료'];
  const stepOf = (stage, status) => status === '완료' || +stage >= 4 ? 2 : +stage >= 1 || status === '보류' ? 1 : 0;
  function stageBar(r, withText) {
    if (r.status === '취소') return '<div class="stg"><span class="tag">접수 취소됨</span></div>';
    if (r.status === '승인대기' || r.status === '반려') {
      const wait = r.status === '승인대기';
      return '<div class="stg"><span class="tag ' + (wait ? 'old' : '') + '">' + (wait ? '⏳ 관리자 승인 대기' : '반려') + '</span>'
        + (wait && st.me && st.me.role === 'admin' && withText ? ' <button data-ok="' + r.id + '" class="pri">승인</button> <button data-no="' + r.id + '">반려</button>' : '') + '</div>';
    }
    const n = stepOf(r.stage, r.status);
    const last = (r.progress || [])[(r.progress || []).length - 1];
    const live = r.working && n < 2 ? '<span class="live">● ' + esc(r.working) + ' 작업 중</span> ' : '';
    return '<div class="stg' + (n === 2 ? ' done' : '') + (live ? ' wk' : '') + '" title="' + esc(STAGES[n]) + '">'
      + '<div class="bar">' + STAGES.map((s, i) => '<span class="' + (i <= n ? 'on' : '') + (i === n ? ' cur' : '') + '">' + s + '</span>').join('') + '</div>'
      + (withText && (live || last) ? '<div class="say">' + live + (last ? esc(last.text).slice(0, 80) : '') + '</div>' : '') + '</div>';
  }
  async function loadRequests() {
    const { data, error } = await sb.from('sk_requests').select('id,title,kind,status,stage,progress,working,author_name,author_email,created_at').order('created_at', { ascending: false }).limit(100);
    if (error) { $('rqRows').innerHTML = '<tr><td colspan="7" class="hint">요청 목록을 읽지 못했습니다: ' + esc(error.message) + '</td></tr>'; return; }
    $('rqRows').innerHTML = (data || []).length ? data.map((r) => '<tr><td>#' + r.id + '</td><td class="memo">' + esc(r.title) + '</td><td>' + esc(r.kind) + '</td><td>' + stageBar(r, true) + '</td><td>'
      + esc(r.author_name || r.author_email) + '</td><td>' + esc(fmtT(r.created_at)) + '</td><td><button data-rv="' + r.id + '">보기</button>' + (canCancel(r) ? ' <button data-cx="' + r.id + '">접수 취소</button>' : '') + (canDelReq(r) ? ' <button class="danger" data-rd="' + r.id + '">삭제</button>' : '') + '</td></tr>').join('')
      : '<tr><td colspan="7" class="hint">아직 접수된 요청이 없습니다.</td></tr>';
    $('rqRows').querySelectorAll('[data-rv]').forEach((b) => { b.onclick = () => viewRequest(+b.getAttribute('data-rv')); });
    $('rqRows').querySelectorAll('[data-rd]').forEach((b) => { b.onclick = () => deleteRequest(+b.getAttribute('data-rd')); });
    $('rqRows').querySelectorAll('[data-cx]').forEach((b) => { b.onclick = () => cancelRequest(+b.getAttribute('data-cx')); });
    $('rqRows').querySelectorAll('[data-ok]').forEach((b) => { b.onclick = () => judgeRequest(+b.getAttribute('data-ok'), true); });
    $('rqRows').querySelectorAll('[data-no]').forEach((b) => { b.onclick = () => judgeRequest(+b.getAttribute('data-no'), false); });
    liveRequests();
  }
  // 접수 취소(hong 11/03): 내 요청(관리자는 모든 요청)이고 아직 완료·반려·취소가 아니면 취소할 수 있다.
  // DB 함수 sk_cancel_request 가 상태를 「취소」로 바꾸고, Claude 앞에 아직 안 넘어간 대기 글도 닫는다
  const canCancel = (r) => !!st.me && (r.author_email === st.me.email || st.me.role === 'admin') && !['완료', '반려', '취소'].includes(r.status) && stepOf(r.stage, r.status) < 2;
  // 수정요청 삭제(hong 11/03): 관리자는 모든 요청, 담당자는 내 요청 중 승인대기·취소·반려만(DB 정책이 다시 확인)
  const canDelReq = (r) => !!st.me && (st.me.role === 'admin' || (r.author_email === st.me.email && ['승인대기', '취소', '반려'].includes(r.status)));
  async function deleteRequest(id) {
    const go = await ask('수정요청 #' + id + ' 삭제', '<p>요청과 진행 기록을 목록에서 지웁니다. <b>되돌릴 수 없습니다.</b></p><p class="hint">진행 중인 요청이면 먼저 「접수 취소」를 권합니다. 이미 만들어진 버전·파일은 그대로 남습니다.</p>');
    if (!go) return;
    // 아직 Claude 가 시작하지 않은 대기 글은 닫는다(삭제한 요청을 처리하지 않게)
    if (st.me.role === 'admin') await sb.from('sk_channel').update({ status: '완료' }).eq('request_id', id).eq('status', '대기');
    const { data, error } = await sb.from('sk_requests').delete().eq('id', id).select('id');
    if (error || !(data || []).length) { toast('삭제하지 못했습니다' + (error ? ': ' + error.message : ' (권한이 없거나 이미 지워진 요청)'), 7000); return; }
    log('request_delete', null, '#' + id);
    if (rqOpenId === id) { $('rqView').hidden = true; rqOpenId = null; }
    toast('수정요청 #' + id + '를 삭제했습니다.');
    loadRequests();
  }
  async function cancelRequest(id) {
    const go = await ask('수정요청 #' + id + ' 접수 취소', '<p>이 요청을 취소합니다. 아직 Claude가 시작하지 않았다면 작업하지 않습니다.</p><p class="hint">이미 작업 중이면 지금 하던 한 번의 답변은 끝까지 진행된 뒤 멈춥니다. 요청 기록은 남습니다.</p>');
    if (!go) return;
    const { data, error } = await sb.rpc('sk_cancel_request', { p_id: id });
    if (error) { toast('접수 취소 실패: ' + error.message, 7000); return; }
    log('request_cancel', null, '#' + id);
    toast('수정요청 #' + id + ' 접수를 취소했습니다.' + (data === 'running' ? ' (지금 하던 답변 하나는 끝까지 진행됩니다)' : ''), 6000);
    loadRequests();
    if (rqOpenId === id && !$('rqView').hidden) viewRequest(id, true);
  }
  // 담당자(관리자가 아닌 사람)가 올린 요청은 승인 대기로 들어온다. 승인하면 접수로 바뀌고 그때 Claude 앞 대기 글이 생긴다(DB 트리거)
  async function judgeRequest(id, ok) {
    const go = await ask(ok ? '수정요청 #' + id + ' 승인' : '수정요청 #' + id + ' 반려', ok
      ? '<p>승인하면 💬 챗봇으로 Claude에게 넘어가 작업이 시작됩니다.</p><p class="hint">여러 요청을 한 버전으로 묶으려면 승인한 뒤 챗봇에서 「#번호·#번호 같이」라고 알려 주세요.</p>'
      : '<p>반려하면 작업하지 않습니다. 요청 기록은 남습니다.</p><label>반려 이유(선택)<textarea id="rjWhy"></textarea></label>');
    if (!go) return;
    const why = ok ? '' : (($('rjWhy') || {}).value || '').trim();
    const { data: r } = await sb.from('sk_requests').select('progress').eq('id', id).single();
    const progress = ((r && r.progress) || []).concat([{ at: new Date().toISOString(), stage: 0, text: '[hong] ' + (ok ? '승인했습니다' : '반려했습니다' + (why ? ': ' + why : '')) }]);
    const { error } = await sb.from('sk_requests').update({ status: ok ? '접수' : '반려', progress, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) { toast((ok ? '승인' : '반려') + ' 실패: ' + error.message, 7000); return; }
    log(ok ? 'request_ok' : 'request_no', null, '#' + id);
    toast('수정요청 #' + id + (ok ? ' 승인 — Claude에게 넘겼습니다.' : ' 반려했습니다.'), 5000);
    loadRequests();
  }
  // 실시간: 요청이 바뀌면(PC 중계가 단계·설명·작업 중 표시를 적으면) 목록과 열린 「보기」를 바로 다시 그린다.
  // Realtime 이 끊겨도 목록 화면에서는 20초마다 한 번 다시 읽는다
  let rqRt = null, rqTimer = null, rqPoll = null, rqOpenId = null;
  function liveRequests() {
    const again = () => { clearTimeout(rqTimer); rqTimer = setTimeout(() => { if (!$('vList').hidden) loadRequests(); if (rqOpenId && !$('rqView').hidden) viewRequest(rqOpenId, true); }, 400); };
    if (!rqRt) {
      try { rqRt = sb.channel('sk_requests_web').on('postgres_changes', { event: '*', schema: 'public', table: 'sk_requests' }, again).subscribe(); } catch (_) { rqRt = null; }
    }
    if (!rqPoll) rqPoll = setInterval(() => { if (!document.hidden && !$('vList').hidden) loadRequests(); }, 20000);
  }
  function excerptHtml(ex) {
    if (!ex || !ex.rows || !ex.rows.length) return '';
    const sel = new Set((ex.sel || []).map((x) => x[0] + ',' + x[1]));
    return '<div style="overflow-x:auto"><table class="ex">' + ex.rows.map((row, i) => '<tr' + (i < (ex.head || 0) ? ' class="h"' : '') + '>' + row.map((v, j) => '<td' + (sel.has(i + ',' + j) ? ' class="sel"' : '') + '>' + esc(v) + '</td>').join('') + '</tr>').join('') + '</table></div>';
  }
  async function viewRequest(id, quiet) {
    if (!quiet) busy('요청 읽는 중…');
    const { data: r, error } = await sb.from('sk_requests').select('*').eq('id', id).single();
    if (!quiet) busy(null);
    rqOpenId = id;
    if (error) { toast(error.message); return; }
    $('rvBody').innerHTML = '<h3>수정요청 #' + r.id + ' · ' + esc(r.title) + '</h3>'
      + '<p class="hint">' + esc(r.kind) + ' · ' + esc(r.author_name || r.author_email) + ' · ' + esc(fmtT(r.created_at)) + ' · 추정자료 ' + esc(r.base_ym || '') + ' / 엔진 ' + esc(r.engine_ver || '') + '</p>'
      + (r.body ? '<p style="white-space:pre-wrap">' + esc(r.body) + '</p>' : '')
      + stageBar(r, false)
      + (canCancel(r) ? '<div class="row"><button id="rvCancel">접수 취소</button></div>' : '')
      + '<h4>진행 기록</h4>' + ((r.progress || []).length
        ? '<ol class="rq-log">' + r.progress.map((p) => '<li><span class="hint">' + esc(fmtT(p.at)) + ' · ' + esc(STAGES[stepOf(p.stage)]) + '</span><div>' + esc(p.text) + '</div></li>').join('') + '</ol>'
        : '<p class="hint">아직 답변이 없습니다. 접수 글이 💬 챗봇으로 Claude에게 넘어갔고, PC 중계가 돌고 있으면 곧 여기에 진행 상황이 적힙니다.</p>')
      + '<h4>요청 내용</h4>'
      + (r.items || []).map((it, i) => it.kind === 'engine' ? engineItemHtml(it, r.id) : itemHtml(it, i, false) + excerptHtml(it.excerpt)).join('');
    $('rqView').hidden = false;
    if ($('rvCancel')) $('rvCancel').onclick = () => cancelRequest(r.id);
    $('rvBody').querySelectorAll('[data-engdl]').forEach((b) => { b.onclick = () => subEngineDl(r); });
    $('rvBody').querySelectorAll('[data-engpv]').forEach((b) => { b.onclick = () => subEnginePreview(r); });
    $('rvClose').onclick = () => { $('rqView').hidden = true; };
    $('rvXlsx').onclick = () => downloadXlsx(r);
  }

  // ── 관리자: 빈 엔진 올리기 ─────────────────────────
  $('upEngine').onchange = async (ev) => {
    const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
    const html = await f.text();
    const chk = E.checkEmptyEngine(html);
    if (!chk.ok) { toast('올릴 수 없습니다: ' + chk.errs.join(' / '), 8000); return; }
    const ok = await ask('빈 엔진 올리기', '<p>' + esc(f.name) + '</p><p>시스템 버전 <b>' + esc(chk.ver) + '</b> · ' + Math.round(html.length / 1048576 * 10) / 10 + 'MB · 데이터 블록 없음</p><p class="hint">올리면 웹에서 여는 엔진이 이 버전으로 바뀝니다. Codex 「통과」를 받은 버전만 올리세요.</p>');
    if (!ok) return;
    busy('엔진 올리는 중…');
    try {
      const sha = await E.sha256(html), path = 'engines/' + chk.ver + '_' + sha.slice(0, 8) + '.html.gz';
      const up = await sb.storage.from(C.bucket).upload(path, await E.gzip(html), { contentType: 'application/gzip', upsert: true });
      if (up.error) throw new Error(up.error.message);
      let r = await sb.from('sk_engines').update({ is_current: false }).eq('is_current', true);
      if (r.error) throw new Error(r.error.message);
      r = await sb.from('sk_engines').upsert({ ver: chk.ver, storage_path: path, size_bytes: html.length, sha256: sha, is_current: true, uploaded_by: st.me.email, uploaded_at: new Date().toISOString(), note: f.name });
      if (r.error) throw new Error(r.error.message);
      log('upload_engine', null, chk.ver + ' ' + sha.slice(0, 8));
      toast('웹 엔진을 ' + chk.ver + '(으)로 바꿨습니다.'); await loadList();
    } catch (e) { toast('엔진 올리기 실패: ' + e.message, 8000); }
    busy(null);
  };

  // ── 관리자: 명단 ──────────────────────────────────
  async function loadMembers() {
    const { data } = await sb.from('sk_members').select('*').order('created_at');
    $('memRows').innerHTML = (data || []).map((m) => '<tr><td>' + esc(m.email) + '</td><td>' + esc(m.name) + '</td><td>'
      + '<select data-role="' + esc(m.email) + '">' + Object.keys(ROLE).map((k) => '<option value="' + k + '"' + (k === m.role ? ' selected' : '') + '>' + ROLE[k] + '</option>').join('') + '</select></td>'
      + '<td>' + (m.email === st.me.email ? '' : '<button data-del="' + esc(m.email) + '">삭제</button>') + '</td></tr>').join('');
    $('memRows').querySelectorAll('[data-role]').forEach((s) => { s.onchange = async () => {
      if (s.getAttribute('data-role') === st.me.email && s.value !== 'admin') { toast('자기 자신의 관리자 권한은 내릴 수 없습니다.'); s.value = 'admin'; return; }
      const r = await sb.from('sk_members').update({ role: s.value }).eq('email', s.getAttribute('data-role'));
      toast(r.error ? r.error.message : '권한을 바꿨습니다.'); }; });
    $('memRows').querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => {
      if (!(await ask('명단에서 삭제', '<p>' + esc(b.getAttribute('data-del')) + ' 을(를) 명단에서 뺄까요?</p>'))) return;
      const r = await sb.from('sk_members').delete().eq('email', b.getAttribute('data-del'));
      toast(r.error ? r.error.message : '삭제했습니다.'); loadMembers(); }; });
  }
  $('btnAddMem').onclick = async () => {
    const email = $('mEmail').value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast('이메일을 확인하세요.'); return; }
    const r = await sb.from('sk_members').insert({ email, name: $('mName').value.trim(), role: $('mRole').value });
    toast(r.error ? r.error.message : '추가했습니다. 그 사람이 같은 이메일로 가입하면 들어올 수 있습니다.');
    $('mEmail').value = $('mName').value = ''; loadMembers();
  };

  sb.auth.onAuthStateChange((ev, ses) => { if (ev === 'SIGNED_OUT') { st.user = st.me = null; } if (ev === 'PASSWORD_RECOVERY') { RECOVERY = true; st.user = ses ? ses.user : st.user; showReset(); } });
  boot();
})();
