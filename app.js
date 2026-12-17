/* 전성분 분석기 - 브라우저만으로 동작 (서버 없음) */
(function () {
  "use strict";
  const C = window.CURATED;
  const MFDS = window.MFDS || null; // tools/fetch_mfds.py 로 만든 data/mfds.js 가 있으면 사용
  const CAT = C.CATEGORIES;
  const STORE_KEY = "ia.products.v1";

  // ---------- 이름 정규화 ----------
  // 표기 차이(아이소/이소, 다이/디, 트라이/트리, 글라이/글리, 애씨드/애시드 등)와 공백·기호를 흡수
  function norm(s) {
    if (!s) return "";
    let t = String(s).normalize("NFC").toLowerCase();
    t = t.replace(/[\s\-‐–·・_.'’"`]/g, "");
    t = t.replace(/아이소/g, "이소")
         .replace(/다이/g, "디")
         .replace(/트라이/g, "트리")
         .replace(/글라이/g, "글리")
         .replace(/에씨드|애시드|에시드/g, "애씨드")
         .replace(/옥사이드/g, "옥사이드")
         .replace(/세인$/g, "세인");
    return t;
  }

  // ---------- 색인 만들기 ----------
  const INDEX = new Map(); // norm -> entry
  const ENTRIES = new Map(); // id -> entry
  function entry(id) {
    if (!ENTRIES.has(id)) ENTRIES.set(id, { id, ko: id, en: "", roles: [], notes: [], allergen: null, pregnancy: null, child: null, mfds: null, restrict: null });
    return ENTRIES.get(id);
  }
  function addKey(name, e) {
    const k = norm(name);
    if (k && !INDEX.has(k)) INDEX.set(k, e);
  }
  function findEntry(name) { return INDEX.get(norm(name)) || null; }

  for (const [ko, en, roles, note, aliases] of C.ROLES) {
    const e = entry(ko);
    e.en = en; e.roles = roles.slice(); if (note) e.notes.push(note);
    addKey(ko, e); addKey(en, e); (aliases || []).forEach(a => addKey(a, e));
  }
  for (const [ko, en, aliases, note] of C.ALLERGENS_KR) {
    const e = findEntry(ko) || findEntry(en) || entry(ko);
    if (!e.en) e.en = en;
    if (!e.roles.length) e.roles = ["fragrance"];
    e.allergen = note || "착향제 알레르기 유발 성분(국내 표시 대상 25종)";
    addKey(ko, e); addKey(en, e); (aliases || []).forEach(a => addKey(a, e));
  }
  for (const [names, level, why, basis, sources] of C.PREGNANCY) {
    for (const n of names) { const e = findEntry(n) || entry(n); addKey(n, e); e.pregnancy = { level, why, basis, sources: sources || [] }; }
  }
  for (const [names, why] of C.CHILD) {
    for (const n of names) { const e = findEntry(n) || entry(n); addKey(n, e); if (!e.roles.length && /색|호$/.test(n)) e.roles = ["color"]; e.child = why; }
  }

  // ---------- 식약처 데이터(선택) ----------
  // data/mfds.js (tools/fetch_mfds.py → tools/build_db.py) 형식:
  //   ingr: [[표준명, 영문명, CAS, 기원및정의, 이명], ...]
  //   restrict: { 표준명: { en, cas, syn, kr: [[구분, 고시원료명, 제한내용, 단서조항]], eu: [...], other: { 나라: 구분 } } }
  const splitNames = v => (v || "").split(/[,;\n]/).map(x => x.trim()).filter(x => x.length > 1);
  let mfdsCount = { info: 0, restrict: 0 };
  if (MFDS && MFDS.ingr) {
    const list = MFDS.ingr.map(([ko, en, cas, origin, syn]) => {
      const e = findEntry(ko) || findEntry(splitNames(en)[0]) || entry(ko);
      e.mfds = { ko, en, cas, origin, syn };
      if (!e.en && en) e.en = splitNames(en)[0] || en;
      return e;
    });
    mfdsCount.info = list.length;
    // 표준명 → 영문명 → 이명 순서로 색인해서, 이명이 다른 성분의 표준명을 가로채지 않게 함
    MFDS.ingr.forEach(([ko], i) => addKey(ko, list[i]));
    MFDS.ingr.forEach(([, en], i) => splitNames(en).forEach(n => addKey(n, list[i])));
    MFDS.ingr.forEach(([, , , , syn], i) => splitNames(syn).forEach(n => addKey(n, list[i])));
    const rs = Object.entries(MFDS.restrict || {});
    rs.forEach(([ko, r]) => {
      const e = findEntry(ko) || findEntry(splitNames(r.en)[0]) || entry(ko);
      e.restrict = r; if (!e.en && r.en) e.en = splitNames(r.en)[0] || r.en;
      addKey(ko, e); splitNames(r.en).forEach(n => addKey(n, e));
      // 국내 제한 내용에 영유아·어린이 언급이 있으면 표시
      if (!e.child) {
        const lines = r.kr.flatMap(row => (row[2] || "").split(/\n/)).filter(l => /영유아|어린이/.test(l));
        if (lines.length) e.child = "식약처 고시: " + [...new Set(lines.map(l => l.replace(/^[∙·\-\s]+/, "")))].join(" / ");
      }
    });
    rs.forEach(([ko, r]) => { const e = findEntry(ko); if (e) splitNames(r.syn).forEach(n => addKey(n, e)); });
    mfdsCount.restrict = rs.length;
  }

  // ---------- 전성분 텍스트 나누기 ----------
  function splitTop(text) {
    const parts = []; let buf = ""; let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if ("([{（［".includes(ch)) depth++;
      if (")]}）］".includes(ch)) depth = Math.max(0, depth - 1);
      const isSep = depth === 0 && (",，;；\n•ㆍ".includes(ch) || (ch === "·" ));
      // 1,2-헥산다이올 처럼 숫자 사이의 쉼표는 이름의 일부
      const digitComma = (ch === "," || ch === "，") && /\d/.test(text[i - 1] || "") && /\d/.test(text[i + 1] || "");
      if (isSep && !digitComma) { parts.push(buf); buf = ""; } else buf += ch;
    }
    parts.push(buf);
    return parts.map(s => s.replace(/^\s*[\-*\d]+[.)]\s+/, "").trim().replace(/[.。]+$/, "").trim()).filter(Boolean);
  }
  function cleanInput(text) {
    return text
      .replace(/^\s*[\[【(]?\s*(전성분|성분|ingredients?)\s*[\]】)]?\s*[:：]?/i, "")
      .replace(/[\[【(]?\s*(전성분|ingredients?)\s*[\]】)]?\s*[:：]/gi, ",")
      .replace(/\r/g, "");
  }

  // 목록에 없는 성분은 이름 규칙으로 역할을 추정 (화면에 "(추정)" 표시)
  const GUESS = [
    [/발효|ferment|용해물|lysate/, ["extract", "condition"]],
    [/추출물|extract|즙$|juice|여과물|filtrate|(잎|꽃|열매|뿌리|줄기|껍질|씨|과육)(수|가루|분말)$|water$/, ["extract"]],
    [/향료|fragrance|parfum|아로마/, ["fragrance"]],
    [/^ci\s?\d|적색|황색|청색|녹색|흑색|자색|색소|산화철|티타늄|마이카/, ["color"]],
    [/파라벤|paraben|소르베이트|벤조에이트$/, ["preserv"]],
    [/펩타이드|peptide/, ["active"]],
    [/세라마이드|ceramide|스핑|콜레스테롤/, ["condition"]],
    [/(트라이|다이)?모늄클로라이드|쿼터늄|quaternium|trimonium/, ["condition"]],
    [/하이드롤라이즈드|hydrolyzed|콜라겐|케라틴|엘라스틴|단백질|protein/, ["condition", "humectant"]],
    [/스테아로일|stearoyl/, ["emulsifier"]],
    [/실세스퀴옥세인|실리카|탤크|카올린|전분|starch|나이트라이드|칼슘카보네이트|마그네슘카보네이트/, ["powder"]],
    [/크로스폴리머|코폴리머|폴리머|검$|gum|셀룰로오스|cellulose|알지네이트|카라기난|헥토라이트|실리케이트/, ["thickener"]],
    [/메티콘|메티콘올|실록세인|siloxane|methicone/, ["emollient"]],
    [/오일$|oil$|버터|butter|왁스|wax|스쿠알|에터$|ether$|카보네이트$|carbonate$|알케인$|alkane$|데케인$|트라이글리세라이드|노에이트$|팔미테이트$|미리스테이트$|세바케이트$|석시네이트$|아디페이트$|벤조에이트$|라놀린/, ["emollient"]],
    [/글루코사이드|glucoside|설페이트|sulfate|설포네이트|베타인$|타우레이트|아이세티오네이트|글루타메이트|사코시네이트|글라이시네이트|알라니네이트|암포아세테이트/, ["surfactant"]],
    [/피이지|peg-|폴리솔베이트|세테아레스|스테아레스|폴리글리세릴|올리베이트|레시틴|포스페이트$/, ["emulsifier"]],
    [/사카라이드|saccharide|올리고당|글라이콜|글리콜|glycol|다이올|diol|글리세린|아미노산/, ["humectant"]],
    [/알코올$/, ["thickener", "emulsifier"]],
    [/토코|카테킨|폴리페놀|플라보노이드|퀘르세틴/, ["antiox"]],
    [/이디티에이|edta|파이테이트|phytate/, ["ph"]],
  ];
  function guessRoles(name) {
    const n = name.toLowerCase().replace(/\s/g, "");
    for (const [re, roles] of GUESS) if (re.test(n)) return roles;
    return null;
  }

  // 전성분 텍스트 → 분석 결과
  function analyze(text) {
    const tokens = splitTop(cleanInput(text));
    const rows = [];
    tokens.forEach((raw) => {
      const m = raw.match(/^(.*?)\s*[(（\[]([^()（）\[\]]*)[)）\]]\s*$/);
      const base = m ? m[1].trim() : raw;
      const inner = m ? m[2].trim() : "";
      let e = findEntry(raw) || findEntry(base) || (inner && !/[,，]/.test(inner) ? findEntry(inner) : null);
      rows.push(makeRow(raw, e));
      // 향료(리모넨, 리날룰) 처럼 괄호 안에 여러 성분이 있으면 따로 표시
      if (inner && /[,，]/.test(inner)) {
        splitTop(inner).forEach(sub => rows.push(makeRow(sub, findEntry(sub), raw)));
      }
    });
    rows.forEach((r, i) => (r.pos = i + 1));
    return { rows, total: rows.length };
  }
  function krType(r) {
    const t = r.kr.map(x => x[0]).join("/");
    const ban = /금지/.test(t), lim = /한도/.test(t);
    return ban && lim ? "금지·한도" : ban ? "금지" : lim ? "한도" : t || "제한";
  }
  function makeRow(raw, e, parent) {
    const roles = e && e.roles.length ? e.roles : (guessRoles(raw) || ["unknown"]);
    const est = !(e && e.roles.length) && roles[0] !== "unknown";
    return {
      raw, parent: parent || null, e, roles, est,
      key: e ? "id:" + e.id : "n:" + norm(raw),
      flags: {
        allergen: e && e.allergen ? e.allergen : null,
        pregnancy: e && e.pregnancy ? e.pregnancy : null,
        child: e && e.child ? e.child : null,
        restrict: e && e.restrict && e.restrict.kr.length ? krType(e.restrict) : null,
      },
    };
  }


  // ---------- 비슷한 이름 찾기 (사진 인식 오타·입력 오타 보정) ----------
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  let BUCKETS = null;
  function buckets() {
    if (BUCKETS) return BUCKETS;
    BUCKETS = new Map();
    for (const k of INDEX.keys()) {
      if (!/[가-힣]/.test(k) || k.length < 2) continue; // 한글 이름만
      if (!BUCKETS.has(k.length)) BUCKETS.set(k.length, []);
      BUCKETS.get(k.length).push(k);
    }
    return BUCKETS;
  }
  // 가장 가까운 성분. 이름 길이의 약 20%까지(최대 3글자) 다른 것만
  function nearest(name) {
    const q = norm(name);
    if (q.length < 3 || INDEX.has(q)) return null;
    const max = q.length <= 12 ? Math.max(1, Math.round(q.length / 4)) : Math.min(6, Math.round(q.length / 5));
    let bestD = max + 1, cands = [];
    for (let L = q.length - max; L <= q.length + max; L++) {
      for (const k of buckets().get(L) || []) {
        const d = lev(q, k, bestD);
        if (d < bestD) { bestD = d; cands = [k]; }
        else if (d === bestD && d <= max) cands.push(k);
      }
    }
    let ents = [...new Set(cands.map(k => INDEX.get(k)))];
    // 여러 개면 자주 쓰는 성분(역할을 정리해 둔 것)을 우선
    if (ents.length > 1) ents = ents.filter(e => e.roles.length);
    if (ents.length !== 1) return null;
    const best = cands.find(k => INDEX.get(k) === ents[0]);
    return { e: INDEX.get(best), dist: bestD };
  }
  // 사진에서 읽은 글자 정리: 줄바꿈으로 끊긴 이름 잇기, 전성분 앞부분 버리기, 오타 보정
  function cleanOcr(raw) {
    let t = raw.replace(/\r/g, "");
    const m = t.match(/[전천젼]\s*성\s*분|ingredients?/i);
    if (m) t = t.slice(m.index + m[0].length);
    t = t.replace(/^[\s\]】):：]+/, "");
    t = t.replace(/\s*\n\s*/g, "")           // 줄바꿈은 이름 중간일 때가 많아 그냥 이음
         .replace(/[，、]/g, ",")
         .replace(/(\d)\s*[.]\s*(\d)/g, "$1,$2")         // 1.2-헥산다이올 → 1,2-
         .replace(/([가-힣])\s*[.·]\s*(?=[가-힣\d])/g, "$1, ")  // 쉼표를 마침표로 잘못 읽은 경우
         .replace(/\s{2,}/g, " ");
    const fixes = [];
    const fixOne = tok => {
      const m2 = tok.match(/^(.*?)\s*[(（\[]([^()（）\[\]]*)[)）\]]\s*$/);
      const base = m2 ? m2[1].trim() : tok;
      if (findEntry(tok) || findEntry(base)) return tok;
      const n = nearest(base.replace(/\s/g, ""));
      if (n) { fixes.push([tok, n.e.ko]); return m2 ? `${n.e.ko}(${m2[2]})` : n.e.ko; }
      return null;
    };
    const parts = splitTop(t).flatMap(tok => {
      const one = fixOne(tok);
      if (one) return [one];
      // 쉼표를 못 읽어 두 성분이 공백으로 붙은 경우
      const sp = tok.split(/\s+/).filter(Boolean);
      if (sp.length > 1) {
        const before = fixes.length; const got = sp.map(fixOne);
        if (got.every(Boolean)) return got;
        fixes.length = before;
      }
      return [tok];
    });
    return { text: parts.join(", "), fixes };
  }

  // ---------- 화면 ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function roleCounts(rows) {
    const cnt = {};
    rows.forEach(r => { const k = r.roles[0]; cnt[k] = (cnt[k] || 0) + 1; });
    return Object.entries(cnt).sort((a, b) => b[1] - a[1]);
  }
  function distBar(rows) {
    const total = rows.length || 1;
    const segs = roleCounts(rows).map(([k, n]) =>
      `<span class="seg" style="flex:${n};background:${CAT[k].color}" title="${esc(CAT[k].label)} ${n}개"></span>`).join("");
    const legend = roleCounts(rows).map(([k, n]) =>
      `<span class="lg"><i style="background:${CAT[k].color}"></i>${esc(CAT[k].label)} <b>${n}</b> <small>(${Math.round(n / total * 100)}%)</small></span>`).join("");
    return `<div class="bar">${segs}</div><div class="legend">${legend}</div>`;
  }
  function flagBadges(r) {
    const b = [];
    if (r.flags.allergen) b.push(`<span class="badge b-allergen" title="${esc(r.flags.allergen)}">알레르기</span>`);
    if (r.flags.pregnancy) b.push(`<span class="badge b-preg ${r.flags.pregnancy.level === "주의" ? "strong" : ""}" title="${esc(r.flags.pregnancy.basis)}">임산부 ${esc(r.flags.pregnancy.level)}</span>`);
    if (r.flags.child) b.push(`<span class="badge b-child" title="${esc(r.flags.child)}">영유아·어린이</span>`);
    if (r.flags.restrict) b.push(`<span class="badge b-restrict ${/금지/.test(r.flags.restrict) ? "strong" : ""}" title="식약처 사용제한 원료 (국내)">국내 ${esc(r.flags.restrict)}</span>`);
    return b.join("");
  }
  function roleChips(r) {
    return r.roles.map(k => `<span class="chip" style="border-color:${CAT[k].color}"><i style="background:${CAT[k].color}"></i>${esc(CAT[k].label)}${r.est ? " (추정)" : ""}</span>`).join("");
  }
  function kvTable(item) {
    return `<table class="kv">${Object.entries(item).filter(([, v]) => v !== null && v !== "").map(([k, v]) =>
      `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>`;
  }
  function detail(r) {
    const e = r.e; const out = [];
    if (e && e.en) out.push(`<div><b>영문명</b> ${esc(e.en)}</div>`);
    if (e && e.notes.length) out.push(`<div><b>메모</b> ${esc(e.notes.join(" / "))}</div>`);
    if (r.flags.allergen) out.push(`<div class="d-allergen"><b>알레르기</b> ${esc(r.flags.allergen)}. 사용 후 씻어내는 제품 0.01%, 씻어내지 않는 제품 0.001% 초과 시 표시 대상</div>`);
    if (r.flags.pregnancy) {
      const pg = r.flags.pregnancy;
      out.push(`<div class="d-preg"><b>임산부 ${esc(pg.level)}</b> <small class="muted">${pg.level === "주의" ? "학회 권고" : "참고용"}</small> ${esc(pg.why)}
        <div class="basis"><b>근거</b> ${esc(pg.basis)}</div>
        <div class="basis"><b>출처</b> ${pg.sources.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join(", ")}</div></div>`);
    }
    if (r.flags.child) out.push(`<div class="d-child"><b>영유아·어린이</b> ${esc(r.flags.child)}</div>`);
    if (e && e.mfds) {
      const m = e.mfds;
      out.push(`<details><summary>식약처 원료성분정보</summary>${kvTable({ "표준명": m.ko, "영문명": m.en, "CAS": m.cas, "이명": m.syn, "기원 및 정의": m.origin })}</details>`);
    }
    if (e && e.restrict) {
      const r = e.restrict;
      const rows = (label, arr) => arr.map(x => `<div class="rs"><b>${label} · ${esc(x[0])}</b>${x[1] ? ` <small class="muted">${esc(x[1])}</small>` : ""}${x[2] ? `<pre>${esc(x[2])}</pre>` : ""}${x[3] ? `<pre>${esc(x[3])}</pre>` : ""}</div>`).join("");
      const other = Object.entries(r.other || {}).map(([c, t]) => `${esc(c)} ${esc(t)}`).join(", ");
      out.push(`<details ${r.kr.length ? "open" : ""}><summary>식약처 사용제한 원료정보</summary>${rows("한국", r.kr) || `<div class="muted">국내 제한 없음</div>`}${r.eu.length ? `<details><summary>EU 기준 보기</summary>${rows("EU", r.eu)}</details>` : ""}${other ? `<div class="muted">그 밖의 나라: ${other}</div>` : ""}</details>`);
    }
    if (!e) {
      const n = nearest(r.raw);
      out.push(`<div class="muted">DB에 없는 이름입니다. 오타이거나 표기가 다를 수 있어요.${r.est ? " 역할은 이름으로 추정했습니다." : ""}</div>`);
      if (n) out.push(`<div>혹시 <b>${esc(n.e.ko)}</b>인가요? <button class="link" data-fix="${esc(r.raw)}" data-to="${esc(n.e.ko)}">이걸로 바꾸기</button></div>`);
    }
    return out.join("");
  }

  function renderResult(res) {
    const rows = res.rows;
    const n = k => rows.filter(r => r.flags[k]).length;
    const unknown = rows.filter(r => !r.e).length;
    const cards = [
      ["성분 수", rows.length, ""],
      ["알레르기 유발 향료", n("allergen"), "c-allergen"],
      ["임산부 참고", n("pregnancy"), "c-preg"],
      ["영유아·어린이", n("child"), "c-child"],
      ["국내 사용제한", MFDS ? n("restrict") : "–", "c-restrict"],
      ["DB 미확인", unknown, "c-unknown"],
    ].map(([l, v, c]) => `<div class="card ${c}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join("");

    const list = rows.map((r, i) => `
      <li class="row ${Object.values(r.flags).some(Boolean) ? "flagged" : ""} ${r.parent ? "sub" : ""}" data-i="${i}">
        <div class="head">
          <span class="pos">${r.parent ? "└" : r.pos}</span>
          <span class="name">${esc(r.raw)}${r.e && r.e.ko !== r.raw && norm(r.e.ko) !== norm(r.raw) ? ` <small class="muted">→ ${esc(r.e.ko)}</small>` : ""}</span>
          <span class="flags">${flagBadges(r)}</span>
        </div>
        <div class="roles">${roleChips(r)}</div>
        <div class="detail" hidden>${detail(r)}</div>
      </li>`).join("");

    $("#result").innerHTML = `
      <div class="cards">${cards}</div>
      <h3>역할 분포</h3>${distBar(rows)}
      <p class="hint">전성분은 함량이 많은 순서로 적지만, 1% 이하 성분은 순서가 자유롭습니다. 앞쪽 성분이 제품의 대부분을 차지해요.</p>
      <div class="listbar"><h3>성분 목록</h3><label><input type="checkbox" id="onlyFlag"> 표시 있는 성분만</label></div>
      <ol class="list">${list}</ol>`;
    $("#result").querySelectorAll(".row .head").forEach(h => h.addEventListener("click", () => {
      const d = h.parentElement.querySelector(".detail"); d.hidden = !d.hidden;
    }));
    $("#onlyFlag").addEventListener("change", ev => $("#result").classList.toggle("only-flag", ev.target.checked));
    $("#result").querySelectorAll("[data-fix]").forEach(b => b.addEventListener("click", () => {
      const parts = splitTop($("#ingr").value).map(x => x === b.dataset.fix ? b.dataset.to : x);
      $("#ingr").value = parts.join(", "); run();
    }));
  }

  // ---------- 저장 ----------
  function loadProducts() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; } }
  function saveProducts(p) { localStorage.setItem(STORE_KEY, JSON.stringify(p)); }

  function renderSaved() {
    const ps = loadProducts();
    $("#saved").innerHTML = ps.length ? ps.map((p, i) => `
      <li><label><input type="checkbox" class="cmp" value="${i}"> <b>${esc(p.name)}</b> <small class="muted">${analyze(p.text).total}개 성분</small></label>
        <span class="acts"><button class="link" data-load="${i}">불러오기</button><button class="link danger" data-del="${i}">삭제</button></span></li>`).join("")
      : `<li class="muted">저장된 제품이 없습니다. 분석 화면에서 제품 이름을 적고 저장해 보세요.</li>`;
    $("#saved").querySelectorAll("[data-load]").forEach(b => b.onclick = () => {
      const p = loadProducts()[+b.dataset.load]; $("#pname").value = p.name; $("#ingr").value = p.text; showTab("analyze"); run();
    });
    $("#saved").querySelectorAll("[data-del]").forEach(b => b.onclick = () => {
      const ps2 = loadProducts(); const p = ps2[+b.dataset.del];
      if (confirm(`"${p.name}"을(를) 삭제할까요?`)) { ps2.splice(+b.dataset.del, 1); saveProducts(ps2); renderSaved(); }
    });
  }

  // ---------- 비교 ----------
  function compare() {
    const ps = loadProducts();
    const picked = [...document.querySelectorAll(".cmp:checked")].map(c => ps[+c.value]);
    if (picked.length < 2) { $("#cmpResult").innerHTML = `<p class="muted">비교할 제품을 2개 이상 골라 주세요.</p>`; return; }
    const res = picked.map(p => ({ p, a: analyze(p.text) }));
    const all = new Map(); // key -> {row, pos[]}
    res.forEach(({ a }, j) => a.rows.forEach(r => {
      if (!all.has(r.key)) all.set(r.key, { r, pos: Array(res.length).fill(null) });
      const x = all.get(r.key); if (x.pos[j] === null) x.pos[j] = r.pos;
    }));
    const items = [...all.values()];
    const common = items.filter(x => x.pos.every(v => v !== null));
    const score = x => x.pos.filter(v => v !== null).length * -1000 + Math.min(...x.pos.filter(v => v !== null));
    items.sort((a, b) => score(a) - score(b));

    const summary = `
      <table class="cmp-sum"><tr><th></th>${res.map(({ p }) => `<th>${esc(p.name)}</th>`).join("")}</tr>
      <tr><td>성분 수</td>${res.map(({ a }) => `<td>${a.total}</td>`).join("")}</tr>
      <tr><td>이 제품에만 있는 성분</td>${res.map((_, j) => `<td>${items.filter(x => x.pos[j] !== null && x.pos.filter(v => v !== null).length === 1).length}</td>`).join("")}</tr>
      <tr><td>알레르기 유발 향료</td>${res.map(({ a }) => `<td>${a.rows.filter(r => r.flags.allergen).length}</td>`).join("")}</tr>
      <tr><td>임산부 참고</td>${res.map(({ a }) => `<td>${a.rows.filter(r => r.flags.pregnancy).length}</td>`).join("")}</tr>
      <tr><td>영유아·어린이</td>${res.map(({ a }) => `<td>${a.rows.filter(r => r.flags.child).length}</td>`).join("")}</tr>
      <tr><td>국내 사용제한</td>${res.map(({ a }) => `<td>${a.rows.filter(r => r.flags.restrict).length}</td>`).join("")}</tr>
      <tr><td>향료 포함</td>${res.map(({ a }) => `<td>${a.rows.some(r => r.roles.includes("fragrance") && !r.flags.allergen) ? "예" : "아니오"}</td>`).join("")}</tr>
      </table>
      <p>공통 성분 <b>${common.length}</b>개</p>
      ${res.map(({ p, a }) => `<div class="cmp-dist"><b>${esc(p.name)}</b>${distBar(a.rows)}</div>`).join("")}`;

    const table = `<table class="cmp-tbl"><tr><th>성분</th>${res.map(({ p }) => `<th>${esc(p.name)}</th>`).join("")}<th>표시</th></tr>
      ${items.map(x => `<tr class="${x.pos.every(v => v !== null) ? "common" : ""}">
        <td>${esc(x.r.e ? x.r.e.ko : x.r.raw)}<br><small class="muted">${esc(CAT[x.r.roles[0]].label)}</small></td>
        ${x.pos.map(v => `<td class="p">${v === null ? "–" : v}</td>`).join("")}
        <td>${flagBadges(x.r)}</td></tr>`).join("")}</table>
      <p class="hint">숫자는 전성분에서의 순서입니다. 작을수록 함량이 많은 쪽이에요. 회색 줄이 공통 성분입니다.</p>`;
    $("#cmpResult").innerHTML = summary + table;
  }


  // ---------- 궁합 보기 ----------
  function pickList(el, cls) {
    const ps = loadProducts();
    el.innerHTML = ps.length ? ps.map((p, i) => `<li><label><input type="checkbox" class="${cls}" value="${i}"> <b>${esc(p.name)}</b></label></li>`).join("")
      : `<li class="muted">저장된 제품이 없습니다. 분석 화면에서 제품 이름을 적고 저장해 보세요.</li>`;
  }
  // 행 하나가 속한 그룹들
  const GROUP_KEYS = new Map(); // key -> [group]
  for (const [g, def] of Object.entries(C.GROUPS)) {
    const names = Array.isArray(def) ? def : (def.names || []);
    for (const n of names) {
      const e = findEntry(n); const k = e ? "id:" + e.id : "n:" + norm(n);
      if (!GROUP_KEYS.has(k)) GROUP_KEYS.set(k, []); GROUP_KEYS.get(k).push(g);
    }
  }
  function groupsOf(r) {
    const gs = [...(GROUP_KEYS.get(r.key) || [])];
    for (const [g, def] of Object.entries(C.GROUPS)) if (def.role && r.roles.includes(def.role)) gs.push(g);
    return gs.filter(g => { const d = C.GROUPS[g]; return !(d.maxPos && r.pos > d.maxPos); });
  }
  function routine() {
    const ps = loadProducts();
    const picked = [...document.querySelectorAll(".rtn:checked")].map(c => ps[+c.value]);
    const out = $("#rtnResult");
    if (picked.length < 2) { out.innerHTML = `<p class="muted">함께 쓰는 제품을 2개 이상 골라 주세요.</p>`; return; }
    const res = picked.map(p => ({ p, a: analyze(p.text) }));
    // 그룹별로 어느 제품의 몇 번째에 있는지
    const hits = {}; // g -> [{prod, row}]
    res.forEach(({ p, a }) => a.rows.forEach(r => {
      for (const g of groupsOf(r)) (hits[g] = hits[g] || []).push({ p, r, total: a.total });
    }));
    const where = arr => arr.map(h => `${esc(h.p.name)}의 <b>${esc(h.r.e ? h.r.e.ko : h.r.raw)}</b> <small class="muted">(${h.r.pos}/${h.total}번째)</small>`).join(", ");
    const found = [];
    for (const c of C.COMBOS) {
      const A = hits[c.a] || [], B = hits[c.b] || [];
      if (c.missing) {
        if (A.length && !(hits[c.missing] || []).length) found.push({ c, detail: where(A) });
      } else if (c.a === c.b) {
        const prods = new Set(A.map(h => h.p.name));
        if (prods.size >= 2) found.push({ c, detail: where(A) });
      } else if (A.length && B.length) {
        // 같은 제품 안에 둘 다 있는 경우는 제조사가 맞춰 만든 것이므로 다른 제품끼리일 때만
        const cross = A.some(x => B.some(y => c.same || y.p.name !== x.p.name));
        if (cross) found.push({ c, detail: where(A) + " ↔ " + where(B) });
      }
    }
    const order = { "주의": 0, "참고": 1, "괜찮음": 2, "좋음": 3 };
    found.sort((x, y) => order[x.c.level] - order[y.c.level]);
    const comboHtml = found.length ? found.map(({ c, detail }) => `
      <div class="combo lv-${esc(c.level)}">
        <div><span class="badge lvl">${esc(c.level)}</span> <b>${esc(C.GROUP_LABEL[c.a])}${c.missing ? " + 자외선차단제 없음" : c.a === c.b ? " 겹침" : " + " + esc(C.GROUP_LABEL[c.b])}</b> <small class="ev">근거: ${esc(c.evidence)}</small></div>
        <div>${esc(c.text)}</div>
        <div class="muted small">${detail}</div>
      </div>`).join("") : `<p>정리해 둔 주의 조합은 없어요.</p>`;

    // 여러 제품에 겹치는 성분 (정제수처럼 흔한 베이스는 제외)
    const BASE = new Set(["solvent", "humectant", "thickener", "ph", "emulsifier"]);
    const map = new Map();
    res.forEach(({ p, a }) => a.rows.forEach(r => {
      if (!map.has(r.key)) map.set(r.key, { r, prods: new Map() });
      const x = map.get(r.key); if (!x.prods.has(p.name)) x.prods.set(p.name, r.pos);
    }));
    const dup = [...map.values()].filter(x => x.prods.size >= 2);
    const notable = dup.filter(x => !BASE.has(x.r.roles[0]) || Object.values(x.r.flags).some(Boolean));
    const dupHtml = notable.length ? `<table class="cmp-tbl"><tr><th>성분</th><th>역할</th><th>들어 있는 제품 (순서)</th><th>표시</th></tr>${notable.map(x => `
      <tr><td>${esc(x.r.e ? x.r.e.ko : x.r.raw)}</td><td>${esc(CAT[x.r.roles[0]].label)}</td>
      <td>${[...x.prods].map(([n, pos]) => `${esc(n)} <small class="muted">${pos}</small>`).join("<br>")}</td><td>${flagBadges(x.r)}</td></tr>`).join("")}</table>`
      : `<p class="muted">눈여겨볼 만큼 겹치는 성분은 없어요.</p>`;

    // 루틴 전체 합계
    const uniq = k => new Set(res.flatMap(({ a }) => a.rows.filter(r => r.flags[k]).map(r => r.key)));
    const allergens = [...uniq("allergen")].map(k => map.get(k).r);
    const preg = [...uniq("pregnancy")].map(k => map.get(k).r);
    const fragProds = res.filter(({ a }) => a.rows.some(r => r.roles.includes("fragrance"))).map(({ p }) => p.name);
    const sumHtml = `<ul class="sum">
      <li>알레르기 유발 향료 <b>${allergens.length}</b>종${allergens.length ? `: ${allergens.map(r => esc(r.e.ko)).join(", ")}` : ""}</li>
      <li>향료가 들어 있는 제품 <b>${fragProds.length}</b>개${fragProds.length ? `: ${fragProds.map(esc).join(", ")}` : ""}</li>
      <li>임산부 참고 성분 <b>${preg.length}</b>종${preg.length ? `: ${preg.map(r => esc(r.e.ko)).join(", ")}` : ""}</li>
      <li>여러 제품에 겹치는 성분 <b>${dup.length}</b>개 (그중 베이스 성분을 뺀 ${notable.length}개를 아래에 보여줘요)</li>
    </ul>`;

    out.innerHTML = `<h3>조합</h3>${comboHtml}
      <p class="hint">함께 쓸 때의 주의 조합은 공식 기준이 없어 직접 정리한 참고 정보예요. 성분이 목록 뒤쪽에 있으면 양이 적어 영향도 작을 수 있어요. 주의할 조합은 서로 다른 제품끼리일 때만 표시해요. 같은 제품 안의 조합은 제조사가 맞춰 만든 것으로 봐요.</p>
      <h3>루틴 전체</h3>${sumHtml}
      <h3>겹치는 성분</h3>${dupHtml}`;
  }

  // ---------- 동작 연결 ----------
  function run() {
    const t = $("#ingr").value.trim();
    if (!t) { $("#result").innerHTML = ""; return; }
    renderResult(analyze(t));
  }
  function showTab(name) {
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
    document.querySelectorAll(".pane").forEach(p => (p.hidden = p.id !== "pane-" + name));
    if (name === "compare") renderSaved();
    if (name === "routine") pickList($("#rtnList"), "rtn");
  }
  document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("#btnAnalyze").addEventListener("click", run);
  $("#btnSample").addEventListener("click", () => {
    $("#pname").value = "예시 크림";
    $("#ingr").value = "정제수, 글리세린, 부틸렌글라이콜, 카프릴릭/카프릭트라이글리세라이드, 세테아릴알코올, 나이아신아마이드, 스쿠알란, 다이메티콘, 글라이세릴스테아레이트, 1,2-헥산다이올, 판테놀, 병풀추출물, 카보머, 트로메타민, 레티놀, 아데노신, 토코페롤, 다이소듐이디티에이, 에틸헥실글리세린, 향료(리모넨, 리날룰), 시트로넬올";
    run();
  });
  $("#btnSave").addEventListener("click", () => {
    const name = $("#pname").value.trim(); const text = $("#ingr").value.trim();
    if (!name || !text) { alert("제품 이름과 전성분을 모두 적어 주세요."); return; }
    const ps = loadProducts(); const i = ps.findIndex(p => p.name === name);
    if (i >= 0) ps[i] = { name, text, savedAt: Date.now() }; else ps.push({ name, text, savedAt: Date.now() });
    saveProducts(ps); $("#saveMsg").textContent = `"${name}" 저장됨`; setTimeout(() => ($("#saveMsg").textContent = ""), 2000);
  });
  $("#btnCompare").addEventListener("click", compare);
  $("#btnRoutine").addEventListener("click", routine);

  $("#dbinfo").textContent = MFDS
    ? `식약처 데이터 사용 중: 원료 ${mfdsCount.info.toLocaleString()}건, 사용제한 원료 ${mfdsCount.restrict.toLocaleString()}종 (받은 날 ${MFDS.fetchedAt || "?"})`
    : `기본 데이터만 사용 중 (성분 ${ENTRIES.size}종). 식약처 데이터를 받으면 더 많은 성분을 알아봅니다.`;

  // 테스트용 노출
  window.IA = { analyze, norm, splitTop, cleanOcr, nearest, run: () => run() };
})();
