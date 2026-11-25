/* 住所・所在の文字列を、郵便番号から作り直す共通の部品（通信しない）。
   不動産の所在も、人の住所も、この部品を使う。js/offices.js・js/postal.js・js/postaltown.js を使う。 */
(function () {
  const AM = (window.AppModules = window.AppModules || {});
  const O = AM.Offices, P = AM.Postal || null, T = AM.PostalTown || null;
  // 郵便番号の表記ゆれ（七ヶ浜・七ケ浜、須惠・須恵、郡の有無、島名つきの村名）をそろえるための正規化
  const cityKey = (t) => String(t || "").replace(/[ヶヵｹ]/g, "ケ").replace(/惠/g, "恵").replace(/^(三宅島|八丈島)/, "").replace(/^.+?郡/, "");
  // 郵便番号の市区町村名を、市区町村のプルダウンにある名前にそろえる（そろわなければ、そのまま）
  function canonicalCity(pf, raw) {
    const m = O.municipalityOf(pf, raw);
    if (m.len) return m.len === raw.length ? m.text : raw;     // そのまま選べる（政令指定都市の区つきも含む）。字の書き方だけが違うときは、プルダウンの名前に
    const key = cityKey(raw);
    for (const g of O.municipalityGroups(pf)) for (const it of g.items) if (cityKey(it.text) === key) return it.text;
    return raw;
  }
  // 所在の先頭の市区町村の長さ。政令指定都市で、プルダウンが「千葉市」までのときは、続く区まで含める
  function muniSpan(pf, rest) {
    const m = O.municipalityOf(pf, rest);
    if (!m.len) return 0;
    let len = m.len;
    if (/市$/.test(rest.slice(0, len))) { const w = rest.slice(len).match(/^[\u4E00-\u9FFF々ヶケ]{1,4}区/); if (w) len += w[0].length; }
    return len;
  }
  // 先頭の都道府県を、選んだものに替える（外すときは、都道府県だけを取る）
  function setPref(text, name) {
    const oldPref = O.detectPref(text);
    let rest = O.afterPref(text);
    if (name && name !== oldPref) {
      // 前の都道府県の市区町村（東京都の「世田谷区」など）が、新しい都道府県のものでなければ、外す
      const old = oldPref ? O.municipalityOf(oldPref, rest) : { len: 0 };
      const cur = O.municipalityOf(name, rest);
      if (!cur.len) {
        if (old.len) rest = rest.slice(old.len);
        else if (!oldPref) { const any = O.municipalityOfAny(rest); if (any.len) rest = rest.slice(any.len); }
      }
    }
    return (name || "") + rest;
  }
  // 都道府県のあとの市区町村を、郵便番号の市区町村に替える（もう同じなら、そのまま）
  function setCity(text, pf, city) {
    const t = canonicalCity(pf, city);
    let rest = O.afterPref(text).replace(/^\s+/, "");
    if (rest.startsWith(t)) return pf + rest;
    const span = muniSpan(pf, rest);
    if (span) rest = rest.slice(span);
    else rest = rest.replace(/^〇(市|区|町|村|郡)?/, "");
    return pf + t + rest;
  }
  // 7桁の郵便番号が決める字名（町域）まで入れる。すでに同じ字名まで入っていれば、そのまま（丁目・番地が続いていてもよい）。
  // 違う字名なら、郵便番号の字名に替える（前の字名に続いていた丁目・番地は、別の場所のものなので外す）
  function setTown(text, pf, city, town) {
    const t = canonicalCity(pf, city);
    const rest = O.afterPref(text).replace(/^\s+/, "");
    return pf + (rest.startsWith(t + town) ? rest : t + town);
  }
  // 郵便番号から、住所・所在の文字列を作り直す。郵便番号で決まらなければ、そのまま返す
  function fillFromPostal(text, postal) {
    const found = P ? P.lookup(postal) : { pref: "", city: "" };
    const pf = found.pref || O.prefFromPostal(postal);          // 全国の郵便番号の表で決まらなければ、上3桁の表を使う
    if (!pf) return text || "";
    let loc = text || "";
    if (O.detectPref(loc) !== pf) loc = setPref(loc, pf);
    if (!found.city) return loc;
    const town = T ? T.town(postal) : "";
    return town ? setTown(loc, pf, found.city, town) : setCity(loc, pf, found.city);
  }
  // 市区町村名の表記を、公式の表記にそろえる（「ケ」と「ヶ」、「惠」と「恵」の違いだけ）。
  // 使う表は、市区町村のプルダウンの名前（js/offices.js）と、郵便番号の表の市区町村名（js/postal.js。全国地方公共団体コードの名称）。
  // どちらにも同じ名前があって、字だけが違うときだけ直す。2つの表で食い違う・同じ読みの別の市区町村がある、ときは、直さない。
  // 字名（町域）は、直さない。郵便番号の表の字名は、日本郵便の表記で、JIS X 0208-1983 の範囲外の字が別の字やひらがなに置き換えられており、
  // 公称の町名であるという保証もないため（日本郵便「郵便番号データの説明」）。都道府県名がない住所は、直さない。
  const offKey = (t) => String(t || "").replace(/[ヶヵｹ]/g, "ケ").replace(/惠/g, "恵");
  let officialIdx = null;
  function officialIndex() {
    if (officialIdx) return officialIdx;
    officialIdx = {};
    const put = (pf, name) => {
      const m = (officialIdx[pf] = officialIdx[pf] || {});
      const k = offKey(name);
      m[k] = m[k] || [];
      if (m[k].indexOf(name) < 0) m[k].push(name);
    };
    if (P) P.cities().forEach((c) => put(c.pref, c.city.replace(/^(三宅島|八丈島)/, "")));
    return officialIdx;
  }
  function officialCity(text) {
    const raw = String(text == null ? "" : text);
    const none = { text: raw, from: "", to: "" };
    const pf = O.detectPref(raw);
    if (!pf) return none;
    const at = raw.indexOf(pf) + pf.length;
    let rest = raw.slice(at);
    const lead = rest.match(/^\s*/)[0];
    rest = rest.slice(lead.length);
    const idx = officialIndex()[pf];
    if (!idx) return none;
    const menu = new Set();
    for (const g of O.municipalityGroups(pf)) for (const it of g.items) menu.add(it.text);
    for (let n = Math.min(rest.length, 12); n >= 2; n--) {
      const sub = rest.slice(0, n);
      const cand = idx[offKey(sub)];
      if (!cand) continue;
      if (cand.indexOf(sub) >= 0 || cand.length !== 1) return none;           // すでに公式の表記／決められない
      const off = cand[0];
      // プルダウンの名前と食い違うときは、直さない（2つの表の、どちらが公式か決められない）
      if (menu.size && !menu.has(off) && [...menu].some((m) => offKey(m) === offKey(off))) return none;
      return { text: raw.slice(0, at) + lead + off + rest.slice(n), from: sub, to: off };
    }
    return none;
  }
  AM.AddressTools = { cityKey, canonicalCity, muniSpan, setPref, setCity, setTown, fillFromPostal, officialCity };
})();
