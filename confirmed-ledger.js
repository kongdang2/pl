// 손익추정 웹 — 공용 확정 원장(hong 12-31 「확정실적을 고치면 다른 추정실적의 확정실적도 똑같이 고쳐지게끔 동기화」 → B안)
// 확정 자료는 저장본마다 따로 들어 있다(confirmed[사이트][자료 종류][연-월]…). 서버 표 sk_confirmed 에 달 단위로 한 벌을 두고(원장),
//  · 확정을 고쳐 저장하면 고친 칸을 원장의 그 달에 얹는다(app.js ledgerPush)
//  · 다른 저장본을 열 때 원장과 다른 달이 있으면 알리고, 받으면 그 달을 원장 값으로 바꾼다(app.js ledgerReceive)
// 여기서는 달 단위로 떼고·붙이고·비교용 글자를 만드는 일만 한다(표 읽기·창·저장은 app.js). 엔진 계산은 건드리지 않는다.
// 연-월로 나뉘지 않는 확정 자료(지금은 없음)는 원장에 올리지 않는다.
(function (root) {
  'use strict';
  const CC = root.SonikConfCheck || (typeof require === 'function' ? require('./confirmed-check.js') : null);
  const YM = /^(19|20)\d{2}-\d{2}$/;
  const isObj = (v) => v !== null && typeof v === 'object';
  const isYm = (s) => YM.test(String(s));
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  // 그 달의 확정 자료만 떼어 낸다 → {사이트:{자료 종류: 값}} (없는 곳은 넣지 않음)
  function month(conf, ym) {
    const out = {};
    if (!isObj(conf)) return out;
    for (const site of Object.keys(conf)) {
      const sv = conf[site]; if (!isObj(sv)) continue;
      for (const store of Object.keys(sv)) {
        const w = sv[store]; if (!isObj(w) || w[ym] === undefined) continue;
        (out[site] = out[site] || {})[store] = clone(w[ym]);
      }
    }
    return out;
  }
  // 확정 자료가 든 달 목록(빈 달 제외), 오름차순
  function months(conf) {
    const set = new Set();
    if (isObj(conf)) for (const site of Object.keys(conf)) { const sv = conf[site]; if (!isObj(sv)) continue;
      for (const store of Object.keys(sv)) { const w = sv[store]; if (!isObj(w)) continue;
        for (const k of Object.keys(w)) if (isYm(k) && !CC.blank(w[k])) set.add(k); } }
    return [...set].sort();
  }
  // 그 달을 원장 값으로 바꿔 끼운다(conf 를 직접 고침). 원장에 없는 자료 종류의 그 달은 지운다
  function setMonth(conf, ym, data) {
    for (const site of Object.keys(conf)) { const sv = conf[site]; if (!isObj(sv)) continue;
      for (const store of Object.keys(sv)) { const w = sv[store]; if (isObj(w) && w[ym] !== undefined) delete w[ym]; } }
    if (isObj(data)) for (const site of Object.keys(data)) { const dv = data[site]; if (!isObj(dv)) continue;
      for (const store of Object.keys(dv)) {
        if (!isObj(conf[site])) conf[site] = {};
        if (!isObj(conf[site][store])) conf[site][store] = {};
        conf[site][store][ym] = clone(dv[store]);
      } }
    return conf;
  }
  // 고친 칸만 원장의 그 달에 얹는다. changes = confirmed-check 의 diff 결과 중 그 달 것 [{path:[사이트,종류,연-월,…], after}]
  function applyCells(data, changes) {
    const out = isObj(data) ? data : {};
    for (const c of changes) {
      const p = [c.path[0], c.path[1]].concat(c.path.slice(3)); // 연-월 자리를 뺀 길
      let cur = out;
      for (let i = 0; i < p.length - 1; i++) { if (!isObj(cur[p[i]])) cur[p[i]] = {}; cur = cur[p[i]]; }
      const k = p[p.length - 1];
      if (c.after === undefined) delete cur[k]; else cur[k] = clone(c.after);
    }
    return out;
  }
  // 비교용 글자: 빈 값(없음·null·''·0·빈 묶음)은 빼고 이름순으로 → 화면을 그리며 생긴 빈 자리는 차이가 아니다
  function canon(v) {
    if (CC.blank(v)) return 'null';
    if (!isObj(v)) return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).filter((k) => !CC.blank(v[k])).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  // 달 자료의 지문. sha = 글자 → 해시(비동기) 함수(engine-loader 의 sha256)
  async function hashOf(data, sha) { return sha(canon(data)); }
  // 바뀐 칸 목록을 달별로 묶는다(기준월 앞 달만 = 확정 구간). {연-월:[변경…]}
  function byMonth(changes, baseYm) {
    const out = {};
    for (const c of changes || []) { const ym = c.path[2]; if (c.path.length >= 3 && isYm(ym) && (!baseYm || ym < baseYm)) (out[ym] = out[ym] || []).push(c); }
    return out;
  }
  const api = { month, months, setMonth, applyCells, canon, hashOf, byMonth, isYm };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.SonikLedger = api;
})(typeof window !== 'undefined' ? window : globalThis);
