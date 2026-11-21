// 入力欄の色分け（デモデータの書き換え忘れを防ぐ）
//   ・デモのまま          : 薄い黄色（書き換えていない欄）
//   ・書き換え済み        : 薄い緑色
//   ・未入力（必須）      : 薄い赤色（見出しに「任意」などと書いていない、空欄の入力欄）
// 画面の部品（Vue）は、この色の判断には関わらない。入力画面（.view-input）の中の入力欄の値を、
// デモを読み込んだ直後の値（基準）と比べて、欄のclassに fm-demo / fm-edited / fm-empty を付けるだけ。
// 基準は、デモを読み込むたびに取り直す。保存ファイルの読込み・新しい被相続人の追加では、基準を持たず、「未入力（必須）」だけを示す。
(function (root) {
  "use strict";
  const NS = (root.AppModules = root.AppModules || {});
  const SEL = ".view-input input, .view-input select, .view-input textarea";
  const SKIP_TYPES = ["checkbox", "radio", "file", "button", "submit", "hidden", "range", "color"];
  const OPTIONAL_WORDS = /任意|空欄|とき|なら|場合|省略|あれば/;
  const CLASSES = ["fm-demo", "fm-edited", "fm-empty"];
  const state = { demo: false, on: true, timer: 0 };

  function fields() {
    return Array.from(root.document.querySelectorAll(SEL)).filter((el) => SKIP_TYPES.indexOf(el.type) < 0 && !el.closest(".toolbar, [data-nomark]"));
  }
  function labelText(el) {
    const g = el.closest(".form-group");
    const lab = g ? g.querySelector("label") : null;
    return lab ? lab.textContent : null;
  }
  // 空のとき、「必須」とみなす欄: 氏名の欄、または、見出しに「任意」などと書いていない欄（選択肢は、対象にしない）
  function requiredLike(el) {
    if (el.tagName === "SELECT" || el.disabled || el.readOnly || el.hasAttribute("data-opt")) return false;
    if (el.hasAttribute("data-req") || el.classList.contains("person-item-name-input")) return true;
    if (/郵便番号/.test(el.placeholder || "")) return false;   // 郵便番号は、住所の補助（住所から自動で入る）
    const t = labelText(el);
    return t != null && !OPTIONAL_WORDS.test(t);
  }
  function apply(el, cls) {
    const cur = el.__fm || "";
    if (cur === cls && (!cls || el.classList.contains(cls))) return;
    CLASSES.forEach((c) => { if (c !== cls) el.classList.remove(c); });
    if (cls) el.classList.add(cls);
    el.__fm = cls;
  }
  function clear() { fields().forEach((el) => apply(el, "")); }
  function refresh() {
    if (!root.document) return;
    if (!state.on) { clear(); return; }
    fields().forEach((el) => {
      const v = el.value;
      // 日付の元号の選択肢は、年月日が空のあいだは、色を付けない（既定値が入っているだけで、デモのデータではない）
      if (el.tagName === "SELECT") {
        const ed = el.closest(".era-date");
        if (ed && Array.from(ed.querySelectorAll("input")).every((i) => i.value === "")) { apply(el, ""); return; }
      }
      if (state.demo && el.__fmBase === undefined) el.__fmBase = v;   // 後から出てきた欄は、そのときの値を基準にする
      let cls = "";
      if (v === "") { if (requiredLike(el)) cls = "fm-empty"; }
      else if (state.demo) cls = el.__fmBase === v ? "fm-demo" : "fm-edited";
      apply(el, cls);
    });
  }
  function schedule() {
    if (state.timer) return;
    state.timer = root.setTimeout(() => { state.timer = 0; refresh(); }, 0);
  }
  // 基準を取り直す（デモを読み込んだ直後は demo = true。それ以外は false）
  function snapshot(demo) {
    state.demo = !!demo;
    fields().forEach((el) => { if (state.demo) el.__fmBase = el.value; else delete el.__fmBase; });
    refresh();
  }
  function setOn(on) { state.on = !!on; refresh(); }
  if (root.document) {
    ["input", "change"].forEach((ev) => root.document.addEventListener(ev, schedule, true));
  }
  NS.DemoMarks = { snapshot, refresh, setOn, state };
  root.DemoMarks = NS.DemoMarks;
})(typeof window !== "undefined" ? window : globalThis);
