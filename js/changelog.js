// 更新履歴と、版の付け方。版（Ver.）と日付は、この1か所だけで決める（画面の最下部・保存ファイルの版・更新履歴は、ここから出る）。
// 新しい版を出すときは、entries の先頭に、1つ足す（版は、前の版より大きくする）。
(function (root) {
  "use strict";
  const POLICY = [
    "版は「Ver.主.副」です。**主**は、保存ファイルの形式が変わるとき、または、使い方が大きく変わるときに上げます。**副**は、新機能・改良・修正を、まとめて配布するたびに、1ずつ上げます。",
    "版と日付は、**配布（新しい版のzipを渡すとき）にだけ**更新します。途中の作業では、変えません。",
    "更新履歴には、その版の変更を、「新しい書類」「判定・計算の改良」「画面」「手引き」「修正」「確認の状況」に分けて書きます。確認できていないことも、書きます。",
    "Ver.5.10 より前の、細かい中間版（Ver.1.90〜5.10。作業のたびに上げていた）は、成果の大きさと合っていなかったので、Ver.5.10 に、まとめて記載しています。"
  ];
  const ENTRIES = [
    {
      version: "5.12", date: "2026.11.28", title: "スマートフォン幅と印刷の不具合の修正、画面の整理",
      groups: [
        { label: "画面", items: [
          "スマートフォンの幅で、4つのタブが横にはみ出していたのを修正（長いチェック欄は折り返す、出生と死亡の日付は縦に並べる、人物カードの印は折り返す）",
          "スマートフォンでは、画面の上に固定するのを入力タブの行だけにした（固定が画面の約2割を占めていた）。入力タブは、横にスクロールする1段",
          "「申請情報」の書類のタブを、出す先（登記所・税務署・家庭裁判所・相手方ほか）ごとの2段にした（全部の書類を選ぶと、15個が3段に折り返していた）",
          "説明文と相続人の一覧の表の文字の大きさをそろえた（一部が16pxに戻っていた）。「前へ／次へ」の帯、削除ボタン、閉じた折りたたみの箱の余白、スマートフォンの表（横にスクロール）を整えた",
          "「戸籍の死亡の記載」の欄を、出生の中から、死亡の下に移した"] },
        { label: "印刷", items: [
          "法定相続情報一覧図と相続関係説明図が、余白「なし」で印刷すると、1ページ目が白紙になる不具合を修正（用紙をA4・余白0で印刷する指定を追加し、画面用のヘッダーを印刷では隠した）",
          "画面に「（印刷されません）」と出る注意が、印刷されていたのを修正",
          "印刷では、図の文字と線を黒にした（画面の配色は、そのまま。灰青は、白黒のレーザープリンタで薄く出るため）"] },
        { label: "入力", items: [
          "スマートフォンで、電話番号・メールアドレス・住民票コード・通数の欄に、合ったキーボードが出るようにした",
          "ブラウザの自動入力の候補（保存済みの氏名・住所）が、入力欄に出ないようにした"] }
      ],
      verify: "実際のブラウザ（Chromium）で、PC幅（1280px）とスマートフォン幅（390px）、ライトモード・ダークモードの全タブと、全書類のA4印刷（PDF）を確認しました。実機のスマートフォン・プリンタ、Firefox・Safari での確認は、まだです。法律の記述は、通達・解説で確認し、先例・判例・条文の原文の多くは、未取得です。遺言書・通知書の文例は、専門家の確認を受けていません。確認が必要な項目は、dev/VERIFY.md に一覧があります。"
    },
    {
      version: "5.11", date: "2026.11.27", title: "更新履歴の表示と、版の管理の見直し",
      groups: [
        { label: "画面", items: ["画面の最下部の版を押すと、更新履歴（変更の分類・確認の状況・版の付け方）が出る"] },
        { label: "管理", items: ["版と日付を、changelog.js の1か所で決めるようにした（画面・保存ファイル・更新履歴が、同じ値になる）", "版が、配布のときにだけ上がるルールにした（途中の作業では、変えない）", "確認が必要な項目の一覧（dev/VERIFY.md）と、新しい版を出す手順（README.md）を追加した"] }
      ],
      verify: "自動の試験（疑似ブラウザ）で確認しています。実際のブラウザ・印刷・スマートフォンでの確認は、まだです。"
    },
    {
      version: "5.10", date: "2026.11.27", title: "新しい書類の追加と、遺言まわり・二重資格・画面の整理（令和8年11月22日〜27日の作業をまとめた版）",
      groups: [
        { label: "新しい書類", items: [
          "相続人申出書（相続人申告登記）", "準確定申告の付表（兼相続人の代表者指定届出書）", "申告期限後3年以内の分割見込書", "遺産が未分割であることについてやむを得ない事由がある旨の承認申請書",
          "相続放棄申述書（家庭裁判所）", "遺言書の検認申立書（家庭裁判所）", "遺留分侵害額請求の通知書", "遺贈放棄の通知書", "戸籍謄本等の郵送請求書",
          "遺言書の文例・財産目録・公証役場への依頼メモ（遺言を作る人向け）"] },
        { label: "判定・計算の改良", items: [
          "二重資格：戸籍で確かめる質問、ボタンで2つ目の資格を作る、同じ人の欄への写し、登記実務に合わせた相続分（孫養子は合算、配偶者と兄弟姉妹は配偶者のみ）、順位の違う資格の整理",
          "死亡の日が推定・不詳のとき：戸籍の記載を登記原因に使う、死亡の先後を選ぶ（同時死亡の推定）",
          "遺言と異なる遺産分割：条件の確認、協議書への自動の記載、遺言執行者・受遺者の同意欄、登記所の回答の選択",
          "遺言の言い回しから手続を調べる（11種類）、こう分けたい→こう書く（8種類）、遺言の文を入れて読み方を調べる、遺留分の割合の確認、取得者が先に亡くなったときの補充",
          "預貯金の入力を、金融機関・支店・種類・口座番号に分けた", "登記原因の日付に、戸籍の記載をそのまま使えるようにした"] },
        { label: "画面", items: [
          "入力タブの下の「前へ／次へ」と現在位置、「未入力の欄へ」、各タブの未入力の数、色分け（未入力＝赤、デモのまま＝黄、ダークモード対応）",
          "相続人の一覧と法定相続分（行を押すと、その人の欄へ）、続柄の候補（ホバー）と「？」の説明、作成者の選択（生きている人だけ・1人だけ）、モーダルの右上の閉じるボタン、遺言タブは、遺言書があるときだけ"] },
        { label: "手引き", items: [
          "新しい節：電話での確認のしかた／遺言の言い回しと、手続の違い／遺言書を作る（自筆証書・公正証書・保管制度）／自動で出せるものと、自分で入力するもの",
          "拡充：遺言執行者の権限（条文で裏取り）、条件ごとの追加の添付書類、原本還付、死亡の日が推定のとき、検認、相続放棄" ] },
        { label: "修正", items: [
          "相続人への特定遺贈は、農地法第3条の許可が不要（農業委員会への届出は要る）に訂正", "協議書のなお書きを、任意にした（登記実務に決まりが見つからなかったため）",
          "文案づくりのとき、「相続財産」タブが出ない不具合を修正"] }
      ],
      verify: "自動の試験（疑似ブラウザ）で、動作と文面を確認しています。実際のブラウザ・印刷・スマートフォンでの確認は、まだです。法律の記述は、通達・解説で確認し、先例・判例・条文の原文の多くは、未取得です。遺言書・通知書の文例は、専門家の確認を受けていません。確認が必要な項目は、dev/VERIFY.md に一覧があります。"
    }
  ];
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function bold(s) { return esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>"); }
  function latestText() { const e = ENTRIES[0]; return "Ver." + e.version + " (" + e.date + ")"; }
  function html() {
    let h = '<div class="modal-title">更新履歴</div><div class="changelog-body">';
    ENTRIES.forEach((e, i) => {
      h += '<details class="changelog-entry"' + (i === 0 ? " open" : "") + '><summary><strong>Ver.' + esc(e.version) + "</strong>（" + esc(e.date) + "）　" + esc(e.title) + "</summary>";
      e.groups.forEach((g) => { h += '<div class="changelog-group"><div class="changelog-label">' + esc(g.label) + "</div><ul>" + g.items.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul></div>"; });
      if (e.verify) h += '<div class="changelog-verify"><strong>確認の状況</strong>：' + esc(e.verify) + "</div>";
      h += "</details>";
    });
    h += '<details class="changelog-entry"><summary><strong>版の付け方</strong></summary><ul>' + POLICY.map((x) => "<li>" + bold(x) + "</li>").join("") + "</ul></details></div>";
    return h;
  }
  function open() {
    const doc = root.document; if (!doc || doc.getElementById("changelog-modal")) return;
    const ov = doc.createElement("div"); ov.id = "changelog-modal"; ov.className = "modal-overlay";
    ov.innerHTML = '<div class="modal-box help-modal changelog-modal"><button type="button" class="modal-close" aria-label="閉じる">×</button>' + html() + "</div>";
    const close = () => { if (ov.parentNode) ov.parentNode.removeChild(ov); };
    ov.addEventListener("click", (ev) => { if (ev.target === ov) close(); });
    ov.querySelector(".modal-close").addEventListener("click", close);
    doc.body.appendChild(ov);
  }
  function init() {
    const doc = root.document; if (!doc) return;
    const el = doc.getElementById("app-revised"); if (!el) return;
    el.textContent = latestText(); el.setAttribute("role", "button"); el.setAttribute("tabindex", "0"); el.setAttribute("title", "更新履歴を見る"); el.classList.add("app-revised-link");
    el.addEventListener("click", open);
    el.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } });
  }
  root.AppChangelog = { entries: ENTRIES, policy: POLICY, latestText, open, init };
  if (root.document) { if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", init); else init(); }
})(typeof window !== "undefined" ? window : globalThis);
