// 入力欄の色分け（デモデータの書き換え忘れを防ぐ）
//   ・デモのまま          : 薄い黄色（書き換えていない欄）
//   ・書き換え済み        : 薄い緑色
//   ・未入力（必須）      : 薄い赤色（見出しに「任意」などと書いていない、空欄の入力欄）
// 画面の部品（Vue）は、この色の判断には関わらない。入力画面（.view-input）の中の入力欄の値を、
// デモを読み込んだ直後の値（基準）と比べて、欄のclassに fm-demo / fm-edited / fm-empty を付けるだけ。
// 基準は、デモを読み込むたびに取り直す。保存ファイルの読込み・新しい被相続人の追加では、基準を持たず、「未入力（必須）」だけを示す。
// デモをベースにして入力しているときは、デモの値が全部入っているので、「未入力（必須）」の赤は、最後の入力タブを開いているときだけ出す（途中のタブでは出さない）。
// 基準を持たないとき（保存ファイルの読込み・新しい被相続人）は、これまでどおり、どのタブでも出す。
(function (root) {
  "use strict";
  const NS = (root.AppModules = root.AppModules || {});
  const SEL = ".view-input input, .view-input select, .view-input textarea";
  const SKIP_TYPES = ["checkbox", "radio", "file", "button", "submit", "hidden", "range", "color"];
  const OPTIONAL_WORDS = /任意|空欄|とき|なら|場合|省略|あれば/;
  const CLASSES = ["fm-demo", "fm-edited", "fm-empty"];
  const state = { demo: false, on: true, timer: 0 };

  // いま開いている入力タブが、最後のタブか（タブの並びの最後）
  function onLastTab() {
    const tabs = Array.from(root.document.querySelectorAll(".input-tabs .nav-tab[data-tab]"));
    if (tabs.length === 0) return true;
    const last = tabs[tabs.length - 1];
    return last.classList.contains("active");
  }
  // 「未入力（必須）」の赤を、いま出すか。デモをベースにしているときは、最後のタブだけ
  function showEmptyNow() { return !state.demo || onLastTab(); }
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
    // 遺言を作る人が、自分を「被相続人」として入力するとき（遺言書の文例を作るとき）は、死亡の日は、まだない
    if (root.__willMaking && t != null && /死亡/.test(t)) return false;
    return t != null && !OPTIONAL_WORDS.test(t);
  }
  function apply(el, cls) {
    const cur = el.__fm || "";
    if (cur === cls && (!cls || el.classList.contains(cls))) return;
    CLASSES.forEach((c) => { if (c !== cls) el.classList.remove(c); });
    if (cls) el.classList.add(cls);
    el.__fm = cls;
  }
  function clear() { fields().forEach((el) => apply(el, "")); badges(); }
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
      if (v === "") { if (requiredLike(el) && showEmptyNow()) cls = "fm-empty"; }
      else if (state.demo) cls = el.__fmBase === v ? "fm-demo" : "fm-edited";
      apply(el, cls);
    });
    badges();
  }
  // 指定した範囲（タブの中身など）の、未入力の必須の欄。色分けの有無（オン・オフ）に関係なく数える
  function missingIn(panel) {
    if (!panel) return [];
    return fields().filter((el) => panel.contains(el)).filter((el) => {
      if (el.value !== "") return false;
      if (el.tagName === "SELECT") { const ed = el.closest(".era-date"); if (ed && Array.from(ed.querySelectorAll("input")).every((i) => i.value === "")) return false; }
      return requiredLike(el);
    });
  }
  // 入力タブの見出しに、未入力の必須の欄の数を出す（タブ＝data-tab。数は data-missing。見た目は CSS）
  function badges() {
    const tabs = root.document.querySelectorAll(".input-tabs .nav-tab[data-tab]");
    tabs.forEach((t) => {
      const panel = root.document.querySelector('.view-input [data-tab="' + t.getAttribute("data-tab") + '"]');
      const n = state.on && panel && showEmptyNow() ? missingIn(panel).length : 0;
      if (n > 0) t.setAttribute("data-missing", String(n)); else t.removeAttribute("data-missing");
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
    ["input", "change", "click"].forEach((ev) => root.document.addEventListener(ev, schedule, true));
  }
  NS.DemoMarks = { snapshot, refresh, setOn, state, missingIn, onLastTab, showEmptyNow };
  root.DemoMarks = NS.DemoMarks;
})(typeof window !== "undefined" ? window : globalThis);
