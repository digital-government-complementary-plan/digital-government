// ------------------------------------------------------------
// 台帳（人物・不動産の個体管理と、時系列の変更履歴）
// ------------------------------------------------------------
// 画面（Vue）には依存しない、入力データだけを扱う部品。通信しない。
//
// 考え方
//  ・人物の個体ID `pid` … 人物（被相続人・配偶者・子・兄弟姉妹・親・代襲者）ごとに持つ。
//    被相続人を追加するとき（人物カードの「この方を被相続人とする手続も作る」など）は、
//    同じ人物に同じ pid を引き継ぐ。→ 手続をまたいで「同じ人」と分かる。
//  ・不動産の個体ID … 相続財産（registration.properties[]）の既存の `id` をそのまま使う。
//    前の手続から引き継いだ不動産は、同じ id を持つ。
//  ・履歴 … 台帳（ledger）に、人物の住所・氏名などの変更、不動産の名義の変動を日付つきで残す。
//    手続から分かること（被相続人の死亡による相続）は、保存せず、そのつど計算して並べる。
//
// 台帳の保存形式（dev/SAVE_FORMAT.md）
//   ledger: {  （relations: 親子・婚姻。下の「親族関係の台帳」を参照）
//     people:  { [pid]: { history: [ { id, date, kind, value, note } ] } },     kind = address / name / other
//     estates: { [不動産id]: { events: [ { id, date, cause, text } ] } },
//     notSame: [ "pidA|pidB", ... ]       // 「別人です」と確認した組（同一人物の候補に出さない）
//   }
(function (root) {
  const ERA_BASE = { "明治": 1867, "大正": 1911, "昭和": 1925, "平成": 1988, "令和": 2018 };
  const toHalf = (v) => String(v == null ? "" : v).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0));

  // 「昭和45年3月〇日」→ { era, y, m, d }（未入力・〇は null）。日付の形でなければ null
  function parseJa(str) {
    const t = toHalf(str).replace(/\s/g, "");
    const m = t.match(/(令和|平成|昭和|大正|明治)(元|\d+|〇)?年(\d+|〇)?月(\d+|〇)?日/);
    if (!m) return null;
    const n = (x) => (x === undefined || x === "〇" ? null : x === "元" ? 1 : parseInt(x, 10));
    return { era: m[1], y: n(m[2]), m: n(m[3]), d: n(m[4]) };
  }
  // 並べ替え用の数（西暦年×10000＋月×100＋日）。年が分からなければ null。月・日が分からなければ 0 とする
  function dateKey(str) {
    const p = parseJa(str);
    if (!p || p.y === null) return null;
    return (ERA_BASE[p.era] + p.y) * 10000 + (p.m || 0) * 100 + (p.d || 0);
  }
  // 日付の前後（a が前なら負）。日付が読めないものは後ろへ。同じなら 0
  function compareDate(a, b) {
    const ka = dateKey(a), kb = dateKey(b);
    if (ka === null && kb === null) return 0;
    if (ka === null) return 1;
    if (kb === null) return -1;
    return ka - kb;
  }
  // 日付が「令和〇年〇月〇日」のような未入力の印だけか
  function hasDate(str) { return dateKey(str) !== null; }

  const rand = () => Math.random().toString(36).slice(2, 8);
  function newPid() { return "psn_" + rand(); }
  function newEntryId() { return "ent_" + rand(); }

  // ---- 人物をたどる ----
  // data は、被相続人1人分のデータ（buildSaveData の形）。fn(person, 区分) を、全人物に対して呼ぶ。
  //   区分: spouse / child / sibling / parent / substitute
  function walkPersons(data, fn) {
    if (!data) return;
    const sub = (arr) => (Array.isArray(arr) ? arr : []).forEach((p) => { if (p && typeof p === "object") { fn(p, "substitute"); sub(p.substitutes); } });
    const top = (arr, kind) => (Array.isArray(arr) ? arr : []).forEach((p) => { if (p && typeof p === "object") { fn(p, kind); sub(p.substitutes); } });
    if (data.spouse && typeof data.spouse === "object") fn(data.spouse, "spouse");
    top(data.children, "child");
    top(data.siblings, "sibling");
    top(data.parents, "parent");
    if (data.spouse && Array.isArray(data.spouse.substitutes)) sub(data.spouse.substitutes);
  }
  // 個体ID（pid）のない人物に振る。振った数を返す。
  // 同じ pid が1つの手続の中に複数あるのは、同じ人が複数の資格で入っている（二重資格）ので、振り直さない
  function ensurePids(data) {
    if (!data || typeof data !== "object") return 0;
    let n = 0;
    if (data.deceased && typeof data.deceased === "object" && !data.deceased.pid) { data.deceased.pid = newPid(); n++; }
    walkPersons(data, (p) => { if (!p.pid) { p.pid = newPid(); n++; } });
    return n;
  }

  // ---- 台帳（ledger）の形を整える（型が崩れていても読み込む） ----
  function normalizeLedger(raw) {
    const out = { people: {}, estates: {}, notSame: [], relations: normRelations(raw && raw.relations) };
    if (!raw || typeof raw !== "object") return out;
    if (raw.people && typeof raw.people === "object") {
      Object.keys(raw.people).forEach((k) => {
        const src = raw.people[k];
        const hist = src && Array.isArray(src.history) ? src.history : [];
        out.people[k] = { history: hist.filter((h) => h && typeof h === "object").map((h) => ({
          id: h.id || newEntryId(), date: String(h.date || ""), kind: ["address", "name", "other"].indexOf(h.kind) >= 0 ? h.kind : "other",
          value: String(h.value || ""), note: String(h.note || "")
        })) };
      });
    }
    if (raw.estates && typeof raw.estates === "object") {
      Object.keys(raw.estates).forEach((k) => {
        const src = raw.estates[k];
        const ev = src && Array.isArray(src.events) ? src.events : [];
        out.estates[k] = { events: ev.filter((e) => e && typeof e === "object").map((e) => ({
          id: e.id || newEntryId(), date: String(e.date || ""), cause: String(e.cause || ""), text: String(e.text || "")
        })) };
      });
    }
    if (Array.isArray(raw.notSame)) out.notSame = raw.notSame.filter((s) => typeof s === "string");
    return out;
  }
  function emptyLedger() { return normalizeLedger(null); }

  // ---- 相続パターンから、その手続で不動産を取得する人 ----
  // （app.js の estateUnits / finalLiving と同じ規則を、入力データだけで計算する。規則を変えたら、両方を直すこと）
  function isSuccessorIn(pattern, person) {
    if (!pattern || !person) return true;
    const v = pattern.successors ? pattern.successors[person.id] : undefined;
    return v === undefined ? !(typeof person.id === "string" && person.id.indexOf("leg_") === 0) : !!v;   // 受遺者（相続人以外）は、選ばれたときだけ取得者
  }
  function deathKindOf(p, deceasedDeath) {
    if (!p || !p.death) return "alive";
    const pd = parseJa(p.death), dd = parseJa(deceasedDeath);
    if (pd && pd.y !== null && dd && dd.y !== null) {
      const a = dateKey(p.death), b = dateKey(deceasedDeath);
      const hasMD = (x) => x.m !== null && x.d !== null;
      // 年が違えば年で、同じ年は月日がそろっているときだけ判定する
      const ya = ERA_BASE[pd.era] + pd.y, yb = ERA_BASE[dd.era] + dd.y;
      if (ya !== yb) return ya > yb ? "after" : "before";
      if (hasMD(pd) && hasMD(dd)) return a > b ? "after" : "before";   // 同じ日は同時に亡くなったものとして「先」
    }
    return p.deathTiming === "after" ? "after" : "before";
  }
  function acquirerUnits(data, pattern) {
    const dd = data.deceased ? data.deceased.death : "";
    const kind = (p) => deathKindOf(p, dd);
    const lineUnits = (p) => {
      const k = kind(p);
      if (k === "alive" || k === "after") return [p];
      return (p.substitutes || []).reduce((acc, s) => acc.concat(lineUnits(s)), []);
    };
    const countEff = (list) => (list || []).filter((p) => {
      if ((p.substitutes || []).length > 0) return true;
      if (p.death && kind(p) === "after") return true;
      return !p.death;
    }).length;
    const units = [];
    if (data.spouse && data.spouse.name && kind(data.spouse) !== "before") units.push(data.spouse);
    const childCount = countEff(data.children), parentCount = countEff(data.parents);
    if (childCount > 0) (data.children || []).forEach((c) => lineUnits(c).forEach((u) => units.push(u)));
    else if (parentCount > 0) (data.parents || []).filter((p) => !p.death).forEach((p) => units.push(p));
    else (data.siblings || []).forEach((s) => lineUnits(s).forEach((u) => units.push(u)));
    // 遺言で遺贈を受ける人（相続人以外の受遺者）も、そのパターンの取得者になれる
    if (pattern && pattern.basis === "izo" && data.will && data.will.exists) (data.will.legatees || []).forEach((l) => units.push(l));
    return units.filter((u) => isSuccessorIn(pattern, u));
  }

  // ---- 持分の計算（分数） ----
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  function reduce(n, d) { const g = gcd(n, d); return { n: n / g, d: d / g }; }
  function parseShare(s) {
    if (root.Ledger && typeof root.Ledger.shareParser === "function") return root.Ledger.shareParser(s);
    const t = toHalf(s).replace(/[／]/g, "/").replace(/\s/g, "").replace(/^持分/, "");
    let m = t.match(/^(\d+)分の(\d+)$/);
    if (m) return { n: parseInt(m[2], 10), d: parseInt(m[1], 10) };
    m = t.match(/^(\d+)\/(\d+)$/);
    if (m) return { n: parseInt(m[1], 10), d: parseInt(m[2], 10) };
    return null;
  }
  function fracText(f) { return !f ? "" : (f.n === f.d ? "全部" : f.d + "分の" + f.n); }
  function sameFrac(a, b) { return !!a && !!b && a.n * b.d === b.n * a.d; }

  // 被相続人が、その不動産に持っていた割合（所有権全部なら 1、共有持分なら入力された持分。読めなければ null）
  function ownShare(pr) { return pr.rightKind === "share" ? parseShare(pr.deceasedShare) : { n: 1, d: 1 }; }

  const REAL_ESTATE = { land: "土地", building: "建物", unit: "区分建物" };

  // ---- 台帳の見え方を作る（保存しない。計算するだけ） ----
  // casesList: [ { id, data, label } ]（開いている手続は、いまの入力内容を入れておく）
  // ledger: 台帳（normalizeLedger を通したもの）
  function buildView(casesList, ledger) {
    const lg = ledger || emptyLedger();
    const people = {};      // pid → { pid, appearances: [...] }
    const estates = {};     // 不動産id → { id, appearances: [...] }
    const caseInfo = {};

    casesList.forEach((c) => {
      const d = c.data || {};
      const dec = d.deceased || {};
      const label = (dec.name || "") || "被相続人（未入力）";
      caseInfo[c.id] = { id: c.id, label, death: dec.death || "", pid: dec.pid || "" };
      if (dec.pid) {
        (people[dec.pid] = people[dec.pid] || { pid: dec.pid, appearances: [] }).appearances.push({
          caseId: c.id, caseLabel: label, role: "被相続人", isDeceased: true, personId: "deceased",
          name: dec.name || "", birth: dec.birth || "", death: dec.death || "", addr: dec.lastAddr || ""
        });
      }
      walkPersons(d, (p, kind) => {
        if (!p.pid) return;
        (people[p.pid] = people[p.pid] || { pid: p.pid, appearances: [] }).appearances.push({
          caseId: c.id, caseLabel: label, role: (p.role || "").replace(/^（|）$/g, "") || ({ spouse: "配偶者", child: "子", sibling: "兄弟姉妹", parent: "親", substitute: "代襲者等" })[kind],
          isDeceased: false, personId: p.id, name: p.name || "", birth: p.birth || "", death: p.death || "", addr: p.addr || ""
        });
      });
      // 不動産（土地・建物・区分建物）
      const regs = (d.registration && Array.isArray(d.registration.properties)) ? d.registration.properties : [];
      const patterns = Array.isArray(d.successorPatterns) ? d.successorPatterns : [];
      regs.forEach((pr) => {
        if (!pr || !REAL_ESTATE[pr.kind] || !pr.id) return;
        const pattern = patterns.find((x) => x.id === pr.patternId) || patterns[0] || null;
        const units = pattern || patterns.length === 0 ? acquirerUnits(d, pattern) : [];
        const own = ownShare(pr);
        const acquirers = units.map((u) => {
          const sh = units.length === 1 ? { n: 1, d: 1 } : parseShare(pattern && pattern.shares ? pattern.shares[u.id] : "");
          const hold = own && sh ? reduce(own.n * sh.n, own.d * sh.d) : null;
          return { pid: u.pid || "", name: u.name || "（氏名未入力）", share: sh, hold, dead: !!u.death };
        });
        (estates[pr.id] = estates[pr.id] || { id: pr.id, appearances: [] }).appearances.push({
          caseId: c.id, caseLabel: label, death: dec.death || "", deceasedPid: dec.pid || "",
          kind: pr.kind, location: pr.location || "", lotNo: pr.lotNo || "", buildingName: pr.buildingName || "", unitName: pr.unitName || "",
          rightKind: pr.rightKind, own, acquirers, patternName: pattern ? pattern.name : ""
        });
      });
    });

    // ---- 人物 ----
    const peopleList = Object.keys(people).map((pid) => {
      const rec = people[pid];
      const apps = rec.appearances;
      // 食い違い（手続によって、氏名・生年月日・死亡年月日・住所が違う）。「〇」を含む見本の値は比べない
      const conflicts = [];
      [["name", "氏名"], ["birth", "生年月日"], ["death", "死亡年月日"], ["addr", "住所"]].forEach(([f, lab]) => {
        const vals = [];
        apps.forEach((a) => { const v = (a[f] || "").trim(); if (v && v.indexOf("〇") < 0 && vals.indexOf(v) < 0) vals.push(v); });
        if (vals.length > 1) conflicts.push({ field: f, label: lab, values: vals });
      });
      const hist = ((lg.people[pid] && lg.people[pid].history) || []).slice().sort((a, b) => compareDate(a.date, b.date));
      const first = apps[0] || {};
      const bestName = (apps.map((a) => a.name).find((n) => n) || "（氏名未入力）");
      const birth = (apps.map((a) => a.birth).find((v) => v && v.indexOf("〇") < 0) || (first.birth || ""));
      const death = (apps.map((a) => a.death).find((v) => v) || "");
      // 時系列（生年月日・履歴・死亡・被相続人としての手続）
      const timeline = [];
      if (hasDate(birth)) timeline.push({ date: birth, label: "出生", auto: true });
      hist.forEach((h) => timeline.push({ date: h.date, label: ({ address: "住所変更", name: "氏名変更", other: "その他" })[h.kind] + (h.value ? "：" + h.value : "") + (h.note ? "（" + h.note + "）" : ""), auto: false, entry: h }));
      if (death) timeline.push({ date: death, label: "死亡" + (apps.some((a) => a.isDeceased) ? "（この方を被相続人とする手続あり）" : ""), auto: true });
      timeline.sort((a, b) => compareDate(a.date, b.date));
      return { pid, name: bestName, birth, death, appearances: apps, conflicts, history: hist, timeline };
    }).sort((a, b) => (b.appearances.length - a.appearances.length) || a.name.localeCompare(b.name, "ja"));

    // ---- 同一人物の候補（氏名と、日付がそろった生年月日が同じで、pid が違う） ----
    const candidates = [];
    const notSame = {};
    (lg.notSame || []).forEach((k) => { notSame[k] = true; });
    for (let i = 0; i < peopleList.length; i++) {
      for (let j = i + 1; j < peopleList.length; j++) {
        const a = peopleList[i], b = peopleList[j];
        if (!a.name || a.name.indexOf("未入力") >= 0 || a.name !== b.name) continue;
        if (!hasDate(a.birth) || !hasDate(b.birth) || a.birth !== b.birth) continue;
        const key = [a.pid, b.pid].sort().join("|");
        if (notSame[key]) continue;
        // 同じ手続に2人とも登場していれば、別人
        const casesA = {}; a.appearances.forEach((x) => { casesA[x.caseId] = true; });
        if (b.appearances.some((x) => casesA[x.caseId])) continue;
        candidates.push({ key, a, b });
      }
    }

    // ---- 不動産 ----
    const nameOfPid = {};
    peopleList.forEach((p) => { nameOfPid[p.pid] = p.name; });
    const estateList = Object.keys(estates).map((id) => {
      const apps = estates[id].appearances.slice().sort((a, b) => compareDate(a.death, b.death));
      const last = apps[apps.length - 1] || {};
      const title = (last.location || "（所在未入力）") + (last.lotNo ? " " + last.lotNo : "") + (last.kind === "unit" ? " " + (last.buildingName || "") + (last.unitName ? " " + last.unitName : "") : "");
      const warnings = [];
      const timeline = [];
      apps.forEach((a, i) => {
        const who = a.acquirers.map((q) => q.name + (a.acquirers.length > 1 && q.share ? "（" + fracText(q.share) + "）" : "")).join("、") || "（取得者なし・未選択）";
        const own = a.own ? (a.own.n === a.own.d ? "所有権全部" : "持分" + fracText(a.own)) : "持分未入力";
        timeline.push({ date: a.death, auto: true, label: "相続　" + a.caseLabel + "（" + own + "）→ " + who, caseId: a.caseId });
        // 前の手続の取得者に、この手続の被相続人がいるか。持分は合うか
        if (i > 0) {
          const prev = apps[i - 1];
          const hit = prev.acquirers.find((q) => q.pid && q.pid === a.deceasedPid);
          if (!hit) {
            if (prev.acquirers.length > 0) warnings.push("「" + a.caseLabel + "」の手続の被相続人は、前の手続（" + prev.caseLabel + "）で、この不動産を取得する人に入っていません。");
          } else if (hit.hold && a.own && !sameFrac(hit.hold, a.own)) {
            warnings.push("「" + prev.caseLabel + "」の手続で、" + hit.name + "さんが取得する持分は" + fracText(hit.hold) + "ですが、「" + a.caseLabel + "」の手続では、被相続人の持分が" + fracText(a.own) + "になっています。");
          }
        }
      });
      ((lg.estates[id] && lg.estates[id].events) || []).forEach((e) => {
        timeline.push({ date: e.date, auto: false, label: (e.cause || "その他") + (e.text ? "：" + e.text : ""), entry: e });
      });
      timeline.sort((a, b) => compareDate(a.date, b.date));
      return { id, title, kindLabel: REAL_ESTATE[last.kind] || "", appearances: apps, timeline, warnings, events: (lg.estates[id] && lg.estates[id].events) || [] };
    }).sort((a, b) => a.title.localeCompare(b.title, "ja"));

    return { people: peopleList, estates: estateList, candidates, cases: caseInfo };
  }

  // ---- 住所の履歴から ----
  // ある日（date）に、その人が住んでいた住所（履歴の住所変更のうち、その日以前で最も新しいもの）。なければ null
  function addressAt(history, date) {
    const list = (history || []).filter((h) => h.kind === "address" && h.value && hasDate(h.date)).sort((a, b) => compareDate(a.date, b.date));
    if (!list.length) return null;
    if (!date || !hasDate(date)) return list[list.length - 1].value;
    const k = dateKey(date);
    let hit = null;
    list.forEach((h) => { if (dateKey(h.date) <= k) hit = h; });
    return hit ? hit.value : null;
  }
  function latestAddress(history) { return addressAt(history, ""); }

  // ---- 手続の入力データ（plain）の書き換え：同一人物の統合・項目をそろえる ----
  function replacePid(data, from, to) {
    let n = 0;
    if (data && data.deceased && data.deceased.pid === from) { data.deceased.pid = to; n++; }
    walkPersons(data, (p) => { if (p.pid === from) { p.pid = to; n++; } });
    return n;
  }
  // 台帳の人物の履歴を、from から to へ集める（同じ内容は重ねない）
  function mergeLedgerPeople(ledger, from, to) {
    const src = ledger.people[from];
    if (!src) return;
    const dst = (ledger.people[to] = ledger.people[to] || { history: [] });
    src.history.forEach((h) => {
      if (!dst.history.some((x) => x.date === h.date && x.kind === h.kind && x.value === h.value && x.note === h.note)) dst.history.push(h);
    });
    delete ledger.people[from];
  }

  // ============================================================
  // 二重資格（同じ人が、1つの手続の中に、複数の資格で入っている）
  // ============================================================
  //  資格: spouse=配偶者 / child=子（養子を含む）/ substitute=代襲相続人（子の系統）/ parent=親
  //        / sibling=兄弟姉妹 / sibling_sub=代襲相続人（兄弟姉妹の子）
  //  ・同じ人は、同じ pid を持つ。pid が同じ人が、1つの手続の中に2つ以上あれば、二重資格者。
  //  ・数次相続で、亡くなった相続人（死亡後に死亡）の相続人として入っている欄（after_heir）は、別の相続なので、二重資格に数えない。
  //  ・相続分（法定相続分）の扱い（app.js の legalShareMap）:
  //      同順位の資格（子と代襲相続人、兄弟姉妹と、その子）… 資格ごとの相続分を、合算する（孫養子。登記先例・実務）
  //      異順位の資格 … 上位の資格だけ（子と兄弟姉妹の資格なら、子だけ）
  //      配偶者と兄弟姉妹の資格 … 既定は、配偶者としてだけ（登記実務）。「両方」を選べば、合算する（学説）
  const CAP_PRIORITY = ["spouse", "child", "parent", "sibling", "substitute", "sibling_sub"];
  const CAP_RANK = { spouse: 0, child: 1, substitute: 1, parent: 2, sibling: 3, sibling_sub: 3 };
  const plainRole = (r) => String(r || "").replace(/[（）()]/g, "").trim();

  // 手続（または、図の入力 state）の人物を、資格つきで一覧にする（entry = { p, capacity, parent, list }）。
  // list は、その人が入っている配列（取り除くときに使う）。配偶者は null
  function entriesOf(data) {
    const out = [];
    if (!data) return out;
    const dd = data.deceased ? data.deceased.death : "";
    const kind = (p) => deathKindOf(p, dd);
    const add = (p, capacity, parent, list) => out.push({ p, capacity, parent: parent || null, list: list || null });
    const subs = (arr, parent, cap) => {
      (arr || []).forEach((s) => {
        if (!s || typeof s !== "object") return;
        add(s, kind(parent) === "after" ? "after_heir" : cap, parent, arr);
        subs(s.substitutes, s, cap);
      });
    };
    if (data.spouse && typeof data.spouse === "object" && data.spouse.name) {
      add(data.spouse, "spouse", null, null);
      subs(data.spouse.substitutes, data.spouse, "after_heir");
    }
    (data.children || []).forEach((c) => { if (c && typeof c === "object") { add(c, "child", null, data.children); subs(c.substitutes, c, "substitute"); } });
    (data.siblings || []).forEach((c) => { if (c && typeof c === "object") { add(c, "sibling", null, data.siblings); subs(c.substitutes, c, "sibling_sub"); } });
    (data.parents || []).forEach((c) => { if (c && typeof c === "object") add(c, "parent", null, data.parents); });
    return out;
  }
  function capLabel(e) {
    const p = e.p;
    const par = e.parent ? "（被代襲者：" + (e.parent.name || "氏名未入力") + "）" : "";
    switch (e.capacity) {
      case "spouse": return "配偶者";
      case "child": return p.isAdopted ? "養子（子）" : "子";
      case "substitute": return "代襲相続人" + par;
      case "parent": return "親";
      case "sibling": return "兄弟姉妹";
      case "sibling_sub": return "代襲相続人（兄弟姉妹の子）" + par;
      default: return "";
    }
  }
  const CAP_NAMES = { spouse: "配偶者", child: "子（養子）", substitute: "代襲相続人", parent: "親", sibling: "兄弟姉妹", sibling_sub: "代襲相続人（兄弟姉妹の子）" };
  function capShort(e) {
    return e.capacity === "child" ? (e.p.isAdopted ? "養子" : "子") : ({ spouse: "配偶者", substitute: "代襲者", parent: "親", sibling: "兄弟姉妹", sibling_sub: "甥姪" })[e.capacity] || "";
  }
  const capsOf = (g) => CAP_PRIORITY.filter((c) => g.some((e) => e.capacity === c));

  // 二重資格者の一覧: [ { pid, name, caps:[資格], entries:[ { id, capacity, label, role } ] } ]
  function dualGroups(data) {
    const by = {};
    entriesOf(data).forEach((e) => {
      if (!e.p.pid || e.capacity === "after_heir") return;
      (by[e.p.pid] = by[e.p.pid] || []).push(e);
    });
    return Object.keys(by).filter((k) => by[k].length >= 2).map((pid) => {
      const g = by[pid];
      return { pid, name: g[0].p.name || "", caps: capsOf(g), entries: g.map((e) => ({ id: e.p.id, capacity: e.capacity, label: capLabel(e), role: plainRole(e.p.role) })) };
    });
  }
  // 同じ手続の中で、氏名と生年月日が同じなのに、pid が違う人（二重資格かもしれない）
  function dualCandidates(data) {
    const es = entriesOf(data).filter((e) => e.capacity !== "after_heir");
    const out = [];
    for (let i = 0; i < es.length; i++) {
      for (let j = i + 1; j < es.length; j++) {
        const a = es[i].p, b = es[j].p;
        if (!a.pid || !b.pid || a.pid === b.pid || !a.name || a.name !== b.name) continue;
        if (!hasDate(a.birth) || a.birth !== b.birth) continue;
        out.push({ name: a.name, aId: a.id, aLabel: capLabel(es[i]), bId: b.id, bLabel: capLabel(es[j]) });
      }
    }
    return out;
  }
  // 同じ手続の中で、生年月日が同じ（氏名は違う）人。旧姓・改名で、同じ人が2回入っているかもしれない（双子の可能性もある）
  function dualHints(data) {
    const es = entriesOf(data).filter((e) => e.capacity !== "after_heir");
    const out = [];
    for (let i = 0; i < es.length; i++) {
      for (let j = i + 1; j < es.length; j++) {
        const a = es[i].p, b = es[j].p;
        if (!a.pid || !b.pid || a.pid === b.pid || !a.name || !b.name || a.name === b.name) continue;
        if (!hasDate(a.birth) || a.birth !== b.birth) continue;
        out.push({ aName: a.name, bName: b.name, aId: a.id, bId: b.id, aLabel: capLabel(es[i]), bLabel: capLabel(es[j]) });
      }
    }
    return out;
  }
  // 二重資格者を、一覧図に載せる資格の既定（利用者が選ばないとき）
  function defaultShow(caps, policy) {
    const has = (c) => caps.indexOf(c) >= 0;
    if (has("spouse") && (has("sibling") || has("sibling_sub")) && !(policy && policy.spouseSibling === "both")) return ["spouse"];
    const orders = {};
    caps.forEach((c) => { if (CAP_RANK[c] > 0) orders[CAP_RANK[c]] = true; });
    const ranks = Object.keys(orders).map(Number).sort((a, b) => a - b);
    if (ranks.length > 1) return caps.filter((c) => c === "spouse" || CAP_RANK[c] === ranks[0]);
    return caps.slice();
  }
  function wrapText(text, width) {
    const chars = Array.from(String(text)), out = [];
    for (let i = 0; i < chars.length; i += width) out.push(chars.slice(i, i + width).join(""));
    return out;
  }
  function removeEntry(st, e) {
    if (e.capacity === "spouse") { st.spouse = null; return; }
    if (e.list) { const i = e.list.indexOf(e.p); if (i >= 0) e.list.splice(i, 1); }
  }
  // 一覧図・説明図の入力（state）に、二重資格者の表示方式を当てて、新しい state を返す（元は変えない）
  //   opts = { certified: 一覧図か, mode: "duplicate"|"single", show: { [pid]: [資格] }, policy: { spouseSibling } }
  //   duplicate … 資格ごとに枠を分けて、重複して書き、「同一人物」を付記する
  //   single    … 1つの枠に書く。載せる資格を選べる（選ばなければ、既定）。枠は、載せる資格のうち、先の資格の位置に出し、
  //               ほかの載せる資格は「兼 …」と付記する。載せない資格の枠は、書かない
  //   相続関係説明図（certified=false）は、いつも duplicate
  function applyDualDisplay(state, opts) {
    const o = opts || {};
    const st = JSON.parse(JSON.stringify(state));
    const mode = (o.certified !== false && o.mode === "single") ? "single" : "duplicate";
    const by = {};
    entriesOf(st).forEach((e) => {
      if (!e.p.pid || e.capacity === "after_heir") return;
      (by[e.p.pid] = by[e.p.pid] || []).push(e);
    });
    const nameOfEntry = (e) => plainRole(e.p.role) || capShort(e);
    Object.keys(by).forEach((pid) => {
      const g = by[pid];
      if (g.length < 2) return;
      if (mode === "duplicate") {
        g.forEach((e) => {
          const others = g.filter((x) => x !== e).map(nameOfEntry);
          e.p.notes = (e.p.notes || []).concat(wrapText("※「" + others.join("」「") + "」欄と同一人物", 13));
        });
        return;
      }
      const caps = capsOf(g);
      let show = (o.show && Array.isArray(o.show[pid])) ? o.show[pid].filter((c) => caps.indexOf(c) >= 0) : [];
      if (!show.length) show = defaultShow(caps, o.policy);
      const picked = g.filter((e) => show.indexOf(e.capacity) >= 0);
      const primary = picked.slice().sort((a, b) => CAP_PRIORITY.indexOf(a.capacity) - CAP_PRIORITY.indexOf(b.capacity))[0] || g[0];
      g.forEach((e) => { if (e !== primary) removeEntry(st, e); });
      picked.forEach((e) => {
        if (e === primary) return;
        let t = "兼 " + nameOfEntry(e);
        if ((e.capacity === "substitute" || e.capacity === "sibling_sub") && e.parent && e.parent.death) t += "（被代襲者 " + e.parent.death + "死亡）";
        primary.p.notes = (primary.p.notes || []).concat(wrapText(t, 13));
      });
    });
    return st;
  }
  // pid が同じ人を1人にまとめるための、先頭の人（estateUnits と同じ順）を選ぶときに使う
  function dedupeByPid(list) {
    const seen = {};
    return list.filter((u) => {
      if (!u || !u.pid) return true;
      if (seen[u.pid]) return false;
      seen[u.pid] = true;
      return true;
    });
  }

  // ============================================================
  // 親族関係の台帳（親子・婚姻・縁組）
  // ============================================================
  //  ledger.relations = {
  //    parentChild: [ { id, parent: pid, child: pid, kind: "natural"|"adoptive", adoptedOn: "和暦" } ],
  //    marriages:   [ { id, a: pid, b: pid, on: "和暦", endedOn: "和暦（離婚など。死別は、死亡年月日から分かる）" } ]
  //  }
  //  ・「誰が誰の親か」「誰と誰が夫婦か」という、被相続人（中心）が変わっても変わらない事実を、pid で持つ。
  //  ・各手続の親族（子・親・兄弟姉妹・配偶者・代襲者）は、被相続人から見た入力。台帳と突き合わせて、食い違いを知らせる。
  //  ・各手続の入力から台帳へ登録するとき（importRelations）の仮定: 被相続人の実子（養子・非嫡出子でない）は、配偶者の実子でもある。
  //    違えば、台帳の画面で直す（継子・連れ子など）。
  function normRelations(raw) {
    const out = { parentChild: [], marriages: [] };
    if (!raw || typeof raw !== "object") return out;
    (Array.isArray(raw.parentChild) ? raw.parentChild : []).forEach((r) => {
      if (!r || typeof r !== "object" || !r.parent || !r.child) return;
      out.parentChild.push({ id: r.id || newEntryId(), parent: String(r.parent), child: String(r.child), kind: r.kind === "adoptive" ? "adoptive" : "natural", adoptedOn: String(r.adoptedOn || "") });
    });
    (Array.isArray(raw.marriages) ? raw.marriages : []).forEach((m) => {
      if (!m || typeof m !== "object" || !m.a || !m.b) return;
      out.marriages.push({ id: m.id || newEntryId(), a: String(m.a), b: String(m.b), on: String(m.on || ""), endedOn: String(m.endedOn || "") });
    });
    return out;
  }
  // 各手続の入力から、親族関係を台帳に登録する（追加のみ。すでにあるものは変えない）。追加した件数を返す
  function importRelations(casesList, ledger) {
    const rel = ledger.relations = ledger.relations || normRelations(null);
    let added = 0;
    const hasPC = (par, ch) => rel.parentChild.some((r) => r.parent === par && r.child === ch);
    const addPC = (par, ch, kind) => {
      if (!par || !ch || par === ch || hasPC(par, ch)) return;
      rel.parentChild.push({ id: newEntryId(), parent: par, child: ch, kind, adoptedOn: "" });
      added++;
    };
    const addMar = (a, b) => {
      if (!a || !b || a === b) return;
      if (rel.marriages.some((m) => (m.a === a && m.b === b) || (m.a === b && m.b === a))) return;
      rel.marriages.push({ id: newEntryId(), a, b, on: "", endedOn: "" });
      added++;
    };
    casesList.forEach((c) => {
      const d = c.data || {}, dec = d.deceased || {};
      if (!dec.pid) return;
      const dd = dec.death || "";
      const sp = d.spouse && d.spouse.name && d.spouse.pid ? d.spouse : null;
      if (sp) addMar(dec.pid, sp.pid);
      // 子の系統（亡くなって数次相続になった人の相続人は、親子かどうか分からないので、登録しない）
      const kids = (arr, parentPid, other) => (arr || []).forEach((k) => {
        if (!k || typeof k !== "object" || !k.pid) return;
        addPC(parentPid, k.pid, k.isAdopted ? "adoptive" : "natural");
        if (other && !k.isAdopted && !k.isIllegitimate) addPC(other, k.pid, "natural");
        if (deathKindOf(k, dd) !== "after") kids(k.substitutes, k.pid, null);
      });
      kids(d.children, dec.pid, sp ? sp.pid : null);
      const parentsList = (d.parents || []).filter((p) => p && p.pid);
      parentsList.forEach((p) => addPC(p.pid, dec.pid, "natural"));
      (d.siblings || []).forEach((s) => {
        if (!s || !s.pid) return;
        let linked = parentsList;
        if (s.isHalfBlood) { const key = s.halfBloodParent === "father" ? "父" : "母"; linked = parentsList.filter((p) => String(p.role || "").indexOf(key) >= 0); }
        linked.forEach((p) => addPC(p.pid, s.pid, "natural"));
        if (deathKindOf(s, dd) !== "after") kids(s.substitutes, s.pid, null);
      });
    });
    return added;
  }
  // 台帳から見た、ある人（中心）の親族
  function deriveFamily(rel, center) {
    const spouses = [];
    (rel.marriages || []).forEach((m) => {
      if (m.endedOn) return;
      if (m.a === center) spouses.push(m.b); else if (m.b === center) spouses.push(m.a);
    });
    const children = rel.parentChild.filter((r) => r.parent === center).map((r) => ({ pid: r.child, kind: r.kind, adoptedOn: r.adoptedOn }));
    const parents = rel.parentChild.filter((r) => r.child === center).map((r) => ({ pid: r.parent, kind: r.kind }));
    const sib = {};
    parents.forEach((pp) => rel.parentChild.filter((r) => r.parent === pp.pid && r.child !== center).forEach((r) => { (sib[r.child] = sib[r.child] || []).push(pp.pid); }));
    const siblings = Object.keys(sib).map((pid) => ({ pid, via: sib[pid] }));
    return { spouses, children, parents, siblings };
  }
  // 台帳から見て、中心の相続で、その人がどの資格になるか（pid → 資格の一覧）。persons[pid] = { name, birth, death }
  // 子の系統は、先に亡くなった子の子（代襲）まで。縁組前に生まれた子は、養子の代襲相続人になれない（民法887条2項ただし書）
  function graphCapacities(rel, persons, center, decDeath) {
    const caps = {};
    const put = (pid, cap) => { (caps[pid] = caps[pid] || []); if (caps[pid].indexOf(cap) < 0) caps[pid].push(cap); };
    const died = (pid) => { const p = persons[pid]; return p && p.death ? deathKindOf(p, decDeath) : "alive"; };
    const fam = deriveFamily(rel, center);
    fam.spouses.forEach((pid) => { if (died(pid) !== "before") put(pid, "spouse"); });
    const descend = (parentPid, viaAdoption) => {
      rel.parentChild.filter((r) => r.parent === parentPid).forEach((r) => {
        const y = persons[r.child] || {};
        if (viaAdoption && viaAdoption.adoptedOn && hasDate(viaAdoption.adoptedOn) && hasDate(y.birth) && compareDate(y.birth, viaAdoption.adoptedOn) < 0) return;
        const k = died(r.child);
        if (k === "before") descend(r.child, viaAdoption); else put(r.child, "substitute");
      });
    };
    fam.children.forEach((c) => {
      const k = died(c.pid);
      if (k !== "before") put(c.pid, "child");
      else descend(c.pid, c.kind === "adoptive" ? c : null);
    });
    Object.keys(caps).forEach((k) => caps[k].sort((a, b) => CAP_PRIORITY.indexOf(a) - CAP_PRIORITY.indexOf(b)));
    return caps;
  }
  // 台帳そのものの矛盾（手続に関係なく）。persons[pid] = { name, birth, death }
  function checkRelations(rel, persons) {
    const msgs = [];
    const nm = (pid) => (persons[pid] && persons[pid].name) || "（氏名未入力）";
    // 循環（自分の先祖が自分の子孫になる）
    const kids = {};
    rel.parentChild.forEach((r) => { (kids[r.parent] = kids[r.parent] || []).push(r.child); });
    const state = {};
    let cyc = null;
    const dfs = (pid, path) => {
      if (cyc) return;
      state[pid] = 1;
      (kids[pid] || []).forEach((c) => {
        if (state[c] === 1) { cyc = path.concat([pid, c]); return; }
        if (!state[c]) dfs(c, path.concat([pid]));
      });
      state[pid] = 2;
    };
    Object.keys(kids).forEach((pid) => { if (!state[pid]) dfs(pid, []); });
    if (cyc) msgs.push({ level: "error", text: "親子の関係が、ぐるぐる回っています（" + cyc.map(nm).join(" → ") + "）。台帳の親子を見直してください。" });
    // 実の親が3人以上
    const nat = {};
    rel.parentChild.forEach((r) => { if (r.kind === "natural") (nat[r.child] = nat[r.child] || []).push(r.parent); });
    Object.keys(nat).forEach((c) => { if (nat[c].length > 2) msgs.push({ level: "error", text: nm(c) + "さんの実の親が、" + nat[c].length + "人登録されています（実の親は、2人までです）。" }); });
    // 親が、子より後に生まれている
    rel.parentChild.forEach((r) => {
      const a = persons[r.parent] || {}, b = persons[r.child] || {};
      if (hasDate(a.birth) && hasDate(b.birth) && compareDate(a.birth, b.birth) > 0) msgs.push({ level: "warn", text: nm(r.parent) + "さんが、子の" + nm(r.child) + "さんより後に生まれたことになっています。" });
    });
    // 縁組
    rel.parentChild.filter((r) => r.kind === "adoptive").forEach((r) => {
      const grandchildren = rel.parentChild.filter((x) => x.parent === r.child);
      if (!r.adoptedOn || !hasDate(r.adoptedOn)) {
        if (grandchildren.length) msgs.push({ level: "info", text: nm(r.parent) + "さんの養子の" + nm(r.child) + "さんに子がいます。縁組の年月日が未入力なので、縁組前に生まれた子がいないか確認できません（縁組前に生まれた子は、養親の相続で代襲相続人になれません）。" });
        return;
      }
      grandchildren.forEach((x) => {
        const y = persons[x.child] || {};
        if (hasDate(y.birth) && compareDate(y.birth, r.adoptedOn) < 0) msgs.push({ level: "warn", text: nm(x.child) + "さんは、" + nm(r.child) + "さんが" + nm(r.parent) + "さんの養子になる前（" + r.adoptedOn + "より前）に生まれています。" + nm(r.child) + "さんが先に亡くなっている場合、" + nm(x.child) + "さんは、" + nm(r.parent) + "さんの代襲相続人になれません（民法887条2項ただし書）。" });
      });
    });
    return msgs;
  }
  // ある手続の入力（data）と、台帳の食い違い。
  //   msgs[] = { level, text, fix?: { type: "add_child"|"add_parent"|"add_spouse"|"add_sibling"|"add_capacity", pid, capacity? } }
  function checkCase(data, label, rel, persons) {
    const msgs = [];
    const dec = (data && data.deceased) || {};
    if (!dec.pid) return msgs;
    const nm = (pid) => (persons[pid] && persons[pid].name) || "（氏名未入力）";
    const fam = deriveFamily(rel, dec.pid);
    const es = entriesOf(data);
    const allPids = es.map((e) => e.p.pid);
    const hasKids = (pid) => rel.parentChild.some((r) => r.parent === pid);
    const kindOf = (pid) => { const p = persons[pid]; return p && p.death ? deathKindOf(p, dec.death || "") : "alive"; };
    // 手続に入っていない親族
    fam.children.forEach((c) => {
      if (allPids.indexOf(c.pid) >= 0) return;
      if (kindOf(c.pid) === "before" && !hasKids(c.pid)) return;      // 先に亡くなり、子もいない人は、入れなくてよい
      msgs.push({ level: "warn", text: "「" + label + "」の手続: 台帳では、" + nm(c.pid) + "さんは被相続人の" + (c.kind === "adoptive" ? "養子" : "子") + "ですが、この手続に入っていません。", fix: { type: "add_child", pid: c.pid, adopted: c.kind === "adoptive" } });
    });
    fam.parents.forEach((pp) => {
      if (allPids.indexOf(pp.pid) >= 0 || kindOf(pp.pid) === "before") return;
      if (es.some((e) => e.capacity === "child" || e.capacity === "substitute")) return;   // 子がいれば、親は相続人にならない
      msgs.push({ level: "warn", text: "「" + label + "」の手続: 台帳では、" + nm(pp.pid) + "さんは被相続人の" + (pp.kind === "adoptive" ? "養親" : "親") + "ですが、この手続に入っていません。", fix: { type: "add_parent", pid: pp.pid } });
    });
    fam.spouses.forEach((pid) => {
      if (allPids.indexOf(pid) >= 0 || kindOf(pid) === "before") return;
      msgs.push({ level: "warn", text: "「" + label + "」の手続: 台帳では、" + nm(pid) + "さんは被相続人の配偶者ですが、この手続に入っていません。", fix: { type: "add_spouse", pid } });
    });
    if ((data.siblings || []).length > 0) {
      fam.siblings.forEach((s) => {
        if (allPids.indexOf(s.pid) >= 0 || (kindOf(s.pid) === "before" && !hasKids(s.pid))) return;
        msgs.push({ level: "warn", text: "「" + label + "」の手続: 台帳では、" + nm(s.pid) + "さんは被相続人の兄弟姉妹ですが、この手続に入っていません。", fix: { type: "add_sibling", pid: s.pid } });
      });
    }
    // 資格の不足（二重資格になるはずの人が、1つの欄にしか入っていない）
    const caps = graphCapacities(rel, persons, dec.pid, dec.death || "");
    Object.keys(caps).forEach((pid) => {
      if (caps[pid].length < 2) return;
      const have = es.filter((e) => e.p.pid === pid && e.capacity !== "after_heir").map((e) => e.capacity);
      if (!have.length) return;
      const lack = caps[pid].filter((c) => have.indexOf(c) < 0);
      if (!lack.length) return;
      msgs.push({ level: "info", text: "「" + label + "」の手続: 台帳では、" + nm(pid) + "さんは、" + caps[pid].map((c) => CAP_NAMES[c]).join("と") + "の二重資格になりますが、この手続には、" + have.map((c) => CAP_NAMES[c]).join("と") + "の資格でしか入っていません。", fix: { type: "add_capacity", pid, capacity: lack[0] } });
    });
    // 縁組前に生まれた子が、養子の代襲相続人として入っている
    es.forEach((e) => {
      if (e.capacity !== "substitute" || !e.parent || !e.parent.pid) return;
      const link = rel.parentChild.find((r) => r.parent === dec.pid && r.child === e.parent.pid && r.kind === "adoptive");
      const adoptedOn = link ? link.adoptedOn : "";
      if (adoptedOn && hasDate(adoptedOn) && hasDate(e.p.birth) && compareDate(e.p.birth, adoptedOn) < 0) {
        msgs.push({ level: "error", text: "「" + label + "」の手続: " + (e.p.name || "（氏名未入力）") + "さんは、養子の" + (e.parent.name || "") + "さんの縁組（" + adoptedOn + "）より前に生まれています。養親の相続では、代襲相続人になれません（民法887条2項ただし書）。この手続から外してください。" });
      }
    });
    return msgs;
  }

  // ============================================================
  // 日付（西暦の Date ↔ 和暦）と、期限の計算
  // ============================================================
  // [元号, 開始の年, 月(0始まり), 日, 西暦との差]
  const ERA_STARTS = [["令和", 2019, 4, 1, 2018], ["平成", 1989, 0, 8, 1988], ["昭和", 1926, 11, 25, 1925], ["大正", 1912, 6, 30, 1911], ["明治", 1868, 9, 23, 1867]];
  // Date → 「令和8年11月7日」（1年は「元」）。読めなければ ""
  const isDate = (d) => Object.prototype.toString.call(d) === "[object Date]" && !isNaN(d.getTime());   // 別の窓（iframe など）で作った Date も受け付ける
  function formatWareki(d) {
    if (!isDate(d)) return "";
    for (const [name, y, m, day, base] of ERA_STARTS) {
      if (d >= new Date(y, m, day)) {
        const ey = d.getFullYear() - base;
        return name + (ey === 1 ? "元" : ey) + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";
      }
    }
    return "";
  }
  // 起算日から n年以内の最終日の目安: 起算日の n年後の応当日の前日（起算日を含めて数える。安全側）。
  // 応当日がない（2月29日）ときは、その月の末日を応当日とする
  function deadlineAfterYears(d, n) {
    const y = d.getFullYear() + n;
    const lastDay = new Date(y, d.getMonth() + 1, 0).getDate();
    return new Date(y, d.getMonth(), Math.min(d.getDate(), lastDay) - 1);
  }
  // 18歳の誕生日（成年に達する日。年齢計算に関する法律により、誕生日の前日の終了とともに満年齢になるので、誕生日の0時から成年）
  function eighteenthBirthday(birth) {
    if (!isDate(birth)) return null;
    return new Date(birth.getFullYear() + 18, birth.getMonth(), birth.getDate());
  }

  root.Ledger = {
    shareParser: null,
    parseJa, dateKey, compareDate, hasDate, newPid, newEntryId, walkPersons, ensurePids,
    normalizeLedger, emptyLedger, acquirerUnits, isSuccessorIn, parseShare, ownShare, reduce, fracText, sameFrac,
    buildView, addressAt, latestAddress, replacePid, mergeLedgerPeople, REAL_ESTATE,
    entriesOf, dualGroups, dualCandidates, dualHints, defaultShow, applyDualDisplay, dedupeByPid, deathKindOf, CAP_NAMES, capsOf, plainRole,
    normRelations, importRelations, deriveFamily, graphCapacities, checkRelations, checkCase,
    formatWareki, deadlineAfterYears, eighteenthBirthday
  };
})(typeof window !== "undefined" ? window : globalThis);
