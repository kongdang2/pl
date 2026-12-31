// node tests/confirmed-ledger.test.cjs — 공용 확정 원장의 달 떼기·붙이기·지문(confirmed-ledger.js) 단위 시험. 실데이터 없음
const LG = require('../confirmed-ledger.js'), CC = require('../confirmed-check.js'), crypto = require('crypto');
const sha = async (t) => crypto.createHash('sha256').update(t).digest('hex');
let pass = 0, fail = 0; const ok = (c, m, x) => { if (c) pass++; else { fail++; console.log('FAIL', m, x !== undefined ? JSON.stringify(x) : ''); } };
const base = () => ({ onsan: { confirmedPrice: { '2026-01': { mopj: 700 }, '2026-10': { mopj: 800 } } },
  ulsan: { confirmedSales: { '2026-01': { HDPE: { dom: { qty: 13374.825, amt: 18990.06 } } }, '2026-10': { HDPE: { dom: { qty: 9463.525 } } } } }, head: { confirmedCost: {} } });
(async () => {
  const c = base();
  ok(JSON.stringify(LG.month(c, '2026-01')) === JSON.stringify({ onsan: { confirmedPrice: { mopj: 700 } }, ulsan: { confirmedSales: { HDPE: { dom: { qty: 13374.825, amt: 18990.06 } } } } }), '달 떼기');
  ok(JSON.stringify(LG.month(c, '2025-01')) === '{}' && JSON.stringify(LG.months(c)) === '["2026-01","2026-10"]', '없는 달·달 목록');
  ok(JSON.stringify(c) === JSON.stringify(base()), '떼어도 원본 불변');
  // 지문: 빈 자리·이름 순서는 무시, 값이 다르면 다름
  const m = base(); m.ulsan.confirmedSales['2026-01'].HDPE.exp = { qty: 0, amt: 0 }; m.ulsan.confirmedSales['2026-01'].PP = {}; m.head.confirmedCost['2026-01'] = { a: 0 };
  const r = { ulsan: { confirmedSales: { HDPE: { dom: { amt: 18990.06, qty: 13374.825 } } } }, onsan: { confirmedPrice: { mopj: 700 } } };
  const h0 = await LG.hashOf(LG.month(c, '2026-01'), sha);
  ok(h0 === await LG.hashOf(LG.month(m, '2026-01'), sha) && h0 === await LG.hashOf(r, sha), '빈 자리·순서가 달라도 같은 지문');
  m.ulsan.confirmedSales['2026-01'].HDPE.dom.qty = 13000;
  ok(h0 !== await LG.hashOf(LG.month(m, '2026-01'), sha), '값이 다르면 다른 지문');
  ok(await LG.hashOf({}, sha) === await LG.hashOf(LG.month(c, '2025-01'), sha) && await LG.hashOf({}, sha) !== h0, '빈 달의 지문');
  // 달 바꿔 끼우기: 그 달만, 원장에 없는 자료 종류의 그 달은 지움
  const t = base(); LG.setMonth(t, '2026-01', { ulsan: { confirmedSales: { HDPE: { dom: { qty: 1 } } }, confirmedPurchase: { X: { imp: { qty: 2 } } } } });
  ok(t.ulsan.confirmedSales['2026-01'].HDPE.dom.qty === 1 && t.ulsan.confirmedSales['2026-01'].HDPE.dom.amt === undefined && t.ulsan.confirmedPurchase['2026-01'].X.imp.qty === 2 && t.onsan.confirmedPrice['2026-01'] === undefined, '그 달을 원장 값으로', t);
  ok(JSON.stringify(t.ulsan.confirmedSales['2026-10']) === JSON.stringify(base().ulsan.confirmedSales['2026-10']) && t.onsan.confirmedPrice['2026-10'].mopj === 800, '다른 달은 그대로');
  ok(CC.check(LG.month(t, '2026-01'), { ulsan: { confirmedSales: { HDPE: { dom: { qty: 1 } } }, confirmedPurchase: { X: { imp: { qty: 2 } } } } }) === null, '끼운 달 = 원장');
  // 고친 칸만 얹기
  const mine = base(); mine.ulsan.confirmedSales['2026-01'].HDPE.dom.qty = 0; mine.onsan.confirmedPrice['2026-01'].fx = 1400; delete mine.ulsan.confirmedSales['2026-10']; mine.onsan.confirmedPrice['2026-11'] = { mopj: 1 };
  const by = LG.byMonth(CC.diff(base(), mine), '2026-11');
  ok(JSON.stringify(Object.keys(by).sort()) === '["2026-01","2026-10"]', '달별 묶기: 기준월 앞 달만', Object.keys(by));
  const ledJan = { ulsan: { confirmedSales: { HDPE: { dom: { qty: 13374.825, amt: 99 } } } }, onsan: { confirmedPrice: { mopj: 701 } } }; // 원장은 그사이 amt·mopj 가 달라져 있다
  const out = LG.applyCells(JSON.parse(JSON.stringify(ledJan)), by['2026-01']);
  ok(out.ulsan.confirmedSales.HDPE.dom.qty === 0 && out.ulsan.confirmedSales.HDPE.dom.amt === 99 && out.onsan.confirmedPrice.mopj === 701 && out.onsan.confirmedPrice.fx === 1400, '고친 칸만 얹고 원장의 다른 칸은 그대로', out);
  const out10 = LG.applyCells({ ulsan: { confirmedSales: { HDPE: { dom: { qty: 9463.525 } } } }, onsan: { confirmedPrice: { mopj: 800 } } }, by['2026-10']);
  ok(CC.blank(out10.ulsan.confirmedSales) && out10.onsan.confirmedPrice.mopj === 800, '없어진 칸은 원장에서도 없어짐', out10);
  ok(JSON.stringify(LG.applyCells(null, [{ path: ['a', 'b', '2026-01', 'x', 'y'], after: 3 }])) === '{"a":{"b":{"x":{"y":3}}}}', '빈 원장에 얹기');
  console.log('SUM', JSON.stringify({ PASS: pass, FAIL: fail })); process.exit(fail ? 1 : 0);
})();
