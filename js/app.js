/* ============================================================
   app.js
   ------------------------------------------------------------
   Vueアプリ本体。フォーム状態の保持とCRUD操作のみを担当し、
   サンプルデータ生成は AppModules.SampleData、
   法定相続情報一覧図の描画は AppModules.DiagramEngine に委譲する。

   ------------------------------------------------------------
   作成者の排他制御について:
   「作成者」は原則1名（相続人の誰か、または代理人）に限定される。
   そのため各人物の isCreator と、代理人モード(creator.isAgentMode)
   は相互排他になるよう、必ず clearAllCreatorFlags() 経由で
   切り替える。個々の checkbox に直接 v-model で isCreator を
   バインドしていない（それだと他をクリアできないため）。

   代襲相続について:
   ・子の系統（直系卑属）は再代襲が民法上認められているため、
     子の代襲者はさらに自分自身の代襲者を持てる（substitutes配列を
     再帰的に持つ）。
   ・兄弟姉妹の系統は代襲が一代限り（民法889条2項が887条3項を
     準用しないため再代襲なし）のため、兄弟姉妹の代襲者は
     さらに代襲者を持てない（substitutesフィールドを持たせない）。
   ・代襲者をすべて削除したら、自動入力していた死亡日もクリアする
     （削除しても死亡日欄だけ残り続けるという不具合を防ぐため）。
   ・子・兄弟姉妹の「死亡」欄は「被相続人より先に死亡している場合」
     専用の欄である。被相続人の死亡後にその相続人が死亡した場合
     （数次相続）は、この法定相続情報一覧図における相続人としての地位に変わりは
     ないため、この欄には入力しない（入力すると代襲者がいない限り
     法定相続情報一覧図から除外されてしまうため）。

   非嫡出子について:
   ・非嫡出子の記載パターンは、平成25年9月4日以前に開始した相続に
     限られる（それ以降は嫡出子・非嫡出子の相続分が同等になり、
     この特別な記載様式を用いる対象ではなくなるため）。
   ・被相続人の死亡日から可能な範囲で自動判定し、条件を満たさない
     場合は警告を表示する（自由入力のため完全な自動判定はできない
     場合がある）。
   ============================================================ */

(function () {
  "use strict";

  const { createApp, ref, reactive, computed, provide, onMounted, onUpdated, nextTick, watch } = Vue;
  const { SampleData, DiagramEngine, SubstituteEditorComponent } = window.AppModules;
  const AssetDemos = window.AppModules.AssetDemos || [];


  // ------------------------------------------------------------
  // 和暦の日付文字列（例: "平成24年3月1日"）を西暦に変換する。
  // 解析できない場合は null を返す（プレースホルダの「〇」等）。
  // ------------------------------------------------------------
  const ERA_START_YEAR = { "明治": 1868, "大正": 1912, "昭和": 1926, "平成": 1989, "令和": 2019 };
  function parseJapaneseEraDate(str) {
    if (!str) return null;
    const m = String(str).match(/(明治|大正|昭和|平成|令和)\s*(元|[0-9]+)\s*年\s*([0-9]+)\s*月\s*([0-9]+)\s*日/);
    if (!m) return null;
    const eraStart = ERA_START_YEAR[m[1]];
    if (!eraStart) return null;
    const y = m[2] === "元" ? 1 : parseInt(m[2], 10);
    const month = parseInt(m[3], 10);
    const day = parseInt(m[4], 10);
    if (isNaN(y) || isNaN(month) || isNaN(day)) return null;
    return { year: eraStart + y - 1, month, day };
  }
  const ILLEGITIMATE_CUTOFF = { year: 2013, month: 9, day: 4 }; // 平成25年9月4日
  function compareYMD(a, b) {
    if (a.year !== b.year) return a.year - b.year;
    if (a.month !== b.month) return a.month - b.month;
    return a.day - b.day;
  }
  // 戻り値: true=条件を満たす(この日以前), false=満たさない, null=判定不能
  window.AppModules.checkIllegitimatePatternDate = function (deathStr) {
    const parsed = parseJapaneseEraDate(deathStr);
    if (!parsed) return null;
    return compareYMD(parsed, ILLEGITIMATE_CUTOFF) <= 0;
  };

  // 日付の入力欄。「令和 年 月 日」の枠で入力し、年と月は現在の日付が自動で入る。
  // 値は「令和8年10月5日」の形の文字列（未入力の部分は「〇」）で、書類にそのまま使う。
  // 続柄の入力部品。入力欄にはカッコを出さず、中身（長男・妻など）だけを入力する。
  // カッコは自動で付き、保存される値は「（長男）」のようにカッコつき（図に出力するときもカッコつき）。
  const ParenInput = {
    props: { modelValue: { type: String, default: "" }, placeholder: { type: String, default: "" }, candidates: { type: Array, default: () => [] } },
    emits: ["update:modelValue"],
    data() { return { composing: false }; },
    computed: {
      inner() { return String(this.modelValue || "").replace(/^[（(]+/, "").replace(/[）)]+$/, ""); }
    },
    methods: {
      commit(e) {
        const raw = e.target.value;
        const clean = raw.replace(/[（）()]/g, "");   // 自分でカッコを打っても二重にならない
        if (clean !== raw) e.target.value = clean;
        this.$emit("update:modelValue", clean.trim() ? "（" + clean + "）" : "");
      },
      onInput(e) { if (!this.composing && !e.isComposing) this.commit(e); },
      pick(c) { this.$emit("update:modelValue", "（" + c + "）"); },
      onCompEnd(e) { this.composing = false; this.commit(e); }
    },
    template: `<span class="paren-input"><input type="text" class="paren-field" :value="inner" :placeholder="placeholder" @input="onInput" @compositionstart="composing = true" @compositionend="onCompEnd" @click.stop><span v-if="candidates.length" class="paren-cands"><button type="button" v-for="c in candidates" :key="c" @mousedown.prevent="pick(c)" @click.stop>{{ c }}</button></span></span>`
  };
  // 亡くなっている人の入力欄（「死亡」にチェックを入れたあとに出る）。
  // 死亡年月日（元号のプルダウン＋数字）を入力する。被相続人より先か後かは、日付で判定する。
  const DeadFields = {
    props: {
      person: { type: Object, required: true },
      judgeFn: { type: Function, required: true },        // 判定の説明文を返す
      checkFn: { type: Function, default: null }          // 日付が最後まで入力されたら呼ぶ（相続人にならない場合の注意）
    },
    methods: {
      setDate(v) { this.person.death = v; },
      onComplete() { if (this.checkFn) this.checkFn(this.person); }
    },
    template: `
      <div v-if="person.death" class="dead-box">
        <div class="form-group">
          <label>死亡年月日</label>
          <era-date :model-value="person.death" kind="death" :not-before="person.birth" @update:modelValue="setDate" @complete="onComplete"></era-date>
        </div>
        <div v-if="judgeFn(person)" class="dead-judge">{{ judgeFn(person) }}</div>
        <div class="form-group">
          <label>戸籍の死亡の記載（推定・不詳のときだけ） <button type="button" class="note-q" title="説明" aria-label="説明" @click.stop.prevent="$root.openDeathEstNote()">？</button></label>
          <input type="text" v-model="person.deathText" placeholder="例：推定令和8年7月1日／令和8年7月1日から同月10日の間／年月日不詳" @click.stop>
        </div>
        <div class="form-group">
          <label>死亡の先後（日付から決まらないときに選ぶ）</label>
          <select v-model="person.deathOrder" @click.stop>
            <option value="">日付から自動で判定する</option>
            <option value="before">被相続人より先に亡くなった</option>
            <option value="after">被相続人の死亡後に亡くなった</option>
            <option value="same">先後が分からない（同時に死亡したと推定される）</option>
          </select>
        </div>
        <div v-if="person.deathOrder === 'same'" class="dead-judge">同時死亡の推定（民法第32条の2）：互いに相続しません。この方が子などのときは、その子（孫）が代襲相続します。先後が「明らか」といえるかは、戸籍の記載などによるので、登記所か専門家に確認してください。</div>
      </div>`
  };
  // ------------------------------------------------------------
  // 和暦の日付: 元号はプルダウン、年月日は数字だけを入力する。ありえない日付は、入力を受け付けない。
  // ------------------------------------------------------------
  const ERA_DEF = {
    "明治": { base: 1867, start: 18680125, end: 19120729 },
    "大正": { base: 1911, start: 19120730, end: 19261224 },
    "昭和": { base: 1925, start: 19261225, end: 19890107 },
    "平成": { base: 1988, start: 19890108, end: 20190430 },
    "令和": { base: 2018, start: 20190501, end: 99991231 }
  };
  const ERA_ORDER = ["令和", "平成", "昭和", "大正", "明治"];
  const toHalf = (v) => String(v == null ? "" : v).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0));
  // 「昭和45年3月〇日」→ { era, y, m, d }（未入力・〇は null）。日付の形でなければ null
  function parseJa(str) {
    const t = toHalf(str).replace(/\s/g, "");
    const m = t.match(/(令和|平成|昭和|大正|明治)(元|\d+|〇)?年(\d+|〇)?月(\d+|〇)?日/);
    if (!m) return null;
    const n = (x) => (x === undefined || x === "〇" ? null : x === "元" ? 1 : parseInt(x, 10));
    return { era: m[1], y: n(m[2]), m: n(m[3]), d: n(m[4]) };
  }
  function composeJa(p) { return p.era + (p.y || "〇") + "年" + (p.m || "〇") + "月" + (p.d || "〇") + "日"; }
  // 2つの和暦の日付の前後（a が前なら -1、同じ日なら 0、後なら 1。年月日が足りず決められなければ null）
  function compareJa(a, b) {
    if (!a || !b || a.y === null || b.y === null) return null;
    const ga = ERA_DEF[a.era].base + a.y, gb = ERA_DEF[b.era].base + b.y;
    if (ga !== gb) return ga < gb ? -1 : 1;
    if (a.m === null || b.m === null) return null;
    if (a.m !== b.m) return a.m < b.m ? -1 : 1;
    if (a.d === null || b.d === null) return null;
    if (a.d !== b.d) return a.d < b.d ? -1 : 1;
    return 0;
  }
  // ありえない日付なら、その理由を返す（問題なければ ""）。年・月・日は、数字か null（未入力）。
  //   入力中に確かめる「暦のうえで、ありえない日付」（13月、2月30日、昭和65年、元号の切り替え前後など）。
  function hardJaProblem(p) {
    const def = ERA_DEF[p.era];
    if (!def) return "元号が正しくありません";
    const y = p.y, m = p.m, d = p.d;
    if (y !== null && y < 1) return "年は、1以上を入力してください";
    if (m !== null && (m < 1 || m > 12)) return "月は、1〜12を入力してください";
    if (d !== null && (d < 1 || d > 31)) return "日は、1〜31を入力してください";
    const sy = Math.floor(def.start / 10000), ey = Math.floor(def.end / 10000);
    const gy = y === null ? null : def.base + y;
    if (gy !== null && (gy < sy || gy > ey)) return p.era + y + "年は、ありません";
    if (gy !== null && m !== null && p.era !== "明治") {
      if (gy === sy && m < Math.floor(def.start / 100) % 100) return p.era + y + "年" + m + "月は、ありません";
      if (gy === ey && ey < 9999 && m > Math.floor(def.end / 100) % 100) return p.era + y + "年" + m + "月は、ありません";
    }
    if (m !== null && d !== null) {
      const maxd = gy !== null ? new Date(gy, m, 0).getDate() : [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];   // うるう年も判定
      if (d > maxd) return m + "月" + d + "日は、ありません";
    }
    if (gy !== null && m !== null && d !== null) {
      const iso = gy * 10000 + m * 100 + d;
      if ((p.era !== "明治" && iso < def.start) || iso > def.end) return p.era + y + "年" + m + "月" + d + "日は、ありません";
    }
    return "";
  }
  //   日付がそろったあとで確かめる規則（opt.notFuture … 未来は不可／opt.minToday … 今日より前は不可（申請日）
  //   ／opt.notBefore・opt.notAfter … この日付より前・後は不可（出生と死亡の前後）。parseJa の結果）
  //   time は、時間の規則（入力欄を離れたときに、前の日付へ戻す）、rel は、ほかの日付との前後（赤字で知らせる）
  function softJaProblem(p, opt) {
    opt = opt || {};
    const out = { time: "", rel: "" };
    if (p.y === null) return out;
    const gy = ERA_DEF[p.era].base + p.y, m = p.m, d = p.d;
    const now = new Date(), ty = now.getFullYear(), tm = now.getMonth() + 1, td = now.getDate();
    if (opt.notFuture && (gy > ty || (gy === ty && m !== null && (m > tm || (m === tm && d !== null && d > td))))) out.time = "未来の日付は入力できません";
    if (!out.time && opt.minToday && (gy < ty || (gy === ty && m !== null && (m < tm || (m === tm && d !== null && d < td))))) out.time = "過去の日付では申請できません。今日以降の日付にしてください";
    const me = { era: p.era, y: p.y, m, d };
    if (opt.notBefore) { const c = compareJa(me, opt.notBefore); if (c !== null && c < 0) out.rel = "出生年月日より前の日付になっています"; }
    if (opt.notAfter) { const c = compareJa(me, opt.notAfter); if (c !== null && c > 0) out.rel = "死亡年月日より後の日付になっています"; }
    return out;
  }
  function checkJaDate(p, opt) {
    const h = hardJaProblem(p);
    if (h) return h;
    const s2 = softJaProblem(p, opt);
    return s2.time || s2.rel;
  }
  const EraDate = {
    props: {
      modelValue: { type: String, default: "" },
      kind: { type: String, default: "any" },            // birth（出生）／death（死亡）／any
      notBefore: { type: String, default: "" },          // この日付より前は赤字で知らせる（死亡は、出生より前にできない）
      notAfter: { type: String, default: "" },           // この日付より後は赤字で知らせる（出生は、死亡より後にできない）
      fixedEra: { type: String, default: "" },           // 元号を固定する（令和のみ、など）
      minToday: { type: Boolean, default: false },       // 今日より前は不可（申請日）
      copyable: { type: Boolean, default: false }        // 「他の日付にコピー」ボタンを付ける
    },
    emits: ["update:modelValue", "copy", "complete"],
    data() { return { err: "", lastValid: this.modelValue }; },
    computed: {
      parts() {
        const p = parseJa(this.modelValue);
        const str = (x) => (x === null || x === undefined ? "" : String(x));
        if (p) return { era: this.fixedEra || p.era, y: str(p.y), m: str(p.m), d: str(p.d) };
        return { era: this.fixedEra || (this.kind === "death" ? "令和" : "昭和"), y: "", m: "", d: "" };
      },
      eras() { return this.fixedEra ? [this.fixedEra] : ERA_ORDER; },
      complete() { return this.parts.y !== "" && this.parts.m !== "" && this.parts.d !== ""; },
      // 年月日がそろったときの、規則違反（未来・過去・出生と死亡の前後）
      soft() {
        if (!this.complete) return { time: "", rel: "" };
        return softJaProblem(this.nums(this.parts), this.opts());
      },
      warn() { return this.soft.time || this.soft.rel; }
    },
    watch: {
      modelValue(v) { const q = parseJa(v); if (!q || !softJaProblem(q, this.opts()).time) this.lastValid = v; }
    },
    methods: {
      num(v) { return v === "" || v == null ? null : parseInt(v, 10); },
      nums(p) { return { era: p.era, y: this.num(p.y), m: this.num(p.m), d: this.num(p.d) }; },
      opts() {
        return { notFuture: this.kind === "birth" || this.kind === "death", minToday: this.minToday, notBefore: parseJa(this.notBefore), notAfter: parseJa(this.notAfter) };
      },
      change(key, value) {
        const next = Object.assign({}, this.parts, { [key]: value });
        const e = hardJaProblem(this.nums(next));            // 暦のうえでありえない日付は、入力を受け付けない
        if (e) { this.err = e; return false; }
        this.err = "";
        const out = composeJa(this.nums(next));
        this.$emit("update:modelValue", out);
        if (next.y !== "" && next.m !== "" && next.d !== "") this.$emit("complete", out);
        return true;
      },
      onNum(key, ev) {
        const clean = toHalf(ev.target.value).replace(/[^0-9]/g, "").slice(0, 2);
        if (!this.change(key, clean)) ev.target.value = this.parts[key];
        else if (ev.target.value !== clean) ev.target.value = clean;
      },
      onEra(ev) { if (!this.change("era", ev.target.value)) ev.target.value = this.parts.era; },
      // 入力欄から離れたとき、未来の日付・過去の申請日なら、前の日付に戻す（入力中は、1文字目で拒否しないよう、ここで判定する）
      onFocusOut(ev) {
        if (ev && ev.relatedTarget && this.$el.contains(ev.relatedTarget)) return;
        const t = softJaProblem(this.nums(this.parts), this.opts()).time;     // 年月日がそろっていなくても、年や月だけで過去・未来と分かるものは対象
        if (t) {
          this.err = t + "（元の日付に戻しました）";
          this.$emit("update:modelValue", this.lastValid && this.lastValid !== this.modelValue ? this.lastValid : composeJa({ era: this.parts.era, y: null, m: null, d: null }));
        } else if (!this.warn) this.err = "";
      }
    },
    template: `<span class="era-date date-input" :class="{ 'ed-copyable': copyable }" @focusout="onFocusOut">
      <span class="ed-row">
        <select v-if="eras.length > 1" class="ed-era" :value="parts.era" @change="onEra" aria-label="元号"><option v-for="e in eras" :key="e" :value="e">{{ e }}</option></select>
        <span v-else class="di-era">{{ parts.era }}</span>
        <input class="di-num" type="text" inputmode="numeric" maxlength="2" :value="parts.y" @input="onNum('y', $event)" aria-label="年">年
        <input class="di-num" type="text" inputmode="numeric" maxlength="2" :value="parts.m" @input="onNum('m', $event)" aria-label="月">月
        <input class="di-num" type="text" inputmode="numeric" maxlength="2" :value="parts.d" @input="onNum('d', $event)" placeholder="日" aria-label="日">日
        <button v-if="copyable" class="btn btn-outline btn-sm di-copy" type="button" @click="$emit('copy', modelValue)" title="この日付を、他の書類の日付欄にもコピーします">他の日付にコピー</button>
      </span>
      <span v-if="err || warn" class="ed-err" role="alert">{{ err || warn }}</span>
    </span>`
  };
  // 書類の日付欄（令和のみ。「他の日付にコピー」つき）
  // ------------------------------------------------------------
  // 住所の入力欄。郵便番号を入れると、都道府県・市区町村・字名が入る（js/addressTools.js）。
  // 一度入力した住所があれば、「複写」のチェックで、入力欄が、以前に入力した住所を選ぶプルダウンに変わる
  // （選ぶと、入力欄に戻って、その住所が入る。丁目・番地を直せる）。郵便番号は、住所を作るためだけの入力で、保存しない。
  // ------------------------------------------------------------
  const AddressInput = {
    props: {
      modelValue: { type: String, default: "" },
      tip: { type: String, default: "" },             // 注意書き（data-tip）の種類。住所には "addr"
      official: { type: Boolean, default: true }      // false: 入力のとおりに残す（登記簿に載っている住所など、市区町村名の表記を直さない欄）
    },
    emits: ["update:modelValue"],
    inject: { known: { from: "knownAddresses", default: null } },
    data() { return { postal: "", copying: false, fixNote: "", undoText: "", postalNote: false }; },
    computed: {
      // 以前に入力した住所（いま入っている住所は除く）
      choices() {
        const k = this.known && (Array.isArray(this.known) ? this.known : this.known.value);
        return (k || []).filter((a) => a && a !== this.modelValue);
      }
    },
    watch: { choices(v) { if (!v.length) this.copying = false; } },
    methods: {
      onPostal(ev) {
        const O = window.AppModules.Offices;
        this.postal = O.formatPostal(ev.target.value);
        ev.target.value = this.postal;
        // 海外の住所（国名から始まる・英字の住所）に、日本の郵便番号の3桁などで、都道府県を付けてしまわない
        const v0 = String(this.modelValue || "").trim();
        const abroadLike = v0 && !/^〇/.test(v0) && !O.detectPref(v0) && (/[A-Za-z]{3,}/.test(v0) || /^(アメリカ|米国|合衆国|中華人民共和国|中国|韓国|大韓民国|台湾|香港|マカオ|タイ|ベトナム|フィリピン|インドネシア|マレーシア|シンガポール|インド|ブラジル|カナダ|オーストラリア|ニュージーランド|イギリス|英国|ドイツ|フランス|イタリア|スペイン|ロシア|メキシコ|アルゼンチン|ペルー|オランダ|スイス|スウェーデン|ノルウェー|アラブ)/.test(v0));
        if (abroadLike) return;
        const next = window.AppModules.AddressTools.fillFromPostal(this.modelValue, this.postal);
        if (next !== this.modelValue) { this.$emit("update:modelValue", next); this.fixNote = ""; }
        // 字名まで決まる郵便番号（7桁）のときは、日本郵便の表記であることを、お知らせする
        const T = window.AppModules.PostalTown;
        this.postalNote = /^\d{3}-\d{4}$/.test(this.postal) && !!(T && T.town(this.postal));
      },
      // 入力中は、お知らせを消す
      onText(ev) { this.fixNote = ""; this.postalNote = false; this.$emit("update:modelValue", ev.target.value); },
      // 入力が終わったら、市区町村名を、公式の表記（「ケ」と「ヶ」など）にそろえる。字名・番地・建物名は、直さない
      onCommit(ev) {
        if (!this.official) return;
        const r = window.AppModules.AddressTools.officialCity(ev.target.value);
        if (!r.to) return;
        this.undoText = ev.target.value;
        this.fixNote = "市区町村名「" + r.from + "」を、公式の表記「" + r.to + "」に直しました。";
        this.$emit("update:modelValue", r.text);
      },
      onUndo() { this.$emit("update:modelValue", this.undoText); this.fixNote = ""; },
      onPick(ev) {
        const v = ev.target.value;
        if (v) { this.$emit("update:modelValue", v); this.copying = false; }
      }
    },
    template: `<div class="addr-input-wrap"><div class="addr-input">
      <input class="addr-postal postal-input" type="text" inputmode="numeric" maxlength="8" placeholder="郵便番号（任意）" title="日本の郵便番号です（任意。海外の住所では、使いません）" :value="postal" @input="onPostal" aria-label="郵便番号（任意）">
      <input v-if="!copying" class="addr-text" type="text" :value="modelValue" @input="onText" @change="onCommit" :data-tip="tip || null" aria-label="住所">
      <select v-else class="addr-select" @change="onPick" aria-label="以前に入力した住所から選ぶ">
        <option value="">（以前に入力した住所から選ぶ）</option>
        <option v-for="a in choices" :key="a" :value="a">{{ a }}</option>
      </select>
      <label v-if="choices.length" class="chk addr-copy" title="以前に入力した住所から選びます"><input type="checkbox" v-model="copying"><span>複写</span></label>
    </div>
    <div v-if="fixNote" class="addr-note addr-fixed" role="status">{{ fixNote }}<button type="button" class="btn btn-outline btn-sm addr-undo" @click="onUndo">元に戻す</button></div>
    <div v-if="postalNote" class="addr-note addr-postal-note" role="note">郵便番号から入れた字名は、日本郵便の表記です。住民票・戸籍謄本の表記と、1字ずつ見比べてください（日本郵便の表は、JIS X 0208 の範囲外の字を、別の字やひらがなに置き換えています）。</div>
    </div>`
  };
  // ------------------------------------------------------------
  // 登記所の欄。住所（所在）の市区町村から、管轄の登記所を決める。
  //   1つに決まる  → 登記所の名前だけを表示する（プルダウンは出さない。住所を変えたら、自動で替わる）
  //   2つ以上にまたがる → 候補のボタンを出す。地番（大字・町名）で決まるので、管轄区域一覧のリンクを付け、利用者が調べて選ぶ
  //   決まらない（市区町村が未入力など） → 手で選ぶ。都道府県の法務局が1つだけなら、本局・支局・出張所のプルダウンだけ
  // ------------------------------------------------------------
  const OfficePicker = {
    props: {
      modelValue: { type: String, default: "" },
      address: { type: String, default: "" }          // 管轄を調べる住所（所在・本籍・住所）
    },
    emits: ["update:modelValue"],
    data() { return { bureauSel: window.AppModules.Offices.bureauOfOffice(this.modelValue), lastAuto: "" }; },
    computed: {
      O() { return window.AppModules.Offices; },
      pref() { return this.O.detectPref(this.address); },
      match() { return this.pref ? this.O.findOffices(this.pref, this.address) : { state: "none", offices: [], municipality: "" }; },
      // 住所の都道府県の法務局を、先頭に出す
      nearBureaus() { return this.pref ? this.O.bureausOf(this.pref) : []; },
      offices() { return this.bureauSel ? this.O.officesOf(this.bureauSel) : []; },
      // 管轄区域一覧のリンク（またがる登記所の法務局ごと。局のページが分からなければ、法務局のホームページ）
      links() {
        const names = [];
        const add = (b) => { if (b && names.indexOf(b) < 0) names.push(b); };
        if (this.match.state === "ambiguous") this.match.offices.forEach((o) => add(this.O.bureauOfOffice(o)));
        else if (this.bureauSel) add(this.bureauSel);
        else if (this.nearBureaus.length === 1) add(this.nearBureaus[0][0]);
        if (!names.length) return [{ text: "法務局のホームページ（管轄区域の一覧）", url: this.O.kankatsuUrl("") }];
        return names.map((b) => ({ text: b + "の管轄区域一覧", url: this.O.kankatsuUrl(b) }));
      },
      // 選ばれている登記所が、住所の都道府県のものでないとき
      warn() {
        if (this.pref && this.modelValue && !/〇/.test(this.modelValue) && this.match.state !== "unique") {
          const b = this.O.bureauOfOffice(this.modelValue);
          if (b && !this.nearBureaus.some((x) => x[0] === b)) return "「" + this.modelValue + "」は、" + this.pref + "の登記所ではありません";
        }
        return "";
      },
      // 手で選ぶときに、法務局のプルダウンが要るか（都道府県の法務局が1つに決まっていれば、要らない）
      needBureau() { return this.nearBureaus.length !== 1; }
    },
    watch: {
      address() { this.auto(); },
      modelValue(v) { const b = this.O.bureauOfOffice(v); if (b) this.bureauSel = b; }
    },
    mounted() { this.auto(); },
    methods: {
      blank(v) { return !String(v || "").trim() || /〇/.test(v); },
      set(v, auto) { this.lastAuto = auto ? v : ""; if (v !== this.modelValue) this.$emit("update:modelValue", v); },
      auto() {
        const m = this.match, cur = this.modelValue;
        if (m.state === "unique") {
          // 管轄は決まっているので、別の不動産の登記所などが残っていても、住所の管轄に合わせる
          const target = m.offices[0];
          this.bureauSel = this.O.bureauOfOffice(target);
          this.set(target, true);
        } else if (m.state === "ambiguous") {
          // 候補にない登記所（見本のまま、別の不動産の登記所、前の住所の登記所）は外し、候補から選んでもらう
          if (cur && !m.offices.includes(cur)) this.set("", false);
          this.bureauSel = this.O.bureauOfOffice(m.offices[0]);
        } else {
          // 自動で入れた登記所が、住所を変えて合わなくなったら外す。見本のままの登記所も外す
          if (cur && ((this.lastAuto && cur === this.lastAuto) || /〇/.test(cur))) this.set("", false);
          if (this.pref && this.nearBureaus.length === 1) this.bureauSel = this.nearBureaus[0][0];
        }
      },
      label(o) { const a = o.areas.length > 30 ? o.areas.slice(0, 30) + "…" : o.areas; return o.label + "（" + a + "）"; },
      onBureau(ev) {
        this.bureauSel = ev.target.value;
        const list = this.offices;
        if (list.length === 1) this.set(list[0].name, false);
        else if (this.modelValue && this.O.bureauOfOffice(this.modelValue) !== this.bureauSel) this.set("", false);
      },
      onOffice(ev) { this.set(ev.target.value, false); },
      choose(name) { this.set(name, false); }
    },
    template: `<div class="office-picker">
      <template v-if="match.state === 'unique'">
        <div class="op-result">{{ match.offices[0] }}</div>
        <div class="op-hint">「{{ match.municipality }}」の管轄</div>
      </template>
      <template v-else-if="match.state === 'ambiguous'">
        <div class="op-cands"><button v-for="n in match.offices" :key="n" type="button" class="op-cand" :class="{ on: n === modelValue }" @click="choose(n)">{{ n }}</button></div>
        <div class="op-hint">「{{ match.municipality }}」は、複数の登記所にまたがっています。どちらになるかは、地番（大字・町名）で決まります。
          <template v-for="(l, i) in links" :key="l.url"><template v-if="i">、</template><a :href="l.url" target="_blank" rel="noopener noreferrer">{{ l.text }}</a></template>
          で、この不動産の所在がどの登記所の区域に入っているかを確認して、上から選んでください。</div>
      </template>
      <template v-else>
        <div class="op-row">
          <select v-if="needBureau" class="op-bureau" :value="bureauSel" @change="onBureau" aria-label="法務局・地方法務局">
            <option value="">法務局・地方法務局</option>
            <optgroup v-if="nearBureaus.length" label="住所の都道府県">
              <option v-for="b in nearBureaus" :key="'n' + b[0]" :value="b[0]">{{ b[0] }}</option>
            </optgroup>
            <optgroup v-for="r in O.REGIONS" :key="r.name" :label="r.name">
              <template v-for="p in r.prefs" :key="p"><option v-for="b in O.bureausOf(p)" :key="b[0]" :value="b[0]">{{ b[0] }}（{{ p }}）</option></template>
            </optgroup>
          </select>
          <select class="op-office" :value="modelValue" @change="onOffice" :disabled="!bureauSel" aria-label="本局・支局・出張所">
            <option value="">{{ needBureau ? '本局・支局・出張所' : (bureauSel || '') + ' の本局・支局・出張所' }}</option>
            <option v-for="o in offices" :key="o.name" :value="o.name" :title="o.areas">{{ label(o) }}</option>
          </select>
        </div>
        <div class="op-hint">{{ pref && O.afterPref(address).trim() ? '市区町村から、管轄の登記所を判定できません。' : '所在の市区町村を入力すると、管轄の登記所が自動で入ります。' }}
          <template v-for="(l, i) in links" :key="l.url"><template v-if="i">、</template><a :href="l.url" target="_blank" rel="noopener noreferrer">{{ l.text }}</a></template></div>
      </template>
      <div v-if="warn" class="op-hint op-warn">{{ warn }}</div>
    </div>`
  };
  const DateInput = Object.assign({}, EraDate, {
    props: Object.assign({}, EraDate.props, { fixedEra: { type: String, default: "令和" }, copyable: { type: Boolean, default: true } })
  });

  const app = createApp({
    setup() {
      const currentView = ref("input");
      const showDemoSelector = ref(false);
      const expandedSpouse = ref(false);
      const expandedChildren = ref([]);
      const expandedSiblings = ref([]);
      const expandedParents = ref([]);
      const expandedSubstitutes = ref([]);

      const deceased = ref({
        name: "法務太郎",
        birth: "昭和〇年〇月〇日",
        death: "令和〇年〇月〇日",
        lastAddr: "〇県〇市〇町〇番地",
        lastHoseki: "〇県〇市〇町〇番地"
      });

      // 配偶者は常に1人なので、id は固定値 "spouse"。
      // 相続パターン（successorPatterns）が人物を id で参照するため必要。
      const spouse = ref({
        id: "spouse",
        role: "（妻）",
        name: "法務花子",
        birth: "昭和〇年〇月〇日",
        addr: "〇県〇市〇町〇番地",
        isApplicant: false,
        isCreator: false
      });

      const children = ref([]);
      const siblings = ref([]);
      const parents = ref([]);
      const creator = ref({
        date: "令和〇年〇月〇日",
        isAgentMode: false,
        agentAddr: "〇県〇市〇町〇番地",
        agentName: "〇〇〇〇",
        agentPick: ""                  // 代理人: "" 未選択 | 相続人のid（入力済みの氏名から選んだ） | "other" それ以外の人（自分で入力）
      });

      // 表示中の書類種別: "ichiranzu"(法定相続情報一覧図) |
      // "setsumeizu"(相続関係説明図) | "moshidesho"(申出書) | "ininjo"(委任状)
      const docType = ref("ichiranzu");

      // 法定相続情報一覧図・相続関係説明図は、相続人が多いと複数ページに分かれる
      // ことがある（法務局の「子が多数であり複数枚にわたる場合」の
      // 実例に準拠）。currentPageは0始まり。
      // renderedPagesはreactiveにしておき、v-forで全ページ分のsvgを
      // DOMに保持する（画面には現在ページのみ表示し、印刷時のみ
      // CSSで全ページを表示することで、複数ページとも印刷できる）。
      const currentPage = ref(0);
      const renderedPages = ref([]);
      const totalPages = computed(() => renderedPages.value.length);

      // 申出書・委任状専用の追加情報。家系図(法定相続情報一覧図)には出てこない項目。
      const filing = ref({
        applicationDate: "令和〇年〇月〇日",
        applicantContact: "090-〇〇〇〇-〇〇〇〇",
        purposeRealEstate: false,
        purposeBankAccount: false,
        purposeTax: false,
        purposePension: false,
        purposeOtherChecked: false,
        purposeOtherText: "",
        copies: "1",
        deliveryMethod: "window", // "window" | "mail"
        minorCorrectionConsent: false,   // 申出書に、「軽微な文字の訂正の承諾」の一文を入れる（効果は不明のオプション）
        hasRealEstate: false,
        realEstateInfo: "",
        officeBasis: "applicantAddress", // "honseki" | "lastAddress" | "applicantAddress" | "realEstate"
        officeName: "",
        agentOffice: "",
        agentRelation: "delegate", // "legal" | "delegate"
        delegationMatter: "法定相続情報一覧図の保管及び交付の申出並びに法定相続情報一覧図の写しの受領に関する一切の件",
        delegationDate: "令和〇年〇月〇日"
      });

      // 非嫡出子の生母・半血兄弟姉妹のもう一方の親の氏名。
      // 法定相続情報一覧図では常に「（女）」「〔女２〕」等の続柄
      // のみで表示され、この氏名は使われない（法定相続情報一覧図に特有の制約）。
      // 相続関係説明図では、入力されていればその氏名を表示する。
      // illegitimateMothers: 非嫡出子の母の一覧。母が異なる子を図でまとめ分ける
      // ために複数持てる（各子の motherId がどの母の子かを指す）。
      // illegitimateMotherName は旧形式（母が1人だけ）の保存ファイル用。
      // 二重資格（同じ人が、1つの手続の中に、複数の資格で入っている）の扱い。手続ごと。計算・表示は js/ledger.js
      //   policy.spouseSibling: spouseOnly=配偶者としてだけ（登記実務の取扱い。既定）／both=配偶者と兄弟姉妹の両方の資格で合算（学説）
      //   ichiranzu.mode: duplicate=資格ごとに重複して書き「同一人物」と付記（既定）／single=1つの枠に書く（show[pid] に、載せる資格）
      // 二重資格の確認の答え（利用者の答えを残す。「yes」は、あり）
      const normScreen = (r) => { const o = r && typeof r === "object" ? r : {}; const f = (v) => (v === "yes" || v === "no" || v === "unknown" ? v : ""); return { grandchild: f(o.grandchild), spouseSibling: f(o.spouseSibling), adopted: f(o.adopted) }; };
      function normalizeDual(raw) {
        const r = raw && typeof raw === "object" ? raw : {};
        const pol = r.policy && typeof r.policy === "object" ? r.policy : {};
        const ich = r.ichiranzu && typeof r.ichiranzu === "object" ? r.ichiranzu : {};
        const show = {};
        if (ich.show && typeof ich.show === "object") Object.keys(ich.show).forEach((k) => { if (Array.isArray(ich.show[k])) show[k] = ich.show[k].filter((c) => typeof c === "string"); });
        return { screen: normScreen(r.screen), policy: { spouseSibling: pol.spouseSibling === "both" ? "both" : "spouseOnly" }, ichiranzu: { mode: ich.mode === "single" ? "single" : "duplicate", show } };
      }
      const dualCapacity = ref(normalizeDual(null));
      const extraRelations = ref({
        illegitimateMotherName: "",
        fatherOtherPartnerName: "",
        motherOtherPartnerName: "",
        illegitimateMothers: [{ id: "mother1", name: "" }]
      });

      // ------------------------------------------------------------
      // 登記申請書（オプション）
      // ------------------------------------------------------------
      // 不動産ごとに「どの相続パターン（取得者・持分）か」と「管轄登記所」を
      // 持たせ、(相続パターン × 管轄登記所) ごとに1通の登記申請書を作る。
      // 管轄が違えば登記申請書は別になり、取得者や持分が違う不動産も別の
      // 申請になるため。持分は相続パターン側(pattern.shares)に持つ。
      const registration = ref({
        enabled: false,
        applicationDate: "令和〇年〇月〇日",
        contact: "090-〇〇〇〇-〇〇〇〇",
        lawNumber: "",
        applyExemption: true,
        omitDetailsWithNumber: false,   // 不動産番号を記載して所在等を省略する
        noIdentifier: false,            // 登記識別情報の通知を希望しない
        shareTransfer: false,           // 相続分の譲渡がある（このアプリは未対応。警告を出すだけ）
        useNationality: true,           // 国籍等の記載（法務省の見本は令和8年10月5日付で追加）
        applicants: {},                 // 申請人ごとの追加情報 人物id → { kana, email, nationality, juminCode, 法定代理人 }
        addrChanges: {},                // 共有者である相続人の住所変更・更正 人物id → { kind: "change"|"correct", moveDate, cause }
        hozon: { mode: "heir", blank: false },   // 所有権保存登記の設定（heir=相続人名義／deceased=被相続人名義。blank=課税価格・登録免許税額を空欄で申請し、補正で納付）
          decChange: defaultDecChange(),  // 被相続人名義の住所・氏名の変更（更正）登記の設定（住所・氏名の変更か更正か、原因の日、申請人）
        // 登記申請を代理人（司法書士など）に依頼する場合の代理人。
        // 法定相続情報一覧図の申出人・代理人（creator）とは別の人でありうるため、独立して持つ。
        agent: { enabled: false, name: "", address: "", pick: "" },
        delegationDate: "令和〇年〇月〇日",   // 登記申請用の委任状の日付
        knownOn: "令和〇年〇月〇日",          // 相続の開始（所有権の取得）を知った日。未入力なら、被相続人の死亡日（相続登記の申請期限の計算）
        divisionOn: "令和〇年〇月〇日",       // 遺産分割が成立した日（成立後3年以内の申請期限の計算）
        checklist: {},                          // 相続登記の書類チェックリストの済み印 { キー: true }
        properties: []
      });

      // ------------------------------------------------------------
      // 作成する書類の選択
      // ------------------------------------------------------------
      //   法定相続情報一覧図 ─ 申出書 ─ 委任状（代理人が手続する場合）
      //   相続関係説明図 ─ 遺産分割協議書（全員が相続人とならない場合のみ）
      //   登記申請書
      // 申出書は法定相続情報一覧図に、委任状は申出書に、遺産分割協議書は相続関係説明図にぶら下がる。
      const docs = ref({
        ichiranzu: true, moshidesho: true, ininjo: false,
        setsumeizu: true, kyogisho: false, toki: false,
        toukiIninjo: false,         // 登記申請書の下にぶら下がる委任状（代理人に依頼する場合）
        haigusha: false,            // 配偶者居住権設定の登記申請書（相続登記とは別の書類）
        haigushaCombine: true,      // 条件（登記所・原因・存続期間・特約・所有者）が同じ建物を、1通の登記申請書にまとめる
        jusho: false,               // 登記申請書の下にぶら下がる、共有者である相続人の住所変更（更正）登記申請書
        hozon: false,               // 登記申請書の下にぶら下がる、所有権保存登記申請書（建物表題登記だけで、所有権の登記がない建物）
        decReg: false,              // 登記申請書の下にぶら下がる、被相続人名義の住所・氏名の変更（更正）登記申請書
        shinkoku: false,            // 相続人申告登記の申出書（相続登記とは別の書類。登記申請書を作らなくても作れる）
        seiseiDate: "",             // 所有権更正（法定相続分で登記したあとの遺産分割）の、遺産分割協議が成立した日。登記の種類は、不動産ごと（regKind）。Ver.5.22の docs.seisei・docs.seiseiRank は、読込み時に不動産へ移す
        junkakutei: false,          // 準確定申告の付表（兼相続人の代表者指定届出書。税務署に出す書類。登記とは別）
        willDraft: false,           // 遺言書の文例と財産目録（遺言を作る人向け。自筆証書遺言の見本）
        willDraftRest: "", willDraftSubst: false, willDraftExec: "", willDraftNote: "",
        kyogishoDualNote: true,     // 遺産分割協議書に、二重資格の人の「なお書き」を付ける（任意）
        bunkatsu: false,            // 申告期限後3年以内の分割見込書（相続税の申告書に添える。税務署に出す書類。登記とは別）
        bunkatsuReason: "", bunkatsuDetail: "", bunkatsuHaigusha: false, bunkatsuShoki: false, bunkatsuJigyo: false, bunkatsuKyuJigyo: false,
        shounin: false,             // 遺産が未分割であることについてやむを得ない事由がある旨の承認申請書（税務署。特例ごとに1通）
        shouninIds: [], shouninOffice: "", shouninFiled: "", shouninReason: "", shouninHaigusha: false, shouninShoki: false, shouninSanrin: false, shouninKyuJigyo: false,
        houki: false,               // 相続放棄の申述書（家庭裁判所に出す書類。放棄する人ごとに1通。登記とは別）
        houkiIds: [], houkiCourt: "", houkiKnow: "death", houkiKnowDate: "", houkiReason: "debt", houkiAssets: "",
        kennin: false,              // 遺言書の検認申立書（家庭裁判所。自筆証書遺言・封印のある遺言書。登記とは別）
        kenninId: "", kenninCourt: "", kenninHow: "keep", kenninWhere: "", kenninSeal: "no", kenninTel: "", kenninJob: "",
        izohouki: false,            // 遺贈放棄の通知書（特定遺贈を放棄する人が、遺言執行者・相続人に送る文書。登記とは別）
        izohoukiId: "", izohoukiTo: "", izohoukiToAddr: "", izohoukiWill: "", izohoukiPart: "all",
        iryubun: false,             // 遺留分侵害額請求の通知書（相手方に送る文書。登記とは別）
        iryubunId: "", iryubunName: "", iryubunAddr: "", iryubunCause: "will", iryubunDetail: "",
        jouto: false,               // 相続分譲渡証書（相続分の譲渡の欄の行ごとに、1通）
        zoyo: false,                // 贈与・交換の登記申請書（遺言と異なる遺産分割で、遺言どおりの相続登記のあとに申請する。相続登記とは別）
        zoyoList: [],               // 移転ごとの設定 [{ id, cause: "gift"|"swap", date, fromId, toId, propIds, swapIds, office }]
        kosekireq: false,           // 戸籍謄本等の郵送請求書（市区町村に送る。登記とは別）
        kosekiId: "", kosekiCity: "", kosekiHead: "", kosekiKo: true, kosekiJo: false, kosekiKai: false, kosekiCopies: "各1通",
        setsumeizuCopies: 1,        // 相続関係説明図を、1パターンにつき何通印刷するか
        kyogishoCopies: 1           // 遺産分割協議書を、何通印刷するか
      });
      // 遺産分割協議書の入力。分割する不動産は登記申請書の不動産
      // （registration.properties）と同じものを使う。
      // 被相続人（手続）の一覧。画面に開いている手続のデータは入力欄にあり、
      // 他の手続のデータは cases[].data に退避されている。
      const cases = ref([{ id: "case1", data: null }]);
      const activeCaseId = ref("case1");
      const agreement = ref({
        date: "令和〇年〇月〇日",
        otherAssets: "",
        futureHeirId: "",
        isDraft: false      // 家庭裁判所に出す「案」として表示する（特別代理人選任の申立て用。実印の欄を空にし、「（案）」と付ける）
      });

      // ------------------------------------------------------------
      // 遺言（被相続人ごと）
      // ------------------------------------------------------------
      //   kind: kosho=公正証書遺言 / hokan=自筆証書遺言（法務局の遺言書保管所に保管）/ jihitsu=自筆証書遺言（自宅などで保管）/ himitsu=秘密証書遺言
      //   検認が要るのは jihitsu と himitsu。公正証書遺言と、法務局に保管された自筆証書遺言は、検認が要らない（登記手続ハンドブック・遺言書保管法第11条）
      //   executor: 遺言執行者。via=designated（遺言で指定）/ appointed（家庭裁判所が選任）
      //             filing=heir（取得する相続人が申請）/ executor（遺言執行者が法定代理人として申請。民法1014条2項。令和元年7月1日より前の遺言には使えない）
      //             noPower=遺言に、遺言執行者の権限を制限する定めがある（民法1014条4項。登記申請を遺言執行者にさせない）
      //   legatees: 相続人以外の受遺者（個人・法人）。id は「leg_」で始める（相続人の id と区別するため）。相続パターンの取得者に選べる
      //   相続パターンの basis: ""＝遺言によらない（法定相続分・遺産分割協議）/ sozoku＝「相続させる」旨の遺言 / izo＝遺贈
      const WILL_KINDS = {
        kosho: { label: "公正証書遺言", kenin: false, doc: "遺言書（公正証書遺言の正本または謄本）" },
        hokan: { label: "自筆証書遺言（法務局の遺言書保管所に保管）", kenin: false, doc: "遺言書情報証明書（法務局の遺言書保管所に請求します）" },
        jihitsu: { label: "自筆証書遺言（自宅などで保管）", kenin: true, doc: "遺言書（原本）と、家庭裁判所の検認済証明書" },
        himitsu: { label: "秘密証書遺言", kenin: true, doc: "遺言書（原本）と、家庭裁判所の検認済証明書" }
      };
      function newLegateeId() { return "leg_" + Math.random().toString(36).slice(2, 8); }
      function newLegatee(kind) {
        return { id: newLegateeId(), kind: kind === "corp" ? "corp" : "person", role: "（受遺者）", name: "", birth: "", addr: "", rep: "", corpNo: "" };
      }
      function defaultWill() {
        return {
          exists: false, kind: "kosho", date: "令和〇年〇月〇日", keninDate: "令和〇年〇月〇日",
          deviate: false, deviateChk: { ban: false, heirs: false, legatee: false, exec: false }, deviateReg: "",   // 遺言と異なる遺産分割をする（相続人全員の合意）／確認の印／登記所の回答（"direct"=協議書で直接 "twostep"=遺言どおりの相続登記のあと贈与・交換）
          executor: { enabled: false, via: "designated", name: "", address: "", filing: "heir", noPower: false },
          legatees: []
        };
      }
      function normalizeWill(raw) {
        const r = raw && typeof raw === "object" ? raw : {};
        const d = defaultWill();
        const ex = r.executor && typeof r.executor === "object" ? r.executor : {};
        return {
          exists: !!r.exists,
          deviate: !!r.deviate,
          deviateChk: (() => { const c = r.deviateChk && typeof r.deviateChk === "object" ? r.deviateChk : {}; return { ban: !!c.ban, heirs: !!c.heirs, legatee: !!c.legatee, exec: !!c.exec }; })(),
          deviateReg: r.deviateReg === "direct" || r.deviateReg === "twostep" ? r.deviateReg : "",
          kind: WILL_KINDS[r.kind] ? r.kind : d.kind,
          date: typeof r.date === "string" && r.date ? r.date : d.date,
          keninDate: typeof r.keninDate === "string" && r.keninDate ? r.keninDate : d.keninDate,
          executor: {
            enabled: !!ex.enabled, via: ex.via === "appointed" ? "appointed" : "designated",
            name: typeof ex.name === "string" ? ex.name : "", address: typeof ex.address === "string" ? ex.address : "",
            filing: ex.filing === "executor" ? "executor" : "heir",      // 「相続させる」旨の遺言の相続登記を申請する人
            noPower: !!ex.noPower                                         // 遺言に、遺言執行者の権限を制限する別段の意思表示がある（民法1014条4項）
          },
          legatees: (Array.isArray(r.legatees) ? r.legatees : []).filter((x) => x && typeof x === "object").map((x) => {
            const l = Object.assign(newLegatee(x.kind), x);
            if (typeof l.id !== "string" || l.id.indexOf("leg_") !== 0) l.id = newLegateeId();
            l.kind = l.kind === "corp" ? "corp" : "person";
            l.role = "（受遺者）";
            ["name", "birth", "addr", "rep", "corpNo"].forEach((k) => { if (typeof l[k] !== "string") l[k] = ""; });
            return l;
          })
        };
      }
      const will = ref(defaultWill());
      function isLegatee(p) { return !!p && typeof p.id === "string" && p.id.indexOf("leg_") === 0; }

      // ------------------------------------------------------------
      // 相続人の住所に関する注意ポップアップ（今後表示しない設定付き）
      // ------------------------------------------------------------
      // ホバー表示の注意書き。data-tip="キー" を付けた要素（入力欄・押印欄など）に
      // カーソルを重ねる（またはフォーカスする）と、その下に表示する。
      // 内容は法務局の記載例・案内に基づく。各注意書きは「今後表示しない」にできる。
      const TIPS = {
        addr: {
          title: "相続人の住所を法定相続情報一覧図に記載する場合の注意", need: "ichiranzu",
          items: [
            "法定相続情報一覧図に相続人の住所を記載するかどうかは任意です。記載する場合は、申出書に<strong>その住所を証する書面（住民票の写し等）の添付が必要</strong>です。",
            "記載しておくと、相続登記などの後続の手続で、相続人の住民票の提出が不要になることがあります。",
            "法定相続情報一覧図の写しの交付を受けた後は、住所が変わっても再申出はできません。"
          ]
        },
        char_match: {
          title: "地名・氏名の文字は、戸籍謄本・住民票のとおりに", need: "ichiranzu",
          items: [
            "法定相続情報一覧図の文字が、戸籍謄本・住民票の記載と少しでも違うと（旧字体と新字体、「ヶ」と「ケ」、「之」と「ノ」、漢数字と算用数字、「丁目」「番」「号」とハイフン、など）、登記官から、訂正してよいかの確認の連絡が来ることがあります。<strong>訂正しないと交付されない</strong>ため、訂正して再度印刷することになります。",
            "このプログラムは、<strong>市区町村名だけ</strong>、公式の表記にそろえます（例：「茅ケ崎市」→「茅ヶ崎市」。直したときは、入力欄の下にお知らせが出て、「元に戻す」ができます）。字名（町名・大字）・番地・建物名・氏名は、<strong>直せません</strong>（住民票・戸籍謄本の記載が、正しい表記だからです）。",
            "郵便番号から入る字名は、日本郵便の表記です。日本郵便の表は、JIS X 0208-1983 の範囲外の字を、別の字やひらがなに置き換えており（例：「髙下」が「高下」、「岩﨑」が「岩崎」）、公称の町名であるという保証もありません。<strong>住民票・戸籍謄本の記載と、1字ずつ見比べて</strong>、違えば直してください。",
            "旧字体・異体字は、戸籍謄本・住民票にある字のとおりに入力してください（入力できない字は、同じ字を、コピーして貼り付けます）。",
            "申出書に、「軽微な文字の訂正については全面的に承諾します。それだけのことで連絡しないでください。」の一文を入れることもできます（申出書の入力欄のチェック。<strong>効果は確認できていません</strong>）。"
          ]
        },
        date_ichiranzu: {
          title: "法定相続情報一覧図の作成日・作成者",
          items: [
            "作成日は、法定相続情報一覧図を作成した日付を記載します。",
            "作成者は申出人本人または代理人です。作成者は<strong>記名のみで、押印は不要</strong>です。資格者代理人が作成する場合は、氏名の下に事務所の住所を併記する例があります。"
          ]
        },
        date_moshidesho: { title: "申出年月日", items: ["法務局へ申出をする日付を記載します。"] },
        date_ininjo: { title: "委任状の日付", items: ["委任した日付を記載します。申出の日より前（または同日）の日付になります。"] },
        date_toki: {
          title: "申請年月日",
          items: [
            "登記所に登記申請書を提出する日付を記載します。",
            "相続登記は、相続で不動産を取得したことを知った日から3年以内に申請します（遺産分割が成立したときは、成立した日から3年以内）。"
          ]
        },
        date_kyogisho: {
          title: "遺産分割協議書の日付",
          items: ["協議が成立した日付を記載します。"]
        },
        seal_moshidesho: { title: "申出書・法定相続情報一覧図の押印（不要）", items: ["令和3年4月1日から、<strong>申出書への押印は不要</strong>です（記名は必要です）。代理人が申し出る場合の代理人も同じです。", "法定相続情報一覧図の作成者も、<strong>記名のみで、押印は不要</strong>です。", "押印しても、差し支えはありません。"] },
        hoseki: { title: "最後の本籍の記載", items: ["最後の本籍の記載は、申出人の任意です。", "ただし、住民票の除票等が市区町村において廃棄されている場合は、<strong>被相続人の最後の住所の記載に代えて、最後の本籍を必ず記載</strong>します（法務省の見本）。"] },
        seal_ininjo: { title: "委任状の押印", items: ["法務局の見本では、委任者の氏名の横に押印します。"] },
        seal_toki: {
          title: "登記申請書の押印",
          items: [
            "申請人が押印します。<strong>認印で差し支えありません</strong>（法務局の記載例）。",
            "一部の相続人だけが申請すると、申請人にならない相続人には登記識別情報が通知されません。全員に通知したい場合は、全員を申請人にしてください。"
          ]
        },
        // ---- 「作成する書類」の各書類の説明（書類名のカッコ内・画面の説明文を、ここへ移した）----
        office_auto: {
          title: "管轄の登記所の決まり方",
          items: [
            "不動産の<strong>所在</strong>（都道府県・市区町村）から、管轄の登記所が<strong>自動で決まります</strong>。所在を変えると、登記所も、自動で替わります。",
            "市区町村が、<strong>複数の登記所にまたがっている</strong>ときは、候補が出ます。どちらになるかは、<strong>地番（大字・町名）</strong>で決まるので、法務局のホームページで確認して、選んでください。",
            "市区町村から判定できないときは、法務局（地方法務局）と、本局・支局・出張所を、プルダウンで選びます。"
          ]
        },
        abroad_contact: {
          title: "海外に住所がある人（国内連絡先・ローマ字氏名）",
          items: [
            "住所は、<strong>国名から、そのまま入力</strong>できます（日本の郵便番号の欄は、使いません）。海外に住所がある相続人が、<strong>不動産の所有者（登記名義人）になる</strong>ときは、登記申請書に、次の事項が要ります（令和6年4月1日以後の申請。法務省）。",
            "<strong>国内連絡先事項</strong>：日本国内の連絡先となる人の、①氏名と国内の住所、または、②氏名と国内の営業所等の所在地・名称。連絡先は、<strong>1人（1つ）だけ</strong>です。<strong>不動産業者・司法書士</strong>などに頼めます。頼める人がいないときは、<strong>「国内連絡先となる者がない」旨</strong>を書くこともできます。",
            "添付情報は、国内連絡先事項を証する情報（連絡先の人の印鑑証明書が、兼ねられます）、<strong>連絡先の人の承諾情報</strong>、<strong>印鑑証明書</strong>です。連絡先の人がいないときは、<strong>上申書</strong>です。",
            "<strong>外国人</strong>の相続人は、<strong>ローマ字氏名</strong>（氏名をアルファベットで）と、それを証する情報（ローマ字氏名のある住民票の写し、旅券の写しなど）も要ります。",
            "海外に住所がある人の<strong>住所証明情報</strong>（住民票の代わり）や、遺産分割協議書の<strong>印鑑証明書の代わり</strong>（在外公館の署名証明など）は、手引き「10. 相続登記の手続」の「相続人が海外に住んでいるとき」を見てください。"
          ]
        },
        legal_share_note: {
          title: "法定相続分の表について（相続放棄は、反映していません）",
          items: [
            "この表の「法定相続分」は、<strong>民法の割合</strong>（配偶者と子なら、2分の1ずつ、など）を、入力された相続人から、計算したものです。入力の確認のための表で、書類には、そのまま出ません。",
            "<strong>相続放棄は、反映していません。</strong>放棄した人は、初めから相続人でなかったことになるので、<strong>残りの人の割合が変わります</strong>（次の順位の人が、相続人になることもあります）。放棄した人がいるときは、この表の割合は、そのまま使えません。放棄後の割合は、遺産分割協議書の持分や、相続パターンの持分に、入れてください。",
            "法定相続情報一覧図には、放棄した人も書きます（放棄は、戸籍に載らないため）。ですから、「相続人の入力」は、放棄した人も含めて、全員を入れます。",
            "遺言や遺産分割協議で、取得する人・持分が決まっているときは、この法定相続分と違ってかまいません。",
            "数次相続で亡くなった相続人の分は、ここでは計算していません。"
          ]
        },
        moshi_realestate: {
          title: "申出書の「被相続人名義の不動産」の入力",
          items: [
            "申出書の「不動産所在事項又は不動産番号」は、<strong>登記事項証明書のとおり</strong>に書きます。不動産番号（13けた）を書くと、所在や地番は、省略できます。",
            "「相続財産」タブに不動産を入力すると、申出書に<strong>自動で入ります</strong>。ここに入力した分と、「相続財産」に入力した分は、両方、申出書に出ます。",
            "法定相続情報一覧図と申出書だけを作るときも、被相続人名義の不動産があれば、「相続財産」タブで入力できます（ここで「被相続人名義の不動産がある」にチェックを入れると、「相続財産」タブが出ます）。"
          ]
        },
        doc_ichiranzu: {
          title: "法定相続情報一覧図",
          items: [
            "被相続人の相続人が誰であるかを、図で示した書類です。法務局（登記所）に申し出ると、法務局が保管し、認証文のついた<strong>写し</strong>が、<strong>無料</strong>で交付されます。相続しない人も含め、法定相続人の全員が載ります。誰が何を相続するかは、載りません。",
            "作るのは、<strong>この被相続人につき1通</strong>です（被相続人が複数のときは、被相続人ごとに1通）。写しは、申出のときに、必要な通数を請求します。",
            "あとの手続（登記・預貯金・年金など）に、戸籍謄本の束の代わりに出せます。提出先ごとの要件は、手引きの「8. 提出先ごとの要件」を見てください。"
          ]
        },
        doc_moshidesho: {
          title: "申出書（法定相続情報一覧図の保管及び交付の申出書）",
          items: [
            "法務局に、<strong>法定相続情報一覧図の保管と、写しの交付</strong>を申し出るための書類です。法定相続情報一覧図と一緒に出すので、一覧図を作るときだけ、選べます（法定相続情報一覧図のチェックを外すと、選べなくなります）。",
            "代理人（司法書士など）が申し出るときは、相続人の「作成者」にチェックを入れず、代理人を入力します。すると、委任状も作れます。",
            "申出書への<strong>押印は不要</strong>です（記名は必要です）。"
          ]
        },
        doc_ininjo: {
          title: "委任状（法定相続情報一覧図の申出を、代理人に頼むとき）",
          items: [
            "申出を、代理人（司法書士など）に頼むときの委任状です。委任者は、申出人です。",
            "相続人の「作成者」にチェックを入れず、代理人を入力したときだけ、選べます。申出書を作るときに、一緒に作ります。"
          ]
        },
        doc_setsumeizu: {
          title: "相続関係説明図",
          items: [
            "登記申請書に添える、相続関係を示す図です。法定相続情報一覧図とは、<strong>別の制度</strong>の書類で、その登記で相続する人に〔相続人〕、相続しない人に〔相続しない〕と書きます。",
            "<strong>1組</strong>は、相続パターン（誰が相続するかの組み合わせ）ごとに作ります。パターンが複数あれば、その数だけ出ます。",
            "<strong>通数</strong>：登記所へ提出する分、相続人がそれぞれ保管する分など、同じ内容を複数通ほしいときに、設定します。「合計」は、パターンの数 × 通数です。"
          ]
        },
        doc_kyogisho: {
          title: "遺産分割協議書",
          items: [
            "相続人全員で、遺産の分け方を決めたことを書き、全員が署名・押印する書類です。登記所には、登記原因証明情報として出します。",
            "<strong>必要</strong>になるのは、誰かが、法定相続分と違う割合で取得するときなどです。必要なときは、チェック欄の下に、理由が出ます。<strong>法定相続分どおりに、全員で相続するなら、不要</strong>です。<strong>相続人が1人</strong>のときも、協議は要りません。",
            "<strong>通数</strong>：登記所へ提出する分、相続人がそれぞれ保管する分など、同じ内容を複数通ほしいときに、設定します。"
          ]
        },
        doc_toki: {
          title: "登記申請書（相続登記）",
          items: [
            "不動産を相続したことを、登記所に申請する書類です。<strong>申請人の組み合わせ × 管轄の登記所ごと</strong>に、1通ずつ作ります。",
            "遺言があるときは、「遺言」タブで入力します（遺言のとおりに取得する財産は、遺産分割協議書に載らず、登記申請書は、遺言の場合の形になります）。",
            "登記申請を、司法書士などに頼むときは、「申請情報」タブの「登記申請書」で代理人を設定すると、委任状も作れます。",
            "すでに法定相続分で相続登記をしたあとに、遺産分割などで持分が変わったときは、例外として、所有権の<strong>更正登記</strong>によることもできます。「登記申請書」の「登記の種類」で「所有権更正」を選ぶと作れます（手引き「20. 法定相続分で相続登記をしたあとの遺産分割」）。"
          ]
        },
        doc_toukiininjo: {
          title: "委任状（登記申請）",
          items: [
            "登記申請を、司法書士などに頼むときの委任状です。委任者は、登記申請書の<strong>申請人</strong>です。",
            "「申請情報」タブの「登記申請書」で、代理人を設定したときだけ、選べます。"
          ]
        },
        doc_jusho: {
          title: "共有者である相続人の住所変更（更正）登記申請書",
          items: [
            "被相続人と<strong>共有</strong>していた不動産に、すでに共有者として登記されている相続人がいて、その<strong>住所が登記簿と違う</strong>ときに、相続登記の前に、続けて申請します。",
            "住所変更か住所更正かは、相続人ごとに選べます。"
          ]
        },
        doc_decreg: {
          title: "被相続人名義の住所・氏名の変更（更正）登記申請書",
          items: [
            "登記簿に載っている被相続人の住所・氏名が、<strong>亡くなった時の住所・氏名と違う</strong>不動産について、遺贈や相続の登記の前に、続けて申請します。",
            "違いは、「相続財産」タブの各不動産に、登記簿の住所・氏名を入力すると、判定されます。",
            "<strong>相続登記では、この登記を省略できます</strong>（同一人であることを示す書類を添付します）。<strong>遺贈の登記では、先に必要</strong>です。"
          ]
        },
        doc_hozon: {
          title: "所有権保存登記申請書（表題登記だけの建物）",
          items: [
            "建物に所有権の登記がないと、相続登記はできません。「相続財産」タブで、その建物の「所有権の登記」を「表題登記だけ」にすると、作られます。",
            "名義（相続人か被相続人か）と、課税価格・登録免許税額を空欄にするかは、「申請情報」タブの「所有権保存」で選びます。"
          ]
        },
        doc_haigusha: {
          title: "配偶者居住権設定の登記申請書",
          items: [
            "配偶者が、そのまま住み続ける権利の登記です。<strong>相続登記とは別の書類</strong>で、相続登記と同時に（連件で）申請することも、相続登記が済んでから、別に申請することもできます。",
            "配偶者居住権を設定する建物を選び、存続期間などは、「相続財産」タブの建物で入力します（登記申請書と、登記原因証明情報の2枚が出ます）。",
            "配偶者居住権は、「被相続人・相続人」タブの配偶者欄で決めたときだけ、作られます。複数の建物のまとめ方は、「配偶者居住権」のテーマの項目を見てください。"
          ]
        },
        doc_shinkoku: {
          title: "相続人申出書（相続人申告登記）",
          items: [
            "遺産分割がまとまらないときなどに、まず<strong>「自分が相続人です」と登記所に申し出る</strong>、簡易な手続です。申し出ると、相続登記の義務（3年以内）を、果たしたことになります。",
            "<strong>押印も登録免許税も、要りません</strong>。登記申請書を作らなくても、作れます。申出先は、不動産の管轄の登記所ごとに、1通です。",
            "ただし、登記簿の名義は、被相続人のままです。売る・担保にするときは、別に、相続登記が要ります。詳しくは、手引き「19. 相続人申告登記」を見てください。"
          ]
        },
        doc_seisei: {
          title: "所有権更正登記申請書",
          items: [
            "<strong>更正登記は、例外の手続です。</strong> ふつうの相続登記（最初から、取得する人の名義にする登記）では、使いません。次の条件が、そろったときだけ、使えます（法務省民二第538号。令和5年4月1日以後の申請）。",
            "<strong>条件</strong>：①すでに、<strong>法定相続分どおり</strong>に、相続登記がされている。②取得の原因が、<strong>遺産分割・他の相続人の相続放棄・特定財産承継遺言（「相続させる」遺言）・相続人への遺贈</strong>のどれか。③持分に抵当権・差押えなどの登記がある人（<strong>登記上の利害関係を有する第三者</strong>）がいるときは、その人の承諾がある。",
            "使うと、持分が増える相続人が、<strong>1人で</strong>申請でき、持分が減る人の登記識別情報・印鑑証明書は、要りません。登録免許税は、<strong>更正する不動産1個につき1,000円</strong>です。使わずに、これまでどおり、持分移転登記を共同申請してもかまいません。",
            "このアプリで作れるのは、<strong>遺産分割・特定財産承継遺言・相続人への遺贈</strong>です。相続放棄・数次相続は、作れません。相続人以外への遺贈は、更正登記ではなく、遺贈の登記です。",
            "「<strong>法定相続分で登記したときの、登記簿の順位番号</strong>」は、登記事項証明書の甲区で確認して、不動産ごとに入れます（空欄なら、用紙に「〇番」と出ます）。詳しくは、手引き「20. 法定相続分で相続登記をしたあとの遺産分割」を見てください。"
          ]
        },
        doc_jouto: {
          title: "相続分譲渡証書",
          items: [
            "相続人の1人が、自分の<strong>相続分</strong>を、ほかの人に譲るときの証書です。",
            "この書類は、<strong>相続分の譲渡があるとき</strong>に作ります。内容は、「申請情報」タブの「登記申請書」の「代理人」の小タブの「相続分の譲渡がある」で入力します。"
          ]
        },
        doc_houki: {
          title: "相続放棄申述書",
          items: [
            "自己のために相続の開始があったことを知った時から<strong>3か月以内</strong>に、被相続人の最後の住所地の<strong>家庭裁判所</strong>に出します。<strong>放棄する人ごとに1通</strong>です。登記の書類ではありません。",
            "放棄するかどうかは、手引きの「17. 相続放棄の手続」を読んで、ご自分で決めてください（<strong>財産を処分すると、放棄できなくなるおそれ</strong>があります）。",
            "<strong>遺言で包括遺贈を受けた人</strong>（「全財産」「遺産の〇分の〇」のように、割合で遺贈された相続人以外の人）の放棄も、相続放棄に準じて、家庭裁判所に、<strong>包括遺贈があったことを知った時から3か月以内</strong>に申述します（民法第990条・第915条）。入力欄の「相続の開始を知った日」は、「包括遺贈があったことを知った日」として使います。特定の財産だけを遺贈された人の放棄は、家庭裁判所の手続は要らないので、「遺贈放棄の通知書」を使ってください。",
            "放棄する人が、<strong>未成年者・成年被後見人</strong>のときは、法定代理人が、本人に代わって申述します。法定代理人と本人の利益が相反するとき（例：法定代理人も相続人で、本人の放棄によって利益を受けるとき）は、<strong>特別代理人</strong>の選任が、必要になることがあります。家庭裁判所に確認してください。"
          ]
        },
        doc_kennin: {
          title: "遺言書の検認申立書",
          items: [
            "自筆証書遺言（<strong>法務局の保管制度を使っていないもの</strong>）や、封印のある遺言書は、家庭裁判所の<strong>検認</strong>が要ります。遺言書の保管者か、遺言書を発見した相続人が、<strong>遺言者の最後の住所地の家庭裁判所</strong>に申し立てます。",
            "費用は、遺言書1通につき<strong>収入印紙800円</strong>と、連絡用の郵便切手（家庭裁判所ごとに違う）です。",
            "検認は、遺言の有効・無効を決める手続ではありません。<strong>公正証書遺言</strong>と、<strong>法務局が保管している自筆証書遺言</strong>は、検認が要りません（手引き「21. 遺言書を法務局に預ける・探す」）。"
          ]
        },
        doc_junkakutei: {
          title: "準確定申告の付表",
          items: [
            "被相続人に確定申告が必要な所得があったときの<strong>「準確定申告」</strong>（相続の開始を知った日の翌日から<strong>4か月以内</strong>）に添える、「確定申告書付表（兼相続人の代表者指定届出書）」です。登記の書類ではありません。",
            "相続人が1人のときは、付表を省略できます。個人番号・職業・電話番号・取得財産の価額は、手で書きます。"
          ]
        },
        doc_bunkatsu: {
          title: "申告期限後3年以内の分割見込書",
          items: [
            "相続税の申告期限（相続開始を知った日の翌日から<strong>10か月</strong>）までに、遺産が分割できないとき、相続税の申告書に添える書類です。後で分割したときに、配偶者の税額軽減などの特例を使えるようにします。登記の書類ではありません。",
            "<strong>理由と見込みは、事情に合わせて、ご自分で書いてください。</strong>"
          ]
        },
        doc_shounin: {
          title: "未分割のやむを得ない事由がある旨の承認申請書",
          items: [
            "申告期限から<strong>3年</strong>を過ぎても、訴えの提起などの<strong>やむを得ない事由</strong>で遺産が分割できないとき、配偶者の税額軽減などの特例を、分割後に使えるようにする申請です。",
            "<strong>申告期限後3年を経過する日の翌日から2か月以内</strong>に、<strong>被相続人の相続開始時の住所地</strong>を所轄する税務署長へ出します（申請者の住所地の税務署ではありません）。<strong>特例の種類ごとに1通</strong>です。",
            "やむを得ない事由に応じて、添付書類（判決・訴状の写しなど）が要ります。国税庁の様式（最新）と見比べてください。"
          ]
        },
        doc_iryubun: {
          title: "遺留分侵害額請求の通知書",
          items: [
            "遺言や生前贈与で、法定の最低限の取り分（<strong>遺留分</strong>）が侵害されたときに、受け取った人へ、<strong>金銭の支払を請求する</strong>文書です。",
            "<strong>請求の期限は、相続の開始と、遺留分を侵害する贈与・遺贈があったことを知った時から1年</strong>（相続開始から10年）です（民法第1048条）。",
            "相手方に届いたことを証明するため、配達証明付きの内容証明郵便で送ることが多いです。請求できるか、いくらになるかは、専門家に確認してください。"
          ]
        },
        doc_izohouki: {
          title: "遺贈放棄の通知書（遺言で遺贈された人が、放棄するとき）",
          items: [
            "遺言で、<strong>特定の財産を遺贈された人</strong>（受遺者）が、その<strong>遺贈を放棄する</strong>ときの通知書です。遺言者の死亡後、<strong>いつでも</strong>、遺贈を放棄できます（民法第986条1項）。",
            "放棄は、<strong>遺言執行者</strong>、または、<strong>相続人</strong>に通知します（遺言執行者がいなければ、相続人の代表）。<strong>家庭裁判所の手続は、要りません</strong>。",
            "<strong>包括遺贈</strong>（「全財産」「遺産の〇分の〇」のように、割合で遺贈された場合）の放棄は、別です。家庭裁判所に、<strong>3か月以内</strong>に申述します（相続放棄に準じる手続です）。「相続放棄申述書」で、遺言で包括遺贈を受けた人を選ぶと、下書きが作れます。",
            "遺言と異なる遺産分割をするときの、<strong>受遺者の同意</strong>としても使えます。"
          ]
        },
        doc_kosekireq: {
          title: "戸籍謄本等の郵送請求書（本籍地の市区町村に送る）",
          items: [
            "本籍地が遠いときに、<strong>郵送で戸籍を取り寄せる</strong>請求書です。<strong>本籍地の市区町村ごとに1通</strong>ずつ作ります（本籍地が変わっているときは、その都度、書き直してください）。",
            "請求先の市区町村の様式があるときは、その様式を使ってください。戸籍の集め方は、手引きの「3. 戸籍謄本などの集め方」を見てください。"
          ]
        },
        doc_willdraft: {
          title: "遺言書の文例と財産目録",
          items: [
            "<strong>遺言を作る人</strong>が、自分で入力して使う機能です。「被相続人」の欄に<strong>遺言者ご自身</strong>、「推定相続人」の欄に家族を入力し、「相続財産」タブで、<strong>誰に何を渡すか</strong>（取得者・持分・取得の根拠）を決めると、<strong>自筆証書遺言の文例</strong>と、<strong>財産目録</strong>が作られます。",
            "本文は、見本を見ながら、<strong>全文を手書き</strong>してください（財産目録は、パソコンで作ってよい）。書き方は、手引きの「遺言書を作る」にあります。法務局に預けるときは、手引き「21. 遺言書を法務局に預ける・探す」を見てください。",
            "文例に入れる項目（上記以外の財産・補充・遺言執行者・付言）は、「遺言」タブで入力します。"
          ]
        },
        zoyo_basis: {
          title: "贈与・交換の登記申請書について（遺言と異なる遺産分割のとき）",
          items: [
            "遺言と異なる遺産分割をするとき、登記所によっては、まず<strong>遺言どおりの相続登記</strong>をして、そのあとに、相続人どうしの<strong>贈与・交換</strong>の登記が必要になります（登記所によって扱いが分かれます。<strong>登記所に確認してください</strong>）。この書類は、そのあとの、贈与・交換の登記申請書です。遺言どおりの相続登記の申請書は、「登記申請書」で作ります。",
            "<strong>贈与</strong>は、法務局の記載例（贈与）のとおりです。登記の目的は「所有権移転」、原因は「令和○年○月○日贈与」（贈与契約が成立した日）、権利者は受贈者、義務者は贈与者です。記載例は、受贈者が、贈与者から委任を受けて申請する形（申請人兼義務者代理人）で、<strong>登記原因証明情報</strong>と<strong>委任状</strong>の例が付いています。このアプリも、その3点を作ります。添付する書類は、贈与者の<strong>登記識別情報</strong>（または登記済証）・代理権限証明情報（委任状）・贈与者の<strong>印鑑証明書</strong>（3か月以内）・受贈者の<strong>住所証明情報</strong>（住民票の写し。住民票コードを書けば省略できます）・受贈者の国籍等を証する情報などです。贈与者の登記識別情報の扱いと、住所が変わっているときの注意は、同じテーマの次の項目にあります。",
            "<strong>登録免許税</strong>は、不動産の価額（固定資産課税台帳の価格。1,000円未満切捨て）×<strong>1000分の20</strong>（100円未満切捨て。1,000円未満なら1,000円）です。贈与も交換も、土地・建物とも同じです（国税庁タックスアンサー）。相続登記の1000分の4とは、税率が違います。法務局の記載例では、課税価格2,000万円で、40万円です。",
            "<strong>交換</strong>は、法務局に、記載例が公表されていません（売買・贈与・財産分与などは、あります）。このアプリは、贈与の記載例を土台に、原因を「交換」にして作り、登記原因証明情報に、相手方の不動産を書きます。交換は、2つの不動産が互いに移るので、登記申請書は、<strong>移転ごとに1通</strong>（A→B、B→Aの2通）と考えられます。「＋移転を追加」で、2つ入れてください。原因の日は、交換契約の日です。<strong>書き方は、登記所・司法書士に確認してください。</strong>",
            "<strong>対応していないこと</strong>：共有持分（一部・全部）の移転／法定代理人（未成年者・成年被後見人）が関わる場合／相続人以外の人への贈与・交換／交換差金（差額の精算）の書き方。贈与税・譲渡所得税・不動産取得税などが、別にかかることがあります（このアプリが計算するのは、登録免許税だけです。税理士に確認してください）。田・畑は、農地法の許可（または届出）も要ります。",
            "法務局の記載例：<a href=\"https://houmukyoku.moj.go.jp/homu/content/001470118.pdf\" target=\"_blank\" rel=\"noopener noreferrer\">贈与</a>／登録免許税：<a href=\"https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7191.htm\" target=\"_blank\" rel=\"noopener noreferrer\">国税庁タックスアンサー No.7191</a>／<a href=\"https://houmukyoku.moj.go.jp/homu/content/001467400.pdf\" target=\"_blank\" rel=\"noopener noreferrer\">登録免許税の計算</a>"
          ]
        },
        zoyo_giver: {
          title: "贈与者が、遺言どおりの相続登記で新しく名義人になった場合の注意（登記識別情報・事前通知・住所変更）",
          items: [
            "<strong>贈与者（渡す人）が、遺言どおりの相続登記で、新しく名義人になった場合</strong>：贈与の登記は、贈与者と受贈者の共同申請なので、贈与者の<strong>登記識別情報</strong>が要ります（不動産登記法第22条）。登記識別情報は、相続登記が終わったときに、<strong>その相続登記の申請人になった人</strong>に通知されます（同法第21条。あらかじめ通知を希望しないと申し出たときは、通知されません）。相続人の1人が代表して申請したときは、申請人にならなかった相続人には通知されない、と法務局の相続登記の記載例にも書かれています。贈与者に通知されているときは、<strong>相続登記のときの登記識別情報通知書</strong>を、贈与の申請に使います（なくさないよう、保管してください）。",
            "登記識別情報が、通知されていない・なくした・使えないときは、登記所から贈与者あてに<strong>事前通知</strong>（郵便）が送られ、期間内に「この申請は本当です」と申し出る方法になります（同法第23条第1項）。弁護士・司法書士などが、贈与者が本人であることを確認した情報を提供する方法や、公証人の認証を受ける方法もあります（同条第4項）。どの方法にするかは、登記所・司法書士に確認してください。",
            "<strong>贈与者の住所</strong>が、相続登記のときの住所から変わっている（引っ越した）ときは、申請書に書く贈与者の住所と、登記簿の住所が違うことになり、申請が却下されます（補正できるときは、補正）（同法第25条第7号）。先に、または続けて（連件で）、<strong>住所変更登記</strong>を申請します。所有権の登記名義人の住所が変わったときは、変わった日から2年以内に変更登記を申請する決まりもあります（同法第76条の5）。このアプリの「住所変更（更正）登記申請書」は、<strong>相続登記の前から</strong>共有者として登記されている相続人の分なので、<strong>相続登記のあとに住所が変わった贈与者の分は、作れません</strong>。司法書士・登記所に確認してください。",
            "出典：<a href=\"https://www.japaneselawtranslation.go.jp/ja/laws/view/4428/ja\" target=\"_blank\" rel=\"noopener noreferrer\">不動産登記法（第21〜23条・第25条・第76条の5。法務省 日本法令外国語訳DB）</a>／<a href=\"https://houmukyoku.moj.go.jp/homu/content/001435590.doc\" target=\"_blank\" rel=\"noopener noreferrer\">法務局：相続登記の記載例（注3：申請人にならない相続人には、登記識別情報が通知されません）</a>"
          ]
        },
        haigusha_cause: {
          title: "配偶者居住権の登記の原因（遺産分割・遺贈・死因贈与・仮登記）",
          items: [
            "配偶者居住権は、<strong>遺産分割</strong>、<strong>遺贈</strong>、<strong>死因贈与</strong>、家庭裁判所の審判のどれかで取得します（法定相続や、「相続させる」旨の遺言では、取得できません）。このアプリは、遺産分割・遺贈・死因贈与と、始期付仮登記を作れます。審判は、未対応です。",
            "登記の原因の日は、遺産分割なら<strong>協議が成立した日</strong>、遺贈・死因贈与なら<strong>被相続人が亡くなった日</strong>（遺言・贈与の効力が生じた日）です（法務局の記載例）。",
            "<strong>始期付配偶者居住権設定仮登記</strong>は、死因贈与の契約をしたとき（贈与者が生きているうち）に、将来の権利を保全する登記です。原因は「贈与（始期　〇〇の死亡）」の形で、契約をした日を書きます。贈与者が亡くなったあとは、死因贈与の本登記になります。",
            "遺贈では、遺言書（公正証書遺言と、法務局に保管された遺言書を除き、家庭裁判所の検認済証明書つき）が、登記原因証明情報になります（法務局の記載例）。",
            "法務局の記載例：<a href=\"https://houmukyoku.moj.go.jp/homu/content/001469920.pdf\" target=\"_blank\" rel=\"noopener noreferrer\">遺産分割</a>／<a href=\"https://houmukyoku.moj.go.jp/homu/content/001469923.pdf\" target=\"_blank\" rel=\"noopener noreferrer\">遺贈</a>／<a href=\"https://houmukyoku.moj.go.jp/homu/content/001469928.pdf\" target=\"_blank\" rel=\"noopener noreferrer\">死因贈与</a>／<a href=\"https://houmukyoku.moj.go.jp/homu/content/001469931.pdf\" target=\"_blank\" rel=\"noopener noreferrer\">始期付仮登記</a>"
          ]
        },
        haigusha_multi: {
          title: "複数の建物を、1通の登記申請書にまとめられるか（附属建物・独立した建物）",
          items: [
            "登記の申請は、原則として、不動産ごとに作りますが、<strong>同じ登記所の管轄区域内にある2つ以上の不動産は、登記の目的・登記原因とその日付が同じなら、1通にまとめられます</strong>（不動産登記令4条ただし書）。相続登記で、複数の不動産を1通にまとめるのと同じ考え方です。",
            "そのため、配偶者居住権でも、<strong>登記所・原因・原因の日・存続期間・特約・権利者・義務者が同じ建物</strong>は、1通にまとめて申請できると考えられます。アプリは、「作成する書類」の「同じ条件の建物は、1通にまとめる」にチェックがあると、条件の同じ建物を1通にまとめます（外すと、建物ごとに1通）。配偶者居住権について、これを明示した記載例は、確認できていません。提出前に、管轄の法務局で確認してください。",
            "<strong>附属建物</strong>は、主たる建物と一体のものとして、<strong>一個の建物として登記される</strong>建物です（不動産登記法2条23号）。附属建物は、主たる建物の登記記録の中にあるので、申請は主たる建物について1件になり、「不動産の表示」には、登記簿のとおり、主たる建物と附属建物を書きます。附属建物の細かな扱いは、確認できていないので、法務局で確認してください。",
            "別の家屋番号で、<strong>独立した建物として登記されている</strong>建物（離れ・車庫など）は、別の建物です。民法1028条は、配偶者が相続開始の時に居住していた建物（居住建物）の全部について、と定めています。独立した建物が、これにあたるか（配偶者が居住していたといえるか）は、確認できていません。設定するときは、建物ごとに設定し、上のとおり、条件が同じなら、1通にまとめて申請できます。",
            "登録免許税は、建物ごとに（課税価格×1000分の2）を計算して合計します。1通にまとめたときも同じです（確認が取れていないので、金額は、法務局で確認してください）。",
            "条文：<a href=\"https://www.japaneselawtranslation.go.jp/ja/laws/view/4429/ja\" target=\"_blank\" rel=\"noopener noreferrer\">不動産登記令</a>／<a href=\"https://www.japaneselawtranslation.go.jp/ja/laws/view/4231\" target=\"_blank\" rel=\"noopener noreferrer\">不動産登記法</a>"
          ]
        },
        haigusha_resided: {
          title: "配偶者が、相続開始の時に、その建物に居住していたこと",
          items: [
            "配偶者居住権は、配偶者が、<strong>相続開始の時（被相続人が亡くなった時）に、その建物に居住していた</strong>場合に成立します（民法1028条1項）。居住していなかったときは、成立しません。",
            "これは、成立の条件の説明で、アプリの入力欄はありません。登記原因証明情報には、「相続開始の時、上記建物に居住していた」と書かれます。実際と違わないか、確認してから、使ってください。"
          ]
        },
        keiin: {
          title: "契印（つづり目の押印）",
          items: [
            "登記申請書が複数枚になる場合は、各用紙のつづり目に、申請人（またはその代理人）が契印します。申請人が2人以上のときは、そのうちの1人で足ります。",
            "登録免許税の収入印紙を貼った用紙も、登記申請書と一緒につづって契印します（収入印紙に割印や消印はしません）。"
          ]
        },
        seal_kyogisho: {
          title: "遺産分割協議書の押印",
          items: [
            "相続人全員が署名し、<strong>実印</strong>を押します（法務局の記載例）。",
            "相続登記に使う場合は、相続人全員の印鑑証明書も添付するのが一般的です。"
          ]
        }
      };
      // 添付書類・免税・法定代理人についての注意書き（法務局の案内・記載例に基づく）
      Object.assign(TIPS, {
        att_genin: {
          title: "登記原因証明情報（戸籍謄本等）の有効期間と原本還付",
          items: [
            "被相続人の死亡が分かる戸籍（除籍）謄本と、相続人であることが分かる相続人の戸籍謄本を添付します。<strong>被相続人が死亡した日以後に証明されたもの</strong>が必要です（法務局）。",
            "戸籍謄本そのものに「発行後○か月以内」といった有効期限は定められていません（一般的な取扱い）。",
            "戸籍謄本・除籍謄本は、<strong>相続関係説明図を提出すれば原本還付を請求できます</strong>（法務局）。",
            "遺産分割協議書も原本還付を請求できます。原本のコピーに「原本に相違ありません」と記載し、登記申請書に押印した人が署名（記名）押印して、原本と一緒に提出します。<strong>請求しないと、登記完了後は返却されません。</strong>",
            "登記申請のためだけに作成した書類（登記申請用の委任状など）や印鑑証明書は、原本還付できません（法務局）。",
            "法定相続情報番号を登記申請書に記載するか、法定相続情報一覧図の写しを提出すれば、戸籍謄本等の添付に代えられます。"
          ]
        },
        att_jusho: {
          title: "住所証明情報（住民票の写し）の有効期間と原本還付",
          items: [
            "申請に係る不動産を取得する相続人の住民票の写しです。<strong>マイナンバー（個人番号）が記載されていないもの</strong>を提出します（法務局）。",
            "登記申請書に住民票コードを記載すれば、その人の住民票の写しの提出を省略できます。<strong>住民票コードは、申請人ごとに記載できます</strong>。自分の分だけ書いた場合は、自分の住民票の写しを省略でき、書いていない人の分は提出が必要です。",
            "法定相続情報一覧図の写しに相続人の現在の住所が記載されている場合は、住所証明書の添付に代えられます。",
            "住民票の写しは原本還付を請求できます（コピーに「原本に相違ありません」と記載し、登記申請書に押印した人が署名（記名）押印して提出）。",
            "相続登記では、住民票の写しに「発行後○か月以内」といった有効期限は一般に設けられていません。念のため管轄の法務局で確認してください。"
          ]
        },
        att_kokuseki: {
          title: "国籍等を証する情報",
          items: [
            "日本国籍の相続人は、相続人であることを示すために提出する戸籍謄本（抄本）や法定相続情報一覧図の写しで国籍等を確認できるため、通常は別の書類を用意する必要はありません。",
            "外国籍の相続人は、国籍の記載がある住民票の写しや旅券などが必要です。",
            "「国籍等」の欄は、法務省の記載例（令和8年10月5日付）で追加された項目です。"
          ]
        },
        att_dairi: {
          title: "代理権限証明情報（委任状など）",
          items: [
            "委任状は登記申請のためだけに作成する書類のため、<strong>原本還付はできません</strong>（法務局）。",
            "委任者の印は認印で足ります（法務局の記載例）。",
            "未成年者・成年被後見人などの法定代理人が申請する場合は、その資格を証する書面（親権者は戸籍謄本、成年後見人は後見登記の登記事項証明書、特別代理人は選任審判書の謄本など）を添付します。"
          ]
        },
        att_hyoka: {
          title: "課税価格と固定資産評価証明書",
          items: [
            "課税価格は、不動産の価額（固定資産課税台帳に登録された価格）で計算し、1,000円未満は切り捨てます。",
            "評価証明書（または固定資産税の課税明細書）は、申請時点で最新の年度のものを取得してください。",
            "複数の不動産がある場合は、すべての評価額を合計してから1,000円未満を切り捨てます。共有持分を移転する場合は、移転する持分の価額です。"
          ]
        },
        att_moshide: {
          title: "申出書の添付書類と原本の返却",
          items: [
            "提出した戸籍謄本等は、法定相続情報一覧図の写しを受け取る際に返却されます（法務局の手続案内）。",
            "相続人の住所を法定相続情報一覧図に記載する場合は、その住所を証する書面（住民票の写し等）が必要です。",
            "法定相続情報一覧図の写しは、保管期間（5年間）中は再交付を受けられます。"
          ]
        },
        tax_exempt: {
          title: "登録免許税の免税の要件（租税特別措置法第84条の2の3第2項）",
          items: [
            "<strong>土地</strong>について、相続（相続人への遺贈を含む）による所有権の移転登記を受ける場合で、<strong>不動産の価額が100万円以下</strong>であること。建物・区分建物は対象外です。",
            "100万円以下かどうかは、<strong>登録免許税の課税価格（固定資産税評価額の1,000円未満を切り捨てた額）</strong>で判定しています（例：評価額1,000,900円 → 課税価格1,000,000円 → 免税）。",
            "適用期限は<strong>令和9年3月31日</strong>までです（令和7年度の税制改正で延長）。",
            "登記申請書に「租税特別措置法第84条の2の3第2項により非課税」と記載しないと適用されません。免除の場合、課税価格の記載は不要です（法務局）。",
            "共有持分の場合の判定は、移転する持分の価額で計算しています。判断に迷う場合は管轄の法務局に確認してください。",
            "このほか、相続した土地の登記をしないまま亡くなった場合の免税（同条第1項）もありますが、本ツールは数次相続に未対応のため自動計算していません。"
          ]
        },
        legal_minor: {
          title: "相続人が未成年者（18歳未満）の場合",
          items: [
            "未成年者も相続人として登記名義人になれます。申請は、親権者などの法定代理人が、本人に代わって行います。",
            "法定相続分どおりに登記する場合は、親権者が代理して差し支えありません。",
            "遺産分割協議で、親権者と未成年者がともに相続人になるときは、家庭裁判所で<strong>特別代理人</strong>を選任します（未成年者が2人以上いるときは、それぞれに別の特別代理人）。",
            "親権者が相続人でない場合（代襲相続など）や、遺言どおりに登記する場合は、特別代理人は不要です。",
            "書き方に迷うときは、管轄の法務局で確認できます。"
          ]
        },
        legal_ward: {
          title: "相続人が成年被後見人の場合",
          items: [
            "成年被後見人に代わって、<strong>成年後見人</strong>が申請・協議をします。",
            "成年後見人と成年被後見人がともに相続人となる遺産分割協議では、<strong>特別代理人</strong>が必要です。成年後見監督人がいるときは、その人が本人を代表するので、特別代理人は要りません（「法定代理人の資格」を「後見監督人」にします）。",
            "後見登記の登記事項証明書などを、代理権限を証する書面として添付します。",
            "被保佐人・被補助人の場合は、下の「被保佐人・被補助人の場合」を見てください。"
          ]
        },
        basic_order: {
          title: "相続人になる人と、順位（基本）",
          items: [
            "<strong>配偶者</strong>は、いつも相続人になります（順位はありません）。",
            "そのほかの相続人には<strong>順位</strong>があります。<strong>第1順位：子</strong>（子が先に亡くなっていれば、その子＝孫など）／<strong>第2順位：直系尊属</strong>（父母。父母がいなければ祖父母。親等の近い人）／<strong>第3順位：兄弟姉妹</strong>（先に亡くなっていれば、その子＝甥・姪まで）。",
            "上の順位の人が1人でもいれば、下の順位の人は相続人になりません（子がいれば、親・兄弟姉妹は相続人ではありません）。",
            "法定相続分：配偶者と子＝配偶者1/2・子1/2／配偶者と親＝配偶者2/3・親1/3／配偶者と兄弟姉妹＝配偶者3/4・兄弟姉妹1/4／配偶者だけ、または子だけ＝全部。同じ順位の人が複数いれば、等分します（父母の一方だけが同じ兄弟姉妹は、父母の双方が同じ兄弟姉妹の2分の1）。"
          ]
        },
        basic_spouse: {
          title: "配偶者について（離婚・内縁・先に亡くなったとき）",
          items: [
            "相続人になる配偶者は、<strong>法律上の婚姻をしている人</strong>だけです。婚姻届を出していない内縁の配偶者は、相続人になりません。",
            "<strong>離婚が成立していれば、元配偶者は相続人ではありません</strong>（被相続人が亡くなった時に、離婚が成立しているかで決まります）。離婚の協議中・別居中でも、離婚が成立する前なら、相続人です。",
            "配偶者が、被相続人より<strong>先に亡くなっていた</strong>ときは、相続人ではありません（配偶者の欄に入力しないか、「亡くなっている」で「被相続人より前」を選びます）。被相続人より<strong>後に亡くなった</strong>ときは、いったんは相続人で、その人の相続人が引き継ぎます（数次相続）。",
            "配偶者がいないときは、「削除」で、配偶者の欄を空にします。"
          ]
        },
        basic_child: {
          title: "子と代襲相続について（養子・認知・胎児・孫の代襲）",
          items: [
            "<strong>実子（婚姻中に生まれた子も、婚姻外の子も）と養子</strong>は、どちらも第1順位の相続人です。<strong>普通養子</strong>は、実の親の相続人にもなります。<strong>特別養子</strong>は、実の親との親族関係が終わるので、実の親の相続人にはなりません。",
            "婚姻外の子（非嫡出子）が父の相続人になるのは、父に<strong>認知</strong>されている場合です（母との関係は、出産で当然に生じます）。相続分は、嫡出子と同じです（平成25年9月5日以後に始まった相続）。",
            "<strong>胎児</strong>は、相続については、すでに生まれたものとみなされます（無事に生まれたとき）。前の婚姻の子も、被相続人の子であれば相続人です。<strong>配偶者の連れ子は、養子縁組をしていなければ、相続人ではありません</strong>。",
            "<strong>代襲相続</strong>：子が、被相続人より<strong>先に（または同時に）亡くなっている</strong>ときは、その子（孫）が代わりに相続します。孫も亡くなっているときは、孫の子（ひ孫）が代襲します（<strong>再代襲</strong>。何代でも続きます）。子の欄を開いて、「死亡」にチェックを入れると、代襲相続人を入力できます。孫の欄にも、同じように、さらにその子を入力できます。",
            "<strong>相続放棄</strong>をした人の子は、代襲しません。<strong>相続欠格・廃除</strong>になった人の子は、代襲します。養子の、<strong>縁組より前に生まれた子</strong>は、養親の相続で、代襲相続人になれません（民法887条2項ただし書）。",
            "被相続人より<strong>後に</strong>亡くなった子は、代襲ではなく、その子の相続人が相続します（数次相続）。"
          ]
        },
        basic_substitute: {
          title: "代襲相続（子や兄弟姉妹が先に亡くなっているとき）",
          items: [
            "子や兄弟姉妹が、被相続人より<strong>先に（または同時に）亡くなっている</strong>ときは、その人の子が代わりに相続します（代襲相続）。",
            "子の系統は、孫・ひ孫と<strong>何代でも</strong>代襲します。兄弟姉妹の系統は、<strong>甥・姪まで</strong>で、その子（再代襲）はありません。",
            "<strong>相続放棄</strong>をした人の子は、代襲しません。<strong>相続欠格・廃除</strong>になった人の子は、代襲します。",
            "養子の、<strong>縁組より前に生まれた子</strong>は、養親の相続で、代襲相続人になれません（民法887条2項ただし書）。",
            "被相続人より<strong>後に亡くなった</strong>人は、代襲ではなく、その人の相続人が相続します（数次相続）。"
          ]
        },
        basic_renounce: {
          title: "相続放棄・相続欠格・廃除のちがい",
          items: [
            "<strong>相続放棄</strong>：相続人が、<strong>自分の意思</strong>で、家庭裁判所に申述して、相続人でなくなることです（相続の開始を知った日から<strong>3か月以内</strong>）。放棄した人は、初めから相続人でなかったことになります。放棄した人の子は、<strong>代襲しません</strong>。放棄は、戸籍に載らないので、法定相続情報一覧図には、<strong>放棄した人も書きます</strong>（法務局の案内）。",
            "<strong>相続欠格</strong>：被相続人や、先順位・同順位の相続人を殺害（未遂を含む）したり、遺言書を偽造・隠したりした人が、<strong>法律上、当然に</strong>相続人でなくなることです（民法891条）。裁判所の手続は要らず、戸籍にも載りません。欠格者の子は、<strong>代襲します</strong>。法定相続情報一覧図には、書きません。登記などでは、欠格の事実を証明する書類（確定判決の謄本など）が要ります。",
            "<strong>廃除</strong>：被相続人を虐待したり、著しい非行があったりした相続人について、<strong>被相続人が、家庭裁判所に請求して</strong>（遺言でもできます）、相続権を奪うことです（民法892条・893条）。審判が確定すると、<strong>戸籍に記載</strong>されます。<strong>兄弟姉妹</strong>には、廃除はありません（遺留分がないため）。廃除された人の子は、<strong>代襲します</strong>。法定相続情報一覧図には、書きません。",
            "<strong>ちがいのまとめ</strong>：放棄＝本人の意思（子は代襲しない・一覧図に書く）／欠格＝法律で当然（子は代襲する・一覧図に書かない）／廃除＝被相続人の請求と、裁判所（子は代襲する・一覧図に書かない）。"
          ]
        },
        legal_curatee: {
          title: "相続人が被保佐人・被補助人の場合",
          items: [
            "被保佐人は、遺産分割や相続の承認・放棄をするときに、<strong>保佐人の同意</strong>が必要です（民法13条1項6号）。本人が署名押印し、保佐人が同意します。",
            "被補助人は、家庭裁判所が補助人に同意権を与える審判をした行為についてだけ、補助人の同意が必要です。遺産分割が対象に入っているかは、審判の内容で確認します。",
            "保佐人・補助人が代理権をもつ審判があるときは、代理して協議することもできます。",
            "保佐人・補助人も相続人のときは、利益が対立するので、<strong>臨時保佐人・臨時補助人</strong>の選任が必要です（保佐監督人・補助監督人がいるときは、その人が代表します）。",
            "遺産分割協議書には、同意者の署名押印欄を付けます。登記申請書には、自動で記載しません。登記所で、必要な書類を確認してください。"
          ]
        },
        legal_rep_kyogisho: {
          title: "法定代理人の署名押印（遺産分割協議書）",
          items: [
            "未成年者・成年被後見人に代わって、法定代理人が署名押印します（被保佐人・被補助人は、本人が署名押印し、同意者が署名押印します）。",
            "親権者（成年後見人）と本人がともに相続人の協議では、親権者（成年後見人）は代理できません。家庭裁判所が選任した特別代理人が署名押印し、選任審判書の謄本と特別代理人の印鑑証明書も添付します。"
          ]
        }
      });
      Object.assign(TIPS, {
        seal_toki_agent: {
          title: "代理人が申請する場合の押印",
          items: [
            "代理人が申請する場合は、申請人ではなく<strong>代理人の氏名の後に押印</strong>します（法務局のチェックリスト）。",
            "原本還付の謄本への署名押印や契印は、登記申請書に押印した人が行います。"
          ]
        },
        seal_toki_ininjo: {
          title: "登記申請の委任状の押印",
          items: [
            "委任者（申請人）の印は<strong>認印で結構</strong>です（法務局の記載例）。",
            "委任者となるのは登記の申請人です。法定代理人が代わって委任する場合は、法定代理人が押印します。",
            "委任状は登記申請のためだけに作成する書類のため、原本還付はできません。"
          ]
        },
        date_toki_ininjo: {
          title: "登記申請の委任状の日付",
          items: ["委任した日付を記載します。登記の申請日より前（または同日）の日付になります。"]
        }
      });
      Object.assign(TIPS, {
        assessed_value: {
          title: "固定資産税評価額と課税標準（課税価格）は別のもの",
          items: [
            "ここに入力するのは、評価証明書（または固定資産税の課税明細書）に記載された、<strong>不動産全体の価額（評価額）</strong>です。",
            "被相続人が共有持分の場合で、市区町村が<strong>共有持分ごとの価格</strong>を出しているときは、「評価証明書に載っている価格は」で「被相続人の持分だけの価額」を選び、その価額をそのまま入力します（持分は掛けません）。",
            "登録免許税の<strong>課税標準（課税価格）ではありません</strong>。課税価格は、この評価額から自動で計算されます（共有持分の場合は持分を掛け、複数の不動産は合計して1,000円未満を切り捨て）。",
            "評価証明書に「価格（評価額）」と「課税標準額」の両方が載っている場合は、「価格（評価額）」を入力してください。住宅用地の特例などで減額された「課税標準額」ではありません。"
          ]
        }
      });
      // テーマごとの「一般論」と、例外の注意書き（注意書きの一覧に出す。ホバーでは使わない）
      Object.assign(TIPS, {
        seal_general: {
          title: "押印の一般論",
          items: [
            "法務局に出す書類は、申請する人が記名して押印するのが基本です。<strong>認印で差し支えありません</strong>（法務局の記載例）。",
            "申出書と法定相続情報一覧図は、記名のみで、押印は不要です。実印を押して印鑑証明書を付けるのは、遺産分割協議書です。",
            "不安なときは、提出先の法務局の窓口や電話で、確認できます。"
          ]
        },
        date_general: {
          title: "日付の一般論",
          items: [
            "日付は、その書類を作った日（提出する日）を書けば足ります。迷うときは、提出する日に合わせてください。",
            "登記申請書の「登記所の表示」や「申請年月日」を書き間違えても、補正（直しの求め）の対象にならない取扱いです（不動産登記事務取扱手続準則）。気にしすぎなくて大丈夫です。",
            "日付に決まりがあるのは、委任状（提出日より前か同日）と、遺産分割協議書（協議が成立した日）です。"
          ]
        },
        office_general: {
          title: "提出先の一般論",
          items: [
            "登記申請書の提出先は、<strong>不動産の所在地を管轄する登記所</strong>です。所在の市区町村を入れると、管轄の登記所が自動で入ります。",
            "法定相続情報一覧図の申出先は、被相続人の本籍地・最後の住所地、申出人の住所地、被相続人名義の不動産の所在地のいずれかを管轄する登記所です。",
            "登記所の表示を書き間違えても、補正の対象にならない取扱いです（不動産登記事務取扱手続準則）。"
          ]
        },
        office_split: {
          title: "市区町村が複数の登記所にまたがる場合",
          items: [
            "市区町村の一部だけが、別の登記所（支局・出張所）の管轄になっている地域があります（成田市・下呂市・松山市・若狭町・新潟市北区など）。",
            "この場合は、地番（大字・町名）で決まります。画面の候補のボタンと、<a href=\"https://houmukyoku.moj.go.jp/\" target=\"_blank\" rel=\"noopener noreferrer\">法務局のホームページ</a>の管轄区域一覧で確認して、選んでください。分からないときは、法務局に電話で聞けば教えてもらえます。"
          ]
        },
        office_multi: {
          title: "不動産が複数の登記所にまたがる場合",
          items: [
            "不動産が別々の登記所の管轄にあるときは、登記所ごとに登記申請書を作ります。このプログラムは、管轄の登記所ごとに、登記申請書を分けます。"
          ]
        },
        att_general: {
          title: "添付書類の一般論",
          items: [
            "相続登記には、被相続人と相続人の戸籍謄本（法定相続情報一覧図の写しで代えられます）、相続人の住民票の写しを添付します。遺産分割協議書を使うときは、印鑑証明書も付けます。",
            "戸籍謄本・住民票の写し・遺産分割協議書は、コピーを付けて請求すれば、<strong>原本を返してもらえます</strong>（原本還付）。",
            "個別の書類の注意は、下の区分に書いています。必要なものだけ読めば足ります。"
          ]
        },
        tax_general: {
          title: "登録免許税の一般論",
          items: [
            "相続による所有権の移転登記の登録免許税は、不動産の価額（課税価格）の<strong>0.4%</strong>です。評価額を入力すると、自動で計算します。",
            "例外（免税になる土地など）は、下の区分に書いています。"
          ]
        },
        legal_general: {
          title: "法定代理人が手続する場合の一般論",
          items: [
            "相続人が未成年者や成年被後見人のときは、親権者・成年後見人などの<strong>法定代理人</strong>が、本人に代わって手続をします。",
            "法定代理人の資格を証する書面（戸籍謄本、後見登記の登記事項証明書など）を添付します。",
            "例外は、遺産分割協議で、法定代理人と本人がともに相続人になるとき（特別代理人が必要）です。下の区分を見てください。"
          ]
        }
      });
      // 以前の版が保存していた「今後表示しない」の設定は、使わなくなったので、消す
      try { window.localStorage.removeItem("houseki_hidden_tips"); window.localStorage.removeItem("houseki_hide_addr_notice"); } catch (e) { /* 何もしない */ }
      // 注意書きの一覧（画面上部の「ℹ」ボタンで開く）
      // 「？」のモーダルは1つ。分類（使い方・各タブの入力のしかた・注意書き・手続の手引き）→ テーマ → 項目の順に、セレクトボックスで選んで読む
      const tipsOpen = ref(false);
      const helpCat = ref("about");     // about | tabs | tips | guide
      const helpTheme = ref(0);
      const helpItem = ref(0);
      function openTips(cat) { helpCat.value = typeof cat === "string" ? cat : "about"; helpTheme.value = 0; helpItem.value = 0; tipsOpen.value = true; }
      function closeTips() { tipsOpen.value = false; }
      // 書類の画面にある、印刷されない説明は、「？」を押したときだけ、モーダルで出す（「印刷されません」と明示する）
      const paperNote = ref({ open: false, title: "", lines: [], html: false, plain: false });
      function openPaperNote(title, lines, html) { paperNote.value = { open: true, title: title || "説明", lines: (Array.isArray(lines) ? lines : [lines]).filter((x) => x), html: !!html, plain: false }; }
      // 画面の説明文を、「？」のモーダルにしたもの（ボタンの data-note に、説明の文章が入っている）
      function openNoteHelp(ev) {
        const d = (ev.currentTarget || ev.target).dataset || {};
        paperNote.value = { open: true, title: d.noteTitle || "補足の説明", lines: [d.note || ""].filter((x) => x), html: false, plain: true };
      }
      function openPaperNoteTip(key) { const d = TIPS[key]; if (d) openPaperNote(d.title, d.items, true); }
      function closePaperNote() { paperNote.value.open = false; }
      function onHelpCatChange() { helpTheme.value = 0; helpItem.value = 0; }
      function onHelpThemeChange() { helpItem.value = 0; }
      const tipList = computed(() => Object.keys(TIPS).map((k) => ({
        key: k, title: TIPS[k].title, items: TIPS[k].items
      })));
      // 注意書きは、書類ごとではなく、テーマ（押印・日付・提出先・添付書類など）で分ける。
      // 各テーマの先頭が「一般論」、あとが、その一般論から外れる「例外の書類」
      const TIP_GENRES = [
        { name: "押印", general: "seal_general", keys: ["seal_general", "seal_toki", "seal_moshidesho", "seal_kyogisho", "seal_ininjo", "seal_toki_ininjo", "seal_toki_agent", "keiin"] },
        { name: "日付", general: "date_general", keys: ["date_general", "date_ichiranzu", "date_moshidesho", "date_toki", "date_ininjo", "date_toki_ininjo", "date_kyogisho"] },
        { name: "提出先（登記所）", general: "office_general", keys: ["office_general", "office_split", "office_multi", "office_auto", "moshi_realestate"] },
        { name: "添付書類", general: "att_general", keys: ["att_general", "att_genin", "att_jusho", "att_kokuseki", "att_dairi", "att_moshide"] },
        { name: "登録免許税・評価額", general: "tax_general", keys: ["tax_general", "tax_exempt", "assessed_value", "att_hyoka"] },
        { name: "相続人の基本（誰が相続人になるか）", general: "basic_order", keys: ["basic_order", "basic_spouse", "basic_child", "basic_substitute", "basic_renounce", "legal_share_note"] },
        { name: "未成年者・成年被後見人・被保佐人など", general: "legal_general", keys: ["legal_general", "legal_minor", "legal_ward", "legal_curatee", "legal_rep_kyogisho"] },
        { name: "贈与・交換の登記（遺言と異なる分け方）", keys: ["zoyo_basis", "zoyo_giver"] },
        { name: "配偶者居住権", keys: ["haigusha_cause", "haigusha_multi", "haigusha_resided"] },
        { name: "住所・本籍の記載", keys: ["addr", "hoseki", "char_match", "abroad_contact"] },
        { name: "作成する書類の説明", keys: ["doc_ichiranzu", "doc_moshidesho", "doc_ininjo", "doc_setsumeizu", "doc_kyogisho", "doc_toki", "doc_toukiininjo", "doc_jusho", "doc_decreg", "doc_hozon", "doc_haigusha", "doc_shinkoku", "doc_seisei", "doc_jouto", "doc_houki", "doc_kennin", "doc_junkakutei", "doc_bunkatsu", "doc_shounin", "doc_iryubun", "doc_izohouki", "doc_kosekireq", "doc_willdraft"] }
      ];
      const tipGenres = computed(() => {
        const byKey = {}; tipList.value.forEach((t) => { byKey[t.key] = t; });
        const used = {};
        // 各テーマの先頭（general）を「一般論」、そのほかを「例外」として、印を付ける
        const out = TIP_GENRES.map((g) => ({ name: g.name, tips: g.keys.filter((k) => byKey[k]).map((k) => { used[k] = true; return Object.assign({}, byKey[k], { kind: g.general ? (k === g.general ? "general" : "exception") : "" }); }) }));
        const rest = tipList.value.filter((t) => !used[t.key]);
        if (rest.length) out.push({ name: "その他", tips: rest });
        return out;
      });
      // 「？」の印を押したとき、注意書きの一覧を、その項目で開く
      function openTipKey(key) {
        const gi = tipGenres.value.findIndex((g) => g.tips.some((t) => t.key === key));
        helpCat.value = "tips"; helpTheme.value = gi >= 0 ? gi : 0;
        const g = tipGenres.value[helpTheme.value];
        const ti = g ? g.tips.findIndex((t) => t.key === key) : -1;
        helpItem.value = ti >= 0 ? ti : 0;
        tipsOpen.value = true;
        closeTip();
      }
      const tip = ref({ visible: false, key: "", top: 0, left: 0 });
      const tipDef = computed(() => TIPS[tip.value.key] || null);
      let tipShowTimer = null, tipHideTimer = null, tipTarget = null;
      const TIP_WIDTH = 360;
      function placeTip(el, key) {
        const r = el.getBoundingClientRect();
        const maxLeft = Math.max(8, window.innerWidth - TIP_WIDTH - 8);
        tip.value = { visible: true, key, top: r.bottom + 6, left: Math.max(8, Math.min(r.left, maxLeft)) };
      }
      function scheduleTipHide() {
        clearTimeout(tipHideTimer);
        tipHideTimer = setTimeout(() => { tip.value.visible = false; }, 250);
      }
      // 通過しただけで出ないよう、少し(0.35秒)とどまったときに表示する。
      function onTipTargetEnter(el) {
        const key = el.getAttribute("data-tip");
        const def = TIPS[key];
        if (!def) return;
        if (def.need && !docs.value[def.need]) return;
        clearTimeout(tipHideTimer);
        if (tip.value.visible && tip.value.key === key && tipTarget === el) return;
        clearTimeout(tipShowTimer);
        tipTarget = el;
        tipShowTimer = setTimeout(() => placeTip(el, key), 350);
      }
      function onTipTargetLeave() {
        clearTimeout(tipShowTimer);
        scheduleTipHide();
      }
      function onTipEnter() { clearTimeout(tipHideTimer); }
      function onTipLeave() { scheduleTipHide(); }
      function closeTip() {
        clearTimeout(tipShowTimer); clearTimeout(tipHideTimer);
        tip.value = Object.assign({}, tip.value, { visible: false });
      }
      function installTipListeners() {
        const find = (e) => (e.target && e.target.closest ? e.target.closest("[data-tip]") : null);
        document.addEventListener("mouseover", (e) => { const el = find(e); if (el) onTipTargetEnter(el); });
        document.addEventListener("mouseout", (e) => { if (find(e)) onTipTargetLeave(); });
        document.addEventListener("focusin", (e) => { const el = find(e); if (el) onTipTargetEnter(el); });
        document.addEventListener("focusout", (e) => { if (find(e)) onTipTargetLeave(); });
        // スクロールすると対象とポップアップの位置がずれるため、いったん閉じる
        window.addEventListener("scroll", () => { if (tip.value.visible) tip.value.visible = false; }, true);
      }

      let idCounter = 100000;

      // ------------------------------------------------------------
      // 相続関係説明図の「相続パターン」
      // ------------------------------------------------------------
      // 相続関係説明図は「その登記で誰が相続するか」を示す書類のため、
      // 不動産ごとに取得者が異なる場合は、登記ごとに別の図が必要になる。
      // 家系図（人物情報）は共通のまま、「誰が相続するか」だけを
      // パターンとして複数保持し、切り替えて表示・印刷できるようにする。
      //   successorPatterns = [ { id, name, successors: { 人物id: true/false } } ]
      // 人物との対応は id で取る（配偶者は id="spouse" 固定）。
      // successors に載っていない人は「相続する」として扱う。
      function newPatternId() {
        return "pat_" + Math.random().toString(36).slice(2, 8);
      }
      function newPattern(name, successors, shares, assets, basis) {
        return {
          id: newPatternId(), name,
          assets: assets || "",   // 相続する財産の説明（預貯金など。任意）
          successors: Object.assign({}, successors || {}),
          shares: Object.assign({}, shares || {}),   // 共有名義の持分（人物id → "1/2" 形式）
          basis: basis === "sozoku" || basis === "izo" ? basis : "",   // 取得の根拠: ""=法定相続分・遺産分割協議 / sozoku=「相続させる」旨の遺言 / izo=遺贈
          substId: ""   // 遺言書の文例: この財産を取得する人が、遺言者より先に死亡したときの、次の取得者（人物id。空＝指定しない）
        };
      }
      const successorPatterns = ref([newPattern("パターン1")]);
      const activePatternId = ref(successorPatterns.value[0].id);
      const activePattern = computed(() =>
        successorPatterns.value.find((p) => p.id === activePatternId.value) || successorPatterns.value[0]);

      function isSuccessorIn(pattern, person) {
        if (!pattern || !person) return true;
        const v = pattern.successors[person.id];
        return v === undefined ? !isLegatee(person) : !!v;   // 受遺者（相続人以外）は、選ばれたときだけ取得者になる
      }
      // 遺言があるときだけ、パターンの取得の根拠（遺言）が効く
      function patternBasis(pt) {
        return pt && will.value.exists && (pt.basis === "sozoku" || pt.basis === "izo") ? pt.basis : "";
      }
      // そのパターンで、取得者になれる人。相続人（estateUnits）と、遺贈のときは、相続人以外の受遺者も入る
      function patternUnits(pt) {
        const base = estateUnits();
        return patternBasis(pt) === "izo" ? base.concat(will.value.legatees) : base;
      }
      function isSucc(person) { return isSuccessorIn(activePattern.value, person); }
      function setSucc(person, checked) {
        activePattern.value.successors[person.id] = !!checked;
      }
      function resetPatterns() {
        const p = newPattern("パターン1");
        successorPatterns.value = [p];
        activePatternId.value = p.id;
      }
      function addPattern() {
        const p = newPattern("パターン" + (successorPatterns.value.length + 1));
        successorPatterns.value.push(p);
        activePatternId.value = p.id;
      }
      // 不動産ごとの相続パターンの選択欄から、新しいパターンを足す（取得者は、まだ空。「被相続人・相続人」タブで選ぶ）
      function addPatternFor(pr) {
        addPattern();
        pr.patternId = activePatternId.value;
      }
      function onPropPatternSelect(pr, ev) {       // 不動産カードの相続パターンの選択（上部のプルダウンの onPatternSelect とは、別）
        if (ev.target.value === "__new__") { addPatternFor(pr); ev.target.value = pr.patternId; return; }
        pr.patternId = ev.target.value;
      }
      function patternEmptyFor(pr) { return acquirersOf(patternFor(pr)).length === 0; }
      function duplicatePattern() {
        const src = activePattern.value;
        const p = newPattern(src.name + "（コピー）", src.successors, src.shares, src.assets, src.basis);
        successorPatterns.value.push(p);
        activePatternId.value = p.id;
      }
      function removePattern() {
        if (successorPatterns.value.length <= 1) return;
        if (!window.confirm("「" + activePattern.value.name + "」を削除します。よろしいですか？")) return;
        const idx = successorPatterns.value.findIndex((p) => p.id === activePatternId.value);
        successorPatterns.value.splice(idx, 1);
        activePatternId.value = successorPatterns.value[Math.max(0, idx - 1)].id;
      }

      // 全人物（配偶者・子・兄弟姉妹・親と、その代襲者すべて）に対して fn を呼ぶ。
      function forEachPerson(fn) {
        const walk = (arr) => (arr || []).forEach((p) => { fn(p); walk(p.substitutes); });
        if (spouse.value) fn(spouse.value);
        walk(children.value);
        walk(siblings.value);
        walk(parents.value);
      }
      // 読込み・サンプル展開の直後に呼ぶ。
      //  ・配偶者のidを固定値にする
      //  ・idを持たない人物（古い保存ファイル）にidを振る
      //  ・idCounterを既存の最大id+1に進める（保存ファイルを読み込んだ後に
      //    人物を追加した際、既存のidと重複して相続パターンが混線するのを防ぐ）
      function normalizeIds() {
        if (spouse.value) spouse.value.id = "spouse";
        let max = 99999;
        forEachPerson((p) => { if (typeof p.id === "number" && p.id > max) max = p.id; });
        idCounter = max + 1;
        forEachPerson((p) => {
          if (p.id === undefined || p.id === null || p.id === "") p.id = idCounter++;
        });
        // 個体ID（pid）: 手続をまたいで「同じ人」と分かるための印。ない人（古い保存ファイル・デモ）に振る。
        // 1つの手続の中で重なっていたら、後の人に振り直す。
        // 同じ pid が1つの手続に複数あるのは、同じ人が複数の資格で入っている（二重資格）ので、振り直さない。
        if (deceased.value && !deceased.value.pid) deceased.value.pid = Ledger.newPid();
        forEachPerson((p) => { if (!p.pid) p.pid = Ledger.newPid(); });
        normalizeMothers();
      }

      // ------------------------------------------------------------
      // 非嫡出子の母の管理
      // ------------------------------------------------------------
      function normalizeMothers() {
        const ex = extraRelations.value;
        if (!Array.isArray(ex.illegitimateMothers) || ex.illegitimateMothers.length === 0) {
          ex.illegitimateMothers = [{ id: "mother1", name: ex.illegitimateMotherName || "" }];
        }
        const list = ex.illegitimateMothers;
        children.value.forEach((c) => {
          if (c.isIllegitimate && !list.some((m) => m.id === c.motherId)) c.motherId = list[0].id;
        });
      }
      function addMother() {
        extraRelations.value.illegitimateMothers.push({
          id: "mother_" + Math.random().toString(36).slice(2, 8), name: ""
        });
      }
      function removeMother(index) {
        const list = extraRelations.value.illegitimateMothers;
        if (list.length <= 1) return;
        const removed = list.splice(index, 1)[0];
        children.value.forEach((c) => { if (c.motherId === removed.id) c.motherId = list[0].id; });
      }
      function motherLabel(m, idx) { return m.name || ("母" + (idx + 1)); }
      function onIllegitimateChange(c) { nextTick(normalizeMothers); }
      // 相続関係説明図の描画用に、指定パターンの「相続する／しない」を
      // 各人物の isSuccessor として反映した状態のコピーを作る。
      function applyPatternToState(state, pattern) {
        const clone = JSON.parse(JSON.stringify(state));
        // 数次相続で亡くなった人（after）が相続しないパターンでは、その人の相続人も〔相続しない〕
        const mark = (p, ok) => {
          if (!p) return;
          const self = isSuccessorIn(pattern, p);
          p.isSuccessor = ok && self;
          const childOk = ok && (p.deathKind === "after" ? self : true);
          (p.substitutes || []).forEach((x) => mark(x, childOk));
        };
        mark(clone.spouse, true);
        clone.children.forEach((x) => mark(x, true));
        clone.siblings.forEach((x) => mark(x, true));
        clone.parents.forEach((x) => mark(x, true));
        // 遺言のとおりに取得するパターン: 取得する人に「遺言により…」と付記し、相続人以外の受遺者と、遺言書の情報を、図の下に出す
        const basis = patternBasis(pattern);
        if (basis) {
          const note = basis === "izo" ? "（遺言により遺贈を受ける）" : "（遺言により相続する）";
          const addNote = (p) => { if (!p) return; if (p.isSuccessor && !p.death) p.notes = (p.notes || []).concat([note]); (p.substitutes || []).forEach(addNote); };
          addNote(clone.spouse);
          clone.children.forEach(addNote); clone.siblings.forEach(addNote); clone.parents.forEach(addNote);
          const w = will.value, lines = ["遺言書：" + (w.date || "") + "付け　" + WILL_KINDS[w.kind].label];
          if (WILL_KINDS[w.kind].kenin) lines.push("家庭裁判所の検認：" + (w.keninDate || "") + "済み");
          if (w.executor.enabled) lines.push("遺言執行者：" + (w.executor.name || "〇〇"));
          clone.willInfo = {
            lines,
            legatees: basis === "izo" ? w.legatees.filter((l) => isSuccessorIn(pattern, l)).map((l) => ({ id: l.id, kind: l.kind, role: l.kind === "corp" ? "（受遺者・法人）" : "（受遺者）", name: l.name, addr: l.addr, birth: l.kind === "corp" ? "" : l.birth, rep: l.rep })) : []
          };
        }
        return clone;
      }

      // ------------------------------------------------------------
      // 相続順位による入力の排他制御
      // ------------------------------------------------------------
      // 民法の相続順位は、配偶者は常に相続人となり、それ以外は
      //   第1順位 子（及びその代襲者）
      //   第2順位 直系尊属（父母）
      //   第3順位 兄弟姉妹（及びその代襲者）
      // の順で、上位の相続人が1人でもいれば下位は相続人にならない。
      // 誤入力を防ぐため、上位の相続人が入力されている間は下位の
      // 入力欄自体を表示しない（一般の利用者が「子も親も入力して
      // しまう」ことを構造的に防ぐ）。
      //
      // 判定に使うのは「実際に相続人となる子」が1人以上いるかどうか。
      // 被相続人より先に死亡し代襲者もいない子は相続人にならないため、
      // その人だけしかいない場合は第2順位へ進む。
      function countEffectiveHeirs(list) {
        return (list || []).filter((p) => {
          const subs = p.substitutes || [];
          if (subs.length > 0) return true;       // 代襲者・（数次相続の）相続人がいるので相続関係は生きている
          if (p.death && deathKind(p) === "after") return true;   // 被相続人の死亡後に亡くなった人も相続人
          return !p.death;                        // 先死亡でなければ相続人
        }).length;
      }
      const effectiveChildCount = computed(() => countEffectiveHeirs(children.value));
      const effectiveParentCount = computed(() => countEffectiveHeirs(parents.value));

      // 子は常に入力可能（第1順位）。
      const showChildren = computed(() => true);
      // 親は、相続人となる子がいない場合のみ入力可能（第2順位）。
      const showParents = computed(() => effectiveChildCount.value === 0);
      // 兄弟姉妹は、相続人となる子も親もいない場合のみ入力可能（第3順位）。
      const showSiblings = computed(() =>
        effectiveChildCount.value === 0 && effectiveParentCount.value === 0);

      // 入力欄が隠れている理由を利用者に説明するためのメッセージ。
      const parentsBlockedReason = computed(() => {
        if (effectiveChildCount.value > 0) {
          return "子（第1順位）の相続人がいるため、父母は相続人になりません。子が亡くなっている場合は、子のカードの「死亡」にチェックを入れてください。代襲相続人（その方の子）もいなければ、相続人が自動で判定し直され、父母（いなければ兄弟姉妹）の入力欄が表示されます。";
        }
        return "";
      });
      const siblingsBlockedReason = computed(() => {
        if (effectiveChildCount.value > 0) {
          return "子の相続人がいるため、兄弟姉妹は相続人になりません。子が亡くなっている場合は、子のカードの「死亡」にチェックを入れてください。相続人が自動で判定し直されます。";
        }
        if (effectiveParentCount.value > 0) {
          return "父母の相続人がいるため、兄弟姉妹は相続人になりません。父母が亡くなっている場合は、父母のカードの「死亡」にチェックを入れてください。相続人が自動で判定し直されます。";
        }
        return "";
      });

      // 非嫡出子が1人以上いるか、その場合に日付要件を満たしているか
      const hasIllegitimateChild = computed(() => children.value.some((c) => c.isIllegitimate));
      // 「嫡出でない子」の欄は、被相続人の死亡日と連動する。特別な記載様式は、相続開始日が平成25年9月4日以前の場合だけ。
      // 死亡日が後（平成25年9月5日以後）なら、欄は出さない（すでにチェックが入っている子は、外せるよう出す）。日付が未入力・不完全なら、出す
      const illegitimateApplicable = computed(() => window.AppModules.checkIllegitimatePatternDate(deceased.value.death) !== false);
      const illegitimateDateStatus = computed(() => {
        if (!hasIllegitimateChild.value) return "n/a";
        const result = window.AppModules.checkIllegitimatePatternDate(deceased.value.death);
        if (result === null) return "unknown";
        return result ? "valid" : "invalid";
      });

      // 半血兄弟姉妹（父方のみ／母方のみ共通）が1人以上いるか。
      // いずれかがいる場合、相続関係説明図では「もう一方の親」の
      // 氏名入力欄を表示する。
      const hasFatherSideHalfSibling = computed(() =>
        siblings.value.some((s) => s.isHalfBlood && s.halfBloodParent === "father"));
      const hasMotherSideHalfSibling = computed(() =>
        siblings.value.some((s) => s.isHalfBlood && s.halfBloodParent === "mother"));

      // 申出書・委任状で使う「申出人（＝委任状の委任者）」を、
      // 作成者と同じ考え方で相続人ツリー全体から探す。
      function walkFindByFlag(flagName) {
        const found = { value: null };
        const check = (p) => { if (p && p[flagName] && !found.value) found.value = p; };
        const walk = (arr) => (arr || []).forEach((p) => { check(p); walk(p.substitutes); });
        check(spouse.value);
        walk(children.value);
        walk(siblings.value);
        walk(parents.value);
        return found.value;
      }
      const applicantPerson = computed(() => walkFindByFlag("isApplicant"));
      // 申出人は、相続人の代表者1人（申出書の申出人欄も1人分）。2人目にチェックを入れたら、前の人のチェックを外す
      const applicantFlagged = computed(() => {
        const out = [];
        const walk = (arr) => (arr || []).forEach((q) => { if (q && q.isApplicant) out.push(q); walk(q && q.substitutes); });
        if (spouse.value && spouse.value.isApplicant) out.push(spouse.value);
        walk(children.value); walk(siblings.value); walk(parents.value);
        return out;
      });
      watch(applicantFlagged, (now, old) => {
        if (now.length <= 1) return;
        const fresh = now.find((q) => !(old || []).includes(q)) || now[now.length - 1];
        now.forEach((q) => { if (q !== fresh) q.isApplicant = false; });
      }, { flush: "sync" });
      // 作成者は「相続人のうち1人」か「代理人」のどちらか。相続人の誰かにチェックが
      // 入っていれば、その人が作成者（代理人の入力は不要）。誰にも入っていなければ代理人。
      // 作成者と申出の代理人が別の人になるケースは扱わない。
      const creatorPerson = computed(() => walkFindByFlag("isCreator"));
      function syncAgentMode() { creator.value.isAgentMode = !creatorPerson.value; }
      watch(creatorPerson, (p) => {
        if (!p && !creator.value.isAgentMode) docs.value.ininjo = true;   // 代理人になったら委任状も作成対象にする
        syncAgentMode();
      }, { flush: "sync" });

      // ---- 申出人・作成者が、亡くなった・削除されたとき ----
      // 申出人（作成者）が、亡くなっている人になったり、削除されたりしたときは、ほかの相続人に引き継ぐ（相続人がいなければ、選び直しを知らせる）。
      // 本人が、チェックを外したときは、自分で選び直す途中なので、何もしない。データの読み込み・デモの読み込みの間は、何もしない。
      let handoffSuspend = 0;
      function flatPersons() {
        const out = [];
        const walk = (arr) => (arr || []).forEach((q) => { out.push(q); walk(q && q.substitutes); });
        out.push(spouse.value); walk(children.value); walk(siblings.value); walk(parents.value);
        return out;
      }
      function handoffCandidates() { return listHeirs().filter((q) => !q.death && (q.name || "").trim()); }
      // 引き継ぎのお知らせは、同じ操作で、申出人と作成者が一緒に変わったときに、1つにまとめて出す
      let handoffBuf = [];
      function flushHandoff() {
        const buf = handoffBuf; handoffBuf = [];
        if (!buf.length) return;
        const labels = buf.map((b) => b.label);
        const changed = buf.some((b) => b.next), missing = buf.some((b) => !b.next);
        const title = labels.join("・") + (changed && missing ? "のお知らせ" : changed ? "を変更しました" : "を選んでください");
        const lines = [];
        buf.forEach((b) => {
          if (b.next) lines.push(b.label + "の" + b.lostName + "さんが" + b.why + "ため、" + b.next.name + "さんに変更しました。");
          else lines.push(b.label + "の" + b.lostName + "さんが" + b.why + "ため、" + b.label + "がいなくなりました。相続人を追加して、" + b.label + "を選んでください。" + (b.label === "作成者" ? "（作成者は、代理人に頼むこともできます。）" : ""));
        });
        if (changed) lines.push("別の人にするときは、「相続人」の「" + labels.join("」「") + "」のチェックを、入れ直してください。");
        notice.value = { open: true, title, lines };
      }
      function handoffRole(kind, lost, why) {
        const label = kind === "applicant" ? "申出人" : "作成者";
        const cands = handoffCandidates().filter((q) => q !== lost);
        let next = null;
        if (kind === "creator" && applicantPerson.value && cands.includes(applicantPerson.value)) next = applicantPerson.value;   // 作成者は、申出人を優先
        if (!next) next = cands[0] || null;
        if (next) {
          if (kind === "applicant") next.isApplicant = true;
          else { clearAllCreatorFlags(); next.isCreator = true; syncAgentMode(); }
        }
        handoffBuf.push({ label, next, why, lostName: (lost && lost.name) || "（氏名未入力）" });
        Promise.resolve().then(flushHandoff);
      }
      watch(applicantFlagged, (now, old) => {
        if (handoffSuspend || !old || old.length !== 1 || now.length !== 0) return;
        const q = old[0], there = flatPersons().includes(q);
        if (there && !q.death) return;                           // 本人がチェックを外した
        handoffRole("applicant", q, there ? "亡くなっている" : "削除された");
      }, { flush: "sync" });
      watch(() => { const q = applicantPerson.value; return q ? !!q.death : false; }, (dead) => {
        if (dead && !handoffSuspend && applicantPerson.value) applicantPerson.value.isApplicant = false;   // 上の監視が、引き継ぐ
      }, { flush: "sync" });
      watch(creatorPerson, (p, old) => {
        if (handoffSuspend || p || !old) return;
        const there = flatPersons().includes(old);
        if (there && !old.death) return;                         // 本人がチェックを外した（代理人にする）
        handoffRole("creator", old, there ? "亡くなっている" : "削除された");
      }, { flush: "sync" });
      watch(() => { const q = creatorPerson.value; return q ? !!q.death : false; }, (dead) => {
        if (dead && !handoffSuspend && creatorPerson.value) creatorPerson.value.isCreator = false;
      }, { flush: "sync" });
      // 申出人・作成者が決まっていないまま、法定相続情報一覧図・申出書を開くときは、相続人から自動で選ぶ（強制的に選ばせる）
      function ensureRolesForPreview(type) {
        if (type !== "ichiranzu" && type !== "moshidesho") return;
        const lines = [];
        const cands = handoffCandidates();
        if (!applicantPerson.value && cands.length > 0) {
          const pick = (spouseIsHeir.value && cands.includes(spouse.value)) ? spouse.value : cands[0];
          pick.isApplicant = true;
          lines.push("申出人が選ばれていなかったので、" + pick.name + "さんにしました。");
        }
        const agentBlank = !creator.value.agentName || creator.value.agentName.indexOf("〇") >= 0;
        if (type === "ichiranzu" && !creatorPerson.value && agentBlank && applicantPerson.value) {
          clearAllCreatorFlags(); applicantPerson.value.isCreator = true; syncAgentMode();
          lines.push("作成者が決まっていなかったので、申出人の" + applicantPerson.value.name + "さんにしました（代理人に頼むときは、「作成者」で代理人を選びます）。");
        }
        if (lines.length) notice.value = { open: true, title: "申出人・作成者を選びました", lines: lines.concat(["違う人にするときは、「相続人」の「申出人」「作成者」のチェックを入れ直してください。"]) };
      }

      // 氏名の欄をクリックしたら、その人の欄を開く（閉じない）
      function expandChild(id) { if (!expandedChildren.value.includes(id)) expandedChildren.value.push(id); }
      function expandSibling(id) { if (!expandedSiblings.value.includes(id)) expandedSiblings.value.push(id); }
      function expandParent(id) { if (!expandedParents.value.includes(id)) expandedParents.value.push(id); }
      function toggleChild(id) {
        const idx = expandedChildren.value.indexOf(id);
        if (idx === -1) expandedChildren.value.push(id);
        else expandedChildren.value.splice(idx, 1);
      }
      function toggleSibling(id) {
        const idx = expandedSiblings.value.indexOf(id);
        if (idx === -1) expandedSiblings.value.push(id);
        else expandedSiblings.value.splice(idx, 1);
      }
      function toggleParent(id) {
        const idx = expandedParents.value.indexOf(id);
        if (idx === -1) expandedParents.value.push(id);
        else expandedParents.value.splice(idx, 1);
      }
      function toggleSubstitute(id) {
        const idx = expandedSubstitutes.value.indexOf(id);
        if (idx === -1) expandedSubstitutes.value.push(id);
        else expandedSubstitutes.value.splice(idx, 1);
      }
      function isSubExpanded(id) {
        return expandedSubstitutes.value.includes(id);
      }

      // ------------------------------------------------------------
      // 作成者の排他制御
      // ------------------------------------------------------------
      function clearSubTreeCreator(subs) {
        (subs || []).forEach((s) => {
          s.isCreator = false;
          if (s.substitutes) clearSubTreeCreator(s.substitutes);
        });
      }
      function clearAllCreatorFlags() {
        if (spouse.value) spouse.value.isCreator = false;
        children.value.forEach((c) => {
          c.isCreator = false;
          clearSubTreeCreator(c.substitutes);
        });
        siblings.value.forEach((s) => {
          s.isCreator = false;
          (s.substitutes || []).forEach((sub) => { sub.isCreator = false; });
        });
        parents.value.forEach((p) => { p.isCreator = false; });
      }
      function toggleCreator(target) {
        const turningOn = !target.isCreator;
        clearAllCreatorFlags();
        if (turningOn) target.isCreator = true;
        syncAgentMode();   // 相続人が作成者なら代理人は不要、誰もいなければ代理人が作成者
      }

      // 入力欄の色分け（js/demoMarks.js）。デモを読み込んだ直後の値を基準にして、書き換えた欄・デモのままの欄・必須の空欄を、薄い色で分ける
      const DemoMarks = (window.AppModules && window.AppModules.DemoMarks) || null;
      const marksOn = ref(true);
      const marksDemo = ref(false);
      function scheduleMarks(demo) {
        marksDemo.value = !!demo;
        nextTick(() => setTimeout(() => { if (DemoMarks) DemoMarks.snapshot(!!demo); }, 30));
      }
      function toggleMarks() { marksOn.value = !marksOn.value; if (DemoMarks) DemoMarks.setOn(marksOn.value); }
      function loadSample(index) {
        handoffSuspend++;
        try { loadSampleInner(index); } finally { handoffSuspend--; }
        scheduleMarks(true);
      }
      function loadSampleInner(index) {
        demoMode.value = true;
        const sample = SampleData.get(index);
        if (!sample) return;

        deceased.value = sample.deceased;
        spouse.value = Object.assign({ id: "spouse", death: "", deathTiming: "auto", isApplicant: false, isCreator: false }, sample.spouse);
        children.value = sample.children;
        siblings.value = sample.siblings;
        parents.value = sample.parents;
        creator.value = { date: "令和〇年〇月〇日", isAgentMode: false, agentAddr: "〇県〇市〇町〇番地", agentName: "〇〇〇〇", agentPick: "" };

        extraRelations.value.illegitimateMothers = [{ id: "mother1", name: "" }];
        normalizeIds();
        syncAgentMode();
        resetPatterns();
        // 数次相続のデモ: 亡くなった相続人を承継する2人の取得割合を、均等（1/2ずつ）にしておく
        if (index === 7) splitEqually(successorPatterns.value[0]);
        // 相続関係のデモを選ぶと、最初の財産デモ（土地）も自動で入力される。後から財産ごとに変更できる
        registration.value.properties = [];
        registration.value.addrChanges = {};
        registration.value.decChange = defaultDecChange();
        registration.value.hozon = { mode: "heir", blank: false };
        addProperty("land");
        applyAssetDemo(registration.value.properties[0], 0);
        fillDateDefaults();
        applyDemoDocDetails();

        expandedChildren.value = [];
        expandedSiblings.value = [];
        expandedParents.value = [];
        expandedSubstitutes.value = [];
        showDemoSelector.value = false;
      }


      // ------------------------------------------------------------
      // デモの入力を、「〇」などの伏せ字でなく、具体的な内容にする（書類を表示しても、〇が出ない）。
      // 申出・申述・承認申請などの「理由」の欄も入れる。実際の値に書き換えて使う。
      // ------------------------------------------------------------
      const DEMO_REGIONS = [
        { re: /^東京都世田谷区/, court: "東京家庭裁判所", tax: "世田谷税務署長" },
        { re: /^大阪府堺市/, court: "大阪家庭裁判所堺支部", tax: "堺税務署長" },
        { re: /^愛知県名古屋市中区/, court: "名古屋家庭裁判所", tax: "名古屋中税務署長" },
        { re: /^北海道札幌市中央区/, court: "札幌家庭裁判所", tax: "札幌中税務署長" },
        { re: /^新潟県長岡市/, court: "新潟家庭裁判所長岡支部", tax: "長岡税務署長" },
        { re: /^福岡県福岡市西区/, court: "福岡家庭裁判所", tax: "西福岡税務署長" },
        { re: /^広島県広島市中区/, court: "広島家庭裁判所", tax: "広島中税務署長" },
        { re: /^兵庫県姫路市/, court: "神戸家庭裁判所姫路支部", tax: "姫路税務署長" }
      ];
      function demoJaFromDate(d) {
        const y = d.getFullYear(), era = y >= 2019 ? ["令和", 2018] : ["平成", 1988];
        return era[0] + (y - era[1]) + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";
      }
      function demoMunicipality(addr) {
        const m = String(addr || "").match(/^(?:北海道|東京都|京都府|大阪府|.{2,3}県)(.+?[市区町村])/);
        return m ? m[1] : "";
      }
      function applyDemoDocDetails() {
        const d = deceased.value, addr = (d.lastAddr || "").trim();
        const region = DEMO_REGIONS.find((r) => r.re.test(addr)) || {};
        const today = demoJaFromDate(new Date());
        // 不動産の登記所名: デモの初期値は仮の値（〇〇地方法務局〇〇支局）で、入力画面が所在地から自動で入れ直す。入力画面以外から読み込んでも、仮の値が残らないよう、ここで入れる
        { const pr0 = registration.value.properties[0], d0 = AssetDemos[0]; if (pr0 && d0 && d0.expectOffice && /〇〇/.test(pr0.office || "")) pr0.office = d0.expectOffice; }
        const tel = "090-1234-5678", agentAddr = "東京都千代田区丸の内一丁目1番1号", agentName = "法務 次郎";
        // 日付（今日）。申請日が過去にならないよう、今日にする
        creator.value.date = today; agreement.value.date = today;
        filing.value.applicationDate = today; filing.value.delegationDate = today;
        registration.value.applicationDate = today; registration.value.delegationDate = today;
        // 連絡先・代理人
        filing.value.applicantContact = tel; registration.value.contact = tel;
        creator.value.agentAddr = agentAddr; creator.value.agentName = agentName;
        registration.value.agent = Object.assign({}, registration.value.agent, { name: "司法 太郎", address: "東京都新宿区西新宿二丁目8番1号" });
        filing.value.purposeRealEstate = true; filing.value.purposeBankAccount = true;
        // 相続の開始を知った日（死亡日）と、遺産分割が成立した日
        registration.value.knownOn = d.death || registration.value.knownOn;
        registration.value.divisionOn = "令和8年1月20日";
        const dd = docs.value;
        // 相続放棄申述書（申述先は、被相続人の最後の住所地の家庭裁判所）
        if (region.court) { dd.houkiCourt = region.court; dd.kenninCourt = region.court; }
        dd.houkiKnow = "death"; dd.houkiReason = "debt";
        dd.houkiAssets = "預貯金 約300万円／不動産（土地）約1,500万円／負債（借入金）約2,500万円";
        // 戸籍謄本等の郵送請求書（請求先は、本籍地の市区町村。本籍が空なら、最後の住所地）
        const muni = demoMunicipality(d.lastHoseki) || demoMunicipality(addr);
        if (muni) dd.kosekiCity = muni + "長";
        // 承認申請書（提出先は、被相続人の相続開始時の住所地の税務署）と、分割見込書
        if (region.tax) dd.shouninOffice = region.tax;
        const dth = parseWareki(d.death);
        if (dth) { const f = new Date(dth.getFullYear(), dth.getMonth() + 10, dth.getDate()); dd.shouninFiled = demoJaFromDate(f); }
        dd.shouninReason = "被相続人の遺産の分割について、令和8年10月5日に" + (region.court || "家庭裁判所") + "に遺産分割の調停を申し立て、現在も調停が続いている（係属中の）ため、遺産が分割できない。";
        dd.bunkatsuReason = "相続人の間で、遺産の範囲と分け方について、まだ話し合いがまとまっていないため。";
        dd.bunkatsuDetail = "申告期限から3年以内に、相続人全員で遺産分割協議を行い、分割する見込みです。";
        // 遺言書の検認申立書
        dd.kenninHow = "found"; dd.kenninWhere = "遺言者の自宅の書斎の金庫"; dd.kenninSeal = "no"; dd.kenninTel = tel; dd.kenninJob = "会社員";
        // 遺贈放棄の通知書
        dd.izohoukiTo = agentName + "（遺言執行者）"; dd.izohoukiToAddr = agentAddr;
        dd.izohoukiWill = "遺言書第1条に記載された、" + (addr || "被相続人の自宅") + "の土地";
        // 遺留分侵害額請求の通知書
        dd.iryubunName = "山田 花子"; dd.iryubunAddr = "東京都千代田区丸の内二丁目2番2号"; dd.iryubunCause = "will";
        dd.iryubunDetail = "令和7年1月10日付けの遺言により、被相続人の財産のすべてを、あなたに遺贈するとされています。";
        // 共有名義の持分（遺産分割協議書・登記申請書・遺言書の文例）: 法定相続分どおり。合計が1にならないときは、均等
        const lm = legalShareMap();
        successorPatterns.value.forEach((pt) => shareGroups(pt).forEach((g) => {
          if (g.members.length < 2 || g.members.some((p) => getShare(pt, p))) return;
          const fr = g.members.map((p) => lm[p.id]);
          let ok = fr.every((f) => f && f.d);
          if (ok) { const D = fr.reduce((x, f) => x * f.d / gcd(x, f.d), 1); ok = fr.reduce((sum, f) => sum + f.n * (D / f.d), 0) === D; }
          if (ok) g.members.forEach((p) => setShare(pt, p, lm[p.id].n + "/" + lm[p.id].d));
          else g.members.forEach((p) => setShare(pt, p, "1/" + g.members.length));
        }));
        // 遺言書の文例
        dd.willDraftExec = agentName + "（" + agentAddr + "、昭和40年5月10日生）";
        dd.willDraftNote = "家族みなが、これからも仲よく暮らしてくれることを願っています。";
      }

      // ---- 子 ----
      // 相続人を追加したとき、氏名・生年月日・住所・続柄を、デモの値で自動で入れる（そのまま試せる。実際の値に書き換えて使う）
      const DEMO_CHILD = [["一郎", "（長男）"], ["優子", "（長女）"], ["二郎", "（二男）"], ["花子", "（二女）"], ["三郎", "（三男）"], ["美咲", "（三女）"], ["四郎", "（四男）"], ["彩", "（四女）"]];
      const DEMO_SIBLING = [["健一", "（兄）"], ["和子", "（姉）"], ["健二", "（弟）"], ["幸子", "（妹）"]];
      const DEMO_PARENT = [["正雄", "（父）"], ["春子", "（母）"]];
      const DEMO_SUB = [["拓也", "（孫）"], ["彩花", "（孫）"], ["大輝", "（孫）"], ["結衣", "（孫）"], ["翔", "（孫）"], ["美優", "（孫）"]];
      function demoSurname() {
        const n = (deceased.value.name || "").trim();
        if (!n || n.indexOf("〇") >= 0) return "法務";
        const sp = n.split(/[\s　]/);
        return sp.length > 1 ? sp[0] : n.slice(0, 2);
      }
      function demoUsedNames() {
        const used = new Set();
        const add = (q) => { if (q && q.name) used.add(q.name); (q && q.substitutes || []).forEach(add); };
        add(deceased.value); add(spouse.value); children.value.forEach(add); siblings.value.forEach(add); parents.value.forEach(add);
        return used;
      }
      function demoAddress() {
        const a = (deceased.value.lastAddr || "").trim();
        return a && a.indexOf("〇") < 0 ? a : "東京都世田谷区上北沢三丁目5番12号";
      }
      function demoBirth(showaYear, n) {
        const y = showaYear + n;
        const mon = ((n * 5) % 12) + 1, day = ((n * 7) % 27) + 1;
        return (y <= 64 ? "昭和" + y : "平成" + (y - 63)) + "年" + mon + "月" + day + "日";
      }
      // list の中から、まだ使っていない名前を選ぶ（使い切ったら、番号をつける）
      function demoPick(list, used) {
        const sur = demoSurname();
        const hit = list.find(([g]) => !used.has(sur + g));
        if (hit) return { name: sur + hit[0], role: hit[1] };
        const last = list[list.length - 1];
        return { name: sur + last[0] + (used.size + 1), role: last[1] };
      }
      function demoFill(person, list, n, showaBase, step) {
        const pk = demoPick(list, demoUsedNames());
        person.name = pk.name; person.role = pk.role;
        person.birth = demoBirth(showaBase, n * (step || 3));
        person.addr = demoAddress();
      }
      function addChild() {
        const c = {
          id: idCounter++, pid: Ledger.newPid(), role: "（子）", name: "", birth: "", death: "", addr: "",
          isApplicant: false, isCreator: false, isAdopted: false, isIllegitimate: false,
          substitutes: []
        };
        demoFill(c, DEMO_CHILD, children.value.length, 50, 3);
        children.value.push(c);
      }
      function removeChild(i) { children.value.splice(i, 1); }
      // 配偶者を削除する（配偶者がいない場合。子だけが相続人のときなど）。入力欄は、空の状態に戻る
      function removeSpouse() {
        spouse.value = { id: "spouse", pid: Ledger.newPid(), role: "", name: "", birth: "", addr: "", death: "", deathTiming: "auto", isApplicant: false, isCreator: false, substitutes: [] };
        delete registration.value.applicants["spouse"];
        expandedSpouse.value = false;
      }
      // 配偶者を削除したあとは、同じ場所のボタンが「配偶者を追加」になる。追加すると、氏名・生年月日・住所を、デモの値で入れる（子と同じ。実際の値に書き換えて使う）
      const spouseAdding = ref(false);
      watch(() => spouse.value, () => { spouseAdding.value = false; });   // 配偶者の入れ替え（削除・デモ・ファイルの読み込み・手続の切り替え）で、「追加した」状態を戻す
      const spouseRow = computed(() => !!(spouse.value.name || "").trim() || spouseAdding.value);
      function addSpouse() {
        demoFill(spouse.value, [["花子", "（妻）"]], 0, 26, 1);
        spouseAdding.value = true;
        expandedSpouse.value = true;
      }
      // 本籍の入力の注意: 本籍は、戸籍に書かれた表記（「番地」）で入力する。住居表示の「番○号」と違うことが多い
      const hosekiAlerts = computed(() => {
        const h = (deceased.value.lastHoseki || "").trim(), a = (deceased.value.lastAddr || "").trim();
        const out = [];
        if (!h || h.indexOf("〇") >= 0) return out;
        if (a && h === a) out.push("本籍が、最後の住所と同じ表記になっています。本籍は、戸籍に書かれたとおり（多くは「○番地」。住居表示の「○番○号」と違うことが多い）に入力してください。");
        else if (/\d+番\d+号|[０-９]+番[０-９]+号|[一二三四五六七八九十]+番[一二三四五六七八九十]+号/.test(h)) out.push("本籍に「○番○号」の形が入っています。住居表示（住所）の書き方になっていないか、戸籍の記載と見比べてください（本籍は、戸籍に書かれた「番地」などの表記です）。");
        return out;
      });

      // ---- 代襲者(子の系統・再帰対応) ----
      function addSubstituteTo(parentObj) {
        parentObj.death = parentObj.death || "令和〇年〇月〇日";
        if (!parentObj.substitutes) parentObj.substitutes = [];
        const sb = {
          id: idCounter++, pid: Ledger.newPid(), role: "（代襲者）", name: "", birth: "", death: "", addr: "",
          isApplicant: false, isCreator: false, substitutes: []
        };
        demoFill(sb, DEMO_SUB, parentObj.substitutes.length, 60, 2);
        parentObj.substitutes.push(sb);
      }
      // 代襲者を削除しても、「死亡」状態は保つ（外すには、人物カードの「死亡」のチェックを外す）
      function removeSubstituteFrom(parentObj, index) {
        parentObj.substitutes.splice(index, 1);
      }

      // ---- 兄弟姉妹 ----
      function addSibling() {
        const s = {
          id: idCounter++, pid: Ledger.newPid(), role: "（兄弟姉妹）", name: "", birth: "", addr: "",
          isApplicant: false, isCreator: false, isHalfBlood: false, halfBloodParent: "father",
          substitutes: []
        };
        demoFill(s, DEMO_SIBLING, siblings.value.length, 20, 2);
        siblings.value.push(s);
      }
      function removeSibling(i) { siblings.value.splice(i, 1); }

      function addSiblingSubstitute(sibling) {
        sibling.death = sibling.death || "令和〇年〇月〇日";
        if (!sibling.substitutes) sibling.substitutes = [];
        const sb = {
          id: idCounter++, pid: Ledger.newPid(), role: "（代襲者・甥姪）", name: "", birth: "", addr: "",
          isApplicant: false, isCreator: false
        };
        demoFill(sb, DEMO_SUB, sibling.substitutes.length, 55, 2);
        sb.role = "（代襲者・甥姪）";
        sibling.substitutes.push(sb);
      }
      function removeSiblingSubstitute(sibling, index) {
        sibling.substitutes.splice(index, 1);
      }

      // ---- 親 ----
      function addParent() {
        const p = {
          id: idCounter++, pid: Ledger.newPid(), role: "（親）", name: "", birth: "", death: "", addr: "",
          isApplicant: false, isCreator: false
        };
        demoFill(p, DEMO_PARENT, parents.value.length, 10, 1);
        parents.value.push(p);
      }
      function removeParent(i) { parents.value.splice(i, 1); }

      function currentFullState() {
        const st = JSON.parse(JSON.stringify({
          deceased: deceased.value, spouse: spouseIsHeir.value ? spouse.value : null, children: children.value,
          siblings: siblings.value, parents: parents.value, creator: creator.value,
          extraRelations: extraRelations.value
        }));
        // 図の描画用に、亡くなった人が代襲（before）か数次相続（after）かを付ける（保存はしない）
        const ann = (p) => { if (!p) return; p.deathKind = deathKind(p); (p.substitutes || []).forEach(ann); };
        ann(st.spouse); st.children.forEach(ann); st.siblings.forEach(ann); st.parents.forEach(ann);
        return st;
      }

      // ------------------------------------------------------------
      // 登記申請書：取得者・持分・登録免許税
      // ------------------------------------------------------------
      // 実際に相続人となる人（相続順位に従い、先死亡で代襲者のいない人は除く。
      // 代襲者がいる場合は被代襲者ではなく代襲者）。
      // ------------------------------------------------------------
      // 死亡した相続人（数次相続）
      // ------------------------------------------------------------
      // 死亡している相続人には2種類ある。
      //   before … 被相続人より前（同時を含む）に死亡 → 代襲相続。その人の子が直接の相続人
      //   after  … 被相続人の死亡後に死亡 → 数次相続。その人も相続人で、その人の相続人（人物の
      //            substitutes に入力）が、その人の相続分を承継する
      // 死亡の時期は、日付から自動判定する（日付が読めない場合や、手動で指定した場合は deathTiming）。
      // 亡くなった人が、被相続人より先か後かは、死亡年月日の日付で判定する（同じ日は、同時に亡くなったものとして「先」）
      //   state: alive（生存）／nodate（本人の死亡年月日が未入力）／nodeceased（被相続人の死亡年月日が未入力）
      //          ／ambiguous（月日が足りず決められない）／before（先に死亡）／after（死亡後に死亡）
      function deathJudge(p) {
        if (!p || !p.death) return { state: "alive" };
        if (p.deathOrder === "before" || p.deathOrder === "same") return { state: "before" };
        if (p.deathOrder === "after") return { state: "after" };
        const pd = parseJa(p.death), dd = parseJa(deceased.value.death);
        if (!pd || pd.y === null) return { state: "nodate" };
        if (!dd || dd.y === null) return { state: "nodeceased" };
        const c = compareJa(pd, dd);
        if (c === null) return { state: "ambiguous" };
        return { state: c > 0 ? "after" : "before" };
      }
      function deathKind(p) {
        const j = deathJudge(p);
        if (j.state === "alive") return "alive";
        if (j.state === "before" || j.state === "after") return j.state;
        // 日付だけでは決められないとき（古いデータなど）は、以前の指定があればそれに従い、なければ「先」とみなす
        return p.deathTiming === "after" ? "after" : "before";
      }
      // 被相続人の直接の相続人（代襲相続は子など、数次相続の死亡者は本人のまま）
      function lineUnits(p) {
        const k = deathKind(p);
        if (k === "alive" || k === "after") return [p];
        return (p.substitutes || []).reduce((acc, s) => acc.concat(lineUnits(s)), []);
      }
      function unitHeirs(p) {
        return (p.substitutes || []).reduce((acc, s) => acc.concat(lineUnits(s)), []);
      }
      function estateUnitsRaw() {
        const out = [];
        if (spouseIsHeir.value) out.push(spouse.value);
        if (effectiveChildCount.value > 0) children.value.forEach((c) => lineUnits(c).forEach((u) => out.push(u)));
        else if (effectiveParentCount.value > 0) parents.value.filter((p) => !p.death).forEach((p) => out.push(p));
        else siblings.value.forEach((s) => lineUnits(s).forEach((u) => out.push(u)));
        return out;
      }
      // 同じ人（個体IDが同じ）が複数の資格で入っているときは、先の1人だけを取得者にする（二重資格。相続分は、資格ごとの分を合わせて、その1人に付く）
      function estateUnits() { return Ledger.dedupeByPid(estateUnitsRaw()); }
      // 相続パターンで実際に取得する、生存している人（亡くなった人の分は、その相続人まで下りる）
      function finalLiving(units, pattern) {
        const out = [];
        units.forEach((u) => {
          if (!isSuccessorIn(pattern, u)) return;
          if (deathKind(u) === "after") finalLiving(unitHeirs(u), pattern).forEach((x) => out.push(x));
          else out.push(u);
        });
        return out;
      }
      function acquirersOf(pattern) { return finalLiving(patternUnits(pattern), pattern); }
      // 取得割合を入力する単位（同じ親をもつ兄弟どうし）。合計が1になるのは、この単位ごと
      function shareGroups(pattern) {
        const groups = [];
        const walk = (units, key) => {
          const members = units.filter((u) => isSuccessorIn(pattern, u));
          groups.push({ key, members });
          members.forEach((u) => { if (deathKind(u) === "after") walk(unitHeirs(u), String(u.id)); });
        };
        walk(patternUnits(pattern), "root");
        return groups;
      }
      function anyNotInheriting(pattern, units) {
        return units.some((u) => !isSuccessorIn(pattern, u) || (deathKind(u) === "after" && anyNotInheriting(pattern, unitHeirs(u))));
      }
      function patternRows(pattern) {
        const rows = [];
        const walk = (units, depth) => {
          const sel = units.filter((u) => isSuccessorIn(pattern, u)).length;
          units.forEach((u) => {
            const dead = deathKind(u) === "after", selected = isSuccessorIn(pattern, u);
            rows.push({ p: u, depth, dead, selected, showShare: sel > 1 && selected, legatee: isLegatee(u) });
            if (dead && selected) walk(unitHeirs(u), depth + 1);
          });
        };
        walk(patternUnits(pattern), 0);
        return rows;
      }
      function patternWarnings(pattern) {
        const out = [];
        const walk = (units) => units.forEach((u) => {
          if (deathKind(u) !== "after" || !isSuccessorIn(pattern, u)) return;
          const heirs = unitHeirs(u);
          if (heirs.filter((h) => isSuccessorIn(pattern, h)).length === 0) {
            out.push("亡" + (u.name || "〇〇") + "の相続人（取得者）が選択されていません");
          }
          walk(heirs);
        });
        walk(patternUnits(pattern));
        return out;
      }
      function unitText(pattern, units) {
        const sel = units.filter((u) => isSuccessorIn(pattern, u));
        return sel.map((u) => {
          const sh = (needShares.value && sel.length > 1) ? "（" + shareLabel(getShare(pattern, u)) + "）" : "";   // 持分は、遺産分割協議書・登記申請書を作るときだけ
          if (deathKind(u) === "after") {
            const inner = unitText(pattern, unitHeirs(u));
            return "亡" + (u.name || "〇〇") + sh + "の相続人 " + (inner || "（未選択）");
          }
          return (u.name || "〇〇") + sh;
        }).join("、");
      }
      // ---- 登記申請書の単位（数次相続では、登記申請書を段階に分ける）----
      //  ・亡くなった相続人が単独で承継 → 中間を省略して、最終の相続人へ直接（原因は2行以上）
      //  ・亡くなった相続人が他の人と共同で承継 → 先に、亡くなった相続人も名義人にする登記申請書、
      //    続けて「○○持分全部移転」でその相続人の分をその人の相続人へ移す登記申請書
      function sharesOfUnits(pattern, units) {
        const map = {};
        units.forEach((u) => { map[u.id] = units.length === 1 ? { n: 1, d: 1 } : parseShare(getShare(pattern, u)); });
        return map;
      }
      function specsFrom(pattern, units, ctx) {
        const sel = units.filter((u) => isSuccessorIn(pattern, u));
        if (sel.length === 0) return [];
        if (sel.length === 1 && deathKind(sel[0]) === "after") {
          return specsFrom(pattern, unitHeirs(sel[0]), Object.assign({}, ctx, { chain: ctx.chain.concat([sel[0]]) }));
        }
        const spec = { root: ctx.root, chain: ctx.chain, base: ctx.base, owners: sel, shares: sharesOfUnits(pattern, sel), isStep2: !!ctx.isStep2, mode: ctx.mode || "" };
        const specs = [spec];
        sel.forEach((u) => {
          if (deathKind(u) !== "after") return;
          const sh = spec.shares[u.id];
          const base = sh && ctx.base ? reduceFrac(ctx.base.n * sh.n, ctx.base.d * sh.d) : null;
          specsFrom(pattern, unitHeirs(u), { root: u, chain: [], base, isStep2: true, mode: "" }).forEach((x) => specs.push(x));   // 亡くなった受益者の持分を、その相続人へ移す分は、遺言ではなく相続
        });
        return specs;
      }
      function resolveSpecs(pattern) {
        return specsFrom(pattern, patternUnits(pattern), {
          root: { id: "deceased", name: deceased.value.name, death: deceased.value.death }, chain: [], base: { n: 1, d: 1 }, isStep2: false, mode: patternBasis(pattern)
        });
      }
      function specKey(sp) {
        return [sp.root.id, sp.chain.map((c) => c.id).join(">"), sp.owners.map((o) => String(o.id)).sort().join("|"), sp.isStep2 ? 2 : 1, sp.mode || ""].join("#");
      }
      // 登記の原因の言葉: 遺贈のときは「遺贈」、それ以外（法定相続・遺産分割・「相続させる」旨の遺言）は「相続」
      function causeWord(sp) { return sp && sp.mode === "izo" ? "遺贈" : "相続"; }
      function causeLinesOf(sp) {
        const r = sp.root, ch = sp.chain, w = causeWord(sp);
        // 日付は、戸籍の記載（推定・「頃」・「〜の間」・不詳）があれば、そのとおりに書く（登記原因の日付は、戸籍の記載どおりが原則）
        const dt = (x) => { const q = x.id === "deceased" ? deceased.value : findPersonById(x.id); return (q && q.deathText && q.deathText.trim()) || x.death || ""; };
        if (ch.length === 0) return [dt(r) + w];
        const lines = [dt(r) + (ch[0].name || "") + w];
        for (let i = 0; i < ch.length - 1; i++) lines.push(dt(ch[i]) + (ch[i + 1].name || "") + "相続");
        lines.push(dt(ch[ch.length - 1]) + "相続");
        return lines;
      }
      // その財産のうち、被相続人（数次相続の段階ごとの被相続人）が持っていた割合
      function holdingOf(prop, sp) {
        const own = prop.rightKind === "share" ? parseShare(prop.deceasedShare) : { n: 1, d: 1 };
        if (!own || !sp || !sp.base) return null;
        return reduceFrac(own.n * sp.base.n, own.d * sp.base.d);
      }
      function deadFraction(sp) {
        let n = 0, d = 1, any = false;
        for (const o of sp.owners) {
          if (deathKind(o) !== "after") continue;
          any = true;
          const sh = sp.shares[o.id];
          if (!sh) return null;
          n = n * sh.d + sh.n * d; d = d * sh.d;
          const g = gcd(n, d); n /= g; d /= g;
        }
        return any ? { n, d } : null;
      }
      // 租税特別措置法第84条の2の3第1項: 相続した土地の登記をしないで死亡した個人を名義人にする登記の免税
      function exemptionClause1(pr, apply, dateStr) {
        if (!apply || pr.kind !== "land") return false;
        const d = parseWareki(dateStr);
        return !(d && d.getTime() > EXEMPT_DEADLINE.getTime());
      }
      function exemptClauseText(tax) {
        const c = [];
        if (tax.clause1) c.push("第1項");
        if (tax.clause2) c.push("第2項");
        return "租税特別措置法第84条の2の3" + (c.join("及び") || "第2項") + "により非課税";
      }
      function isDeadOwner(p) { return deathKind(p) === "after"; }

      function listHeirs() {
        const out = [];
        const addLeaf = (p) => {
          const subs = p.substitutes || [];
          if (subs.length > 0) { subs.forEach(addLeaf); return; }
          if (p.death) return;
          out.push(p);
        };
        if (spouseIsHeir.value && !spouse.value.death) out.push(spouse.value);
        if (effectiveChildCount.value > 0) children.value.forEach(addLeaf);
        else if (effectiveParentCount.value > 0) parents.value.forEach(addLeaf);
        else siblings.value.forEach(addLeaf);
        return Ledger.dedupeByPid(out);
      }
      // 遺産分割協議書を選べるのは、どの相続パターンにも「相続しない」人がいる場合
      // （＝全員が相続人とならない場合）。全員が相続する場合は協議不要。
      // ------------------------------------------------------------
      // 法定相続分と、遺産分割協議書が必要かどうかの判定
      // ------------------------------------------------------------
      // 法定相続分（民法900・901条）。配偶者は、子と共に1/2、直系尊属と共に2/3、兄弟姉妹と共に3/4。
      // 子・兄弟姉妹の間は等分（半血の兄弟姉妹は全血の1/2。平成25年9月4日以前に開始した相続の
      // 非嫡出子は嫡出子の1/2）。代襲相続人は、被代襲者の相続分を等分する。
      function fracAdd(a, b) { return reduceFrac(a.n * b.d + b.n * a.d, a.d * b.d); }
      function fracMul(a, b) { return reduceFrac(a.n * b.n, a.d * b.d); }
      function fracEq(a, b) { return a.n * b.d === b.n * a.d; }
      function liveLeaves(p) {
        const subs = p.substitutes || [];
        if (subs.length) return subs.reduce((acc, s) => acc.concat(liveLeaves(s)), []);
        return p.death ? [] : [p];
      }
      function legalShareMap() {
        const out = {};
        const hasSpouse = spouseIsHeir.value;
        const dd = parseWareki(deceased.value.death);
        const before2013 = !!dd && dd.getTime() <= new Date(2013, 8, 4, 23, 59, 59).getTime();
        const alive = (p) => deathKind(p) === "after" || liveLeaves(p).length > 0;
        let lines = [], rank = "none";
        const kids = children.value.filter(alive);
        if (kids.length) {
          rank = "children";
          lines = kids.map((c) => ({ p: c, w: (before2013 && c.isIllegitimate) ? 1 : 2 }));
        } else {
          const pars = parents.value.filter((p) => !p.death);
          if (pars.length) { rank = "parents"; lines = pars.map((p) => ({ p, w: 1 })); }
          else {
            // 配偶者が、兄弟姉妹の欄にも入っているとき（二重資格）は、既定では配偶者としてだけ相続する（登記実務）
            const spouseOnly = dualCapacity.value.policy.spouseSibling !== "both";
            const sibs = siblings.value.filter(alive).filter((p) => !(hasSpouse && spouseOnly && p.pid && spouse.value.pid && p.pid === spouse.value.pid));
            if (sibs.length) { rank = "siblings"; lines = sibs.map((p) => ({ p, w: p.isHalfBlood ? 1 : 2 })); }
          }
        }
        const blood = !hasSpouse ? { n: 1, d: 1 } : ({ children: { n: 1, d: 2 }, parents: { n: 1, d: 3 }, siblings: { n: 1, d: 4 }, none: { n: 0, d: 1 } })[rank];
        if (hasSpouse) out[spouse.value.id] = rank === "none" ? { n: 1, d: 1 } : reduceFrac(blood.d - blood.n, blood.d);
        const wSum = lines.reduce((a, l) => a + l.w, 0);
        const dist = (p, share) => {
          if (deathKind(p) === "after") return;   // 数次相続: その人の相続人の法定相続分は、ここでは計算しない
          const subs = p.substitutes || [];
          if (subs.length) {
            const live = subs.filter(alive);
            live.forEach((sb) => dist(sb, fracMul(share, { n: 1, d: live.length })));
            return;
          }
          if (!p.death) out[p.id] = share;
        };
        lines.forEach((l) => dist(l.p, fracMul(blood, { n: l.w, d: wSum })));
        // 二重資格: 同じ人（個体ID）が複数の欄にいるときは、資格ごとの相続分を合わせて、先の欄の1人分にする
        const firstId = {};
        estateUnitsRaw().forEach((u) => { if (u.pid && firstId[u.pid] === undefined) firstId[u.pid] = u.id; });
        const pidOfId = {};
        forEachPerson((q) => { pidOfId[q.id] = q.pid; });
        Object.keys(out).forEach((id) => {
          const pid = pidOfId[id];
          if (!pid || firstId[pid] === undefined || String(firstId[pid]) === String(id)) return;
          out[firstId[pid]] = out[firstId[pid]] ? fracAdd(out[firstId[pid]], out[id]) : out[id];
          delete out[id];
        });
        return out;
      }
      // 取得者が相続人全員のとき、その組み合わせの持分を法定相続分で入力できる
      function canFillLegal(pt) {
        const acq = acquirersOf(pt);
        return acq.length > 1 && acq.length === listHeirs().length && !estateUnits().some((u) => deathKind(u) === "after");
      }
      function fillLegalShares(pt) {
        const map = legalShareMap();
        acquirersOf(pt).forEach((a) => { if (map[a.id]) setShare(pt, a, map[a.id].n + "/" + map[a.id].d); });
      }
      // 遺産分割協議書が必要か: 相続しない人がいる、または持分が法定相続分と異なる場合
      const kyogishoAdvice = computed(() => {
        const heirs = listHeirs();
        const legal = legalShareMap();
        const reasons = [];
        successorPatterns.value.forEach((pt) => {
          if (patternBasis(pt)) return;   // 遺言のとおりに取得するパターンは、遺産分割協議書が要らない
          const acq = acquirersOf(pt);
          if (acq.length === 0) return;
          if (anyNotInheriting(pt, estateUnits())) { reasons.push("「" + pt.name + "」は、相続しない相続人がいます"); return; }
          if (acq.length > 1) {
            const differs = acq.some((a) => {
              const sh = parseShare(getShare(pt, a)), lg = legal[a.id];
              return sh && lg && !fracEq(sh, lg);
            });
            if (differs) reasons.push("「" + pt.name + "」の持分が法定相続分と異なります");
          }
        });
        return { needed: reasons.length > 0, reasons };
      });
      // ------------------------------------------------------------
      // 相続パターン一覧（誰が・何を相続するか）の表示用
      // ------------------------------------------------------------
      function patternPropertyNames(pt) {
        return registration.value.properties.filter((pr) => patternFor(pr) === pt).map((pr) => {
          if (!isRealEstate(pr)) return assetSummary(pr) || assetKindLabel(pr);
          return ((pr.location || "") + " " + (pr.lotNo || "")).trim() || assetKindLabel(pr);
        });
      }
      function patternAssetsText(pt) {
        const parts = patternPropertyNames(pt);
        return parts.length ? parts.join("、") : "（財産が未割当）";
      }
      function patternDocsText(pt) {
        const parts = [];
        if (docs.value.setsumeizu) parts.push("相続関係説明図");
        if (docs.value.toki) {
          const n = applications.value.filter((ap) => ap.patterns.includes(pt)).length;
          if (n > 0) parts.push("登記申請書" + n + "通");
        }
        return parts.join("・") || "—";
      }
      // 作成される書類の通数（書類選択の横に表示）
      const docCounts = computed(() => {
        const sets = {};
        successorPatterns.value.forEach((pt) => { sets[acquirerSetSignature(pt)] = true; });
        return {
          ichiranzu: 1, moshidesho: 1, ininjo: 1, kyogisho: 1,
          setsumeizu: Object.keys(sets).length,
          toki: applications.value.length + seiseiApplications.value.length, toukiIninjo: applications.value.length + seiseiApplications.value.length,
          haigusha: haigushaGroups.value.length,
          jusho: jushoApplications.value.length,
          decReg: decRegApplications.value.length,
          hozon: hozonApplications.value.length,
          shinkoku: shinkokuApplications.value.length,
          junkakutei: junkakuteiApplications.value.length,
          bunkatsu: bunkatsuApplications.value.length,
          houki: houkiApplications.value.length,
          iryubun: iryubunApplications.value.length,
          zoyo: zoyoApplications.value.length,
          jouto: shareTransferPlans.value.length,
          kosekireq: kosekireqApplications.value.length,
          shounin: shouninApplications.value.length,
          willdraft: docs.value.willDraft ? 1 : 0,
          izohouki: izohoukiApplications.value.length,
          kennin: kenninApplications.value.length
        };
      });
      // 実際に作成する書類（親が選ばれていない子の書類は作成しない）
      const docEnabled = computed(() => {
        const d = docs.value;
        const moshidesho = d.ichiranzu && d.moshidesho;
        return {
          ichiranzu: d.ichiranzu,
          moshidesho,
          ininjo: moshidesho && creator.value.isAgentMode && d.ininjo,
          setsumeizu: d.setsumeizu,
          kyogisho: d.kyogisho,
          toki: d.toki,
          toukiIninjo: d.toki && registration.value.agent.enabled && d.toukiIninjo,
          haigusha: d.haigusha,
          jusho: d.toki && d.jusho,
          decReg: d.toki && d.decReg,
          hozon: d.toki && d.hozon,
          shinkoku: d.shinkoku,
          junkakutei: d.junkakutei,
          bunkatsu: d.bunkatsu,
          houki: d.houki,
          iryubun: d.iryubun,
          zoyo: d.zoyo, jouto: d.jouto,
          kosekireq: d.kosekireq,
          shounin: d.shounin,
          willdraft: d.willDraft,
          izohouki: d.izohouki,
          kennin: d.kennin
        };
      });
      // 相続パターンを複数作れるか。相続関係説明図は、パターンごと（誰が相続するかの組み合わせごと）に
      // 1通作るため、相続関係説明図だけを作る場合でも、パターンを複数作れる。
      const multiPattern = computed(() => docs.value.setsumeizu || docs.value.kyogisho || docs.value.toki || docs.value.haigusha);
      // 持分（取得割合）・相続財産・登記所を入力するのは、遺産分割協議書・登記申請書を作る場合だけ
      const needShares = computed(() => docs.value.kyogisho || docs.value.toki);
      // 入力欄のタブ（1度に1つの入力欄だけを表示して、縦に長くならないようにする）
      // 先頭は「作成する書類」。先に作る書類を選ばないと、不要な入力欄を作ってしまうため
      const inputTab = ref("docs");
      // 左の2つ（作成する書類・被相続人と相続人）は、アイコンだけで表す（label は、アイコンの説明・画面の見出しに使う）。
      // 相続パターンの登録・個体と履歴は、上部の「管理」のモーダルで扱う。手続の手引きは、「？」のモーダルに入れた。
      const filingTab = ref("");
      const filingTabs = computed(() => {
        const e = docEnabled.value, list = [];
        if (e.toki) { list.push({ id: "office", label: "登記所" }); list.push({ id: "toki", label: "登記申請書" }); }
        if (e.hozon) list.push({ id: "hozon", label: "所有権保存" });
        if (e.shinkoku) list.push({ id: "shinkoku", label: "相続人申告登記" });
        if (e.junkakutei) list.push({ id: "junkakutei", label: "準確定申告の付表" });
        if (e.bunkatsu) list.push({ id: "bunkatsu", label: "分割見込書" });
        if (e.houki) list.push({ id: "houki", label: "相続放棄申述書" });
        if (e.iryubun) list.push({ id: "iryubun", label: "遺留分侵害額請求の通知書" });
        if (e.kosekireq) list.push({ id: "kosekireq", label: "戸籍の請求書" });
        if (e.shounin) list.push({ id: "shounin", label: "承認申請書（未分割）" });
        if (e.willdraft) list.push({ id: "willdraft", label: "遺言書の文例・財産目録" });
        if (e.izohouki) list.push({ id: "izohouki", label: "遺贈放棄の通知書" });
        if (e.kennin) list.push({ id: "kennin", label: "検認申立書" });
        if (e.ichiranzu) list.push({ id: "ichiranzu", label: "法定相続情報一覧図" });
        if (e.moshidesho) list.push({ id: "moshidesho", label: "申出書・委任状" });
        if (e.kyogisho) list.push({ id: "kyogisho", label: "遺産分割協議書" });
        return list;
      });
      const activeFilingTab = computed(() => filingTabs.value.some((t) => t.id === filingTab.value) ? filingTab.value : (filingTabs.value[0] ? filingTabs.value[0].id : ""));
      // 申請情報の中の、長い書類（登記申請書・申出書）は、項目ごとの小さなタブに分ける（スクロールを減らすため）
      const tokiItem = ref("main");
      const tokiItems = computed(() => {
        const l = [{ id: "prep", label: "期限・集める書類" }, { id: "main", label: "申請の基本" }, { id: "agent", label: "代理人" }, { id: "applicant", label: "申請人" }];
        if (docEnabled.value.jusho) l.push({ id: "jusho", label: "共有者の住所変更" });
        if (docEnabled.value.decReg) l.push({ id: "decreg", label: "被相続人名義の変更" });
        return l;
      });
      const activeTokiItem = computed(() => tokiItems.value.some((t) => t.id === tokiItem.value) ? tokiItem.value : "main");
      const mosItem = ref("basic");
      const mosItems = computed(() => {
        const l = [{ id: "basic", label: "申出の基本" }, { id: "purpose", label: "利用目的・不動産" }];
        if (creator.value.isAgentMode && docEnabled.value.ininjo) l.push({ id: "ininjo", label: "委任状" });
        return l;
      });
      const activeMosItem = computed(() => mosItems.value.some((t) => t.id === mosItem.value) ? mosItem.value : "basic");
      // 申請情報のサブタブを、出す先ごとにまとめる（全部の書類を選ぶと15個になり、3段に折り返して探しにくいため）。
      // 1段目＝出す先（2つ以上あるときだけ表示）、2段目＝その先に出す書類。filingTab（選んだ書類）の持ち方は変えない。
      const FILING_GROUPS = [
        { id: "touki", label: "登記所", tabs: ["office", "toki", "hozon", "shinkoku", "ichiranzu", "moshidesho", "kyogisho"] },
        { id: "tax", label: "税務署", tabs: ["junkakutei", "bunkatsu", "shounin"] },
        { id: "court", label: "家庭裁判所", tabs: ["houki", "kennin"] },
        { id: "other", label: "相手方・市区町村・遺言", tabs: ["iryubun", "izohouki", "kosekireq", "willdraft"] }
      ];
      const filingGroups = computed(() => {
        return FILING_GROUPS.map((g) => ({ id: g.id, label: g.label, tabs: filingTabs.value.filter((t) => g.tabs.includes(t.id)) })).filter((g) => g.tabs.length > 0);
      });
      const activeFilingGroup = computed(() => {
        const g = filingGroups.value.find((x) => x.tabs.some((t) => t.id === activeFilingTab.value));
        return g ? g.id : (filingGroups.value[0] ? filingGroups.value[0].id : "");
      });
      const filingTabsInGroup = computed(() => { const g = filingGroups.value.find((x) => x.id === activeFilingGroup.value); return g ? g.tabs : filingTabs.value; });
      function selectFilingGroup(id) { const g = filingGroups.value.find((x) => x.id === id); if (g && g.tabs[0]) filingTab.value = g.tabs[0].id; }
      const inputTabs = computed(() => {
        const d = docs.value;
        const list = [{ id: "docs", label: "作成する書類", icon: "doc" }, { id: "family", label: "被相続人・相続人", icon: "person" }];
        if (d.willDraft || (will.value.exists && (d.setsumeizu || d.kyogisho || d.toki || d.haigusha))) list.push({ id: "will", label: "遺言" });
        // 一覧図と申出書だけでも、申出書の「被相続人名義の不動産」の欄に、不動産を入力することがある。「被相続人名義の不動産がある」にチェックが入ったら、「相続財産」タブを出す
        if (d.kyogisho || d.toki || d.haigusha || d.willDraft || d.zoyo || (d.ichiranzu && d.moshidesho && filing.value.hasRealEstate)) list.push({ id: "assets", label: "相続財産", icon: "house" });
        if (filingTabs.value.length > 0) list.push({ id: "filing", label: "申請情報" });
        return list;
      });
      const activeInputTab = computed(() => inputTabs.value.some((t) => t.id === inputTab.value) ? inputTab.value : "docs");
      // タブを開いたとき、最上部に出す見出し（アイコンだけのタブの名前も、ここで分かる）
      // 入力タブの下の「前へ／次へ」（いま何番目か分かり、先へ進みやすくする）
      const stepNav = computed(() => {
        const list = inputTabs.value, k = list.findIndex((x) => x.id === activeInputTab.value);
        return { index: Math.max(k, 0), total: list.length, prev: k > 0 ? list[k - 1] : null, next: k >= 0 && k < list.length - 1 ? list[k + 1] : null };
      });
      // 「未入力の欄へ」「全タブの抜けを確認」を出すか。デモをベースにしているときは、最後のタブだけ（途中のタブでは、出さない）
      const missingUiOn = computed(() => !marksDemo.value || stepNav.value.index === stepNav.value.total - 1);
      // 続柄の候補（ホバーで出す）。戸籍の記載どおりに書く
      const ROLE_CANDIDATES = { spouse: ["妻", "夫"], child: ["長男", "二男", "三男", "四男", "長女", "二女", "三女", "四女", "養子", "養女"], parent: ["父", "母", "養父", "養母"], sibling: ["兄", "弟", "姉", "妹"], sub: ["長男", "二男", "三男", "長女", "二女", "三女", "養子", "養女"] };
      function roleCandidates(kind) { return ROLE_CANDIDATES[kind] || []; }
      function openRoleNote() {
        openPaperNote("続柄の書き方・二重資格", [
          "**続柄は、戸籍の記載のとおり**に書きます（戸籍の「父母との続柄」の欄。例：長男、二男、長女、養子）。実際の順番ではなく、戸籍の記載です（先に兄が亡くなっていても、「二男」のままです）。",
          "**二重資格**：同じ人が、複数の資格をもつことがあります（例：被相続人の孫が、養子で、先に亡くなった親の代襲相続人でもある）。この場合、続柄は、**資格ごとに**書きます。欄を2つ作る必要はありません。「被相続人・相続人」タブの最後の「二重資格の確認」で、質問に答えると、2つ目の資格を、ボタンで作れます。",
          "戸籍で、「養子縁組」の記載があるときは、二重資格を疑います。"
        ]);
      }
      function openCreatorNote() {
        openPaperNote("作成者について", [
          "作成者は、**この書類を作る人本人**です。**選べるのは1人だけ**で、別の人にチェックを入れると、いま選んでいる人のチェックが外れます。",
          "**生きている相続人**だけが選べます（亡くなっている人は、選べません）。",
          "作成者が相続人のときは、代理人は要りません。作成者が決まっていないときは、代理人（司法書士など）が作成者になります。"
        ]);
      }
      function openDeathEstNote() {
        openPaperNote("死亡の日が、推定・不詳のとき", [
          "死亡の発見が遅れたときは、死亡診断書（検案書）・戸籍に、「推定」「頃」「〇日から〇日の間」「年月日不詳」などと書かれることがあります。",
          "**日付の欄**には、年月だけ（日は「〇」）でも入れられます。",
          "**登記原因の日付は、戸籍の記載どおり**が原則です（例：「令和8年7月1日から同月10日の間相続」）。この欄に書いた文字が、登記原因に使われます。",
          "相続人との死亡の先後が分からないときは、その人の死亡欄の「死亡の先後」で選びます。"
        ]);
      }
      function openDualNote() {
        openPaperNote("二重資格の取扱い（登記実務）", [
          "孫が、養子と代襲相続人を兼ねるとき（同順位）は、**両方の相続分を合わせて**取得します（昭和26年9月18日民事甲第1881号回答）。",
          "配偶者が兄弟姉妹も兼ねるときは、**配偶者としての相続分だけ**です（昭和23年8月9日民事甲第2371号回答）。順位の違う資格を兼ねるときは、上の順位の資格だけです。",
          "法定相続情報一覧図に、資格ごとに2つ書くか、1つにまとめるかは、**通達に定めがなく**、登記所で扱いが分かれるおそれがあります。登記所に、電話で確認してください（手引きの「電話での確認のしかた」）。"
        ]);
      }
      const dualStep = ref(1);
      watch(activeInputTab, () => { setTimeout(() => window.scrollTo({ top: 0 }), 0); });
      // 遺言があっても、相続人全員の合意などで、遺言と異なる遺産分割ができる場合（弁護士・税理士の解説。国税庁タックスアンサーNo.4176）
      const deviateInfo = computed(() => {
        const w = will.value, on = !!(w.exists && w.deviate);
        const hasLegatee = (w.legatees || []).length > 0, hasExec = !!w.executor.enabled;
        const need = [["ban", true], ["heirs", true], ["legatee", hasLegatee], ["exec", hasExec]].filter((x) => x[1]).map((x) => x[0]);
        const unchecked = need.filter((k) => !w.deviateChk[k]).length;
        const withWill = successorPatterns.value.filter((pt) => pt.basis === "sozoku" || pt.basis === "izo");
        const clause = on ? "被相続人は、" + (w.date || "") + "付けの遺言書を残しているが、相続人全員" + (hasLegatee ? "及び受遺者" : "") + "は、その内容を了知したうえで、遺言と異なる、本協議書のとおり、遺産を分割することに合意した。" + (hasExec ? "遺言執行者" + (w.executor.name || "") + "は、この合意に同意した。" : "") : "";
        return { on, hasLegatee, hasExec, unchecked, withWill, clause };
      });
      const kyogishoWillClause = computed(() => (docs.value.kyogisho ? deviateInfo.value.clause : ""));
      function deviateAllToAgreement() { successorPatterns.value.forEach((pt) => setPatternBasis(pt, "")); }
      function openDeviateNote() {
        openPaperNote("遺言と異なる遺産分割ができるとき", [
          "遺言があっても、次の条件がそろえば、遺言と異なる遺産分割ができます（弁護士・税理士の解説）：①遺言で、遺産分割が禁止されていない（5年以内の禁止がありうる。民法第908条）　②相続人全員が、遺言の内容を知ったうえで、合意している　③相続人以外の受遺者がいれば、その同意（特定遺贈は、遺贈の放棄。包括遺贈は、協議に参加するか、3か月以内に家庭裁判所に放棄を申述）　④遺言執行者がいれば、その同意（実務の扱い）。",
          "「相続させる」旨の遺言（特定財産承継遺言）は、相続開始の時に取得者に移るとされ（最高裁平成3年4月19日判決）、原則として、異なる協議はできません。実務では、取得した財産を、相続人の間で、贈与・交換したと考えて、有効とされます。",
          "**登記**：原則は、遺言どおりの相続登記のあとに、贈与・交換の登記（2回）です。実務では、遺言と異なる遺産分割協議書で、直接、相続登記ができる運用もあり、登記所によって、扱いが分かれます。**登記所に、確認してください。**",
          "**税**：相続人の間の遺言と異なる遺産分割は、遺贈を事実上放棄して、遺産分割をしたものとして扱われ、贈与税はかかりません（国税庁タックスアンサーNo.4176）。相続人以外の受遺者がいるときは、別に、税の問題があるので、税理士に相談してください。"
        ]);
      }
      // 隠れている小タブ・項目タブの中の欄は、その小タブ・項目タブを開いて、見える状態にする
      function revealField(el) {
        const sub = el.closest && el.closest("[data-sub]");
        if (sub) filingTab.value = sub.getAttribute("data-sub");
        const it = el.closest && el.closest("[data-item]");
        if (it) { const [kind, id] = it.getAttribute("data-item").split(":"); if (kind === "toki") tokiItem.value = id; else if (kind === "mos") mosItem.value = id; }
      }
      // 「未入力の欄へ」: いま開いているタブの、最初の未入力の必須の欄（薄い赤の欄）へ移る
      const jumpMsg = ref("");
      function jumpMissing() {
        const panel = document.querySelector('.view-input [data-tab="' + activeInputTab.value + '"]');
        const el = panel && (window.DemoMarks && window.DemoMarks.missingIn ? window.DemoMarks.missingIn(panel)[0] : panel.querySelector(".fm-empty"));
        if (!el) { jumpMsg.value = "このタブの必須の欄は、すべて入っています"; return; }
        jumpMsg.value = "";
        revealField(el);
        const card = el.closest && el.closest(".person-item");
        if (card && !card.classList.contains("expanded")) card.click();   // 閉じているカードは、開く
        setTimeout(() => {
          if (el.scrollIntoView) el.scrollIntoView({ block: "center", behavior: "smooth" });
          if (el.focus) el.focus({ preventScroll: true });
        }, 60);
      }
      // 全タブの未入力の数を一覧にして、そのタブの最初の未入力の欄へ移れるようにする
      const missingList = ref(null);
      function checkAllMissing() {
        if (window.DemoMarks && window.DemoMarks.refresh) window.DemoMarks.refresh();
        missingList.value = Array.from(document.querySelectorAll(".input-tabs .nav-tab[data-tab]")).map((t) => {
          const id = t.getAttribute("data-tab"), panel = document.querySelector('.view-input [data-tab="' + id + '"]');
          const n = panel && window.DemoMarks && window.DemoMarks.missingIn ? window.DemoMarks.missingIn(panel).length : Number(t.getAttribute("data-missing") || 0);
          return { id, label: t.getAttribute("title") || t.textContent.trim(), n };
        }).filter((x) => x.n > 0);
      }
      function goMissing(id) { inputTab.value = id; setTimeout(() => { jumpMissing(); checkAllMissing(); }, 120); }
      function goStep(id) { inputTab.value = id; setTimeout(() => window.scrollTo({ top: 0 }), 0); }
      const activeTabTitle = computed(() => { const t = inputTabs.value.find((x) => x.id === activeInputTab.value); return t ? t.label : ""; });
      // 管理（相続パターンの登録・編集／個体と履歴）のモーダル
      const manageOpen = ref(false);
      const manageTab = ref("pattern");
      function openManage(tab) { manageTab.value = tab === "ledger" ? "ledger" : "pattern"; manageOpen.value = true; }
      function closeManage() { manageOpen.value = false; }
      const usesPatterns = computed(() => docs.value.setsumeizu || docs.value.toki || docs.value.kyogisho || docs.value.haigusha || docs.value.willDraft);

      // ------------------------------------------------------------
      // 通数（同じ内容を何通印刷するか）
      // ------------------------------------------------------------
      // 遺産分割協議書と相続関係説明図は、同じ内容のものを、登記所へ提出する分と、相続人がそれぞれ
      // 保管する分など、複数通ほしいことがある。そこで、印刷する通数を設定できるようにする。
      function clampCopies(v) {
        const n = parseInt(v, 10);
        return isNaN(n) ? 1 : Math.min(99, Math.max(1, n));
      }
      // いま表示している書類の印刷通数
      const printCopies = computed(() => {
        if (currentView.value !== "preview") return 1;
        if (docType.value === "setsumeizu") return clampCopies(docs.value.setsumeizuCopies);
        if (docType.value === "kyogisho") return clampCopies(docs.value.kyogishoCopies);
        return 1;
      });
      // ------------------------------------------------------------
      // 書類の文字の大きさ（余白が大きい書類は、余白を多めに確保したまま、文字を少し大きくする）
      // ------------------------------------------------------------
      // 申出書・委任状・遺産分割協議書・登記申請書は、内容が少ないと、下に大きな余白ができる。
      // そこで、A4の1ページに収まる範囲で、文字（と行間などの余白）の倍率を大きくする（最大1.3倍）。
      // 上下左右の余白（padding）は、そのまま確保する。2ページ以上になる書類は、倍率を変えない。
      // 複数ページある書類（登記申請書など）は、いちばん内容の多いページに合わせて、全ページ同じ倍率にする。
      // 紙（794px）が、表示の枠より広いとき（スマートフォンなど）、紙を枠の幅に縮めて、全体を見せる。
      // 「実寸で読む」を押すと、従来どおり、実寸のまま横にスクロールする。印刷には関係しない（CSSで、印刷は倍率1）。
      const PAPER_WIDTH = 794;
      const paperFit = ref(true);
      const paperScale = ref(1);
      function updatePaperFit() {
        const box = document.querySelector(".preview-container");
        if (!box) return;
        const w = box.clientWidth;
        if (!w) return;
        const s = Math.min(1, Math.floor(((w - 2) / PAPER_WIDTH) * 1000) / 1000);
        box.style.setProperty("--paper-fit", String(s));
        paperScale.value = s;
      }
      const DOC_SCALE_MAX = 1.3, DOC_FIT_HEIGHT = 1000;     // 1ページに収める高さ（印刷の既定の余白でも、2ページ目にはみ出さない大きさ）
      function fitDocPapers() {
        const box = document.querySelector(".preview-container");
        if (!box) return;
        const papers = Array.from(box.querySelectorAll(".doc-paper")).filter((el) => !el.hasAttribute("data-print-copy"));
        if (papers.length === 0) return;
        const heightAt = (el, sc) => {
          const prevDisplay = el.style.display, prevMin = el.style.minHeight, prevZoom = el.style.zoom;
          if (prevDisplay === "none") el.style.display = "block";      // 隠れているページも測る
          el.style.minHeight = "0px";
          el.style.zoom = "1";                                          // 画面の縮小表示（スマートフォン幅）に左右されず、実寸で測る
          el.style.setProperty("--doc-scale", String(sc));
          const h = el.offsetHeight;
          el.style.minHeight = prevMin;
          el.style.display = prevDisplay;
          el.style.zoom = prevZoom;
          return h;
        };
        let best = DOC_SCALE_MAX;
        for (const el of papers) {
          const h1 = heightAt(el, 1);
          if (!h1) return;                                              // 画面の配置がない環境では、何もしない
          if (h1 > DOC_FIT_HEIGHT) { best = 1; continue; }              // 2ページ以上: 倍率は変えない
          let ok = 1;
          for (let k = 1; k <= 6; k++) {
            const sc = Math.round((1 + k * 0.05) * 100) / 100;
            if (sc > DOC_SCALE_MAX + 1e-9) break;
            if (heightAt(el, sc) <= DOC_FIT_HEIGHT) ok = sc; else break;
          }
          best = Math.min(best, ok);
        }
        papers.forEach((el) => el.style.setProperty("--doc-scale", String(best)));
      }
      // 印刷の直前に、表示中の書類を「通数−1」回ぶん複製して並べる（印刷後に取り除く）。
      // 相続関係説明図は、複数ページを1組として、組ごとにそろえて（1・2、1・2…）出力される。
      function removePrintCopies() {
        document.querySelectorAll("[data-print-copy]").forEach((el) => el.remove());
      }
      function onBeforePrint() {
        removePrintCopies();
        fitDocPapers();
        const n = printCopies.value;
        if (n <= 1) return;
        const box = document.querySelector(".preview-container");
        if (!box) return;
        const originals = Array.from(box.children);
        for (let i = 1; i < n; i++) {
          originals.forEach((el) => {
            const c = el.cloneNode(true);
            c.classList.add("print-copy");
            c.setAttribute("data-print-copy", "1");
            box.appendChild(c);
          });
        }
      }

      // ------------------------------------------------------------
      // 被代襲者（被相続人より先に亡くなり、その子などが代襲した人）の入力欄
      // ------------------------------------------------------------
      // 法定相続情報一覧図では、被代襲者は「（被代襲者）」と死亡年月日だけが表示される。
      // 法定相続情報一覧図（と申出書・委任状）だけを作る場合は、氏名（どの方の系統かを見分けるため）と
      // 死亡年月日以外の入力は不要なので、出生・住所などの入力欄を出さない。
      // 相続関係説明図・遺産分割協議書・登記申請書も作る場合は、従来どおり全項目を入力する。
      // ------------------------------------------------------------
      // 亡くなっている相続人（推定相続人）の入力
      // ------------------------------------------------------------
      // 入力の順序: ①まず「死亡」のチェックだけ → ②チェックが入ったら、必要なときだけ死亡年月日
      // → ③入力の結果、相続人にならないと分かったら注意を出す → ④死亡年月日が入力されたら、その方を被相続人とする
      // 手続のチェックを出す。相続順位は利用者が知らなくてよいよう、プログラムが判定し直す。
      // 死亡年月日が分からない（または不要な）間は、「令和〇年〇月〇日」を入れておく（亡くなっている印）。
      const DEATH_PLACEHOLDER = "令和〇年〇月〇日";
      // 死亡年月日が入力されているか（年が入っていれば入力済み。「令和〇年〇月〇日」のままなら、まだ）
      function deathDateEntered(p) { return !!(p && p.death && /[0-9０-９元]/.test(String(p.death))); }
      function personGroup(p) {
        if (p === spouse.value) return "spouse";
        if (children.value.includes(p)) return "child";
        if (siblings.value.includes(p)) return "sibling";
        if (parents.value.includes(p)) return "parent";
        return "sub";
      }
      function expandPerson(p) {
        const g = personGroup(p);
        const add = (arr) => { if (!arr.value.includes(p.id)) arr.value.push(p.id); };
        if (g === "spouse") expandedSpouse.value = true;
        else if (g === "child") add(expandedChildren);
        else if (g === "sibling") add(expandedSiblings);
        else if (g === "parent") add(expandedParents);
        else add(expandedSubstitutes);
      }
      // 「死亡」のチェック
      // デモのデータを読み込んでいる間は、「死亡」にチェックを入れると、死亡年月日の例（被相続人の3年前）も入る
      const demoMode = ref(false);
      function shiftJaYears(str, delta) {
        const pj = parseJa(str);
        if (!pj || pj.y === null || pj.m === null || pj.d === null) return "";
        const gy = ERA_DEF[pj.era].base + pj.y + delta;
        const d = (pj.m === 2 && pj.d === 29 && new Date(gy, 2, 0).getDate() < 29) ? 28 : pj.d;
        const iso = gy * 10000 + pj.m * 100 + d;
        for (const era of ERA_ORDER) {
          const def = ERA_DEF[era];
          if (iso >= def.start || era === "明治") return composeJa({ era, y: gy - def.base, m: pj.m, d });
        }
        return "";
      }
      function toggleDead(p, ev) {
        const on = !!(ev && ev.target && ev.target.checked);
        if (on) {
          if (!p.deathTiming) p.deathTiming = "auto";
          if (!p.death) {
            const demo = demoMode.value ? shiftJaYears(deceased.value.death, -3) : "";
            p.death = demo || DEATH_PLACEHOLDER;
            if (demo) nextTick(() => checkHeirStatus(p));         // デモでは、日付が入っているので、すぐ判定して知らせる
          }
          expandPerson(p);                                      // 続きの入力欄が見えるよう、カードを開く
          return;
        }
        if ((p.substitutes || []).length > 0 &&
            !window.confirm("「" + (p.name || "この方") + "」の代襲相続人（数次相続の場合は、この方の相続人）の入力も、あわせて消えます。よろしいですか？")) {
          if (ev && ev.target) ev.target.checked = true;
          return;
        }
        p.death = "";
        p.deathTiming = "auto";
        delete noticedKeys[p.id];
        if (p.substitutes) p.substitutes = [];
      }
      // 亡くなった人の、判定結果の説明（死亡年月日の下に出す）
      function deathJudgeText(p) {
        const st = deathJudge(p).state, g = personGroup(p), hasSubs = (p.substitutes || []).length > 0;
        if (st === "nodeceased") return "被相続人の死亡年月日を入力してください。";
        if (st === "ambiguous") return "月日まで入力してください。";
        if (st === "after") return "被相続人の死亡後に死亡（数次相続）。この方も相続人です。";
        if (st === "before") {
          if (hasSubs) return "被相続人より先に死亡。代襲相続です。";
          if (g === "spouse" || g === "parent") return "被相続人より先に死亡。相続人になりません。";
          return "被相続人より先に死亡。代襲相続人がいなければ、相続人になりません。";
        }
        return "";
      }
      // 見出しに出す、短い表示
      function deathBadge(p) {
        const st = deathJudge(p).state, g = personGroup(p), hasSubs = (p.substitutes || []).length > 0;
        if (st === "alive") return "";
        if (st === "nodate") return "死亡年月日が未入力";
        if (st === "nodeceased") return "被相続人の死亡年月日が未入力";
        if (st === "ambiguous") return "先に死亡か後に死亡か未判定";
        if (st === "after") return "被相続人の死亡後に死亡（数次相続）";
        if (hasSubs) return "被代襲者（先に死亡）";
        return (g === "spouse" || g === "parent") ? "先に死亡（相続人になりません）" : "先に死亡（代襲相続人がいなければ相続人になりません）";
      }
      // 代襲相続人（数次相続では、その方の相続人）の入力欄が必要か。代襲にならない人には、入力させない
      function substitutesWanted(p) {
        if (!p || !p.death) return false;
        if ((p.substitutes || []).length > 0) return true;       // すでに入力したものは、隠さない
        const st = deathJudge(p).state;
        if (st === "before") return personGroup(p) !== "spouse" && personGroup(p) !== "parent";
        if (st === "after") return usesPatterns.value;           // 数次相続人は、相続関係説明図・遺産分割協議書・登記申請書で必要
        return false;
      }
      // 被相続人との関係で「相続人にならない」と判定されたときの注意（ポップアップ）
      const notice = ref({ open: false, title: "", lines: [] });
      const noticedKeys = {};
      function closeNotice() { notice.value = { open: false, title: "", lines: [] }; }
      function checkHeirStatus(p) {
        if (!p || !p.death) return;
        // 被相続人より先に亡くなり、代襲相続人もいなければ、相続人にならない（代襲相続人がいれば、その方々が相続人）
        const notHeir = deathKind(p) === "before" && (p.substitutes || []).length === 0;
        if (!notHeir) { delete noticedKeys[p.id]; return; }
        if (noticedKeys[p.id]) return;                                // 同じ状態では、繰り返し出さない
        noticedKeys[p.id] = true;
        const who = (p.name ? p.name + "さん" : "この方");
        const g = personGroup(p);
        const lines = [];
        if (g === "spouse") lines.push(who + "は、被相続人より先に亡くなっているため、配偶者としての相続人にはなりません（配偶者には、代襲相続がありません）。");
        else if (g === "parent") lines.push(who + "は、被相続人より先に亡くなっているため、相続人になりません。");
        else lines.push(who + "は、被相続人より先に亡くなっていて、代襲相続人（その方の子など）もいないため、相続人になりません。その方の子がいる場合は、この方のカードの「＋ 代襲相続人を追加」で入力してください。");
        nextTick(() => {
          if (g === "child" && children.value.length > 0 && effectiveChildCount.value === 0) lines.push("子の側に相続人がいなくなったため、次の順位の方（父母。父母もいなければ兄弟姉妹）が相続人になります。それぞれの入力欄を表示しますので、入力してください。");
          else if (g === "parent" && effectiveChildCount.value === 0 && effectiveParentCount.value === 0) lines.push("父母が相続人にならないため、兄弟姉妹が相続人になります。兄弟姉妹の入力欄を表示しますので、入力してください。");
          notice.value = { open: true, title: "相続人にならない方がいます", lines };
        });
      }
      const deadApi = {
        check: checkHeirStatus, toggle: toggleDead, entered: deathDateEntered, judge: deathJudgeText, wanted: substitutesWanted
      };
      // 被相続人の配偶者は、被相続人より先に亡くなっていれば、相続人にならない（配偶者には代襲相続がない）
      const spouseIsHeir = computed(() => !!(spouse.value && spouse.value.name) && deathKind(spouse.value) !== "before");
      // 配偶者居住権は、配偶者が生きていることが前提（配偶者が亡くなっている・いないときは、取得できない）
      const spouseCanHaveRight = computed(() => !!(spouse.value && spouse.value.name) && !spouse.value.death);
      watch(spouseCanHaveRight, (v) => {
        if (v) return;
        docs.value.haigusha = false;
        registration.value.properties.forEach((pr) => { if (pr.spouseRight) pr.spouseRight.enabled = false; });
      });

      function isCompactDead(p) {
        return !usesPatterns.value && !!p && deathKind(p) === "before" && !!(p.substitutes && p.substitutes.length > 0);
      }

      // デモを選ぶと、入力した内容が見えるよう「被相続人・相続人」タブへ移る
      function pickDemo(index) {
        loadSample(index);
        inputTab.value = "family";
      }

      // ------------------------------------------------------------
      // タブの説明（「？」ボタンで、モーダルに表示する）
      // ------------------------------------------------------------
      // 画面には、いま開いているタブに必要な一言だけを表示し、くわしい説明は「？」を押したときだけ出す。
      const tabHelp = computed(() => {
        const d = docs.value;
        const withShares = d.kyogisho || d.toki;
        const H = {
          docs: {
            title: "作成する書類",
            short: "最初に、作る書類にチェックを入れてください。選んだ書類に必要な入力項目が、増えます。",
            items: [
              "作りたい書類にチェックを入れます。チェックを入れた書類に必要な入力項目だけが増える（「遺言」「相続財産」「申請情報」のタブも、必要なときだけ出る）ので、不要な入力をしなくて済みます。あとからいつでも変更できます。",
              "<strong>法定相続情報一覧図</strong>：法務局（登記所）に申し出ると、法務局が保管し、認証文のついた写しを交付してもらえる図です。相続しない人も含め、法定相続人の全員が載ります。誰が何を相続するかは載りません。",
              "<strong>申出書・委任状</strong>：法定相続情報一覧図の保管及び交付を申し出るための書類です。司法書士などの代理人が申し出る場合は、委任状も作れます。",
              "<strong>相続関係説明図</strong>：相続する人に〔相続人〕、相続しない人に〔相続しない〕と書き込む図です。誰が相続するかの組み合わせ（相続パターン）ごとに1通作ります。",
              "<strong>遺産分割協議書・登記申請書</strong>：不動産などの相続財産の入力が必要になります。登記申請書は、さらに管轄の登記所の入力が必要です。",
              "<strong>印刷する通数</strong>：遺産分割協議書と相続関係説明図は、同じ内容のものを、登記所へ提出する分、相続人がそれぞれ保管する分など、複数通ほしいことがあります。チェックの下の「印刷する通数」で設定すると、その通数が印刷されます（相続関係説明図は、相続パターンごとに、設定した通数ずつ）。書類を表示した画面でも変更できます。"
            ]
          },
          family: {
            title: "被相続人・相続人",
            short: "亡くなった方（被相続人）と、相続人になる可能性のある人を、相続しない人も含めて全員入力します。",
            items: [
              "被相続人ごとに、相続する可能性のある人（推定相続人）を、<u>相続しない人も含めて全員</u>入力します。法定相続情報一覧図と相続関係説明図は、この内容から作られます。",
              "各人のカードの見出しにある氏名は、そのまま書き換えられます。続柄・出生・住所などは、カードをクリックすると開く入力欄に入力します。デモを選んだあとは、氏名を書き換えるだけで、そのまま自分用の入力の出発点にできます。",
              "続柄は、カッコ（　）が自動で付きます。「長男」「妻」のように、中身だけを入力してください。",
              "被相続人を追加するには、画面上部の色のついた枠の「追加」を押し、モーダルで、「死亡」にチェックを入れた関係者（または「それ以外」）を選びます。新しい被相続人の入力欄は新しくなり、引き継ぐのは関係者（人）の情報だけです（作成する書類・相続財産・日付などは引き継ぎません）。被相続人が2人以上になると、「追加」の隣に「削除」が出ます。",
              "亡くなった相続人（先に亡くなった方など）のカードにある「この方を被相続人とする手続も作る」にチェックを入れると、その方を被相続人とする新しい手続が作られ、その方の子（代襲相続人）が相続人として引き継がれます。チェックを外すと、その手続は削除されます（確認が出ます）。",
              "相続人が亡くなっている場合は、その方の見出しにある「死亡」にチェックを入れ、死亡年月日を入力します。被相続人より先に亡くなっていれば代襲相続、被相続人の死亡後に亡くなっていれば数次相続として、<strong>日付から自動で判定</strong>されます。代襲にならない方には、代襲相続人を入力させません。",
              "日付は、元号をプルダウンで選び、年・月・日の数字だけを入力します。ありえない日付（13月、2月30日、昭和65年、未来の日付など）は入力できません。登記の申請日と、法定相続情報一覧図の申出日は令和のみで、過去の日付では入力できません。",
              "法定相続情報一覧図だけを作る場合、代襲相続で先に亡くなった方（被代襲者）は、図に「（被代襲者）」と死亡年月日だけが表示されます。そのため、この方については、見分けるための氏名と死亡年月日だけを入力すれば足ります。"
            ]
          },
          pattern: {
            title: "相続パターン",
            short: d.setsumeizu && !withShares
              ? "相続関係説明図は、「誰が相続するか」の組み合わせ（相続パターン）ごとに1通作ります。"
              : "「誰が、どの財産を、どれだけの割合で相続するか」の組み合わせを、パターンとして作ります。",
            items: withShares ? [
              "相続パターンは、「誰が、どの財産を、どれだけの割合で相続するか」の組み合わせです。財産ごとに相続する人が違う場合は、パターンを分けます（画面上部の「相続パターン」で、切り替え・追加ができます）。",
              "相続関係説明図では、相続する人に〔相続人〕、相続しない人に〔相続しない〕と記載されます。相続しない人（相続放棄をした人、または遺産分割で他の人が取得する場合）は、チェックを外してください。",
              "共有で相続する場合は、取得割合（持分）も入力します。同じ親をもつ相続人どうしで、合計が1になるように入力します。「均等に分ける」「法定相続分で入力」のボタンも使えます。",
              "相続する財産は、「相続財産」タブで、どのパターンで相続するかを選びます。<strong>登記所は関係ありません</strong>（登記所は「申請情報」タブの「登記所」で入力します）。"
            ] : [
              "相続関係説明図は、「誰が相続するか」の組み合わせ（相続パターン）ごとに、1通ずつ作られます。たとえば、不動産Aは長男、不動産Bは長女が相続する場合は、パターンを2つに分けて、それぞれの相続関係説明図を作ります。",
              "相続関係説明図では、相続する人に〔相続人〕、相続しない人（相続放棄をした人、または遺産分割で他の人が取得する場合）に〔相続しない〕と記載されます。<strong>相続しない人のチェックを外してください</strong>。",
              "相続する人の組み合わせが同じパターンは、1通の相続関係説明図にまとまります。パターンは、画面上部の「相続パターン」で、切り替え・追加ができます。",
              "法定相続情報一覧図には、誰が相続するかは載らないので、パターンの影響を受けません。"
            ]
          },
          will: {
            title: "遺言",
            short: "遺言があるときに、遺言書の種類・日付・検認・遺言執行者・相続人以外の受遺者を入力します。",
            items: [
              "<strong>遺言書がある</strong>にチェックを入れると、入力欄が出ます。遺言がなければ、このタブは使いません。",
              "<strong>遺言書の種類</strong>：公正証書遺言、自筆証書遺言（法務局に保管）、自筆証書遺言（自宅などで保管）、秘密証書遺言から選びます。自宅などで保管していた自筆証書遺言と、秘密証書遺言は、<u>家庭裁判所の検認</u>が済んでいないと、登記に使えません。",
              "<strong>遺言執行者</strong>：遺言で指定された人、または家庭裁判所が選任した人です。相続人以外への遺贈の登記では、遺言執行者が、登記の義務者になります（いないときは、相続人全員）。",
              "<strong>受遺者</strong>：遺言で財産を受け取る人のうち、相続人でない人（友人・内縁の配偶者・法人など）を入力します。相続人が遺贈を受けるときは、入力は要りません。",
              "<strong>誰が、どの財産を取得するか</strong>は、上部の「管理」の相続パターンで入力します。パターンの「取得の根拠」を、「相続させる」旨の遺言、または遺贈にすると、遺産分割協議書は要らなくなり、登記申請書の原因・申請人・登録免許税が、遺言の場合の形になります。",
              "遺言に書かれていない財産があるときは、その財産には、遺言によらないパターン（法定相続分・遺産分割協議）を割り当てます。"
            ]
          },
          assets: {
            title: "相続財産",
            short: "不動産・預貯金などの相続財産を入力し、それぞれをどの相続パターンで相続するかを選びます。",
            items: [
              "不動産・預貯金などの相続財産を、1つの一覧に入力します。それぞれを、どの相続パターン（誰が相続するか）で相続するかを選びます。",
              "不動産の所在は、「郵便番号」を入れるか、「都道府県」「市区町村」のプルダウンで選ぶと、所在の先頭に入ります。都道府県のプルダウンの先頭には、すでに入力した住所・本籍の都道府県が出ます。都道府県を替えると、前の都道府県の市区町村は外れます。同じカードの「管轄の登記所」に、市区町村から判定した登記所が自動で入ります。",
              "遺産分割協議書で分割する不動産と、登記申請書で登記を申請する不動産は、同じものです。",
              "登記所は、「申請情報」タブの「登記所」で入力します。"
            ]
          },
          filing: {
            title: "申請情報",
            short: "書類に書く日付・作成者・登記所・申請人などを、書類ごとのタブで入力します。",
            items: [
              "上のタブ（登記所・登記申請書・法定相続情報一覧図・申出書と委任状・遺産分割協議書）は、作る書類に合わせて出ます。書類ごとに、記載する事項を入力します。",
              "<strong>登記所</strong>：不動産ごとの管轄登記所を入力します。所在の市区町村から、管轄の登記所が自動で選ばれます（法務局・地方法務局、本局・支局・出張所のプルダウンで、選び直すこともできます）。複数の登記所にまたがる市（地番で決まる）は、候補が出ます。管轄は、誰がどれだけ相続するかには関係しません。",
              "<strong>登記申請書</strong>：相続する人の組み合わせと登記所ごとに、登記申請書が1通ずつ作られます。申請年月日・代理人・申請人の情報などを入力します。",
              "日付は、年と月が自動で入ります。1つ入力して「他の日付にコピー」を押すと、すべての日付欄に反映されます。"
            ]
          },
          ledger: {
            title: "個体・履歴",
            short: "人物と不動産を、手続をまたいで「同じもの」として管理します。住所の変更や名義の変動を、日付をつけて残せます。",
            items: [
              "<strong>人物</strong>：被相続人を追加するときに、同じ人は同じ人として引き継がれます。手続によって氏名・生年月日・住所が食い違っていれば、ここで知らせ、そろえられます。",
              "<strong>住所などの履歴</strong>：転居・改姓などを日付つきで入力できます。時系列に並び、履歴の住所を各手続へ反映できます（相続人は最新の住所、被相続人は死亡した日の住所）。",
              "<strong>不動産</strong>：相続財産に入力した土地・建物を、個体として管理します。被相続人を追加するとき、その人が取得する不動産は、同じ不動産として引き継がれます。名義の流れは、被相続人の死亡日の順に並び、前の手続と持分が合わないときは知らせます。",
              "<strong>同一人物の候補</strong>：氏名と生年月日が同じ人が、別の人として入っているときは、まとめるかどうかを選べます。自動ではまとめません。",
              "ここで入力した履歴は、保存ファイルに入ります。手続の入力から分かる相続の流れは、保存せず、そのつど計算します。"
            ]
          }
        };
        return H;
      });
      const currentHelp = computed(() => tabHelp.value[activeInputTab.value] || tabHelp.value.docs);
      const tabHelpShort = computed(() => currentHelp.value.short);
      // 入力欄の「？」: いま開いているタブの説明を、「？」のモーダルで開く
      const TAB_HELP_IDS = ["docs", "family", "will", "assets", "filing", "pattern", "ledger"];
      function openHelp() {
        helpCat.value = "tabs"; helpTheme.value = Math.max(0, TAB_HELP_IDS.indexOf(activeInputTab.value)); helpItem.value = 0; tipsOpen.value = true;
      }
      function closeHelp() { tipsOpen.value = false; }

      // ------------------------------------------------------------
      // ブラウザの「戻る」ボタンで、書類の表示から入力欄へ戻れるようにする
      // ------------------------------------------------------------
      // 書類を表示するたびにURLの # 部分（例：#ichiranzu）を変える。入力欄から書類へ移るときだけ
      // 履歴を1つ積み、書類どうしの切り替えでは積まない（戻るボタン1回で、入力欄に戻れる）。
      let navPushed = false;      // 入力欄から書類へ移ったときに、履歴を積んだか
      let savedScrollY = 0;       // 入力欄のスクロール位置（戻ったときに復元する）
      function hashView() { return String(window.location.hash || "").replace(/^#/, ""); }
      function safeScrollTo(y) {
        try { if (typeof window.scrollTo === "function") window.scrollTo(0, y); } catch (e) { /* 無視 */ }
      }
      function syncHashToView() {
        const want = currentView.value === "preview" ? docType.value : "";
        const have = hashView();
        if (want === have) return;
        try {
          if (want === "") {                       // 書類 → 入力欄
            if (navPushed) { navPushed = false; window.history.back(); }
            else window.location.replace("#");
          } else if (have === "") {                // 入力欄 → 書類（履歴を1つ積む）
            navPushed = true;
            window.location.hash = want;
          } else {                                 // 書類 → ほかの書類（履歴は積まない）
            window.location.replace("#" + want);
          }
        } catch (e) { /* 履歴を操作できない環境では、画面の切り替えだけを行う */ }
      }
      function onHashChange() {
        const hv = hashView();
        if (!hv) {                                  // 戻るボタンなどで、入力欄へ
          navPushed = false;
          if (currentView.value !== "input") currentView.value = "input";
          return;
        }
        navPushed = true;
        if (docAvailable(hv)) {
          if (!(currentView.value === "preview" && docType.value === hv)) showPreview(hv);
        } else if (currentView.value !== "input") {
          currentView.value = "input";
        }
      }
      watch([currentView, docType], (nv, ov) => {
        if (ov && ov[0] === "input" && nv[0] === "preview") { savedScrollY = window.pageYOffset || 0; nextTick(() => safeScrollTo(0)); }
        if (ov && ov[0] === "preview" && nv[0] === "input") { nextTick(() => safeScrollTo(savedScrollY)); }
        syncHashToView();
      });
      // 日付欄: 年と月は現在の日付を自動で入れ、日だけ空欄にする（後から訂正できる）
      function todayWarekiPrefix() {
        const n = new Date();
        return "令和" + (n.getFullYear() - 2018) + "年" + (n.getMonth() + 1) + "月〇日";
      }
      function isBlankDate(v) { return !v || /^令和〇年〇月〇日$/.test(String(v).trim()); }
      function fillDateDefaults() {
        const t = todayWarekiPrefix();
        const f = (obj, key) => { if (isBlankDate(obj[key])) obj[key] = t; };
        f(creator.value, "date"); f(filing.value, "applicationDate"); f(filing.value, "delegationDate");
        f(registration.value, "applicationDate"); f(registration.value, "delegationDate"); f(agreement.value, "date");
      }
      // 1つの日付を、他の書類の日付欄すべてにコピーする
      function copyDateToAll(v) {
        if (!v) return;
        creator.value.date = v; filing.value.delegationDate = v;
        registration.value.delegationDate = v; agreement.value.date = v;
        // 申請日（登記）・申出日（法定相続情報一覧図）は、過去の日付では申請できないので、過去の日付はコピーしない
        const pj = parseJa(v);
        const past = pj ? checkJaDate(pj, { minToday: true }) : "";
        if (past) {
          notice.value = { open: true, title: "コピーできなかった日付欄があります", lines: ["登記の申請日と、法定相続情報一覧図の申出日には、この日付をコピーしませんでした。" + past + "。"] };
        } else {
          filing.value.applicationDate = v; registration.value.applicationDate = v;
        }
      }
      // 申請日（登記）・申出日が、過去の日付になっていたら、今月に直す（過去の日付では申請できないため）
      function fixPastApplicationDates() {
        const fixed = [];
        const t = todayWarekiPrefix();
        [[registration.value, "applicationDate", "登記の申請日"], [filing.value, "applicationDate", "法定相続情報一覧図の申出日"]].forEach(([obj, key, label]) => {
          const pj = parseJa(obj[key]);
          if (pj && checkJaDate(pj, { minToday: true })) { obj[key] = t; fixed.push(label); }
        });
        return fixed;
      }
      // ------------------------------------------------------------
      // 代理人は、親族（相続人）が代表して手続することがほとんどなので、入力済みの氏名から選べる。
      // それ以外の人（司法書士・弁護士など）は、「それ以外の人」を選んでから、住所・氏名を入力する。
      // ------------------------------------------------------------
      const agentCandidates = computed(() => listHeirs()
        .filter((h) => (h.name || "").trim())
        .map((h) => ({ id: String(h.id), label: (h.role ? h.role + "　" : "") + h.name, name: h.name, addr: h.addr || "" })));
      function inferAgentPick(name) { return name && !/〇/.test(name) ? "other" : ""; }
      function agentPersonOf(pick) { return agentCandidates.value.find((c) => c.id === pick) || null; }
      // 選んだ人の氏名・住所を、代理人の欄に入れる
      function pickAgent(obj, nameKey, addrKey, pick) {
        const prev = obj.pick !== undefined ? obj.pick : obj.agentPick;
        const key = obj.pick !== undefined ? "pick" : "agentPick";
        obj[key] = pick;
        const c = agentPersonOf(pick);
        if (c) { obj[nameKey] = c.name; obj[addrKey] = c.addr; }
        else if (pick === "other" && agentPersonOf(prev)) { obj[nameKey] = ""; obj[addrKey] = ""; }   // 相続人から切り替えたときは、空にして入力してもらう
      }
      function onCreatorAgentPick(pick) { pickAgent(creator.value, "agentName", "agentAddr", pick); }
      function onTokiAgentPick(pick) { pickAgent(registration.value.agent, "name", "address", pick); }
      // 選んだ相続人の氏名・住所を書き換えたら、代理人の欄にも反映する。選んだ人がいなくなったら、選択を外す
      function syncAgentPicks() {
        const c = creator.value, a = registration.value.agent;
        if (c.agentPick && c.agentPick !== "other") {
          const p = agentPersonOf(c.agentPick);
          if (p) { c.agentName = p.name; c.agentAddr = p.addr; } else c.agentPick = "";
        }
        if (a.pick && a.pick !== "other") {
          const p = agentPersonOf(a.pick);
          if (p) { a.name = p.name; a.address = p.addr; } else a.pick = "";
        }
      }
      watch(agentCandidates, syncAgentPicks, { deep: true });
      // 登記申請を代理人に依頼することにしたら、委任状も作成対象にする
      function onTokiAgentToggle() {
        if (registration.value.agent.enabled) docs.value.toukiIninjo = true;
      }
      // 法定相続情報一覧図（申出）の代理人と同じ人に、登記申請も依頼する場合
      function copyAgentFromIchiranzu() {
        registration.value.agent.name = creator.value.agentName || "";
        registration.value.agent.address = filing.value.agentOffice || creator.value.agentAddr || "";
        registration.value.agent.pick = creator.value.agentPick || "";
      }
      // 申出書の利用目的に「不動産登記」が入ったら、登記申請書も自動で選択する
      function onPurposeRealEstateChange() {
        if (filing.value.purposeRealEstate && docs.value.ichiranzu) docs.value.toki = true;
      }
      function patternLabel(pt) {
        const names = acquirersOf(pt).map((a) => a.name || "未入力").join("、");
        return pt.name + "：" + (names || "取得者なし");
      }
      function zen(n) {
        return String(n).replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xFEE0));
      }
      // 遺産分割協議書：不動産を取得者（相続パターン）ごとにまとめる
      const kyogishoNos = computed(() => {
        let n = kyogishoGroups.value.length;
        const other = 0;   // 預貯金などは相続財産の一覧に統一したため、別の条は設けない
        const future = agreement.value.futureHeirId ? ++n : 0;
        return { other, future };
      });
      const kyogishoSigners = computed(() => listHeirs());
      // 遺産分割協議書の署名欄: 未成年者・成年被後見人は法定代理人（特別代理人など）が署名押印する
      const kyogishoSignerList = computed(() => kyogishoSigners.value.map((h) => ({ person: h, info: applicantInfo(h) })));
      // 登記申請書の申請人（取得者）の一覧。複数の登記申請書に出る人も1人として扱う。
      const applicantList = computed(() => {
        const seen = {}, out = [];
        applications.value.forEach((ap) => ap.acquirers.forEach((a) => {
          if (!seen[a.id]) { seen[a.id] = true; out.push(a); }
        }));
        return out;
      });
      // 「A、B及びC」のように名前を並べる
      function joinNames(names) {
        if (names.length <= 1) return names.join("");
        return names.slice(0, -1).join("、") + "及び" + names[names.length - 1];
      }
      function futureHeirName() {
        const h = listHeirs().find((x) => String(x.id) === String(agreement.value.futureHeirId));
        return h ? (h.name || "〇〇") : "";
      }
      // 申出書の「被相続人名義の不動産の有無」の欄に書く、不動産所在事項（または不動産番号）。
      // 「相続財産」タブの不動産（土地・建物・区分建物）の入力から、自動で作る（財産の入力と、申出書をつなげる）
      const moshideRealEstateLines = computed(() => (registration.value.properties || []).filter(isRealEstate).map((pr) => {
        if (pr.number) return "不動産番号　" + pr.number;
        const loc = pr.location || "（所在未入力）";
        if (pr.kind === "land") return loc + (pr.lotNo ? "　" + pr.lotNo : "");
        if (pr.kind === "building") return loc + (pr.lotNo ? "　家屋番号 " + pr.lotNo : "");
        return loc + (pr.buildingName ? "　" + pr.buildingName : "") + (pr.lotNo ? "　家屋番号 " + pr.lotNo : "") + (pr.unitName ? "　" + pr.unitName : "");
      }));
      // 不動産が入力されたら、「被相続人名義の不動産がある」に、自動でチェックする
      watch(() => moshideRealEstateLines.value.length, (n) => { if (n > 0) filing.value.hasRealEstate = true; });
      // 不動産の表示（登記事項証明書のとおりに記載する）。土地・建物・区分建物で記載事項が異なる。
      //   不動産番号を記載した場合は、所在・地番等の記載を省略できる（法務局の記載例）。
      function kyoKindWord(g) { return g.properties.every(isRealEstate) ? "不動産" : "財産"; }
      function propertyLines(pr) {
        if (!isRealEstate(pr)) return [assetKindLabel(pr) + "　" + (assetSummary(pr) || "（内容を入力してください）")];
        const lines = [];
        if (pr.number) lines.push("不動産番号　" + pr.number);
        if (pr.number && registration.value.omitDetailsWithNumber) return lines;
        if (pr.kind === "land") {
          lines.push("所　　在　" + (pr.location || ""), "地　　番　" + (pr.lotNo || ""),
            "地　　目　" + (pr.category || ""), "地　　積　" + areaText(pr.area));
        } else if (pr.kind === "building") {
          lines.push("所　　在　" + (pr.location || ""), "家屋番号　" + (pr.lotNo || ""), "種　　類　" + (pr.category || ""),
            "構　　造　" + (pr.structure || ""), "床 面 積　" + areaText(pr.area));
        } else {
          // 区分建物（マンション等）: 一棟の建物の表示、専有部分の建物の表示、敷地権の表示
          lines.push("一棟の建物の表示", "　所　　在　" + (pr.location || ""));
          if (pr.buildingName) lines.push("　建物の名称　" + pr.buildingName);
          lines.push("専有部分の建物の表示", "　家屋番号　" + (pr.lotNo || ""));
          if (pr.unitName) lines.push("　建物の名称　" + pr.unitName);
          lines.push("　種　　類　" + (pr.category || ""), "　構　　造　" + (pr.structure || ""), "　床 面 積　" + areaText(pr.area));
          if (pr.hasSiteRight) {
            lines.push("敷地権の表示");
            pr.siteRights.forEach((sr) => {
              lines.push("　土地の符号　" + (sr.symbol || ""), "　所在及び地番　" + (sr.location || "") + (sr.lotNo || ""),
                "　地　　目　" + (sr.category || ""), "　地　　積　" + areaText(sr.area),
                "　敷地権の種類　" + (sr.right || "所有権"), "　敷地権の割合　" + (sr.ratio || ""));
            });
          }
        }
        return lines;
      }

      // 取得割合の合計（同じ親をもつ兄弟どうしの単位ごとに、合計が1になる必要がある）
      function sharesStatus(pattern) {
        let needed = false, ok = true, missing = 0;
        const totals = [];
        shareGroups(pattern).forEach((g) => {
          if (g.members.length < 2) return;
          needed = true;
          let n = 0, d = 1;
          g.members.forEach((p) => {
            const sh = parseShare(getShare(pattern, p));
            if (!sh) { missing++; return; }
            n = n * sh.d + sh.n * d; d = d * sh.d;
            const gg = gcd(n, d); n /= gg; d /= gg;
          });
          totals.push(n + "/" + d);
          if (n !== d) ok = false;
        });
        if (missing) ok = false;
        return { needed, ok, missing, total: totals.join("、") };
      }
      function splitEqually(pattern) {
        shareGroups(pattern).forEach((g) => { if (g.members.length > 1) g.members.forEach((p) => setShare(pattern, p, "1/" + g.members.length)); });
      }
      function acquirerText(group) {
        const t = unitText(group.pattern, patternUnits(group.pattern));
        return t || "（取得者が選択されていません）";
      }
      function patternHeirsText(pt) {
        const units = patternUnits(pt);
        if (acquirersOf(pt).length === 0) return "（誰も相続しない）";
        const all = !anyNotInheriting(pt, units);
        return (all && units.length > 1 ? "全員：" : "") + unitText(pt, units);
      }
      function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }
      // 持分の入力は、アラビア数字でも、「万」などの単位・漢数字でも読み取る。
      //   例：1/2　１／２　2分の1　二分の一　10000分の123　1万分の123　一万分の百二十三　1万2千分の5
      const KANJI_DIGIT = { "〇": 0, "零": 0, "一": 1, "壱": 1, "二": 2, "弐": 2, "三": 3, "参": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
      const KANJI_UNIT = { "十": 10, "百": 100, "千": 1000 };
      const KANJI_BIG = { "万": 10000, "億": 100000000 };
      // 「1万2千」「一万」「10,000」「百二十三」などを整数にする（読めなければ null）
      function parseJaInt(str) {
        const t = String(str || "").replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0)).replace(/[,，\s]/g, "");
        if (!t) return null;
        let total = 0, section = 0, num = null;
        for (const ch of t) {
          if (/[0-9]/.test(ch)) { num = (num === null ? 0 : num) * 10 + Number(ch); }
          else if (ch in KANJI_DIGIT) { num = (num === null ? 0 : num) * 10 + KANJI_DIGIT[ch]; }
          else if (ch in KANJI_UNIT) { section += (num === null ? 1 : num) * KANJI_UNIT[ch]; num = null; }
          else if (ch in KANJI_BIG) { const v = section + (num === null ? 0 : num); total += (v === 0 ? 1 : v) * KANJI_BIG[ch]; section = 0; num = null; }
          else return null;
        }
        return total + section + (num === null ? 0 : num);
      }
      function parseShare(str) {
        let t = String(str || "").replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0)).replace(/[／]/g, "/").replace(/\s/g, "").replace(/^持分/, "");
        let n = null, d = null, m;
        if ((m = t.match(/^(.+?)分の(.+)$/))) { d = parseJaInt(m[1]); n = parseJaInt(m[2]); }
        else if ((m = t.match(/^(.+?)\/(.+)$/))) { n = parseJaInt(m[1]); d = parseJaInt(m[2]); }
        if (!n || !d || n <= 0 || n > d) return null;
        return { n, d };
      }
      // 入力した持分を、どう読み取ったかの表示（入力欄の下に出す）
      function shareInterpret(str) {
        if (!String(str || "").trim()) return "";
        const sh = parseShare(str);
        return sh ? "→ " + yen(sh.d) + "分の" + yen(sh.n) + " として読み取りました" : "⚠ 読み取れません（例：1/2、2分の1、1万分の123）";
      }
      function getShare(pattern, person) { return (pattern.shares && pattern.shares[person.id]) || ""; }
      function setShare(pattern, person, v) {
        if (!pattern.shares) pattern.shares = {};
        pattern.shares[person.id] = v;
      }
      // 取得者が2人以上（共有名義）のとき、持分の合計が1になっているかを調べる
      function shareLabel(str) {
        const sh = parseShare(str);
        return sh ? "持分" + zen(sh.d) + "分の" + zen(sh.n) : "持分〇分の〇";
      }
      function areaText(v) {
        const t = String(v || "").trim();
        return /^[0-9.,]+$/.test(t) ? t + "㎡" : t;
      }
      function yen(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
      function toInt(v) { return parseInt(String(v || "").replace(/[,，\s]/g, ""), 10) || 0; }

      // 登録免許税（相続による所有権の移転）:
      //   課税価格 = 不動産の価額（固定資産評価額）の合計（1,000円未満切捨て）
      //              ・共有持分の移転なら「移転する持分の価額」
      //              ・敷地権付区分建物なら、建物の価額に敷地権の価額を加えた額
      //   税額     = 課税価格 × 4/1000（100円未満切捨て。1,000円未満なら1,000円）
      //   免税     = 課税価格（評価額の1,000円未満切捨て）が100万円以下の土地（租税特別措置法84条の2の3第2項。
      //              適用期限は令和9年3月31日）。建物・区分建物は対象外。
      // ------------------------------------------------------------
      // 免税の要件・法定代理人（未成年者・成年被後見人）
      // ------------------------------------------------------------
      // 「令和〇年〇月〇日」「令和8年10月8日」などの和暦文字列を日付にする（読めなければ null）。
      function parseWareki(str) {
        if (!str) return null;
        const t = String(str).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0)).replace(/\s/g, "");
        const m = t.match(/(令和|平成|昭和|大正|明治)(元|\d+)年(\d+)月(\d+)日/);
        if (!m) return null;
        const base = { "令和": 2018, "平成": 1988, "昭和": 1925, "大正": 1911, "明治": 1867 }[m[1]];
        const y = (m[2] === "元" ? 1 : parseInt(m[2], 10)) + base;
        const d = new Date(y, parseInt(m[3], 10) - 1, parseInt(m[4], 10));
        return isNaN(d.getTime()) ? null : d;
      }
      const EXEMPT_DEADLINE = new Date(2027, 2, 31, 23, 59, 59);   // 令和9年3月31日
      // 租税特別措置法第84条の2の3第2項（価額100万円以下の土地）の要件を判定する
      function exemptionCheck(pr, v, apply, dateStr) {
        if (!apply) return { applies: false, reason: "免税の計算をオフにしています" };
        if (pr.kind !== "land") return { applies: false, reason: "土地ではないため対象外です（建物・区分建物は免税の対象外）" };
        if (v <= 0) return { applies: false, unknown: true, reason: "評価額（持分の価額）が未入力です" };
        // 100万円以下かどうかは、登録免許税の課税価格（評価額の1,000円未満を切り捨てた額）で判定する
        const taxable = Math.floor(v / 1000) * 1000;
        if (taxable > 1000000) return { applies: false, reason: "課税価格（千円未満切り捨て）が" + yen(taxable) + "円で、100万円を超えるため対象外です" };
        const d = parseWareki(dateStr);
        if (d && d.getTime() > EXEMPT_DEADLINE.getTime()) return { applies: false, reason: "申請日が適用期限（令和9年3月31日）を過ぎるため対象外です" };
        return { applies: true, reason: "課税価格100万円以下の土地として非課税" + (d ? "" : "（申請日が未入力のため、期限は未確認）") };
      }
      function exemptionStatus(pr) {
        return exemptionCheck(pr, propertyValue(pr), registration.value.applyExemption, registration.value.applicationDate);
      }
      // 相続人の法的な状況: none=通常 / minor=未成年者 / ward=成年被後見人 / curatee=被保佐人・被補助人
      function legalLabel(status) {
        return { minor: "未成年者", ward: "成年被後見人" }[status] || "";
      }
      // 相続人の状況ごとの「法定代理人（または同意する人）の資格」の選択肢
      //   minor=未成年者 / ward=成年被後見人 / curatee=被保佐人・被補助人（本人が行い、保佐人・補助人が同意する）
      function repRoleOptions(status) {
        return ({ minor: ["親権者", "未成年後見人", "特別代理人"], ward: ["成年後見人", "後見監督人", "特別代理人"], curatee: ["保佐人", "補助人", "臨時保佐人", "臨時補助人"] })[status] || [];
      }
      function hasLegalRep(person) {
        const st = applicantInfo(person).status;
        return st === "minor" || st === "ward";
      }
      function ageOf(person, atDate) {
        const b = parseWareki(person && person.birth);
        if (!b) return null;
        let age = atDate.getFullYear() - b.getFullYear();
        const before = atDate.getMonth() < b.getMonth() || (atDate.getMonth() === b.getMonth() && atDate.getDate() < b.getDate());
        return before ? age - 1 : age;
      }
      // 生年月日から未成年者（18歳未満）の可能性があるのに、状況が「通常」のまま
      function possibleMinor(person) {
        if (applicantInfo(person).status !== "none") return false;
        const at = parseWareki(registration.value.applicationDate) || new Date();
        const age = ageOf(person, at);
        return age !== null && age < 18;
      }
      // 相続人が1人だけのとき: 遺産分割は要らない（協議する相手がいない）。その人が、全部を単独で相続する（法定相続分は、全部）
      const singleHeirNote = computed(() => {
        const heirs = listHeirs();
        if (heirs.length !== 1) return null;
        return { name: heirs[0].name || "未入力", text: "相続人が1人（" + (heirs[0].name || "未入力") + "さん）だけなので、遺産分割協議は要りません。全部を、その人が単独で相続します（法定相続分は、全部）。遺産分割協議書は作りません。" };
      });
      // 遺産分割協議・登記申請書で注意が必要な相続人（未成年者・成年被後見人・被保佐人など）の警告。info=true は、参考
      const legalWarnings = computed(() => {
        const heirs = listHeirs();
        const out = [];
        const specialReps = {};          // 特別代理人の氏名 → その人が代理することになっている相続人の数
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const nm = (h) => (h.name || "未入力");
        if (docs.value.kyogisho && heirs.length === 1) out.push({ id: null, text: "相続人が1人だけなので、遺産分割協議書は作れません（協議する相手がいません）。「作成する書類」で、遺産分割協議書のチェックを外してください。" });
        const sameNameHeir = (h, name) => !!name && heirs.some((o) => o !== h && (o.name || "").trim() && o.name === name);
        heirs.forEach((h) => {
          const info = applicantInfo(h);
          const repName = (info.repName || "").trim();
          if (info.status === "none" && possibleMinor(h)) {
            out.push({ id: h.id, text: nm(h) + "：生年月日から未成年者（18歳未満）の可能性があります。該当する場合は「相続人の状況」を「未成年者」にしてください。" });
          }
          if (info.status === "minor" || info.status === "ward") {
            if (!repName) out.push({ id: h.id, text: nm(h) + "：法定代理人の氏名が未入力です。" });
            const repIsHeir = ["親権者", "成年後見人", "未成年後見人"].indexOf(info.repRole) >= 0 && sameNameHeir(h, info.repName);
            if (repIsHeir && docs.value.kyogisho) {
              out.push({ id: h.id, text: nm(h) + "：" + info.repRole + "（" + info.repName + "）も相続人のため、遺産分割協議は利益相反になります。家庭裁判所で特別代理人を選任してください。" + (info.status === "ward" ? "（成年後見監督人がいるときは、その人が本人を代表するので、特別代理人は要りません。「法定代理人の資格」を「後見監督人」にしてください。）" : "") });
            }
            if (info.repRole === "特別代理人" && repName) {
              specialReps[repName] = (specialReps[repName] || 0) + 1;
              if (sameNameHeir(h, info.repName)) {
                out.push({ id: h.id, text: nm(h) + "：特別代理人（" + info.repName + "）が、ほかの相続人でもあります。遺産分割で利益が対立するため、特別代理人に選ばれないことがあります（相続人以外の人を選ぶのが一般的です）。" });
              }
            }
            // 18歳の誕生日が近い未成年者: 成年に達したあとに協議すれば、特別代理人は要らない
            if (info.status === "minor") {
              const b = parseWareki(h.birth), adult = b ? Ledger.eighteenthBirthday(b) : null;
              if (adult) {
                const days = Math.ceil((adult - today) / 86400000);
                if (days > 0 && days <= 365) out.push({ id: h.id, info: true, text: nm(h) + "（参考）：" + Ledger.formatWareki(adult) + "（あと" + days + "日）に18歳になり、未成年者でなくなります。それ以後に遺産分割協議をすれば、特別代理人は要りません（相続登記の期限には注意してください）。" });
              }
            }
          }
          if (info.status === "curatee") {
            if (!repName) out.push({ id: h.id, text: nm(h) + "：同意する人（保佐人・補助人）の氏名が未入力です。" });
            if ((info.repRole === "保佐人" || info.repRole === "補助人") && sameNameHeir(h, info.repName) && docs.value.kyogisho) {
              out.push({ id: h.id, text: nm(h) + "：" + info.repRole + "（" + info.repName + "）も相続人のため、遺産分割協議は利益相反になります。家庭裁判所で" + (info.repRole === "保佐人" ? "臨時保佐人" : "臨時補助人") + "を選任してください（保佐監督人・補助監督人がいるときは、その人が代表します）。" });
            }
          }
        });
        // 同じ親権者（成年後見人）が、2人以上の未成年者（成年被後見人）を代理して遺産分割協議をするとき（本人どうしの利益も対立する）
        if (docs.value.kyogisho) {
          const byRep = {};
          heirs.forEach((h) => {
            const info = applicantInfo(h), rn = (info.repName || "").trim();
            if ((info.status === "minor" || info.status === "ward") && rn && ["親権者", "成年後見人", "未成年後見人"].indexOf(info.repRole) >= 0) (byRep[rn] = byRep[rn] || []).push(h);
          });
          Object.keys(byRep).forEach((rn) => {
            if (byRep[rn].length > 1) out.push({ id: null, text: "法定代理人（" + rn + "）が、" + byRep[rn].length + "人の相続人（" + byRep[rn].map((h) => h.name || "未入力").join("・") + "）を代理することになっています。本人どうしの利益も対立するので、1人の法定代理人が代理できるのは、1人だけです。ほかの人には、人数分の特別代理人が必要です。" });
          });
        }
        Object.keys(specialReps).forEach((name) => {
          if (specialReps[name] > 1) out.push({ id: null, text: "特別代理人（" + name + "）が、" + specialReps[name] + "人の相続人（未成年者・成年被後見人）の特別代理人になっています。本人どうしの利益が対立するため、1人の特別代理人は、1人の本人しか代理できません。人数分の特別代理人が必要です。" });
        });
        return out;
      });
      // ------------------------------------------------------------
      // 未成年者・成年被後見人の遺産分割協議: 法定代理人・特別代理人の要否と、手続の進め方
      // ------------------------------------------------------------
      //  needSpecial: true=特別代理人が必要 / false=要らない / null=要確認
      const minorProcedures = computed(() => {
        const heirs = listHeirs();
        const out = [];
        const nm = (h) => h.name || "未入力";
        const sameName = (h, name) => !!name && heirs.some((o) => o !== h && (o.name || "").trim() && o.name === name);
        const doneMap = registration.value.checklist || {};
        const byRep = {};
        heirs.forEach((h) => {
          const info = applicantInfo(h), rn = (info.repName || "").trim();
          if ((info.status === "minor" || info.status === "ward") && rn && ["親権者", "成年後見人", "未成年後見人"].indexOf(info.repRole) >= 0) (byRep[rn] = byRep[rn] || []).push(h);
        });
        heirs.forEach((h) => {
          const info = applicantInfo(h);
          if (info.status !== "minor" && info.status !== "ward") return;
          const kind = info.status === "minor" ? "未成年者" : "成年被後見人";
          const rn = (info.repName || "").trim();
          let need = null, reason = "";
          if (info.repRole === "後見監督人") { need = false; reason = "成年後見監督人が、本人を代表します。特別代理人の選任は要りません（監督人の選任の審判書などで資格を示します）。"; }
          else if (heirs.length === 1) { need = false; reason = "相続人が、この人だけなので、遺産分割協議はありません（単独で相続します）。特別代理人は要りません。法定代理人が、本人に代わって手続します。"; }
          else if (!docs.value.kyogisho) { need = false; reason = "遺産分割協議書を作らない（法定相続分どおりの登記、または遺言どおりの登記）ので、特別代理人は要りません。法定代理人が、本人に代わって手続します。"; }
          else if (info.repRole === "特別代理人") { need = true; reason = "特別代理人が、本人に代わって、協議書に署名押印します（家庭裁判所の選任が必要です）。"; }
          else if (rn && sameName(h, rn)) { need = true; reason = info.repRole + "（" + rn + "）も相続人です。法定代理人と本人の利益が対立するので、特別代理人が必要です（民法826条1項。成年被後見人は、民法860条）。"; }
          else if (rn && byRep[rn] && byRep[rn].length > 1 && byRep[rn][0] !== h) { need = true; reason = "同じ法定代理人（" + rn + "）が代理するのは、本人のうち1人だけです（本人どうしの利益も対立します。民法826条2項）。この人には、別の特別代理人が必要です。"; }
          else if (!rn) { need = null; reason = "法定代理人の氏名が未入力です。入力すると、特別代理人が必要かを判定します。"; }
          else { need = false; reason = "法定代理人（" + rn + "）は、相続人ではありません。特別代理人は、要りません。"; }
          const steps = need ? [
            ["a", "特別代理人の候補者を決める", "特別な資格は要りませんが、遺産分割で利害関係のない成年者にします（ほかの相続人は不可。未成年者の祖父母、おじ・おばなどが多い）。候補者に、利益相反の内容を説明して、了解を得ておきます。決められないときは、家庭裁判所が専門職（弁護士・司法書士）を選びます（報酬は、本人の財産から支払われます）"],
            ["b", "遺産分割協議書の案を作る", "このアプリで作れます（「申請情報」タブの「遺産分割協議書」で、「家庭裁判所に出す案として表示」にチェック）。家庭裁判所は、本人に不利でないか（法定相続分が確保されているか）を見ます"],
            ["c", "家庭裁判所に、特別代理人選任の申立てをする", "本人（" + kind + "）の住所地の家庭裁判所へ。申立書、収入印紙800円（本人1人につき）、連絡用の郵便切手、" + kind + "の戸籍謄本、法定代理人の戸籍謄本、候補者の住民票または戸籍附票、協議書の案。下の「申立書に書く内容」を使えます"],
            ["d", "審判書の謄本を受け取る", "選任された特別代理人の氏名と、権限（案の協議に限る）を確認します"],
            ["e", "特別代理人が出席して、協議書に署名押印（実印）する", "審判で認められた案のとおりに協議します（案と違う内容にはできません）"],
            ["f", "登記などに使う書類をそろえる", "審判書の謄本、特別代理人の印鑑証明書など（「申請情報」タブの「登記申請書」のチェックリストにも出ます）"]
          ].map(([k, text, note]) => ({ key: "minor_" + h.id + "_" + k, text, note, done: !!doneMap["minor_" + h.id + "_" + k] })) : [];
          out.push({ id: h.id, name: nm(h), kind, repRole: info.repRole, repName: rn, need, reason, steps });
        });
        return out;
      });
      // 家庭裁判所の「特別代理人選任申立書」に書き写す内容（記載のメモ。申立書の様式は、裁判所のホームページにあります）
      function specialAgentDraft(id) {
        const h = listHeirs().find((x) => x.id === id);
        if (!h) return "";
        const info = applicantInfo(h);
        const heirs = listHeirs();
        const kind = info.status === "ward" ? "成年被後見人" : "未成年者";
        const L = [];
        L.push("【特別代理人選任の申立て：記載内容のメモ】（家庭裁判所の様式に書き写してください）");
        L.push("申立人（" + (info.repRole === "特別代理人" ? "親権者または後見人" : info.repRole) + "）：" + (info.repName || "（未入力）") + "　住所：" + (info.repAddr || "（未入力）"));
        L.push(kind + "（特別代理人を付ける人）：" + (h.name || "（未入力）") + "　生年月日：" + (h.birth || "（未入力）") + "　住所：" + (h.addr || "（未入力）"));
        L.push("被相続人：" + (deceased.value.name || "（未入力）") + "（" + (deceased.value.death || "死亡年月日は未入力") + "死亡）　最後の住所：" + (deceased.value.lastAddr || "（未入力）"));
        L.push("相続人：" + heirs.map((x) => (x.name || "未入力") + "（" + (x.role || "").replace(/[（）]/g, "") + "）").join("、"));
        L.push("特別代理人候補者：（氏名・住所・生年月日・" + kind + "との関係を書く）");
        L.push("申立ての趣旨：" + kind + "のための特別代理人の選任を求める。");
        L.push("申立ての理由：被相続人の相続人は、上記のとおりである。" + (info.repName ? "申立人（" + info.repName + "）と" : "法定代理人と") + kind + "は共同相続人であり、遺産分割協議をすることは、利益が相反する行為（民法" + (info.status === "ward" ? "860条・826条" : "826条") + "）にあたるため、特別代理人の選任を求める。遺産分割協議書（案）のとおり、協議をする予定である。");
        L.push("添付書類：" + kind + "の戸籍謄本／法定代理人の戸籍謄本／特別代理人候補者の住民票または戸籍附票／遺産分割協議書（案）／（利害関係人からの申立てのとき）利害関係を示す資料");
        L.push("費用：収入印紙800円（本人1人につき）と、連絡用の郵便切手（額は、家庭裁判所に確認）");
        return L.join("\n");
      }
      function copyText(text) {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text); return true; }
        } catch (e) { /* 使えない環境では、画面の文字を選んで複写する */ }
        return false;
      }
      // ------------------------------------------------------------
      // 相続登記の期限（義務化）と、集める書類のチェックリスト
      // ------------------------------------------------------------
      //  ・相続（所有権の取得）を知った日から3年以内（令和6年4月1日から義務。それより前の相続は、令和6年4月1日または知った日の遅い日から3年以内）
      //  ・遺産分割が成立したときは、成立の日から3年以内（法定相続分を超えて取得した分）
      //  期限は、起算日を含めて数える安全側の目安（起算日の3年後の応当日の前日）。正確な期限は、法務局・専門家に確認する。
      const tokiPrep = computed(() => {
        const r = registration.value;
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const law = new Date(2024, 3, 1);
        const judge = (deadline) => { const days = Math.ceil((deadline - today) / 86400000); return { days, level: days < 0 ? "over" : days <= 180 ? "soon" : "ok" }; };
        const made = (base) => { const deadline = Ledger.deadlineAfterYears(base, 3); return Object.assign({ baseText: Ledger.formatWareki(base), deadline, deadlineText: Ledger.formatWareki(deadline) }, judge(deadline)); };
        const knownInput = parseWareki(r.knownOn);
        const known = knownInput || parseWareki(deceased.value.death);
        const main = known ? Object.assign(made(known < law ? law : known), { before: known < law, fromDeath: !knownInput }) : null;
        const div = parseWareki(r.divisionOn);
        // 申請が、すべて「相続人以外への遺贈」のとき: 相続登記の義務（3年の期限）の対象ではない
        const noDuty = applications.value.length > 0 && applications.value.every((ap) => ap.joint && ap.owners.every(isLegatee));
        return { main, second: div ? made(div) : null, noDuty };
      });
      const tokiChecklist = computed(() => {
        const done = registration.value.checklist || {};
        const list = [];
        const add = (key, text, note) => list.push({ key, text, note: note || "", done: !!done[key] });
        const heirs = listHeirs();
        const statuses = heirs.map((h) => applicantInfo(h).status);
        const siblingRank = effectiveChildCount.value === 0 && effectiveParentCount.value === 0 && siblings.value.some((x) => (x.name || "").trim());
        const hasDead = heirs.some((h) => h.death) || children.value.some((c) => c.death && (c.substitutes || []).length > 0) || siblings.value.some((c) => c.death && (c.substitutes || []).length > 0);
        const apps = applications.value;
        const willApps = apps.filter((ap) => ap.mode), anyJoint = willApps.some((ap) => ap.joint);
        const hasWillApps = willApps.length > 0, hasNormal = !hasWillApps || apps.some((ap) => !ap.mode);
        add("seikyu", "登記申請書（このアプリで作成）と、収入印紙（登録免許税）", anyJoint ? "登録免許税は、相続（相続人への遺贈を含む）は固定資産税評価額の1000分の4、相続人以外への遺贈は1000分の20です。免税措置は、相続人が取得する土地の分だけです" : "登録免許税は、原則、固定資産税評価額の1000分の4。免税措置がある場合があります（「相続財産」タブ）");
        if (hasWillApps) {
          const wk = will.value.kind;
          add("yuigon", WILL_KINDS[wk].doc, wk === "kosho" ? "公正証書遺言は、家庭裁判所の検認が要りません" : (wk === "hokan" ? "法務局に保管された遺言書は、検認が要りません。証明書の請求は、遺言書保管所へ（手数料は1通1,400円）" : "検認が済んでいない遺言書では、登記できません。検認は、遺言者の最後の住所地の家庭裁判所に申し立てます"));
        }
        add("hishosoku", hasNormal ? "被相続人の出生から死亡までの戸籍謄本等（または、法定相続情報一覧図の写し／申請書に法定相続情報番号を書く）" : "被相続人の死亡の事実が分かる戸籍謄本等（または、法定相続情報一覧図の写し／申請書に法定相続情報番号を書く）", hasNormal ? (hasWillApps ? "遺言による登記の分だけなら、死亡の事実が分かる戸籍謄本等で足ります" : "") : "遺言による登記では、出生から死亡までの連続した戸籍謄本等は、通常は要りません");
        if (siblingRank) add("fubo", "被相続人の父母の出生から死亡までの戸籍謄本等", "兄弟姉妹が相続人になるとき");
        const gapNames = [].concat.apply([], apps.map((ap) => ap.decRegGapNames));
        const decDone = decRegApplications.value.length > 0;
        add("josseki", "被相続人の住民票の除票（または戸籍の附票）", gapNames.length > 0 ? "登記簿上の住所・氏名が、最後の住所・氏名と違います（" + gapNames.filter((x, i) => gapNames.indexOf(x) === i).join("、") + "）。そのつながりが分かる除票・戸籍の附票・戸籍を。取得できないときは、登記済証（権利証）などで代えられることがあるので、登記所に確認" : (decDone ? "被相続人名義の変更（更正）登記の添付書類にも使います。住所のつながりが分かるもの" : "登記簿上の住所と本籍が同じときは不要。住所のつながりが分かるもの"));
        if (hozonApplications.value.length > 0) add("hozon", "所有権保存登記申請書（このアプリで作成）", hozonModeOf() === "heir" ? "建物に所有権の登記がないので、相続人名義で、直接、保存します（不動産登記法74条1項1号）。続けて相続登記は要りません。登録免許税は、不動産の価額の1000分の4" : "被相続人名義で保存してから、続けて、相続登記を申請します。登録免許税は、保存の分が不動産の価額の1000分の4");
        if (docs.value.toki) add("genpon", "原本還付の準備（返してほしい書類のコピー）", "コピーに「原本と相違ありません」と書いて、申請する人が署名（記名）押印し、原本といっしょに出します。請求しないと、原本は返されません（遺産分割協議書や印鑑証明書も同じ）。郵送申請は、返送用の封筒と切手を同封");
        if (docs.value.toki && (docs.value.houkiIds || []).filter((id) => !isLegatee({ id })).length) add("houkiShoumei", "相続放棄申述受理証明書（家庭裁判所が発行。放棄した人の分）", "相続放棄をした人は、相続人にならないので、その証明として添えます。受理通知書では受け付けられないことがあるので、受理証明書を取っておくと安心です（登記所に確認）");
        if (docs.value.toki && docs.value.ichiranzu) add("ichiranzuCopy", "法定相続情報一覧図の写し（戸籍謄本等の束の代わりに出します）", "申請書の添付情報に法定相続情報番号を書くと、写しの添付を省略できます（令和6年4月1日から。不動産登記の申請のみ）。相続人の住所を図に載せていれば、その相続人の住民票を省略できることがあります（登記所に確認）");
        if (decDone) add("decreg", "被相続人名義の住所・氏名の変更（更正）登記申請書（このアプリで作成）", "遺贈や相続登記の申請書より先に、続けて（連件で）提出します。登録免許税は、不動産1個につき1,000円");
        if (hasNormal || willApps.some((ap) => ap.acquirers.some((a) => !isLegatee(a)))) add("souzokunin", hasNormal ? "相続人全員の現在の戸籍謄本（被相続人の死亡日以後に証明されたもの）" : "不動産を取得する相続人の現在の戸籍謄本（被相続人の死亡日以後に証明されたもの）", hasNormal && hasWillApps ? "遺言による登記の分は、不動産を取得する相続人のものだけで足ります" : "");
        if (hasDead) add("shibo", "亡くなっている相続人（先に亡くなった人、後に亡くなった人）の、出生から死亡までの戸籍謄本等", "相続関係を確認するために必要です。範囲は登記所に確認してください");
        add("jusho", anyJoint ? "不動産を取得する人（相続人・受遺者）の住民票の写し（または戸籍の附票）" : "不動産を取得する相続人の住民票の写し（または戸籍の附票）", anyJoint ? "法人が受遺者のときは、法人の資格証明情報（または、会社法人等番号を申請書に書く）" : "");
        if (anyJoint) {
          add("shikibetsu", "遺言者（被相続人）の登記識別情報（権利証）", "提供できないときは、事前通知などの別の手続になります。登記所に確認してください");
          if (will.value.executor.enabled) add("shikkosha", "遺言執行者の資格を示す書類（遺言書で指定されたときは遺言書。家庭裁判所が選任したときは、選任の審判書の謄本）と、遺言執行者の印鑑証明書", "印鑑証明書は、発行から3か月以内のもの");
          else add("zeninin", "相続人全員の印鑑証明書（発行から3か月以内）と、相続人全員が遺言者の相続人であることが分かる戸籍謄本", "遺言執行者がいないときは、相続人全員が、登記の義務者になります");
        }
        if (docs.value.kyogisho && hasNormal) add("kyogisho", "遺産分割協議書（相続人全員の実印）と、相続人全員の印鑑証明書", "未成年者・成年被後見人がいるときは、下の特別代理人などの書類も");
        const allByExec = apps.length > 0 && apps.every((ap) => ap.byExecutor);
        if (apps.some((ap) => ap.byExecutor)) add("shikkosha2", "遺言執行者の資格を示す書類（遺言書で指定されたときは遺言書。家庭裁判所が選任したときは、選任の審判書の謄本）", "遺言執行者が申請するときの代理権限証明情報になります。相続登記では、遺言執行者は登記義務者ではないので、印鑑証明書は通常要りません（登記所に確認）");
        if (!allByExec && statuses.some((st) => st === "minor" || st === "ward")) {
          add("shikaku", "法定代理人の資格を示す書類（親権者：戸籍謄本／成年後見人：後見登記の登記事項証明書など）", "発行から3か月以内などの指定があることがあります。登記所に確認");
          if (heirs.some((h) => applicantInfo(h).repRole === "特別代理人")) add("tokubetsu", "特別代理人の選任審判書の謄本と、特別代理人の印鑑証明書", "遺産分割協議書に、署名押印をする特別代理人のもの");
        }
        if (statuses.some((st) => st === "curatee")) add("doui", "保佐人・補助人の同意を示す書類（同意書など）", "必要な書類は、登記所に確認してください");
        if (registration.value.agent && registration.value.agent.enabled) add("ininjo", "登記申請の委任状（このアプリで作成）", "");
        add("yuso", "郵送で申請するときは、書留郵便などで送り、返信用の封筒（還付書類・登記完了証の返送用）を同封", "登記識別情報の受取方法も決めておきます（窓口、または本人限定受取郵便）");
        return list;
      });
      // ------------------------------------------------------------
      // 遺言の入力と、確認（警告）
      // ------------------------------------------------------------
      const willKindOptions = Object.keys(WILL_KINDS).map((k) => ({ id: k, label: WILL_KINDS[k].label }));
      function willNeedsKenin() { return !!WILL_KINDS[will.value.kind].kenin; }
      function addLegatee(kind) { will.value.legatees.push(newLegatee(kind)); }
      function removeLegatee(i) {
        const l = will.value.legatees[i];
        if (!l) return;
        if (successorPatterns.value.some((pt) => pt.successors[l.id]) && !window.confirm("「" + (l.name || "受遺者") + "」を削除します。相続パターンの取得者からも外れます。よろしいですか？")) return;
        will.value.legatees.splice(i, 1);
        successorPatterns.value.forEach((pt) => { delete pt.successors[l.id]; delete pt.shares[l.id]; });
        delete registration.value.applicants[l.id];
      }
      // 相続パターンの「取得の根拠」を切り替える。遺贈にしたときは、相続人を外して、受遺者を取得者にする（あとで、チェックを直せる）
      function setPatternBasis(pt, basis) {
        const b = basis === "sozoku" || basis === "izo" ? basis : "";
        const before = pt.basis || "";
        pt.basis = b;
        const legs = will.value.legatees;
        if (b === "izo" && before !== "izo" && legs.length > 0) {
          estateUnits().forEach((u) => { pt.successors[u.id] = false; });
          legs.forEach((l) => { pt.successors[l.id] = true; });
        } else if (b !== "izo") {
          legs.forEach((l) => { pt.successors[l.id] = false; });
        }
      }
      // 遺留分がある相続人（配偶者・子・父母。兄弟姉妹にはない）
      function hasReserved(u) {
        if (u.id === "spouse") return true;
        return effectiveChildCount.value > 0 || effectiveParentCount.value > 0;
      }
      const willPatterns = computed(() => will.value.exists ? successorPatterns.value.filter((pt) => patternBasis(pt)) : []);
      const willWarnings = computed(() => {
        const w = will.value, out = [];
        if (!w.exists) return out;
        const warn = (text) => out.push({ level: "warn", text });
        const info = (text) => out.push({ level: "info", text });
        const wd = parseWareki(w.date), dd = parseWareki(deceased.value.death), kd = parseWareki(w.keninDate);
        if (!wd) warn("遺言書の日付が、入力されていません。");
        else if (dd && wd.getTime() > dd.getTime()) warn("遺言書の日付が、被相続人の死亡日より後になっています。日付を確かめてください。");
        if (WILL_KINDS[w.kind].kenin) {
          if (!kd) warn("この種類の遺言書は、家庭裁判所の検認が必要です。検認が済んだ日（検認済証明書の日付）を入力してください。まだ済んでいないときは、先に検認を申し立てます。");
          else if (dd && kd.getTime() < dd.getTime()) warn("検認が済んだ日が、被相続人の死亡日より前になっています。日付を確かめてください。");
          else if (wd && kd.getTime() < wd.getTime()) warn("検認が済んだ日が、遺言書の日付より前になっています。日付を確かめてください。");
        }
        if (w.executor.enabled && !(w.executor.name || "").trim()) warn("遺言執行者の氏名が、入力されていません。");
        const ei = executorInfo.value;
        if (ei.enabled) {
          const hasSozoku = willPatterns.value.some((pt) => patternBasis(pt) === "sozoku");
          if (w.executor.filing === "executor" && ei.before) warn("遺言書の日付が令和元年7月1日より前なので、遺言執行者は、「相続させる」旨の遺言の相続登記を申請できません（改正前の民法の取扱い）。取得する相続人が申請します。申請する人を「取得する相続人」に直してください。");
          else if (w.executor.filing === "executor" && ei.noPower) warn("遺言に、遺言執行者の権限を制限する定めがあるので、遺言執行者が相続登記を申請できるかは、遺言の文言によります。遺言書を確かめ、申請できないときは、申請する人を「取得する相続人」に直してください。");
          else if (w.executor.filing === "executor" && ei.unknownDate) warn("遺言書の日付が未入力です。令和元年7月1日より前の遺言では、遺言執行者は、相続登記を申請できません。日付を入力してください。");
          if (hasSozoku && w.executor.filing !== "executor" && ei.canSozoku) info("遺言執行者は、「相続させる」旨の遺言の相続登記を、法定代理人として、単独で申請できます（令和元年7月1日以後の遺言。民法1014条2項）。取得する相続人が自分で申請することもできます。遺言執行者が申請するときは、「申請する人」を「遺言執行者」にしてください。");
          if (hasSozoku && ei.before) info("遺言書の日付が令和元年7月1日より前なので、遺言執行者がいても、「相続させる」旨の遺言の相続登記は、取得する相続人が申請します（遺言執行者には、その登記を申請する権限がありません）。");
          if (w.executor.via === "appointed") info("家庭裁判所が選任した遺言執行者の資格は、選任の審判書の謄本で示します（遺言執行者の代理権限証明情報）。");
          if (registration.value.properties.some((pr) => pr.kind === "deposit")) info("預貯金は、遺言執行者がいると、相続人は払戻しなどができません（民法1013条）。「相続させる」旨の遺言の預貯金は、遺言執行者が、払戻しの請求と、その預貯金の全部が遺言の目的のときの解約の申入れができます（民法1014条3項）。");
        }
        const wp = willPatterns.value;
        if (wp.length === 0) info("遺言の内容（誰が、どの財産を取得するか）は、上部の「管理」の相続パターンで、「取得の根拠」を遺言にして入力します。");
        wp.forEach((pt) => {
          const acq = acquirersOf(pt), nm = "「" + pt.name + "」";
          if (acq.length === 0) warn(nm + "に、取得者が選ばれていません。");
          acq.filter(isLegatee).forEach((l) => {
            if (!(l.name || "").trim() || !(l.addr || "").trim()) warn(nm + "の受遺者「" + (l.name || "氏名未入力") + "」の、氏名と住所を入力してください。");
          });
          if (patternPropertyNames(pt).length === 0) info(nm + "に割り当てられた財産がありません（「相続財産」タブで、財産ごとに、このパターンを選びます）。");
          if (patternBasis(pt) === "izo" && acq.some(isLegatee) && !w.executor.enabled) info(nm + "は、相続人以外への遺贈です。遺言執行者がいないときは、相続人全員が、登記の義務者になります（全員の署名押印と印鑑証明書が必要です）。");
          const left = estateUnits().filter((u) => !isSuccessorIn(pt, u) && hasReserved(u));
          if (left.length > 0) info(nm + "では、取得しない相続人（" + left.map((u) => u.name || "未入力").join("、") + "）がいます。配偶者・子・父母には遺留分があり、遺言の内容によっては、遺留分侵害額請求（相続の開始と、侵害を知った時から1年、または相続開始から10年）がされることがあります。登記とは別の手続です。");
        });
        if (docs.value.kyogisho && registration.value.properties.length > 0 && kyogishoGroups.value.length === 0) info("すべての財産が遺言のとおりに取得されるので、遺産分割協議書に載せる財産がありません。遺言に書かれていない財産があるときは、その財産を、遺言によらないパターンに割り当てます。");
        return out;
      });
      const tokiChecklistTitle = computed(() => {
        const apps = applications.value;
        if (!apps.some((ap) => ap.mode)) return "集める書類のチェックリスト（遺言によらない相続の場合）";
        return apps.some((ap) => !ap.mode) ? "集める書類のチェックリスト（遺言による登記と、遺言によらない登記が混ざっています）" : "集める書類のチェックリスト（遺言による登記の場合）";
      });
      function toggleChecklist(key) {
        const c = registration.value.checklist = registration.value.checklist || {};
        if (c[key]) delete c[key]; else c[key] = true;
      }

      // 入力する価額が「被相続人の持分だけの価額」か（共有持分で、市区町村が持分ごとに価格を出している場合）
      function valueIsShareBasis(pr) { return pr.rightKind === "share" && pr.valueBasis === "share"; }
      function assessedLabel(pr) {
        const sb = valueIsShareBasis(pr);
        if (pr.valueSource === "authorized") return "登記所が認定する価額（" + (sb ? "被相続人の持分だけの価額" : "不動産全体の価額") + "・円）";
        if (pr.kind === "unit") return "固定資産税評価額（専有部分の建物" + (sb ? "・被相続人の持分だけの価額" : "") + "・円）";
        return "固定資産税評価額（" + (sb ? "被相続人の持分だけの価額" : "不動産全体の価額") + "・円）";
      }
      // 価額の出どころ: assessed=固定資産評価証明書に価格が載っている / authorized=価格がなく、登記所（登記官）が認定する
      //   （非課税の土地・評価額のない新築や増築の建物。登録免許税の課税標準は、固定資産課税台帳に価格がないとき登記官が認定する）
      // 評価額のない建物の目安 = 新築建物課税標準価格認定基準表の1平方メートルの単価 × 床面積 × 経年減価補正率（経過年数1年以上）。
      // 表は法務局ごとに違う。補正率の既定値は、令和5年総務省告示第385号による固定資産評価基準の改正後の表（松江地方法務局の令和6年度基準の例）。
      const DEPR_WOOD = [0.80,0.75,0.70,0.67,0.64,0.62,0.59,0.56,0.53,0.50,0.48,0.45,0.42,0.39,0.37,0.34,0.32,0.30,0.28,0.25,0.24,0.24,0.23,0.22,0.21,0.21];   // 1〜26年。27年以上は0.20
      const DEPR_NONWOOD = [0.9579,0.9309,0.9038,0.8803,0.8569,0.8335,0.8100,0.7866,0.7632,0.7397,0.7163,0.6929,0.6695,0.6460,0.6225,0.5992,0.5757,0.5523,0.5288,0.5054,0.4820,0.4585,0.4388,0.4189,0.3992,0.3794,0.3596,0.3398,0.3228,0.3059,0.2916,0.2774,0.2631,0.2488,0.2345,0.2294,0.2243,0.2191,0.2140,0.2089,0.2071,0.2053,0.2036,0.2018];   // 1〜44年。45年以上は0.2000
      function depreciationRate(structure, years) {
        const y = parseInt(years, 10);
        if (!(y >= 0)) return null;
        if (y < 1) return 1;                                  // 基準表の単価は、経過年数1年未満のもの
        const t = structure === "nonwood" ? DEPR_NONWOOD : DEPR_WOOD;
        return y <= t.length ? t[y - 1] : (structure === "nonwood" ? 0.2 : 0.2);
      }
      // 評価額のない建物の認定価額の目安（円未満切り捨て）。入力が足りないときは value=0
      function ninCalc(pr) {
        const c = pr.nin || {};
        const area = Math.round(parseFloat(String(c.floor || "").replace(/[,，\s]/g, "")) * 100) || 0;
        const unit = toInt(c.unit);
        const manual = parseFloat(c.rate);
        const rate = manual > 0 && manual <= 1 ? manual : depreciationRate(c.structure, c.years);
        if (area <= 0 || unit <= 0 || rate === null) return { value: 0, rate };
        const value = Number(BigInt(area) * BigInt(unit) * BigInt(Math.round(rate * 10000)) / 1000000n);
        return { value, rate };
      }
      // 計算できたら、評価額の欄に入れる（登記所の認定結果が分かれば、そのまま上書きしてよい）
      function syncAuthorized(pr) {
        if (pr.valueSource !== "authorized" || pr.kind !== "building") return;
        const r = ninCalc(pr);
        if (r.value > 0) pr.assessedValue = String(r.value);
      }
      // 移転する持分（holding）の価額。
      //   不動産全体の価額を入力したとき … 全体の価額 × 移転する持分
      //   持分だけの価額を入力したとき  … 入力した価額（被相続人の持分の価額）。数次相続の段階などで、移転する持分が
      //                                    被相続人の持分と違うときは、その割合で按分する
      function propertyValue(pr, holding) {
        let v = toInt(pr.assessedValue);
        if (pr.kind === "unit" && pr.hasSiteRight) v += toInt(pr.landRightValue);
        const own = pr.rightKind === "share" ? parseShare(pr.deceasedShare) : { n: 1, d: 1 };
        const h = holding !== undefined ? holding : own;
        if (!h) return 0;            // 持分が未入力・不正なら計算不能
        if (valueIsShareBasis(pr)) {
          if (!own) return 0;
          if (h.n * own.d !== own.n * h.d) v = Number(BigInt(v) * BigInt(h.n) * BigInt(own.d) / (BigInt(h.d) * BigInt(own.n)));
          return v;
        }
        if (h.n !== h.d) v = Math.floor(v * h.n / h.d);
        return v;
      }
      // ctxFn(pr) → { holding, dead }: holding=被相続人が持っていた割合、dead=亡くなった相続人の名義にする分の割合
      // 税率は、相続（相続人に対する遺贈を含む）が1000分の4、相続人以外への遺贈が1000分の20。
      // ctxFn(pr) → { holding, dead, other }: other＝相続人以外の受遺者が取得する割合（なければ null）。その分は、免税の対象にならない
      function calcRegistrationTax(properties, applyExemption, applicationDate, ctxFn) {
        let taxable = 0, taxableOther = 0, unknown = false;
        const exemptProps = [], clause1Props = [];
        properties.forEach((pr) => {
          const c = ctxFn ? ctxFn(pr) : { holding: undefined, dead: null, other: null };
          const v = propertyValue(pr, c.holding);
          if (v <= 0 || (c.other && c.other.unknown)) { unknown = true; return; }
          let vOther = 0;
          if (c.other && c.other.n > 0) vOther = Number(BigInt(v) * BigInt(c.other.n) / BigInt(c.other.d));
          taxableOther += vOther;
          const vHeir = v - vOther;
          if (vHeir <= 0) return;
          if (exemptionCheck(pr, v, applyExemption, applicationDate).applies) { exemptProps.push(pr); return; }
          let t = vHeir;
          if (c.dead && exemptionClause1(pr, applyExemption, applicationDate)) {
            t = Math.floor(vHeir * (c.dead.d - c.dead.n) / c.dead.d);
            clause1Props.push(pr);
          }
          taxable += t;
        });
        const heirBase = Math.floor(taxable / 1000) * 1000;
        let heirTax = Math.floor((heirBase * 4 / 1000) / 100) * 100;
        if (heirBase > 0 && heirTax < 1000) heirTax = 1000;
        const otherBase = Math.floor(taxableOther / 1000) * 1000;
        let otherTax = Math.floor((otherBase * 20 / 1000) / 100) * 100;
        if (otherBase > 0 && otherTax < 1000) otherTax = 1000;
        const base = heirBase + otherBase;
        return {
          base, tax: heirTax + otherTax, heirBase, heirTax, otherBase, otherTax, unknown, exemptProps, clause1Props,
          clause1: clause1Props.length > 0, clause2: exemptProps.length > 0,
          allExempt: base === 0 && !unknown && (exemptProps.length + clause1Props.length) > 0
        };
      }
      // 相続人以外の受遺者（遺贈）が取得する割合（登録免許税を、1000分の20で計算する分）。いなければ null
      function nonHeirFraction(sp) {
        let n = 0, d = 1, any = false;
        for (const o of sp.owners) {
          if (!isLegatee(o)) continue;
          any = true;
          const sh = sp.shares[o.id];
          if (!sh) return { n: 0, d: 1, unknown: true };
          n = n * sh.d + sh.n * d; d = d * sh.d;
          const g = gcd(n, d); n /= g; d /= g;
        }
        return any ? { n, d } : null;
      }
      function propertyTaxLine(pr, holding) {
        const base = toInt(pr.assessedValue);
        if (base <= 0) return "";
        let total = base, text = yen(base) + "円";
        if (pr.kind === "unit" && pr.hasSiteRight) {
          const l = toInt(pr.landRightValue);
          total = base + l;
          text = "建物 " + yen(base) + "円 + 敷地権 " + yen(l) + "円 = " + yen(total) + "円";
        }
        const h = holding !== undefined ? holding : (pr.rightKind === "share" ? parseShare(pr.deceasedShare) : { n: 1, d: 1 });
        if (valueIsShareBasis(pr)) {
          const own = parseShare(pr.deceasedShare);
          text = "持分の価額 " + text;
          if (h === null || own === null) text += "（被相続人の持分が未入力）";
          else if (h.n * own.d !== own.n * h.d) text += " × 移転する持分" + zen(h.d) + "分の" + zen(h.n) + "（被相続人の持分" + zen(own.d) + "分の" + zen(own.n) + "に対する割合）= " + yen(propertyValue(pr, h)) + "円";
          return text;
        }
        if (h === null) text += " × 被相続人の持分（未入力）";
        else if (h.n !== h.d) text += " × 持分" + zen(h.d) + "分の" + zen(h.n) + " = " + yen(propertyValue(pr, h)) + "円";
        return text;
      }
      // 不動産の種類: land=土地, building=建物, unit=区分建物（マンション等の専有部分）
      // 相続財産（不動産・預貯金・その他）は1つの一覧に一元化する。
      // 不動産（土地・建物・区分建物）は、遺産分割協議書と登記申請書の両方に使い、
      // 預貯金・その他は遺産分割協議書にだけ載る。
      // 配偶者居住権（民法1028条以下。令和2年4月1日以後に始まった相続）。建物の財産ごとの設定
      //   term: life=配偶者の終身の間 / years=年数  special: 第三者に使用・収益をさせられる特約
      //   timing: same=相続登記と同時に（連件で）申請 / later=相続登記が済んでから、別に申請（相続登記と切り離す）
      function defaultSpouseRight() {
        return { enabled: false, term: "life", years: "", special: false, timing: "later", cause: "bunkatsu", causeDate: "令和〇年〇月〇日", contractDate: "令和〇年〇月〇日", resided: false };
      }
      function newAsset(kind, office, otherKind) {
        return {
          id: "prop_" + Math.random().toString(36).slice(2, 8),
          kind: kind || "land", office: office || "", coOwners: [],
          decReg: { addr: "", name: "", rank: "" },   // 登記簿に載っている被相続人（所有者）の住所・氏名と、甲区の順位番号。最後の住所・氏名と違うときだけ入力する
          regKind: "",            // 登記の種類: ""=相続登記（ふつう） / "seisei"=所有権更正（法定相続分で相続登記をしたあと。例外の手続）
          seiseiRank: "",         // 所有権更正のとき: 法定相続分で登記したときの、甲区の順位番号
          number: "", location: "", lotNo: "", category: "", structure: "", area: "",
          assessedValue: "", patternId: activePatternId.value,
          rightKind: "full",      // full=所有権全部 / share=共有持分（被相続人が共有者の1人だった場合）
          deceasedShare: "",      // 被相続人の持分（例 1/2）
          spouseRight: defaultSpouseRight(),   // 配偶者居住権（建物・区分建物だけ）
          hozon: { on: false },   // 建物に所有権の登記がない（表題登記だけ）。onなら、先に所有権保存登記が必要
          valueSource: "assessed", nin: { structure: "wood", floor: "", unit: "", years: "", rate: "" },   // 価額の出どころ（assessed=評価証明書 / authorized=登記所が認定）と、評価額のない建物の計算の入力
          valueBasis: "whole",    // 共有持分のときの、入力する価額の基準: whole=不動産全体の価額 / share=被相続人の持分だけの価額
          // 区分建物
          buildingName: "", unitName: "", hasSiteRight: true, landRightValue: "",
          siteRights: kind === "unit" ? [{ symbol: "1", location: "", lotNo: "", category: "宅地", area: "", right: "所有権", ratio: "" }] : [],
          assetName: "",          // 預貯金・その他（それ以外）の財産の内容
          bankName: "", bankBranch: "", bankType: "普通預金", bankNo: "",   // 預貯金: 金融機関名・支店名・預金の種類・口座番号（遺言書の財産目録などに出す）
          // その他の財産の種類: stock=株式 / car=自動車 / other=それ以外
          otherKind: kind === "other" ? (otherKind || "other") : "",
          stockIssuer: "", stockCount: "", stockInstitution: "",        // 株式: 銘柄（会社名）・株数・預けている証券会社など
          carName: "", carRegNo: "", carVin: "",                        // 自動車: 車名・登録番号・車台番号
          postal: ""                                                     // 不動産の所在地の郵便番号（都道府県の選択に使う）
        };
      }
      // 読み込んだ財産に、足りない項目（その他の財産の種類など）を補う
      function fixAsset(pr) {
        if (!pr || typeof pr !== "object") return null;
        if (pr.kind === "other" && !pr.otherKind) pr.otherKind = "other";
        const d = { stockIssuer: "", stockCount: "", stockInstitution: "", carName: "", carRegNo: "", carVin: "", postal: "", bankName: "", bankBranch: "", bankType: "普通預金", bankNo: "" };
        Object.keys(d).forEach((k) => { if (pr[k] === undefined) pr[k] = d[k]; });
        if (!Array.isArray(pr.coOwners)) pr.coOwners = [];      // すでに共有者として登記されている相続人 [{ id, rank }]
        pr.decReg = Object.assign({ addr: "", name: "", rank: "" }, pr.decReg && typeof pr.decReg === "object" ? pr.decReg : {});
        ["addr", "name", "rank"].forEach((k) => { if (typeof pr.decReg[k] !== "string") pr.decReg[k] = ""; });
        if (pr.otherKind === undefined) pr.otherKind = "";
        if (pr.valueBasis !== "share") pr.valueBasis = "whole";
        if (pr.valueSource !== "authorized") pr.valueSource = "assessed";
        pr.hozon = { on: !!(pr.hozon && pr.hozon.on) };
        pr.nin = Object.assign({ structure: "wood", floor: "", unit: "", years: "", rate: "" }, pr.nin && typeof pr.nin === "object" ? pr.nin : {});
        pr.spouseRight = Object.assign(defaultSpouseRight(), pr.spouseRight && typeof pr.spouseRight === "object" ? pr.spouseRight : {});      // 古いファイルは、不動産全体の価額
        return pr;
      }
      const REAL_ESTATE_KINDS = ["land", "building", "unit"];
      function isRealEstate(pr) { return REAL_ESTATE_KINDS.includes(pr.kind); }
      // ------------------------------------------------------------
      // 不動産の所在地: 都道府県のプルダウン・郵便番号との連動
      // ------------------------------------------------------------
      const Offices = window.AppModules.Offices;
      const prefRegions = Offices.REGIONS;
      function prefOf(pr) { return Offices.detectPref(pr.location); }
      // 所在・住所の文字列を作る部品は js/addressTools.js（郵便番号から、都道府県・市区町村・字名まで入れる。通信しない）
      const AT = window.AppModules.AddressTools;
      const canonicalCity = AT.canonicalCity;
      // 所在の先頭の都道府県を、選んだものに替える（外すときは、都道府県だけを取る）
      function setPref(pr, name) { pr.location = AT.setPref(pr.location, name); }
      // 所在の先頭の市区町村（プルダウンの値）。なければ ""
      function muniOf(pr) { const pf = prefOf(pr); return pf ? Offices.municipalityOf(pf, pr.location).text : ""; }
      function muniGroups(pr) { return Offices.municipalityGroups(prefOf(pr)); }
      // 所在のうち、都道府県・市区町村より後（字名・町名など）。入力欄には、これだけを出す（都道府県・市区町村は、プルダウンで見えているので、重ねて出さない）
      function townOf(pr) {
        const pf = prefOf(pr);
        if (!pf) return pr.location || "";
        const rest = Offices.afterPref(pr.location).replace(/^\s+/, "");
        const cur = Offices.municipalityOf(pf, rest);
        return cur.len ? rest.slice(cur.len) : rest.replace(/^〇(市|区|町|村|郡)?/, "");
      }
      // 被相続人の死亡の書き方: 「日付で入力」か「戸籍の記載どおり（推定・範囲・不詳）」のどちらか（deceased.deathMode。空は、日付）
      const deathMode = computed({
        get: () => (deceased.value.deathMode === "text" || !!String(deceased.value.deathText || "").trim()) ? "text" : "date",
        set: (v) => {
          deceased.value.deathMode = v === "text" ? "text" : "";
          if (v !== "text") deceased.value.deathText = "";
        }
      });
      function setTown(pr, v) {
        v = String(v || "");
        if (!prefOf(pr) || Offices.detectPref(v)) { pr.location = v; return; }   // 都道府県が未選択、または、貼り付けで、都道府県から入れたときは、そのまま全体にする
        pr.location = prefOf(pr) + muniOf(pr) + v;
      }
      function townLabel(pr) {
        const base = pr.kind === "unit" ? "一棟の建物の所在" : "所在";
        return base + (muniOf(pr) ? "（市区町村より後）" : (prefOf(pr) ? "（都道府県より後）" : ""));
      }
      // 市区町村を選ぶ（所在の、都道府県のあとの市区町村を替える。見本の「〇市」は外す）
      function setMunicipality(pr, text) {
        const pf = prefOf(pr);
        if (!pf) return;
        let rest = Offices.afterPref(pr.location).replace(/^\s+/, "");
        const cur = Offices.municipalityOf(pf, rest);
        if (cur.len) rest = rest.slice(cur.len);
        else rest = rest.replace(/^〇(市|区|町|村|郡)?/, "");
        pr.location = pf + (text || "") + rest;
      }
      // 郵便番号を入力すると、都道府県・市区町村・字名を、所在に自動で入れる
      function onPostalInput(pr, ev) {
        pr.postal = Offices.formatPostal(ev.target.value);
        ev.target.value = pr.postal;
        pr.location = AT.fillFromPostal(pr.location, pr.postal);
      }
      // 以前に入力した住所（被相続人 → 相続人 → 代理人 の順。重複と、見本のままの住所は除く）。住所の入力欄の「複写」で選べる
      const knownAddresses = computed(() => {
        const out = [];
        const add = (t) => { const a = String(t || "").trim(); if (a && !/^〇/.test(a) && !out.includes(a)) out.push(a); };
        add(deceased.value.lastAddr);
        const walk = (p) => { if (!p) return; add(p.addr); (p.substitutes || []).forEach(walk); };
        walk(spouse.value); children.value.forEach(walk); siblings.value.forEach(walk); parents.value.forEach(walk);
        add(creator.value.agentAddr); add(registration.value.agent.address);
        Object.keys(registration.value.applicants || {}).forEach((k) => add((registration.value.applicants[k] || {}).repAddr));
        // 都道府県の順（北海道 → 沖縄県）に並べる。同じ都道府県は、入力した順のまま。都道府県が分からない住所（海外など）は、最後
        const order = (Offices.PREFECTURES || []);
        const rank = (s) => { const pf = Offices.detectPref(s); const i = pf ? order.indexOf(pf) : -1; return i < 0 ? 999 : i; };
        return out.map((s, i) => ({ s, i, k: rank(s) })).sort((x, y) => x.k - y.k || x.i - y.i).map((x) => x.s);
      });
      provide("knownAddresses", knownAddresses);
      // すでに入力されている住所・本籍・他の財産の所在から、都道府県を、先に出す
      const prefPriority = computed(() => {
        const found = [];
        const add = (t) => { const p = Offices.detectPref(t); if (p && !found.includes(p)) found.push(p); };
        add(deceased.value.lastAddr); add(deceased.value.lastHoseki);
        const walk = (p) => { if (!p) return; add(p.addr); (p.substitutes || []).forEach(walk); };
        walk(spouse.value); children.value.forEach(walk); siblings.value.forEach(walk); parents.value.forEach(walk);
        registration.value.properties.forEach((q) => { if (isRealEstate(q)) add(q.location); });
        return found;
      });
      // 申出先の登記所を調べる住所（「申出先登記所の種別」に合わせる）
      const filingOfficeAddress = computed(() => {
        const b = filing.value.officeBasis;
        if (b === "honseki") return deceased.value.lastHoseki;
        if (b === "lastAddress") return deceased.value.lastAddr;
        if (b === "applicantAddress") return applicantPerson.value ? applicantPerson.value.addr : "";
        if (b === "realEstate") { const q = registration.value.properties.find((x) => isRealEstate(x) && x.location); return q ? q.location : ""; }
        return "";
      });
      function assetKindLabel(pr) {
        if (pr.kind === "other") return { stock: "株式", car: "自動車" }[pr.otherKind] || "その他の財産";
        return { land: "土地", building: "建物", unit: "区分建物", deposit: "預貯金" }[pr.kind] || "財産";
      }
      // 不動産以外の財産の内容（一覧・遺産分割協議書に出す文章）
      function assetSummary(pr) {
        if (pr.kind === "other" && pr.otherKind === "stock") {
          const n = (pr.stockCount || "").toString().trim();
          const base = (pr.stockIssuer || "").trim();
          return (base ? base : "") + (n ? (base ? "　" : "") + n + "株" : "")
            + ((pr.stockInstitution || "").trim() ? "（" + pr.stockInstitution.trim() + "に預けているもの）" : "");
        }
        if (pr.kind === "car") return "";
        if (pr.kind === "deposit" && ((pr.bankName || "").trim() || (pr.bankNo || "").trim())) {
          const bk = ((pr.bankName || "").trim() + (pr.bankBranch ? (pr.bankName ? " " : "") + pr.bankBranch.trim() : "")).trim();
          return [bk, (pr.bankType || "").trim(), (pr.bankNo || "").trim() ? "口座番号 " + pr.bankNo.trim() : "", (pr.assetName || "").trim()].filter(Boolean).join("　");
        }
        if (pr.kind === "other" && pr.otherKind === "car") {
          const reg = (pr.carRegNo || "").trim(), vin = (pr.carVin || "").trim();
          const det = [reg ? "登録番号 " + reg : "", vin ? "車台番号 " + vin : ""].filter(Boolean).join("、");
          return ((pr.carName || "").trim()) + (det ? "（" + det + "）" : "");
        }
        return (pr.assetName || "").trim();
      }
      function addProperty(kind, otherKind, openIt) {
        const list = registration.value.properties;
        const pr = newAsset(kind, "", otherKind);
        list.push(pr);
        if (openIt) { openProps[pr.id] = true; nextTick(() => revealProperty(pr.id)); }
      }
      // ------------------------------------------------------------
      // 相続財産のカードの開閉（画面だけの状態。保存はしない）。閉じているときは、見出しに所在だけを出す
      // ------------------------------------------------------------
      const openProps = reactive({});
      function isPropOpen(pr) { return !!openProps[pr.id]; }
      function toggleProp(pr) { openProps[pr.id] = !openProps[pr.id]; }
      function setAllProps(open) { registration.value.properties.forEach((q) => { openProps[q.id] = !!open; }); }
      // 見出し（閉じているときも出る）。不動産は所在だけ。ほかの財産は内容
      function propHeading(pr) {
        const t = isRealEstate(pr) ? (pr.location || "").trim() : assetSummary(pr);
        return t || (isRealEstate(pr) ? "（所在を入力してください）" : "（内容を入力してください）");
      }
      // 追加したカードへ移り、最初の入力欄にカーソルを置く
      function revealProperty(id) {
        const el = document.getElementById("prop-" + id);
        if (!el) return;
        try { el.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (e) { /* 無視 */ }
        const inp = el.querySelector("input[type=text]");
        if (inp) { try { inp.focus({ preventScroll: true }); } catch (e) { /* 無視 */ } }
      }
      // 狭い画面では、追加ボタンの代わりに、種類を選ぶプルダウンを使う
      function addFromSelect(ev) {
        const v = ev.target.value; ev.target.value = "";
        if (!v) return;
        const a = v.split(":");
        addProperty(a[0], a[1] || undefined, true);
      }
      // 画面上部に固定されたナビの高さ（財産を追加するボタンを、その下に固定するため）
      // ブラウザの自動入力（保存済みの氏名・住所の候補）が、被相続人・相続人など、本人以外の入力欄に出ないようにする。
      // 入力欄は、状況で増減するので、描き直しのたびに、まだ指定のない欄にだけ付ける（値の入力には影響しない）
      function quietAutofill() {
        try {
          const root = document.getElementById("app"); if (!root) return;
          root.querySelectorAll("input:not([autocomplete]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea:not([autocomplete])").forEach((el) => el.setAttribute("autocomplete", "off"));
        } catch (e) { /* 無視 */ }
      }
      function measureNavHeight() {
        const nav = document.querySelector(".nav-bar");
        if (!nav) return;
        // 幅の狭い画面では、.nav-bar は箱を持たず（display: contents）、入力タブの行だけが固定される。そのときは、その行の高さ
        let el = nav;
        try { if (window.getComputedStyle(nav).display === "contents") el = document.querySelector(".nav-bar > .input-tabs"); } catch (e) { /* 無視 */ }
        document.documentElement.style.setProperty("--nav-h", (el ? el.offsetHeight : 0) + "px");
      }
      // 財産の種類に合うデモだけを選べるようにする（土地を追加したのに、建物のデモが出ないように）
      function assetDemosFor(pr) {
        const out = [];
        AssetDemos.forEach((d, idx) => {
          if (d.kind !== pr.kind) return;
          if (pr.kind === "other" && (d.otherKind || "other") !== (pr.otherKind || "other")) return;
          out.push({ idx, label: d.label });
        });
        return out;
      }
      // 財産のデモ入力（種類も含めて入れ替える。id と相続パターンは保つ）
      function applyAssetDemo(pr, idx) {
        const d = AssetDemos[Number(idx)];
        if (!d || d.kind !== pr.kind) return;         // 種類が違うデモは入れない
        const keep = { id: pr.id, patternId: pr.patternId };
        const fresh = newAsset(d.kind, d.office || pr.office || "", d.otherKind);
        Object.keys(pr).forEach((k) => { delete pr[k]; });
        Object.assign(pr, fresh, JSON.parse(JSON.stringify(d.fields || {})), keep);
      }
      function removeProperty(i) { registration.value.properties.splice(i, 1); }
      function addSiteRight(pr) {
        pr.siteRights.push({ symbol: String(pr.siteRights.length + 1), location: "", lotNo: "", category: "宅地", area: "", right: "所有権", ratio: "" });
      }
      function removeSiteRight(pr, i) { pr.siteRights.splice(i, 1); }
      // 申請人（取得者）の追加情報（氏名ふりがな・国籍等・メールアドレス・住民票コード）
      function defaultApplicant() {
        return { kana: "", email: "なし", nationality: "日本", juminCode: "", status: "none", repRole: "親権者", repName: "", repAddr: "", rep2Name: "", rep2Addr: "",
          abroad: false, contactKind: "home", contactName: "", contactAddr: "", contactOfficeName: "",   // 海外に住所がある人: 国内連絡先事項（令和6年4月1日以後の所有権の登記の申請）
          romaji: "" };                                                                                  // 外国人: ローマ字氏名（同上）
      }
      // ------------------------------------------------------------
      // 共有者である相続人の住所変更（更正）登記
      //   被相続人の共有持分を相続する不動産に、相続人のうち、すでに共有者として登記されている人がいて、その人の住所が登記簿と違うとき、
      //   登記名義人住所変更（引っ越したとき）または住所更正（登記の住所が誤っていたとき）の登記を、相続登記より先に、続けて申請する。
      //   相続人が単独で所有する不動産（相続の対象ではない不動産）は、扱わない。
      // ------------------------------------------------------------
      // 共有者として登記されている人にできる相続人（生存している人）
      const jushoCandidates = computed(() => listHeirs()
        .filter((h) => (h.name || "").trim() && deathKind(h) !== "after")
        .map((h) => ({ id: String(h.id), person: h, label: (h.role ? h.role + "　" : "") + h.name })));
      function coOwnerEntry(pr, id) { return (pr.coOwners || []).find((c) => String(c.id) === String(id)) || null; }
      function toggleCoOwner(pr, id, on) {
        if (!Array.isArray(pr.coOwners)) pr.coOwners = [];
        const has = coOwnerEntry(pr, id);
        if (on && !has) pr.coOwners.push({ id: String(id), rank: "" });
        if (!on && has) pr.coOwners.splice(pr.coOwners.indexOf(has), 1);
      }
      function setCoOwnerRank(pr, id, v) { const c = coOwnerEntry(pr, id); if (c) c.rank = v; }
      function addrChangeInfo(person) {
        return Object.assign({ kind: "change", moveDate: "", cause: "錯誤" }, registration.value.addrChanges[person.id]);   // moveDate: 住所を移した日（元号つき。昔のことも多いので、令和に限らない）
      }
      function setAddrChangeField(person, field, value) {
        registration.value.addrChanges[person.id] = Object.assign(addrChangeInfo(person), { [field]: value });
      }
      // 共有者として登記されている相続人（住所変更・更正の対象）。入力画面の一覧用
      const jushoPeople = computed(() => {
        const seen = {}, out = [];
        registration.value.properties.forEach((pr) => {
          if (!isRealEstate(pr) || pr.rightKind !== "share") return;
          (pr.coOwners || []).forEach((c) => {
            const cand = jushoCandidates.value.find((x) => x.id === String(c.id));
            if (cand && !seen[cand.id]) { seen[cand.id] = true; out.push(cand); }
          });
        });
        return out;
      });
      // 住所変更（更正）登記申請書の単位 = (登記名義人 × 管轄登記所 × 変更か更正か × 順位番号 × 原因)
      const jushoApplications = computed(() => {
        if (!docs.value.toki || !docs.value.jusho) return [];
        const groups = [], index = {};
        registration.value.properties.forEach((pr) => {
          if (!isRealEstate(pr) || pr.rightKind !== "share") return;
          (pr.coOwners || []).forEach((c) => {
            const cand = jushoCandidates.value.find((x) => x.id === String(c.id));
            if (!cand) return;
            const info = addrChangeInfo(cand.person);
            const office = (pr.office || "").trim();
            const rank = String(c.rank || "").trim().replace(/番$/, "");
            const cause = info.kind === "correct" ? (info.cause || "錯誤") : ((info.moveDate || "令和〇年〇月〇日") + "住所移転");
            const key = [cand.id, office, info.kind, rank, cause].join("@");
            if (!index[key]) { index[key] = { key, person: cand.person, kind: info.kind, office, rank, cause, properties: [] }; groups.push(index[key]); }
            index[key].properties.push(pr);
          });
        });
        const order = (g) => jushoCandidates.value.findIndex((x) => x.id === String(g.person.id));
        groups.sort((a, b) => order(a) - order(b));
        return groups.map((g) => Object.assign(g, {
          purpose: (g.rank || "〇") + "番登記名義人住所" + (g.kind === "correct" ? "更正" : "変更"),
          afterLabel: g.kind === "correct" ? "更正後の事項" : "変更後の事項",
          tax: g.properties.length * 1000         // 付記登記: 不動産1個につき1,000円
        }));
      });
      // ------------------------------------------------------------
      // 遺言執行者の権限（民法1007条〜1021条。令和元年7月1日施行の改正）
      // ------------------------------------------------------------
      //  ・遺言執行者は、遺言の内容を実現するため、相続財産の管理その他、遺言の執行に必要な一切の行為をする権利義務がある（1012条1項）。
      //  ・遺言執行者がいるときは、遺贈の履行は、遺言執行者だけができる（1012条2項）。相続人は、遺言の執行を妨げる行為ができない（1013条）。
      //  ・「相続させる」旨の遺言（特定財産承継遺言）では、遺言執行者は、相続人が対抗要件（登記）を備えるために必要な行為ができる（1014条2項）。
      //    不動産では、遺言執行者が、単独で、法定代理人として、相続登記を申請できる（法務省民二第68号）。相続人が単独で申請できることも変わらない。
      //    ただし、この規定は、令和元年7月1日より前にされた遺言には、適用されない（改正法附則8条2項）。
      //  ・遺言に、別段の意思表示（遺言執行者の権限の制限など）があるときは、その意思に従う（1014条4項）。
      const EXECUTOR_LAW_DATE = new Date(2019, 6, 1);   // 令和元年7月1日
      const executorInfo = computed(() => {
        const w = will.value, ex = w.executor;
        const enabled = !!(w.exists && ex.enabled);
        const wd = parseWareki(w.date);
        const before = !!wd && wd.getTime() < EXECUTOR_LAW_DATE.getTime();     // 令和元年7月1日より前にされた遺言
        const canSozoku = enabled && !before && !ex.noPower;                   // 遺言執行者が、相続登記を申請できる
        return { enabled, before, unknownDate: !wd, noPower: !!ex.noPower, canSozoku, byExecutor: canSozoku && ex.filing === "executor" };
      });
      // 手引き（上部の「？」）の、指定した節を開く
      function openGuide(cat, sectionId) {
        helpCat.value = cat; helpItem.value = 0; tipsOpen.value = true;
        const s = (guide.sections || []).find((x) => x.id === sectionId);
        const idx = s ? helpThemes.value.findIndex((t) => t.name === s.title) : -1;
        helpTheme.value = idx >= 0 ? idx : 0;
      }

      // ------------------------------------------------------------
      // 被相続人名義の住所・氏名の変更（更正）登記
      // ------------------------------------------------------------
      //  登記簿に載っている被相続人（所有者）の住所・氏名が、亡くなった時の住所・氏名と違うとき。
      //  ・相続登記（「相続させる」旨の遺言を含む）では、変更登記を省略できる。ただし、同一人であることを示す書類（除票・戸籍の附票・戸籍）が要る
      //    （法務局の記載例の注、津地方法務局の案内）。
      //  ・遺贈の登記では、遺言者が登記義務者になり、申請情報の義務者の住所・氏名が登記記録と合わないと却下されるので（不動産登記法25条7号）、先に変更登記が要る。
      //  ・亡くなった登記名義人の変更登記は、相続人（一般承継人）が申請できる（同法62条）。
      function defaultDecChange() {
        return { addrKind: "change", addrCause: "move", moveDate: "", addrCorrCause: "錯誤", nameKind: "change", nameDate: "", nameCorrCause: "錯誤", applicant: "" };
      }
      const DEC_ADDR_CAUSES = { move: "住所移転", hyoji: "住居表示実施", gyosei: "行政区画変更" };
      // 比較用に、書き方の違い（全角半角・空白・「丁目」「番地」「号」とハイフン）をならす
      //   登記簿は「三丁目」のように漢数字、住民票は「3丁目」のように算用数字で書くことがあるので、漢数字も算用数字にそろえる（両方に同じ変換をするので、地名の漢数字は、そのままでも比べられる）
      function kanjiNumToArabic(str) {
        const D = { "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
        return String(str).replace(/[〇一二三四五六七八九十百]+/g, (m) => {
          if (!/[十百]/.test(m)) return m.split("").map((c) => D[c]).join("");
          let total = 0, cur = 0;
          m.split("").forEach((c) => {
            if (c === "百") { total += (cur || 1) * 100; cur = 0; }
            else if (c === "十") { total += (cur || 1) * 10; cur = 0; }
            else cur = D[c];
          });
          return String(total + cur);
        });
      }
      function normAddrKey(str) {
        return kanjiNumToArabic(String(str == null ? "" : str).normalize("NFKC")).replace(/[\s　]+/g, "").replace(/[‐‑–—−ー－―]/g, "-").replace(/丁目|番地|番|号/g, "-").replace(/-+/g, "-").replace(/-$/, "");
      }
      function normNameKey(str) { return String(str == null ? "" : str).normalize("NFKC").replace(/[\s　]+/g, ""); }
      function propShortName(pr) { return ((pr.location || "") + " " + (pr.lotNo || "")).trim() || "不動産"; }
      // 不動産ごとの判定: none=未入力 / same=同じ / omit=相続登記なので省略できる（同一性を示す書類は要る）/ required=遺贈なので先に変更登記が要る
      function decRegInfo(pr) {
        const out = { entered: false, addrDiff: false, nameDiff: false, state: "none", basis: "" };
        if (!pr || !isRealEstate(pr)) return out;
        const dr = pr.decReg || {};
        const regAddr = String(dr.addr || "").trim(), regName = String(dr.name || "").trim();
        out.entered = !!(regAddr || regName);
        if (!out.entered) return out;
        const lastAddr = String(deceased.value.lastAddr || "").trim(), nm = String(deceased.value.name || "").trim();
        const ph = (x) => /[〇○◯]/.test(x);        // 〇県〇市… のように、まだ入力していない住所は、比べない
        out.addrDiff = !!regAddr && !!lastAddr && !ph(regAddr) && !ph(lastAddr) && normAddrKey(regAddr) !== normAddrKey(lastAddr);
        out.nameDiff = !!regName && !!nm && normNameKey(regName) !== normNameKey(nm);
        if (!out.addrDiff && !out.nameDiff) {
          const comparable = (!regAddr || (!!lastAddr && !ph(regAddr) && !ph(lastAddr))) && (!regName || !!nm);
          out.state = comparable ? "same" : "unknown";
          return out;
        }
        out.basis = patternBasis(patternFor(pr));
        out.state = out.basis === "izo" ? "required" : "omit";
        return out;
      }
      function decRegMessage(pr) {
        const i = decRegInfo(pr);
        if (!i.entered) return null;
        if (i.state === "unknown") return { level: "info", text: "被相続人の最後の住所・氏名（「被相続人・相続人」タブ）を入力すると、登記簿のものと比べて判定します。" };
        if (i.state === "same") return { level: "ok", text: "最後の住所・氏名と同じです。変更（更正）登記は要りません。" };
        const what = [i.addrDiff ? "住所" : "", i.nameDiff ? "氏名" : ""].filter(Boolean).join("・");
        if (i.state === "required") return { level: "warn", text: "登記簿の" + what + "が、被相続人の最後の" + what + "と違います。遺贈の登記では、遺言者が登記の義務者になり、申請書の義務者の" + what + "が登記簿と合わないと却下されるので、先に、被相続人名義の変更（更正）登記が必要です。「作成する書類」の登記申請書の下で、被相続人名義の住所・氏名の変更（更正）登記申請書にチェックを入れてください。" };
        return { level: "info", text: "登記簿の" + what + "が、被相続人の最後の" + what + "と違います。相続登記（「相続させる」旨の遺言を含む）では、被相続人名義の変更登記を省略できます。そのかわり、同一人であることが分かる書類（住民票の除票・戸籍の附票・戸籍など）を添付します。先に変更登記もしておきたいときは、「作成する書類」でチェックを入れてください。" };
      }
      // 入力画面の要約（作成する書類・申請情報タブ用）
      const decRegSummary = computed(() => {
        const sum = { addr: 0, name: 0, required: 0, omit: 0, total: 0 };
        registration.value.properties.forEach((pr) => {
          const i = decRegInfo(pr);
          if (!i.addrDiff && !i.nameDiff) return;
          sum.total++;
          if (i.addrDiff) sum.addr++;
          if (i.nameDiff) sum.name++;
          if (i.state === "required") sum.required++; else sum.omit++;
        });
        return sum;
      });
      // 申請人にできる人: 相続人（生存している人）と、遺言執行者
      const decApplicantOptions = computed(() => {
        const list = jushoCandidates.value.map((c) => ({ id: "heir:" + c.id, label: "相続人　" + c.label }));
        if (executorInfo.value.enabled) list.push({ id: "executor", label: "遺言執行者　" + ((will.value.executor.name || "").trim() || "（氏名未入力）") });
        return list;
      });
      function decApplicantFor(properties) {
        const ch = registration.value.decChange || defaultDecChange();
        if (ch.applicant === "executor" && executorInfo.value.enabled) return { kind: "executor", name: will.value.executor.name || "", addr: will.value.executor.address || "" };
        const wantId = String(ch.applicant || "").replace(/^heir:/, "");
        let cand = wantId ? jushoCandidates.value.find((c) => c.id === wantId) : null;
        if (!cand) {
          const acq = properties.length ? acquirersOf(patternFor(properties[0])) : [];
          cand = jushoCandidates.value.find((c) => acq.some((a) => String(a.id) === c.id)) || jushoCandidates.value[0] || null;
        }
        return cand ? { kind: "heir", name: cand.person.name || "", addr: cand.person.addr || "" } : { kind: "heir", name: "", addr: "" };
      }
      // 被相続人名義の変更（更正）登記申請書の単位 = (管轄登記所 × 順位番号 × 変更か更正か × 住所・氏名)
      //  変更と更正は、別の申請書。住所と氏名は、同じ種類なら1通（「住所氏名変更」）にまとめる
      // ------------------------------------------------------------
      // 所有権保存登記（建物表題登記だけがされ、所有権の登記がない建物を相続したとき）
      // ------------------------------------------------------------
      //  ・所有権の登記がない建物は、相続による所有権の移転の登記ができない。先に、所有権の保存の登記が要る。
      //  ・表題部所有者（被相続人）の相続人は、自分の名義で、直接、保存登記を申請できる（不動産登記法74条1項1号）。
      //    被相続人の名義で保存してから、相続登記をすることもできる（このアプリは、両方を作る）。
      //  ・登録免許税は、不動産の価額の1000分の4（登録免許税法 別表第一）。課税価格・登録免許税額を空欄で出し、補正で納付してもよい。
      const HOZON_RATE = 4;
      function hozonModeOf() { const h = registration.value.hozon; return h && h.mode === "deceased" ? "deceased" : "heir"; }
      function isHozon(pr) { return !!(pr && pr.hozon && pr.hozon.on) && (pr.kind === "building" || pr.kind === "unit"); }
      function setHozon(pr, on) { pr.hozon = { on: !!on }; }
      // 相続人名義で直接保存するときは、相続登記（所有権移転）の申請書から外す
      function skipHozonProps(g) {
        if (hozonModeOf() !== "heir") return g;
        const keep = g.properties.filter((pr) => !isHozon(pr));
        return keep.length === g.properties.length ? g : Object.assign({}, g, { properties: keep });
      }
      const hozonApplications = computed(() => {
        if (!docs.value.toki || !docs.value.hozon) return [];
        const hz = Object.assign({ mode: "heir", blank: false }, registration.value.hozon);
        return groupProperties(true).map((g) => {
          const props = g.properties.filter(isHozon);
          if (props.length === 0) return null;
          const owners = g.vp.owners.filter((o) => deathKind(o) !== "after");
          // 保存の登記は、建物全体（共有なら、共有者全員の名義）の登記。課税価格は、建物全体の価額。
          // 入力した価額が、被相続人の持分だけの価額のときは、持分の割合で割り戻した目安にする。
          const whole = props.map((pr) => {
            const v = toInt(pr.assessedValue);
            if (v <= 0) return { v: 0, est: false };
            if (!valueIsShareBasis(pr)) return { v, est: false };
            const sh = parseShare(pr.deceasedShare);
            return sh && sh.n > 0 ? { v: Math.round(v * sh.d / sh.n), est: true } : { v: 0, est: false };
          });
          const values = whole.map((x) => x.v);
          const base = Math.floor(values.reduce((a, b) => a + b, 0) / 1000) * 1000;   // 課税標準は、1000円未満を切り捨てる
          let tax = Math.floor(base * HOZON_RATE / 1000 / 100) * 100;                  // 税額は、100円未満を切り捨てる
          if (base > 0 && tax < 1000) tax = 1000;
          return {
            key: "hozon@" + g.key, pattern: g.pattern, office: g.office, properties: props, owners,
            byDeceased: hz.mode === "deceased", blank: !!hz.blank,
            shareInfo: applicationShareInfo(Object.assign({}, g, { properties: props })),
            base, tax, noValue: values.some((v) => v <= 0), estimated: whole.some((x) => x.est), hasCoOwner: props.some((pr) => pr.rightKind === "share"),
            hasLegalRep: owners.some((a) => hasLegalRep(a)),
            hasDeadOwner: g.vp.owners.some((o) => deathKind(o) === "after"),
            decedentName: g.vp.root.name || ""
          };
        }).filter(Boolean);
      });
      // 相続人申告登記の申出書（法務省の記載例どおり。被相続人＝登記名義人の相続人が、自分が相続人であることを申し出る。押印不要・登録免許税なし）。
      // 申出先の登記所（不動産の管轄）ごとに1通。申出人は、生存している被相続人の直接の相続人。数次相続（登記名義人→第一次相続人→申出人）の様式は未対応。
      const shinkokuApplications = computed(() => {
        if (!docs.value.shinkoku) return [];
        const units = estateUnits();
        const owners = units.filter((a) => deathKind(a) === "alive");
        const hasDead = units.some((a) => deathKind(a) !== "alive");
        const groups = [], index = {};
        registration.value.properties.forEach((pr) => {
          if (!isRealEstate(pr)) return;
          const office = (pr.office || "").trim();
          if (!(office in index)) { index[office] = { key: "shinkoku@" + office, office, properties: [] }; groups.push(index[office]); }
          index[office].properties.push(pr);
        });
        if (groups.length === 0) groups.push({ key: "shinkoku@", office: "", properties: [] });
        return groups.map((g) => Object.assign(g, { owners, hasDead, decedentName: deceased.value.name || "", death: deceased.value.death || "" }));
      });
      // 準確定申告の付表（確定申告書付表〔兼相続人の代表者指定届出書〕）: 所得税の準確定申告（被相続人の死亡日までの所得。相続の開始を知った日の翌日から4か月以内）に添える。
      // 相続人等が1人のときは、付表の提出を省略できる（国税庁の記載例）。個人番号（マイナンバー）・職業・電話番号・取得財産の価額は、書類に空欄で出し、手で書く（アプリは保存しない）
      const junkakuteiApplications = computed(() => {
        if (!docs.value.junkakutei) return [];
        const map = legalShareMap();
        const heirs = listHeirs().map((h) => {
          const sh = map[h.id];
          return { id: h.id, name: h.name || "", kana: applicantInfo(h).kana || "", addr: h.addr || "", role: Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || ""), birth: h.birth || "", share: sh ? sh.d + "分の" + sh.n : "" };
        });
        return [{ key: "junkakutei", decedentName: deceased.value.name || "", decedentAddr: deceased.value.lastAddr || "", death: deceased.value.death || "", heirs, single: heirs.length <= 1 }];
      });
      // 申告期限後3年以内の分割見込書: 相続税の申告期限（相続開始を知った日の翌日から10か月）までに遺産が分割されていないとき、相続税の申告書に添える。
      // 「分割されていない理由」「分割の見込みの詳細」は、事情によるので、利用者が書く。特例の選択も、利用者が決める（アプリは決めない）
      const bunkatsuApplications = computed(() => {
        if (!docs.value.bunkatsu) return [];
        const d = docs.value;
        return [{ key: "bunkatsu", decedentName: deceased.value.name || "", reason: d.bunkatsuReason || "", detail: d.bunkatsuDetail || "", haigusha: !!d.bunkatsuHaigusha, shoki: !!d.bunkatsuShoki, jigyo: !!d.bunkatsuJigyo, kyuJigyo: !!d.bunkatsuKyuJigyo }];
      });
      // 相続放棄の申述書（家庭裁判所。自己のために相続の開始があったことを知った時から3か月以内。放棄する人ごとに1通）。
      // 誰が放棄するかは、利用者が選ぶ（アプリは決めない）。本籍・職業・財産の概略などは、手で書く欄を残す
      const houkiCandidates = computed(() => estateUnits().map((h) => ({ id: h.id, name: h.name || "（氏名未入力）", role: Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || "") })));
      // 遺言で包括遺贈を受けた人（相続人以外。個人のみ）。包括受遺者は、相続人と同一の権利義務をもつので（民法第990条）、放棄も、相続放棄に準じて、
      // 家庭裁判所に、自己のために包括遺贈があったことを知った時から3か月以内に申述する（同法第915条第1項・第938条）。特定遺贈の放棄（第986条）は、通知書で足りる。
      const houkiLegateeCandidates = computed(() => !will.value.exists ? [] : (will.value.legatees || []).filter((l) => l.kind !== "corp").map((l) => ({ id: l.id, name: l.name || "（氏名未入力）", role: "包括遺贈を受けた人（相続人以外）" })));
      // 申述人の立場（配偶者／第1順位＝子・代襲者／第2順位＝直系尊属／第3順位＝兄弟姉妹・代襲者）。添付書類の違いを出すために使う
      function houkiRankOf(h) {
        const same = (a) => a === h || (a && h && a.pid && a.pid === h.pid);
        if (spouse.value && same(spouse.value)) return { rank: "spouse", subst: false };
        if (effectiveChildCount.value > 0) {
          if (children.value.some(same)) return { rank: "first", subst: false };
          if (children.value.some((c) => lineUnits(c).some(same))) return { rank: "first", subst: true };
        } else if (effectiveParentCount.value > 0) {
          if (parents.value.some(same)) return { rank: "second", subst: false };
        } else {
          if (siblings.value.some(same)) return { rank: "third", subst: false };
          if (siblings.value.some((s) => lineUnits(s).some(same))) return { rank: "third", subst: true };
        }
        return { rank: "", subst: false };
      }
      // 相続放棄の添付書類（裁判所「相続の放棄の申述」の「標準的な申立添付書類」。申述人の立場ごと。令和8年11月29日に確認）。
      // 申述先の家庭裁判所ごとの案内（捨印・戸籍の写し・個人番号の表示など）は、裁判所のページで確認してもらう
      function houkiAttachLines(h, info) {
        const r = houkiRankOf(h), HK = "戸籍（除籍・改製原戸籍）謄本";
        const out = ["【共通】被相続人の住民票の除票（または戸籍の附票）。個人番号（マイナンバー）の表示のないものを求める裁判所があります（甲府家庭裁判所の案内）", "【共通】申述人（放棄する人）の戸籍謄本。3か月以内に発行されたものを求める裁判所があります（京都・水戸）", "戸籍は「謄本」または「全部事項証明書」をとります。「抄本」「個人事項証明書」は使えません（京都・水戸）"];
        if (r.rank === "spouse") out.push("【配偶者】被相続人の死亡の記載のある" + HK);
        else if (r.rank === "first") {
          out.push("【子・代襲者】被相続人の死亡の記載のある" + HK);
          if (r.subst) out.push("【代襲相続人（孫・ひ孫など）】被代襲者（本来の相続人）の死亡の記載のある" + HK);
        } else if (r.rank === "second") {
          out.push("【直系尊属】被相続人の出生時から死亡時までのすべての" + HK);
          out.push("被相続人の子（およびその代襲者）で死亡している人がいるとき: その人の出生時から死亡時までのすべての" + HK);
          out.push("被相続人の直系尊属で死亡している人（相続人より下の代に限る。例: 相続人が祖母なら、父母）がいるとき: その人の死亡の記載のある" + HK);
          out.push("（先順位の相続人などから提出済みのものは、添付不要）");
          out.push("先の順位の人がいるときは、その人の相続放棄が受理されていないと申述できません（京都・水戸の案内）");
        } else if (r.rank === "third") {
          out.push("【兄弟姉妹・おいめい】被相続人の出生時から死亡時までのすべての" + HK);
          out.push("被相続人の子（およびその代襲者）で死亡している人がいるとき: その人の出生時から死亡時までのすべての" + HK);
          out.push("被相続人の直系尊属の死亡の記載のある" + HK);
          if (r.subst) out.push("【代襲相続人（おい・めい）】被代襲者（本来の相続人）の死亡の記載のある" + HK);
          out.push("（先順位の相続人などから提出済みのものは、添付不要）");
          out.push("先の順位の人がいるときは、その人の相続放棄が受理されていないと申述できません（京都・水戸の案内）");
        } else out.push("申述人の立場（配偶者・子・父母・兄弟姉妹など）を、入力から判定できませんでした。裁判所の案内（相続の放棄の申述）で、立場ごとの添付書類を確認してください");
        if (info && info.status === "minor") out.push("【未成年者】相続の放棄の申述書は、成人用とは別に、未成年者用の書式があります（裁判所の書式のページ）。出す前に、そちらと見比べてください。未成年者と法定代理人がともに相続人で、未成年者だけが申述するとき（法定代理人が先に申述している場合を除く）、または、複数の未成年者の一部だけを法定代理人が代理して申述するときは、その未成年者の特別代理人の選任が必要です。親権者が父母の双方のときは、原則として、父母が共同して申述します（水戸）");
        if (info && (info.status === "minor" || info.status === "ward")) out.push("【未成年者・成年被後見人】上記とは別に、親権者の戸籍謄本、後見人のときは登記事項証明書、特別代理人のときは選任審判書の謄本が必要です（京都・水戸）");
        out.push("申述人や被相続人が外国人のときは、必要な書類が上記と異なります。申述する家庭裁判所に確認してください（京都・水戸）");
        out.push("同じ書類は1通で足ります。同じ被相続人について、先に相続放棄の申述・期間伸長の事件が出ているときは、その事件で出した書類は不要です");
        out.push("申述前に入手できない戸籍があるときは、申述後に追加で出してもかまいません。戸籍に代えて、法定相続情報一覧図の写しを出せる場合があります（申述する家庭裁判所に確認）");
        out.push("被相続人の死亡日（後順位の人は、先順位者の放棄が受理された日）から3か月以上たっているときは、相続の開始を知った日から3か月以内の申述であることが分かる資料（債権者・役所・税務署などからの通知書の写し）を出します（甲府家庭裁判所の案内）");
        out.push("費用: 収入印紙800円（申述人1人につき）と、連絡用の郵便切手（裁判所ごとに違う。保管金としての納付もできます）");
        out.push("裁判所ごとの案内があります（例: 申述書の各ページの上部余白に捨印を押す〔甲府〕、戸籍謄本は写しでもよい〔神戸〕、債権者からの最初の通知書・督促状の写しを添える〔水戸〕、本人が窓口に出すときは認め印と身分証明書を持参する〔水戸〕）。申述する家庭裁判所のページで、確認してください");
        return out;
      }
      // 包括遺贈の放棄の添付書類。裁判所のウェブサイトには、包括遺贈の放棄だけの案内が見つかっていない（令和8年12月2日）。
      // 司法書士・弁護士の解説（遺言者の戸籍・除票・申述人の住民票または戸籍の附票・遺言書の写し）による。申述する家庭裁判所に確認してもらう
      function houkiAttachLinesHoukatsu(h, info) {
        const HK = "戸籍（除籍・改製原戸籍）謄本";
        const out = [
          "【包括遺贈の放棄】裁判所のウェブサイトには、包括遺贈の放棄だけの案内が見つかっていません。次は、司法書士・弁護士の解説による、一般的な添付書類です。申述する家庭裁判所に確認してください",
          "遺言者の死亡の記載のある" + HK,
          "遺言者の住民票の除票（または戸籍の附票）。個人番号（マイナンバー）の表示のないものを求める裁判所があります（甲府家庭裁判所の、相続放棄の案内）",
          "申述人（包括遺贈を受けた人）の住民票（または戸籍の附票）。戸籍謄本を求める裁判所もあります",
          "遺言書の写し（包括遺贈があったことを示す資料）。検認が必要な遺言書は、検認との前後を、家庭裁判所に確認してください",
          "費用: 相続放棄の申述は、収入印紙800円（申述人1人につき）と、連絡用の郵便切手です（裁判所の案内）。包括遺贈の放棄も同じかどうかは、家庭裁判所に確認してください"
        ];
        if (info && (info.status === "minor" || info.status === "ward")) out.push("【未成年者・成年被後見人】法定代理人（親権者・後見人）が代理して申述します。必要な書類（親権者の戸籍謄本、後見人の登記事項証明書など）は、相続放棄の案内に準じます。家庭裁判所に確認してください");
        return out;
      }
      const houkiApplications = computed(() => {
        if (!docs.value.houki) return [];
        const d = docs.value, units = estateUnits(), dc = deceased.value, legs = (will.value.legatees || []).filter((l) => l.kind !== "corp");
        return (d.houkiIds || []).map((id) => {
          const u = units.find((x) => String(x.id) === String(id));
          if (u) return { h: u, houkatsu: false };
          const l = legs.find((x) => String(x.id) === String(id));
          return l ? { h: l, houkatsu: true } : null;
        }).filter(Boolean).map(({ h, houkatsu }) => ({
          key: "houki" + h.id, houkatsu, court: d.houkiCourt || "", name: h.name || "", birth: h.birth || "", addr: h.addr || "",
          role: houkatsu ? "遺言者から包括遺贈を受けた人（相続人ではありません）" : (Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || "")), info: applicantInfo(h),
          decName: dc.name || "", decAddr: dc.lastAddr || "", decHonseki: dc.honseki || "", death: dc.death || "",
          know: houkatsu && d.houkiKnow === "senior" ? "other" : d.houkiKnow, knowDate: d.houkiKnowDate || "", reason: d.houkiReason, assets: d.houkiAssets || "",
          willDate: will.value.date || "", willKind: (WILL_KINDS[will.value.kind] || {}).label || "",
          rank: houkatsu ? "" : houkiRankOf(h).rank, attach: houkatsu ? houkiAttachLinesHoukatsu(h, applicantInfo(h)) : houkiAttachLines(h, applicantInfo(h))
        }));
      });
      // 遺留分侵害額請求の通知書（相手方への意思表示。配達証明付きの内容証明郵便で送ることが多い）。請求人・相手方・侵害の原因は、利用者が決める
      const iryubunApplications = computed(() => {
        if (!docs.value.iryubun) return [];
        const d = docs.value, h = estateUnits().find((u) => String(u.id) === String(d.iryubunId));
        if (!h) return [];
        return [{ key: "iryubun", name: h.name || "", addr: h.addr || "", role: Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || ""), toName: d.iryubunName || "", toAddr: d.iryubunAddr || "", cause: d.iryubunCause, detail: d.iryubunDetail || "", decName: deceased.value.name || "", death: deceased.value.death || "" }];
      });
      // ------------------------------------------------------------
      // 贈与・交換の登記申請書（遺言と異なる遺産分割をするとき。遺言どおりの相続登記のあとに、相続人どうしで申請する）
      // ------------------------------------------------------------
      //   様式: 法務局の記載例（贈与。令和8年10月5日付）のとおり。登記の目的＝所有権移転、原因＝○年○月○日贈与（または交換）、
      //         権利者（受贈者）が、義務者（贈与者）から委任を受けて申請する形（申請人兼義務者代理人）。登記原因証明情報と委任状を添える。
      //   登録免許税: 不動産の価額（固定資産課税台帳の価格。1000円未満切捨て）× 1000分の20（100円未満切捨て。1000円未満なら1000円）。
      //               土地も建物も同じ（登録免許税法 別表第一。国税庁タックスアンサー No.7191）。
      //   交換: 法務局に記載例がない。贈与の記載例を土台に、原因を「交換」にし、登記原因証明情報に、相手方の不動産を書く。
      //         1通の登記申請書は、1つの方向の移転（A→B）。交換は、2つの移転（A→B、B→A）を、それぞれ入れる。
      const ZOYO_RATE = 20;
      function normalizeZoyoList(list) {
        if (!Array.isArray(list)) return [];
        return list.filter((r) => r && typeof r === "object").map((r, i) => ({
          id: String(r.id || ("z" + (i + 1))),
          cause: ["swap", "ssale", "sgift"].includes(r.cause) ? r.cause : "gift",
          toName: typeof r.toName === "string" ? r.toName : "", toAddr: typeof r.toAddr === "string" ? r.toAddr : "",
          date: typeof r.date === "string" ? r.date : "令和〇年〇月〇日",
          fromId: r.fromId == null ? "" : String(r.fromId),
          toId: r.toId == null ? "" : String(r.toId),
          propIds: Array.isArray(r.propIds) ? r.propIds.map(String) : [],
          swapIds: Array.isArray(r.swapIds) ? r.swapIds.map(String) : [],
          office: typeof r.office === "string" ? r.office : ""
        }));
      }
      function addZoyoRow() {
        const list = docs.value.zoyoList = normalizeZoyoList(docs.value.zoyoList);
        let n = list.length + 1;
        while (list.some((r) => r.id === "z" + n)) n++;
        const prev = list[list.length - 1];
        list.push({ id: "z" + n, cause: prev ? prev.cause : "gift", date: prev ? prev.date : "令和〇年〇月〇日", fromId: "", toId: "", toName: "", toAddr: "", propIds: [], swapIds: [], office: "" });
      }
      function removeZoyoRow(i) { docs.value.zoyoList.splice(i, 1); }
      function toggleZoyoProp(row, key, id) {
        const sid = String(id), at = row[key].indexOf(sid);
        if (at >= 0) row[key].splice(at, 1); else row[key].push(sid);
      }
      // 所有権の全部を移転できる不動産（共有持分の移転は未対応）
      const zoyoProps = computed(() => registration.value.properties.filter((pr) => isRealEstate(pr) && pr.rightKind !== "share"));
      function zoyoPropLabel(pr) {
        const place = ((pr.location || "") + (pr.lotNo || "")).trim();
        return assetKindLabel(pr) + "　" + (place || "（所在を入力してください）");
      }
      const zoyoPeople = computed(() => estateUnits().filter((u) => deathKind(u) !== "after"));
      const zoyoApplications = computed(() => {
        if (!docs.value.zoyo) return [];
        const people = estateUnits(), props = registration.value.properties;
        const pick = (id) => people.find((u) => String(u.id) === String(id)) || null;
        return (docs.value.zoyoList || []).map((row, i) => {
          const share = row.cause === "ssale" || row.cause === "sgift", third = share && row.toId === "third";
          const from = pick(row.fromId), to = third ? { id: "third_" + row.id, name: row.toName || "", addr: row.toAddr || "", birth: "", role: "" } : pick(row.toId);
          const sh = share && from ? ((legalShareMap() || {})[from.id] || null) : null;   // 譲渡人の持分: 法定相続分どおりの共同相続登記を前提にする
          const ps = props.filter((pr) => isRealEstate(pr) && (row.propIds || []).includes(String(pr.id)));
          const swapPs = row.cause === "swap" ? props.filter((pr) => isRealEstate(pr) && (row.swapIds || []).includes(String(pr.id))) : [];
          const values = ps.map((pr) => toInt(pr.assessedValue));
          const base = Math.floor((share ? (sh ? values.reduce((a, b) => a + b, 0) * sh.n / sh.d : 0) : values.reduce((a, b) => a + b, 0)) / 1000) * 1000;      // 課税標準は、1000円未満を切り捨てる
          let tax = Math.floor(base * ZOYO_RATE / 1000 / 100) * 100;                      // 税額は、100円未満を切り捨てる
          if (base > 0 && tax < 1000) tax = 1000;
          const offices = Array.from(new Set(ps.map((pr) => (pr.office || "").trim()).filter(Boolean)));
          const office = (row.office || "").trim() || (offices.length === 1 ? offices[0] : "");
          const officeMixed = !(row.office || "").trim() && offices.length > 1;
          const noValue = ps.length === 0 || values.some((v) => v <= 0);
          const swap = row.cause === "swap";
          const missing = [
            !from && "渡す人（義務者）", !to && "受け取る人（権利者）", ps.length === 0 && "渡す不動産",
            from && to && String(from.id) === String(to.id) && "渡す人と受け取る人が同じ人です",
            share && from && !sh && "譲渡人の法定相続分（相続人の入力を確かめてください）", third && !(row.toName || "").trim() && "第三者の氏名", third && !(row.toAddr || "").trim() && "第三者の住所",
            swap && swapPs.length === 0 && "交換で、相手方から受け取る不動産",
            officeMixed && "登記所が違う不動産が、1通に入っています（登記所を入力するか、移転を分けてください）"
          ].filter(Boolean);
          const warnings = [];
          if (from && hasLegalRep(from)) warnings.push("渡す人（" + from.name + "）に、法定代理人（未成年者・成年被後見人）がいます。法定代理人が関わる贈与・交換の書き方（特別代理人など）は、未対応です。");
          if (share) warnings.push("相続分の譲渡の2件目です。譲渡人の持分は、法定相続分どおりの共同相続登記を前提に求めています（遺産分割で持分が変わるときは、別に確かめてください）。登記原因・税率・添付書類は、解説によるもので、法務局の案内・先例の原文は、確認できていません。");
          if (to && !third && hasLegalRep(to)) warnings.push("受け取る人（" + to.name + "）に、法定代理人（未成年者・成年被後見人）がいます。法定代理人が関わる贈与・交換の書き方は、未対応です。");
          if (ps.some((pr) => pr.kind === "land" && /田|畑/.test(pr.category || ""))) warnings.push("田・畑（農地）の贈与・交換は、農地法の許可（または届出）が必要です。許可書が、登記の添付情報になります。農業委員会に確認してください。");
          if (!noValue && ps.length > 0 && !office) warnings.push("登記所が未入力です。");
          return {
            key: "zoyo@" + row.id, idx: i + 1, cause: row.cause, causeLabel: swap ? "交換" : (share ? (row.cause === "ssale" ? "相続分の売買" : "相続分の贈与") : "贈与"), date: row.date || "",
            share, purpose: share ? ((from && from.name) || "〇〇") + "持分全部移転" : "所有権移転", shareLabel: sh ? sh.d + "分の" + sh.n : "",
            from, to, props: ps, swapProps: swapPs,
            propLines: ps.map((pr) => propertyLines(pr)), swapLines: swapPs.map((pr) => propertyLines(pr)),
            office, base, tax, noValue, missing, warnings,
            fromLabel: swap ? "（交換者）" : (share ? "（譲渡人）" : "（贈与者）"), toLabel: swap ? "（交換者）" : (share ? "（譲受人）" : "（受贈者）")
          };
        });
      });
      // ------------------------------------------------------------
      //   相続分の譲渡（枠組みの第1段階。入力と経路の判定だけ。登記申請書は、まだ作らない）
      //   経路: A＝共同相続登記の前に、相続人どうしで譲渡／B＝共同相続登記のあとに、相続人どうしで譲渡／C＝相続人以外の第三者へ譲渡。
      //   根拠: 司法書士事務所などの解説（昭和59年10月15日民三5196号・平成4年3月18日民三1404号〔登記研究506号〕と紹介）。原文は、未確認。
      //   2件目（B・C）の登録免許税は、贈与・交換と同じ 1000分の20（ZOYO_RATE）。移転する持分の価格に掛ける。
      // ------------------------------------------------------------
      function normalizeShareTransferList(list) {
        if (!Array.isArray(list)) return [];
        return list.filter((r) => r && typeof r === "object").map((r, i) => ({
          id: String(r.id || ("t" + (i + 1))),
          fromId: r.fromId == null ? "" : String(r.fromId),
          toId: r.toId == null ? "" : String(r.toId),           // 相続人のid、または "third"（相続人以外の第三者）
          toName: typeof r.toName === "string" ? r.toName : "", toAddr: typeof r.toAddr === "string" ? r.toAddr : "",   // 第三者の氏名・住所
          kind: r.kind === "gift" ? "gift" : "sale",
          date: typeof r.date === "string" ? r.date : "令和〇年〇月〇日",
          when: r.when === "after" ? "after" : "before"          // 共同相続登記を、まだしていない／済んでいる
        }));
      }
      function addShareTransferRow() {
        const list = docs.value.shareTransferList = normalizeShareTransferList(docs.value.shareTransferList);
        let n = list.length + 1;
        while (list.some((r) => r.id === "t" + n)) n++;
        list.push({ id: "t" + n, fromId: "", toId: "", toName: "", kind: "sale", date: "令和〇年〇月〇日", when: "before" });
      }
      // 経路B・Cの行から、贈与・交換の欄に、2件目（持分全部移転）の行を作る（同じ内容の行が、すでにあれば、足さない）
      function makeShareTransferZoyo(id) {
        const row = normalizeShareTransferList(docs.value.shareTransferList).find((r) => r.id === id);
        if (!row || (row.toId !== "third" && row.when !== "after")) return;
        const cause = row.kind === "gift" ? "sgift" : "ssale";
        docs.value.zoyo = true;
        const list = docs.value.zoyoList = normalizeZoyoList(docs.value.zoyoList);
        if (list.some((z) => z.cause === cause && z.fromId === row.fromId && z.toId === row.toId && z.toName === row.toName && z.date === row.date)) return;
        addZoyoRow();
        Object.assign(docs.value.zoyoList[docs.value.zoyoList.length - 1], { cause, date: row.date, fromId: row.fromId, toId: row.toId, toName: row.toName, toAddr: row.toAddr, propIds: zoyoProps.value.map((pr) => String(pr.id)) });
      }
      // 経路Aの行から、いま開いているパターンを「譲渡後の形」にする: 譲渡人を取得者から外し、譲受人の割合に、譲渡人の法定相続分を足す（他の人は、法定相続分どおり）
      function applyShareTransferToPattern(id) {
        const row = normalizeShareTransferList(docs.value.shareTransferList).find((r) => r.id === id);
        const pt = successorPatterns.value.find((p) => p.id === activePatternId.value) || successorPatterns.value[0];
        if (!row || !pt || row.toId === "third" || row.when === "after") return;
        const map = legalShareMap(), f = map[row.fromId], t = map[row.toId];
        if (!f || !t) return;
        estateUnits().forEach((u) => { pt.successors[u.id] = true; });
        pt.successors[row.fromId] = false;
        acquirersOf(pt).forEach((a) => { const m = String(a.id) === String(row.toId) ? fracAdd(t, f) : map[a.id]; if (m) setShare(pt, a, m.n + "/" + m.d); });
      }
      const shareTransferA = computed(() => shareTransferPlans.value.filter((p) => p.route === "A" && p.missing.length === 0));
      function removeShareTransferRow(i) { docs.value.shareTransferList.splice(i, 1); }
      const shareTransferPlans = computed(() => {
        const people = zoyoPeople.value;
        const pick = (id) => people.find((u) => String(u.id) === String(id)) || null;
        return normalizeShareTransferList(docs.value.shareTransferList).map((row, i) => {
          const from = pick(row.fromId), third = row.toId === "third", to = third ? null : pick(row.toId);
          const route = third ? "C" : (row.when === "after" ? "B" : "A");
          const cause = row.kind === "gift" ? "相続分の贈与" : "相続分の売買";
          const missing = [
            !from && "譲渡する人", !third && !to && "譲り受ける人", third && !row.toName.trim() && "第三者の氏名",
            from && to && String(from.id) === String(to.id) && "譲渡する人と譲り受ける人が同じ人です"
          ].filter(Boolean);
          const lines = route === "A"
            ? ["共同相続登記の前に、相続人どうしで譲渡したときは、譲渡後の相続分で、相続登記ができるとされます（昭和59年10月15日民三5196号と紹介されています）。", "添付書類に、譲渡人の実印・印鑑証明書つきの相続分譲渡証書が要るとされます。", "下のボタンで、いま開いているパターンを、譲渡人を外し、譲り受ける人の割合に譲渡人の分を足した形にできます（相続分の全部の譲渡で、法定相続分を前提にします）。"]
            : route === "B"
              ? ["共同相続登記のあとの譲渡です。登記の目的は、譲渡人の持分全部移転、原因は、譲渡の日の" + cause + "です（平成4年3月18日民三1404号と紹介されています）。", "譲り受ける人が権利者、譲渡する人が義務者の共同申請です。登録免許税は、移転する持分の価格の1000分の20とされます。", "下のボタンで、贈与・交換の欄に、この登記申請書（持分全部移転）を追加できます。"]
              : ["第三者への譲渡は、中間を省略できません。1件目は、法定相続分どおりの共同相続登記（このアプリで作れます）。2件目は、譲渡人から第三者への持分全部移転（原因は、譲渡の日の" + cause + "。登録免許税は、持分の価格の1000分の20とされます）。", "下のボタンで、贈与・交換の欄に、2件目の登記申請書を追加できます。"];
          return { id: row.id, idx: i + 1, route, cause, from, to, third, thirdName: row.toName, date: row.date, missing, lines,
            routeLabel: { A: "共同相続登記の前・相続人どうし（1件で足りるとされる）", B: "共同相続登記のあと・相続人どうし（持分全部移転の1件が要る）", C: "相続人以外の第三者へ（相続登記と持分全部移転の2件が要る）" }[route] };
        });
      });
      // 戸籍謄本等の郵送請求書（本籍地の市区町村へ。請求者は、被相続人の配偶者・子など。兄弟姉妹などは、相続人であることの説明が要る）
      const kosekireqApplications = computed(() => {
        if (!docs.value.kosekireq) return [];
        const d = docs.value, h = estateUnits().find((u) => String(u.id) === String(d.kosekiId));
        if (!h) return [];
        const dc = deceased.value;
        return [{ key: "kosekireq", city: d.kosekiCity || "", name: h.name || "", addr: h.addr || "", tel: registration.value.contact || "", role: Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || ""), honseki: dc.honseki || "", head: d.kosekiHead || dc.name || "", decName: dc.name || "", death: dc.death || "", ko: !!d.kosekiKo, jo: !!d.kosekiJo, kai: !!d.kosekiKai, copies: d.kosekiCopies || "" }];
      });
      // 遺産が未分割であることについてやむを得ない事由がある旨の承認申請書（国税庁の記載要領 R8.9）: 申告期限後3年を経過する日の翌日から2か月以内に、
      // 被相続人の相続開始時の住所地を所轄する税務署長へ。特例の種類ごとに1通。適用を受ける相続人等が2人以上のときは連署。やむを得ない理由は、利用者が書く
      const shouninApplications = computed(() => {
        if (!docs.value.shounin) return [];
        const d = docs.value, units = estateUnits(), dc = deceased.value;
        const people = (d.shouninIds || []).map((id) => units.find((u) => String(u.id) === String(id))).filter(Boolean).map((h) => ({ id: h.id, name: h.name || "", addr: h.addr || "", role: Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || "") }));
        const specials = [
          d.shouninHaigusha && { k: "haigusha", t: "相続税法第19条の2第1項の規定による配偶者に対する相続税額の軽減" },
          d.shouninShoki && { k: "shoki", t: "租税特別措置法第69条の4第1項の規定による小規模宅地等についての相続税の課税価格の計算の特例" },
          d.shouninSanrin && { k: "sanrin", t: "租税特別措置法第69条の5第1項の規定による特定計画山林についての相続税の課税価格の計算の特例" },
          d.shouninKyuJigyo && { k: "kyu", t: "所得税法等の一部を改正する法律（平成21年法律第13号）による改正前の租税特別措置法第69条の5第1項の規定による特定事業用資産についての相続税の課税価格の計算の特例" }
        ].filter(Boolean);
        return specials.map((sp) => ({ key: "shounin" + sp.k, special: sp.t, office: d.shouninOffice || "", people, tel: registration.value.contact || "", decName: dc.name || "", decAddr: dc.lastAddr || "", death: dc.death || "", filed: d.shouninFiled || "", reason: d.shouninReason || "" }));
      });
      // 書類ごとの状況（できた／足りない）。入力が必要な任意の書類について、足りない項目を一覧にする（既存の書類は、「全タブの抜けを確認」で調べる）
      const docStatusList = computed(() => {
        const d = docs.value, out = [];
        const add = (id, label, enabled, missing) => { if (enabled) out.push({ id, label, missing: Array.from(new Set(missing)), ok: missing.length === 0 }); };
        add("shinkoku", "相続人申出書（相続人申告登記）", d.shinkoku, shinkokuApplications.value.flatMap((a) => [a.owners.length === 0 && "申出人（生存している相続人）", a.properties.length === 0 && "不動産", !a.office && "申出先の登記所"]).filter(Boolean));
        add("junkakutei", "準確定申告の付表", d.junkakutei, junkakuteiApplications.value.flatMap((a) => [a.heirs.length === 0 && "相続人"]).filter(Boolean));
        add("bunkatsu", "分割見込書", d.bunkatsu, [!d.bunkatsuReason && "分割されていない理由", !d.bunkatsuDetail && "分割の見込みの詳細", !(d.bunkatsuHaigusha || d.bunkatsuShoki || d.bunkatsuJigyo || d.bunkatsuKyuJigyo) && "適用を受けようとする特例"].filter(Boolean));
        add("houki", "相続放棄申述書", d.houki, [!(d.houkiIds || []).length && "放棄する人", !d.houkiCourt && "申述先の家庭裁判所"].filter(Boolean));
        add("iryubun", "遺留分侵害額請求の通知書", d.iryubun, [!d.iryubunId && "請求する人", !d.iryubunName && "相手方の氏名", !d.iryubunDetail && "侵害の内容"].filter(Boolean));
        add("zoyo", "贈与・交換の登記申請書", d.zoyo, zoyoApplications.value.flatMap((a) => a.missing));
        add("jouto", "相続分譲渡証書", d.jouto, shareTransferPlans.value.flatMap((q) => q.missing));
        add("kosekireq", "戸籍謄本等の郵送請求書", d.kosekireq, [!d.kosekiId && "請求する人", !d.kosekiCity && "請求先の市区町村", !(d.kosekiKo || d.kosekiJo || d.kosekiKai) && "請求する書類"].filter(Boolean));
        add("shounin", "承認申請書（未分割）", d.shounin, [!(d.shouninIds || []).length && "申請者", !d.shouninOffice && "提出先の税務署", !d.shouninReason && "やむを得ない理由", !(d.shouninHaigusha || d.shouninShoki || d.shouninSanrin || d.shouninKyuJigyo) && "適用を受けようとする特例"].filter(Boolean));
        return out;
      });
      // 既存の書類（法定相続情報一覧図・相続関係説明図・登記申請書・遺産分割協議書）の状況: 書類が使う入力タブの、未入力の必須の欄の数（「全タブの抜けを確認」の結果）から出す
      const existingDocStatus = computed(() => {
        const defs = [["ichiranzu", "法定相続情報一覧図", ["family"]], ["setsumeizu", "相続関係説明図", ["family"]], ["toki", "登記申請書", ["family", "assets", "filing"]], ["kyogisho", "遺産分割協議書", ["family", "assets"]]];
        return defs.filter((x) => docs.value[x[0]]).map((x) => {
          const ml = missingList.value;
          if (!ml) return { id: x[0], label: x[1], unknown: true, ok: false, missing: [] };
          const miss = ml.filter((m) => x[2].indexOf(m.id) >= 0);
          return { id: x[0], label: x[1], unknown: false, ok: miss.length === 0, missing: miss.map((m) => m.label + "（" + m.n + "件）") };
        });
      });
      watch(activeInputTab, (v) => { if (v === "docs") setTimeout(checkAllMissing, 150); });
      watch(() => docs.value.willDraft, (v) => { window.__willMaking = !!v; if (window.DemoMarks && window.DemoMarks.refresh) setTimeout(window.DemoMarks.refresh, 50); }, { immediate: true });
      // 遺言の言い回しごとの手続（解説。法律の専門家の確認を受けたものではない）。basis は、このアプリの「取得の根拠」（"sozoku"=「相続させる」旨の遺言／"izo"=遺贈／""=決められない・法定相続分）
      const WILL_PHRASES = [
        { id: "sozoku", label: "「〇〇（不動産）を〇〇に相続させる」（相続人に）", basis: "sozoku", cause: "相続", apply: "取得する相続人が、単独で申請できます（不動産登記法第63条2項）。遺言執行者が、法定代理人として申請することもできます（令和元年7月1日以後の遺言で、権限を制限する定めがないとき）。", tax: "固定資産税評価額の1000分の4", farm: "農地法第3条の許可は、要りません。ただし、取得したら、農業委員会に届出（農地法第3条の3）が要ります。", note: "法定相続分を超える部分は、登記をしないと、第三者に対抗できません（民法第899条の2）。相続登記の義務（3年以内）の対象です。相続人全員の合意などで、遺言と異なる遺産分割をすることもできます（「遺言」タブの「遺言と異なる遺産分割をするとき」）。", ask: "" },
        { id: "izoHeir", label: "「〇〇に遺贈する」（相続人に）", basis: "izo", cause: "遺贈", apply: "令和5年4月1日以後は、受遺者である相続人が、単独で申請できます（不動産登記法第63条3項）。", tax: "固定資産税評価額の1000分の4（相続人に対する遺贈）", farm: "農地法第3条の許可は、要りません（平成24年12月の農地法施行規則の改正。平成24年12月14日民二第3486号通達。登記に許可書の添付は不要）。ただし、取得したら、農業委員会に届出（農地法第3条の3）が要ります。", note: "借地権などは、賃貸人の承諾が要ります（「相続させる」では不要）。相続登記の義務（3年以内）の対象です。", ask: "" },
        { id: "izoOther", label: "「〇〇に遺贈する」（相続人以外に）", basis: "izo", cause: "遺贈", apply: "受遺者と、遺言執行者（いなければ、相続人全員）が、共同で申請します。登記義務者（遺言執行者または相続人）の、登記識別情報（権利証）と印鑑証明書が要ります。", tax: "固定資産税評価額の1000分の20", farm: "農地法の許可が要ります。", note: "遺言執行者がいないと、相続人全員の協力が要ります。家庭裁判所に、遺言執行者の選任を請求できます。受遺者に、登記の義務はありません。", ask: "" },
        { id: "houkatsu", label: "「全財産（または、その〇分の〇）を〇〇に遺贈する」（包括遺贈）", basis: "izo", cause: "遺贈", apply: "包括受遺者は、相続人と同じ権利義務をもち（民法第990条）、遺産分割協議に加わります。登記は、遺贈の登記です（受遺者が相続人なら単独、相続人以外なら共同）。", tax: "相続人なら1000分の4、相続人以外なら1000分の20", farm: "包括遺贈は、許可は要らず、農業委員会に届出が要ります。相続人以外への特定遺贈とは、取扱いが違います。", note: "割合の遺贈は、共有の登記になり、あとで遺産分割が要ります。包括受遺者が放棄するときは、3か月以内に、家庭裁判所に申述します。", ask: "" },
        { id: "ratio", label: "「遺産の〇分の〇を〇〇に相続させる」（割合の指定）", basis: "", cause: "相続（指定相続分）", apply: "遺言で指定された割合（相続分の指定。民法第902条）で、共有の相続登記をします。どの財産を誰が取るかは、遺産分割協議で決めます。", tax: "固定資産税評価額の1000分の4", farm: "遺産分割で取得する人が決まるまでは、共有です。", note: "取得の根拠は、「法定相続分・遺産分割協議」のままにし、「相続財産」タブの共有の持分に、指定された割合を入力します。", ask: "" },
        { id: "vague", label: "「与える」「渡す」「ゆずる」「やる」「差し上げる」", basis: "", cause: "登記所の判断（相続か遺贈か）", apply: "遺言による登記ができる点は、問題ないと解されています。ただし、登記原因が、相続か遺贈かは、解説が分かれます（「与える」は遺贈と解する登記研究880号があり、「差し上げる」で相続の登記が受理された例もあります）。", tax: "相続なら1000分の4、遺贈（相続人以外）なら1000分の20", farm: "原因によります。", note: "遺言書の文面と、受遺者が相続人かどうかで、登記所の判断が変わります。", ask: "遺言書に、「〇〇に不動産を与える」とあります。〇〇は、相続人（長男）です。登記原因は、相続でしょうか、遺贈でしょうか。申請は、単独でできますか。" },
        { id: "manage", label: "「管理させる」「任せる」「託す」", basis: "", cause: "登記できないおそれがあります", apply: "「管理させる」は、相続・遺贈のどちらを原因としても、登記が受理されないとされています（司法書士の解説）。", tax: "—", farm: "—", note: "遺言の文言では、財産を取得させる趣旨が読み取れないおそれがあります。相続人全員の遺産分割協議で、登記できることがあります。専門家に相談してください。", ask: "遺言書に、「〇〇に不動産を管理させる」とあります。この遺言で、相続登記（または遺贈の登記）はできますか。できないときは、遺産分割協議書で登記してよいですか。" },
        { id: "substitute", label: "「〇〇が先に死亡したときは、△△に相続させる」（補充）", basis: "", cause: "遺言どおり（補充した人）", apply: "遺言者の死亡より前に、〇〇が亡くなっていれば、△△が取得します。補充の定めがないときは、その部分の遺言は、原則、効力を生じません（最高裁平成23年2月22日判決）。その財産は、遺産分割で決めます。", tax: "相続なら1000分の4", farm: "—", note: "〇〇が、遺言者より後に亡くなったときは、〇〇の相続人が取得します（数次相続）。このアプリの「亡くなった受益者の持分を、その相続人へ移す」の扱いです。", ask: "" },
        { id: "other", label: "「その他一切の財産を〇〇に相続させる」", basis: "sozoku", cause: "相続", apply: "遺言書に不動産が書かれていなくても、「その他一切の財産」に当たる不動産は、取得者が、単独で登記できるのが一般的です。", tax: "固定資産税評価額の1000分の4", farm: "農地法の許可は、要りません。", note: "登記所によって、不動産の特定の求め方が違うことがあります。", ask: "遺言書に、不動産の記載はなく、「その他一切の財産を長男に相続させる」とあります。この遺言で、長男が、単独で相続登記をできますか。" },
        { id: "seisan", label: "「不動産を売却し、代金を〇〇に分ける」（清算型）", basis: "", cause: "売買など（登記所の判断）", apply: "遺言執行者が、不動産を売却して、代金を分けます。売却の前に、相続人名義にする登記が要るかなど、手順は、事案によります。", tax: "—", farm: "—", note: "専門家に相談してください。このアプリでは、売却の登記は作りません。", ask: "遺言に、「不動産を売却して、代金を分ける」とあります。遺言執行者が売却するとき、登記は、どの順序で何を申請しますか。" },
        { id: "ban", label: "「〇年間は、遺産分割をしてはならない」", basis: "", cause: "相続（共有）", apply: "遺言で、5年以内の期間、遺産の分割を禁止できます（民法第908条）。期間中は、遺産分割協議ができません。", tax: "相続なら1000分の4", farm: "—", note: "相続登記の義務（3年以内）は、そのままなので、期限に間に合わないときは、相続人申告登記を使えます（このアプリで、申出書を作れます）。", ask: "" }
      ];
      // 「こう分けたい」→「こう書く」（遺言の書き方の例。法律の専門家の確認を受けたものではない）
      const WILL_GOALS = [
        { id: "allSpouse", label: "全財産を、配偶者に渡したい", write: "遺言者は、遺言者の有する一切の財産を、遺言者の妻〇〇（昭和〇年〇月〇日生）に相続させる。", note: "子・親には遺留分があり、請求を受けるおそれがあります（兄弟姉妹には、遺留分がありません）。遺言者より先に、妻が亡くなった場合に備えて、補充の条項も書いておくと安心です。" },
        { id: "split", label: "不動産は長男に、預貯金は二男と長女に半分ずつ渡したい", write: "第1条　遺言者は、別紙財産目録の不動産を、遺言者の長男〇〇（昭和〇年〇月〇日生）に相続させる。\n第2条　遺言者は、〇〇銀行〇〇支店の遺言者名義の預金（普通預金、口座番号〇〇〇〇〇〇〇）の全部を、遺言者の二男〇〇、長女〇〇に、各2分の1の割合で相続させる。", note: "不動産は、別紙の財産目録で、登記簿のとおりに特定します。預貯金は、金融機関名・支店名・預金の種類・口座番号で特定します。" },
        { id: "haigusha", label: "自宅に、妻が住み続け、子が将来、所有者になる", write: "第1条　遺言者は、別紙財産目録の建物について、配偶者居住権（存続期間は、妻の終身の間）を、遺言者の妻〇〇に遺贈する。\n第2条　遺言者は、前条の建物の所有権（配偶者居住権の負担付き）を、遺言者の長男〇〇に相続させる。", note: "配偶者居住権は、遺言では、「遺贈」として定めます（民法第1028条1項）。「相続させる」とは書けないとされています。敷地の扱いも、書いておきます。登記は、配偶者居住権の設定の登記になります（このアプリで、申請書を作れます）。" },
        { id: "outsider", label: "相続人ではない人（孫・友人・団体など）にも渡したい", write: "遺言者は、別紙財産目録の不動産を、〇〇（住所、昭和〇年〇月〇日生）に遺贈する。\n遺言者は、本遺言の遺言執行者として、〇〇を指定する。", note: "相続人以外には、「遺贈する」と書きます。登記は、受遺者と遺言執行者の共同申請になるので、遺言執行者を指定しておくと、手続が進めやすくなります。登録免許税は、相続人への場合より高くなります（1000分の20）。" },
        { id: "substitute", label: "渡す相手が、先に亡くなったときの備えもしたい", write: "遺言者は、別紙財産目録の不動産を、長男〇〇に相続させる。ただし、長男〇〇が遺言者より先に死亡したときは、その不動産を、長男〇〇の長男〇〇（平成〇年〇月〇日生）に相続させる。", note: "補充の定め（予備的遺言）がないと、先に亡くなった人に渡すとした部分は、原則、効力を生じません（最高裁平成23年2月22日判決）。同時に亡くなったときも含めて、書いておくと安心です。" },
        { id: "sell", label: "不動産を売って、代金を分けたい", write: "遺言者は、遺言者の有する別紙財産目録の不動産のすべてを、遺言執行者が売却し、その代金から、売却の費用と、遺言執行の費用を差し引いた残額を、長男〇〇、長女〇〇に、各2分の1の割合で遺贈する。\n遺言者は、本遺言の遺言執行者として、〇〇を指定する。", note: "遺言執行者が、売却と代金の分配をします。売却の前の登記の手順は、事案によるので、専門家に相談してください。税（譲渡所得）にも注意が必要です。" },
        { id: "thanks", label: "世話をしてくれた子に、多めに渡したい", write: "（本文）遺言者は、別紙財産目録の不動産を、長女〇〇に相続させる。\n（付言事項）長女〇〇には、晩年、私の介護を続けてくれました。感謝の気持ちから、不動産を長女に託します。兄弟仲良く、助け合ってください。", note: "ほかの子の遺留分を侵害しない範囲で、分けるのが安全です。付言事項には、法的な効力はありませんが、理由を書いておくと、争いを防ぎやすくなります。" },
        { id: "business", label: "家業・事業を、後継者に引き継がせたい", write: "遺言者は、遺言者の事業に使用している別紙財産目録の不動産と、事業用の預貯金を、長男〇〇に相続させる。", note: "事業用の財産を、後継者に集めると、ほかの相続人の遺留分を侵害することがあります。事業承継の制度（税の特例など）もあるので、専門家に相談してください。" }
      ];
      const willGoalSel = ref("");
      const willGoalInfo = computed(() => WILL_GOALS.find((x) => x.id === willGoalSel.value) || null);
      // 遺言書の文を入れて、言い回しから、どの手続になるか調べる（逆引き）。文全体の意味の判断ではなく、言い回しの拾い出し
      const WILL_TEXT_RULES = [
        ["sozoku", /相続させ/], ["izoHeir", /遺贈/], ["izoOther", /遺贈/], ["houkatsu", /(全財産|一切の財産|遺産の全部|全部の財産|財産の.{0,6}分の.{0,6}).{0,20}遺贈|包括/],
        ["ratio", /(遺産|財産)の.{0,6}(分の|割).{0,20}相続させ/], ["vague", /(与え|渡[すし]|譲|ゆず|やる|やり|差し上げ|あげ)/], ["manage", /(管理させ|任せ|託)/],
        ["substitute", /(先に|より前に|以前に).{0,6}死亡|死亡した(とき|場合)/], ["other", /その他.{0,6}(一切|すべて|全て)の財産/], ["seisan", /(売却|換価)/], ["ban", /分割.{0,10}(禁止|してはならない)/]
      ];
      const willTextInput = ref("");
      const willTextMatches = computed(() => {
        const t = willTextInput.value || "";
        if (!t.trim()) return [];
        return WILL_TEXT_RULES.filter((r) => r[1].test(t)).map((r) => WILL_PHRASES.find((x) => x.id === r[0])).filter(Boolean);
      });
      const willPhraseSel = ref("");
      const willPhraseInfo = computed(() => WILL_PHRASES.find((x) => x.id === willPhraseSel.value) || null);
      function applyWillPhrase() {
        const x = willPhraseInfo.value; if (!x || !x.basis || !will.value.exists) return;
        setPatternBasis(activePattern.value, x.basis);
      }
      // 遺言書の文例と財産目録（遺言を作る人向け）: 「被相続人」に遺言者自身、「推定相続人」に家族を入れ、「相続財産」で、誰に何を渡すか（取得のパターン）を決めると、自筆証書遺言の見本を作る。
      // 手書きする本文は、見本だけを出す（全文を自書する必要がある。民法第968条1項）。財産目録は、自書でなくてもよい（同条2項）ので、自動で作る
      const willDraftPeople = computed(() => estateUnits().concat(will.value.legatees || []).map((p) => ({ id: p.id, name: p.name || "（氏名未入力）", role: Ledger.plainRole ? Ledger.plainRole(p.role) : (p.role || ""), legatee: isLegatee(p) })));
      const willDraftModel = computed(() => {
        if (!docs.value.willDraft) return null;
        const d = docs.value, dc = deceased.value, units = estateUnits(), all = units.concat(will.value.legatees || []);
        const role = (p) => (Ledger.plainRole ? Ledger.plainRole(p.role) : (p.role || ""));
        const who = (p) => (isLegatee(p) ? "" : "遺言者の" + role(p)) + (p.name || "（氏名）") + "（" + (p.birth || "生年月日") + "生）";
        const clauses = [], estates = [], others = [], byPerson = {}, warnings = [];
        const gain = (p, text) => { (byPerson[p.id] = byPerson[p.id] || { id: p.id, name: p.name || "（氏名未入力）", items: [] }).items.push(text); };
        registration.value.properties.forEach((pr) => {
          const pt = patternFor(pr), acq = acquirersOf(pt);
          let desc;
          if (isRealEstate(pr)) { estates.push({ no: estates.length + 1, lines: propertyLines(pr) }); desc = "別紙財産目録の不動産 " + estates.length + " "; }
          else {
            const line = assetKindLabel(pr) + "　" + (assetSummary(pr) || "（内容を、「相続財産」タブで入力）");
            others.push(line); desc = "別紙財産目録2の（" + others.length + "）の" + assetKindLabel(pr);
          }
          if (acq.length === 0) { warnings.push(desc + "の取得者が決まっていません（「相続財産」タブで、取得者を選んでください）。"); return; }
          const izo = patternBasis(pt) === "izo" || acq.some(isLegatee);
          const verb = izo ? "遺贈する" : "相続させる";
          let to;
          if (acq.length === 1) to = who(acq[0]);
          else {
            if (acq.some((a) => !pt.shares[a.id])) warnings.push(desc + "は共有になりますが、持分が入力されていない人がいます。");
            to = acq.map((a) => who(a) + "に" + (pt.shares[a.id] ? pt.shares[a.id].replace("/", "分の").split("分の").reverse().join("分の") : "〇分の〇")).join("、") + "の割合で";
          }
          let clause = "遺言者は、" + desc + "を、" + to + (acq.length > 1 ? "、" : "に、") + verb + "。";
          const sub = pt.substId ? all.find((p) => String(p.id) === String(pt.substId)) : null;
          if (sub) clause += "ただし、" + (acq.length > 1 ? "上記の取得者のいずれかが" : who(acq[0]) + "が") + "遺言者より先に死亡したとき（同時に死亡したときを含む。）は、" + (acq.length > 1 ? "その者が取得するとした持分を" : desc + "を") + "、" + who(sub) + "に" + (isLegatee(sub) ? "遺贈する" : "相続させる") + "。";
          clauses.push(clause);
          acq.forEach((a) => gain(a, desc + (acq.length > 1 ? "（共有）" : "")));
        });
        const restP = d.willDraftRest ? all.find((p) => String(p.id) === String(d.willDraftRest)) : null;
        if (restP) { clauses.push("遺言者は、上記に記載した財産以外の一切の財産（本遺言書の作成後に取得した財産を含む。）を、" + who(restP) + "に" + (isLegatee(restP) ? "遺贈する" : "相続させる") + "。"); gain(restP, "上記以外の一切の財産"); }
        if (d.willDraftSubst && restP && clauses.length > 1) clauses.push("遺言者は、上記の財産を取得する者が、遺言者より先に死亡したときは、その者が取得するとした財産を、" + who(restP) + "に" + (isLegatee(restP) ? "遺贈する" : "相続させる") + "。");
        if (d.willDraftExec) clauses.push("遺言者は、本遺言の遺言執行者として、" + d.willDraftExec + "を指定する。遺言執行者は、不動産の登記、預貯金の払戻し・解約その他、本遺言の執行に必要な一切の行為をする権限を有する。");
        if (!restP) warnings.push("「上記以外の一切の財産」の取得者を選んでいません。遺言に書かれていない財産は、相続人全員の遺産分割協議が要ります。");
        // 遺留分（兄弟姉妹には、ない。民法第1042条）: 総体的遺留分は、直系尊属のみが相続人のときは3分の1、そのほかは2分の1
        const map = legalShareMap(), sp = spouse.value, hasSp = !!(sp && sp.name), kids = units.filter((u) => children.value.some((c) => c.id === u.id || (c.substitutes || []).some((x) => x.id === u.id)));
        const onlyParents = !hasSp && kids.length === 0 && units.length > 0 && units.every((u) => parents.value.some((x) => x.id === u.id));
        const total = onlyParents ? 3 : 2;
        const ryubun = units.filter((u) => !siblings.value.some((x) => x.id === u.id || (x.substitutes || []).some((y) => y.id === u.id))).map((u) => {
          const sh = map[u.id]; const frac = sh ? reduceFrac(sh.n, sh.d * total) : null;
          return { id: u.id, name: u.name || "（氏名未入力）", role: role(u), frac: frac ? frac.d + "分の" + frac.n : "", noGain: !byPerson[u.id] };
        });
        const sibOnly = units.length > 0 && units.every((u) => siblings.value.some((x) => x.id === u.id || (x.substitutes || []).some((y) => y.id === u.id)) || (hasSp && sp && u.id === sp.id));
        const heirsMemo = units.map((u) => ({ id: u.id, role: role(u), name: u.name || "（氏名未入力）", birth: u.birth || "" }));
        return { testator: dc.name || "（遺言者の氏名）", addr: dc.lastAddr || "", heirsMemo, clauses, estates, others, byPerson: Object.values(byPerson), warnings, ryubun, sibNote: sibOnly && units.some((u) => siblings.value.some((x) => x.id === u.id)), note: d.willDraftNote || "" };
      });
      // 遺贈放棄の通知書（特定遺贈。民法第986条1項: 受遺者は、遺言者の死亡後、いつでも、遺贈の放棄ができる。遺言執行者または相続人に対する意思表示）
      const izohoukiApplications = computed(() => {
        if (!docs.value.izohouki) return [];
        const d = docs.value, h = willDraftPeople.value.find((u) => String(u.id) === String(d.izohoukiId));
        const p = h && (estateUnits().concat(will.value.legatees || [])).find((u) => String(u.id) === String(d.izohoukiId));
        if (!p) return [];
        return [{ key: "izohouki", name: p.name || "", addr: p.addr || "", to: d.izohoukiTo || "", toAddr: d.izohoukiToAddr || "", will: d.izohoukiWill || "", part: d.izohoukiPart, decName: deceased.value.name || "", death: deceased.value.deathText || deceased.value.death || "", willDate: will.value.date || "" }];
      });
      // 遺言書の検認申立書（家庭裁判所。遺言書の保管者・遺言書を発見した相続人が、遺言者の最後の住所地の家庭裁判所へ。遺言書1通につき収入印紙800円）
      const kenninApplications = computed(() => {
        if (!docs.value.kennin) return [];
        const d = docs.value, dc = deceased.value, units = estateUnits();
        const h = units.find((u) => String(u.id) === String(d.kenninId));
        if (!h) return [];
        return [{
          key: "kennin", court: d.kenninCourt || "", name: h.name || "", kana: applicantInfo(h).kana || "", addr: h.addr || "", birth: h.birth || "", tel: d.kenninTel || registration.value.contact || "", job: d.kenninJob || "",
          role: Ledger.plainRole ? Ledger.plainRole(h.role) : (h.role || ""), how: d.kenninHow, where: d.kenninWhere || "", seal: d.kenninSeal,
          decName: dc.name || "", decAddr: dc.lastAddr || "", decHonseki: dc.honseki || "", death: dc.deathText || dc.death || "",
          parties: units.map((u) => ({ id: u.id, name: u.name || "", addr: u.addr || "", role: Ledger.plainRole ? Ledger.plainRole(u.role) : (u.role || ""), birth: u.birth || "" })), n: units.length
        }];
      });
      // ------------------------------------------------------------
      // 所有権更正登記申請書（法定相続分で相続登記がされたあとの、遺産分割などの登記）
      // ------------------------------------------------------------
      //  ・法務省民二第538号（令和5年3月28日）第3の1: 法定相続分での相続登記がされているときは、遺産分割・相続放棄・特定財産承継遺言・
      //    相続人への遺贈による登記を、所有権の更正の登記で申請できる。持分が増える相続人（登記権利者）が、単独で申請する。
      //  ・登録免許税は、更正する不動産1個につき1,000円（日本司法書士会連合会の解説）。
      //  ・更正登記は、「法定相続分での相続登記が、すでにされている」場合だけの、**例外の手続**（通達の条件は、手引き「20.」）。
      //  ・ここで作れるのは、「遺産分割」（通常の相続パターン）・「特定財産承継遺言」（「相続させる」旨の遺言）・「遺贈」（受遺者が相続人のとき）。
      //    相続人以外への遺贈・数次相続・相続放棄は、作らない。
      //  ・単位 = (相続登記の申請書の単位 × 法定相続分の登記の順位番号 × 更正後の持分)。順位番号は、不動産ごとに、「作成する書類」で入れる
      // 「所有権更正」にした不動産（登記申請書をつくる、にチェックがあるときだけ）
      const seiseiBase = computed(() => !docs.value.toki ? [] : groupProperties(true, true).map(skipHozonProps).filter((g) => g.properties.length > 0).map(buildApplication));
      const seiseiProps = computed(() => registration.value.properties.filter((pr) => isRealEstate(pr) && pr.regKind === "seisei"));
      // 更正登記の対象外: 遺贈で、取得者に、相続人以外の人（受遺者）が入っているとき
      function seiseiOutOfScope(ap) { return ap.mode === "izo" && ap.acquirers.some((a) => isLegatee(a)); }
      const seiseiNotes = computed(() => {
        if (!docs.value.toki || seiseiProps.value.length === 0) return [];
        const out = [];
        seiseiBase.value.forEach((ap) => {
          const why = (ap.isStep2 || ap.hasDeadOwner) ? "数次相続なので、この更正登記の申請書は、作れません（登記所に確認してください）。"
            : (seiseiOutOfScope(ap) ? "相続人以外への遺贈なので、更正登記は使えません（遺贈の登記を、共同で申請します）。" : "");
          if (why) out.push(ap.properties.map(propShortName).join("、") + "は、" + why);
        });
        seiseiApplications.value.forEach((sa) => sa.warnings.forEach((w) => { if (out.indexOf(w) < 0) out.push(w); }));
        return out;
      });
      const seiseiApplications = computed(() => {
        if (!docs.value.toki) return [];
        const legal = legalShareMap(), heirs = estateUnits();
        const rankOf = (pr) => String(pr.seiseiRank || "").trim().replace(/番$/, "");
        const groups = [], index = {};
        seiseiBase.value.forEach((ap) => {
          if (ap.isStep2 || ap.hasDeadOwner || seiseiOutOfScope(ap)) return;
          ap.properties.forEach((pr, i) => {
            const map = (ap.shareInfo.maps || [])[i] || null, rank = rankOf(pr);
            const key = [ap.key, rank, JSON.stringify(map)].join("@");
            if (!index[key]) { index[key] = { key, ap, office: ap.office, rank, map, properties: [] }; groups.push(index[key]); }
            index[key].properties.push(pr);
          });
        });
        const hasD = (x) => !!String(x || "").trim() && !/〇/.test(String(x));
        const gt = (x, y) => x.n * y.d > y.n * x.d;
        return groups.map((g) => {
          const ap = g.ap, sp = ap.vpByProp[g.properties[0].id], acq = ap.acquirers, warnings = [];
          const sameId = (a, b) => String(a.id) === String(b.id);
          const afterOf = (p) => {
            const sh = sp && sp.shares && sp.shares[p.id];
            if (sh) return sh;
            return sp && sp.owners.length === 1 && sameId(sp.owners[0], p) ? { n: 1, d: 1 } : null;
          };
          const beforeOf = (p) => legal[p.id] || { n: 0, d: 1 };
          const rights = acq.filter((a) => { const af = afterOf(a); return af && gt(af, beforeOf(a)); });
          const obligors = heirs.filter((p) => { const inAcq = acq.some((a) => sameId(a, p)); const af = inAcq ? afterOf(p) : null; return !af || gt(beforeOf(p), af); });
          const personLine = (a) => (a.addr || "") + "　" + (a.name || "");
          const shareOfAcq = (a) => g.map && g.map[a.id] ? shareLabel(g.map[a.id]) : "";
          let afterLines;
          if (acq.length === 1 && !g.map) afterLines = ["所有者　" + personLine(acq[0])];
          else afterLines = acq.map((a, i) => (i === 0 ? "共有者　" : "　　　　") + (a.addr || "") + "　" + shareOfAcq(a) + "　" + (a.name || ""));
          const isIzon = ap.mode === "sozoku" || ap.mode === "izo";      // 遺言による（原因の日付は、遺言の効力が生じた日＝被相続人の死亡日）
          const causeWord = ap.mode === "izo" ? "遺贈" : (ap.mode === "sozoku" ? "特定財産承継遺言" : "遺産分割");
          const dd = deceased.value;
          const causeDate = isIzon ? ((dd.deathText || dd.death || "").trim() || "令和〇年〇月〇日") : (hasD(docs.value.seiseiDate) ? docs.value.seiseiDate : (hasD(agreement.value.date) ? agreement.value.date : "令和〇年〇月〇日"));
          if (rights.length === 0) warnings.push(g.properties.map(propShortName).join("、") + "は、取得する割合が法定相続分と同じなので、更正登記は要りません（誰かの持分が増えるように、相続パターンの持分を入れてください）。");
          if (ap.shareStatus && ap.shareStatus.needed && !ap.shareStatus.ok) warnings.push("相続パターン「" + ap.pattern.name + "」の持分の合計が1になっていません。上部の「管理」で、確認してください。");
          if (g.properties.some((pr) => pr.rightKind === "share")) warnings.push("被相続人が共有持分を持っていた不動産は、更正後の事項の書き方を、登記所に確認してください。");
          return Object.assign(g, {
            acquirers: acq, rights, obligors, afterLines, isIzon,
            purpose: (g.rank || "〇") + "番所有権更正",
            causeLines: [causeDate + causeWord],
            infos: isIzon ? ["遺言による更正登記は、登記官から、持分を失う相続人（義務者）に、申請があったことが通知されます。"] : [],
            tax: g.properties.length * 1000,       // 更正登記: 不動産1個につき1,000円
            warnings
          });
        });
      });
      // 登記の種類を、すべての不動産について、まとめて見る・変える（「作成する書類」の登記申請書の欄）
      const regKindAll = computed(() => {
        const re = registration.value.properties.filter((pr) => isRealEstate(pr));
        if (re.length === 0) return "sozoku";
        const n = re.filter((pr) => pr.regKind === "seisei").length;
        return n === 0 ? "sozoku" : (n === re.length ? "seisei" : "mixed");
      });
      function setRegKindAll(v) {
        if (v !== "sozoku" && v !== "seisei") return;
        registration.value.properties.forEach((pr) => { if (isRealEstate(pr)) pr.regKind = v === "seisei" ? "seisei" : ""; });
      }
      const decRegApplications = computed(() => {
        if (!docs.value.toki || !docs.value.decReg) return [];
        const ch = Object.assign(defaultDecChange(), registration.value.decChange);
        const groups = [], index = {};
        registration.value.properties.forEach((pr) => {
          if (!isRealEstate(pr)) return;
          const inf = decRegInfo(pr);
          const items = [];
          if (inf.addrDiff) items.push({ field: "addr", kind: ch.addrKind === "correct" ? "correct" : "change" });
          if (inf.nameDiff) items.push({ field: "name", kind: ch.nameKind === "correct" ? "correct" : "change" });
          if (items.length === 0) return;
          const office = (pr.office || "").trim();
          const rank = String((pr.decReg && pr.decReg.rank) || "").trim().replace(/番$/, "");
          ["change", "correct"].forEach((kind) => {
            const fields = items.filter((i) => i.kind === kind).map((i) => i.field);
            if (fields.length === 0) return;
            const key = [office, rank, kind, fields.join("+")].join("@");
            if (!index[key]) { index[key] = { key, office, rank, kind, fields, properties: [] }; groups.push(index[key]); }
            index[key].properties.push(pr);
          });
        });
        const dateText = (x) => (String(x || "").trim() && !/〇/.test(String(x))) ? x : "令和〇年〇月〇日";
        return groups.map((g) => {
          const hasAddr = g.fields.includes("addr"), hasName = g.fields.includes("name");
          const causeLines = [];
          if (g.kind === "change") {
            if (hasAddr) causeLines.push(dateText(ch.moveDate) + (DEC_ADDR_CAUSES[ch.addrCause] || "住所移転"));
            if (hasName) causeLines.push(dateText(ch.nameDate) + "氏名変更");
          } else {
            const cs = [];
            if (hasAddr) cs.push((ch.addrCorrCause || "錯誤").trim() || "錯誤");
            if (hasName) cs.push((ch.nameCorrCause || "錯誤").trim() || "錯誤");
            cs.filter((c, i) => cs.indexOf(c) === i).forEach((c) => causeLines.push(c));
          }
          const afterLines = [];
          if (hasAddr) afterLines.push("住所　" + (deceased.value.lastAddr || ""));
          if (hasName) afterLines.push("氏名　" + (deceased.value.name || ""));
          const fieldsLabel = hasAddr && hasName ? "住所氏名" : (hasAddr ? "住所" : "氏名");
          return Object.assign(g, {
            fieldsLabel, causeLines, afterLines,
            purpose: (g.rank || "〇") + "番所有権登記名義人" + fieldsLabel + (g.kind === "correct" ? "更正" : "変更"),
            afterLabel: g.kind === "correct" ? "更正後の事項" : "変更後の事項",
            applicant: decApplicantFor(g.properties),
            hasRequired: g.properties.some((pr) => decRegInfo(pr).state === "required"),
            tax: g.properties.length * 1000        // 不動産1個につき1,000円
          });
        });
      });
      function applicantInfo(person) {
        return Object.assign(defaultApplicant(), registration.value.applicants[person.id]);
      }
      // 外国人か（国籍等が、日本以外）。国籍等の欄が使われているときだけ
      function isForeigner(a) { const n = String(applicantInfo(a).nationality || "").trim(); return !!registration.value.useNationality && !!n && !/^日本/.test(n); }
      // 住所が、海外のものらしいか（お知らせを出すためだけの、おおまかな判定。書類の中身は、変えない）
      function looksAbroadAddr(addr) {
        const s = String(addr || "").trim();
        if (!s || /^〇/.test(s) || Offices.detectPref(s)) return false;
        return /[A-Za-z]{3,}/.test(s) || /^(アメリカ|米国|合衆国|中華人民共和国|中国|韓国|大韓民国|台湾|香港|マカオ|タイ|ベトナム|フィリピン|インドネシア|マレーシア|シンガポール|インド|ブラジル|カナダ|オーストラリア|ニュージーランド|イギリス|英国|ドイツ|フランス|イタリア|スペイン|ロシア|メキシコ|アルゼンチン|ペルー|オランダ|スイス|スウェーデン|ノルウェー|アラブ)/.test(s);
      }
      // 国内連絡先事項の1行（登記申請書の申請人の欄に書く）
      function contactLine(a) {
        const i = applicantInfo(a);
        if (i.contactKind === "none") return "国内連絡先となる者がない";
        if (i.contactKind === "office") return "氏名　" + (i.contactName || "〇〇") + "　営業所等の所在地　" + (i.contactAddr || "〇〇") + "　営業所等の名称　" + (i.contactOfficeName || "〇〇");
        return "氏名　" + (i.contactName || "〇〇") + "　住所　" + (i.contactAddr || "〇〇");
      }
      // 海外に住所がある申請人・外国人の申請人がいるときの、添付情報（登記申請書の添付情報の欄に足す）
      function abroadAttach(ap) {
        const out = [], owners = (ap && (ap.acquirers || ap.owners)) || [];
        const ab = owners.filter((a) => applicantInfo(a).abroad);
        if (ab.some((a) => applicantInfo(a).contactKind !== "none")) out.push("国内連絡先事項を証する情報、国内連絡先となる者の承諾情報、国内連絡先となる者の印鑑証明書");
        if (ab.some((a) => applicantInfo(a).contactKind === "none")) out.push("国内連絡先となる者がない旨の上申書");
        if (owners.some((a) => isForeigner(a) && String(applicantInfo(a).romaji || "").trim())) out.push("ローマ字氏名を証する情報");
        return out;
      }
      function setApplicantField(person, field, value) {
        registration.value.applicants[person.id] = Object.assign(applicantInfo(person), { [field]: value });
        // 状況を変えたとき、いまの資格がその状況にない（例：成年被後見人なのに「親権者」）なら、先頭の資格にする
        if (field === "status") {
          const info = registration.value.applicants[person.id], opts = repRoleOptions(value);
          if (opts.length && opts.indexOf(info.repRole) < 0) info.repRole = opts[0];
        }
      }
      // 登記の目的: 所有権全部なら「所有権移転」、共有持分なら「○○持分全部移転」、
      // 両方を同じ登記申請書に含めるなら「所有権移転及び○○持分全部移転」（法務局のチェックリスト）
      // ------------------------------------------------------------
      // 不動産の振り分け
      // ------------------------------------------------------------
      // 不動産の情報（遺産分割協議書で分割する不動産と、登記申請書の不動産は同じもの）に、
      //   ・相続パターンと持分（＝相続パターン）
      //   ・管轄登記所
      // を持たせ、そこから機械的に書類を振り分ける。
      //   遺産分割協議書 … 相続パターン（＋持分）ごとにまとめる
      //   登記申請書     … 相続パターン（＋持分）× 管轄登記所ごとに1通
      // 「相続パターン」は、相続パターンの名前ではなく、実際の取得者と持分で
      // 判定する（別名のパターンでも、取得者と持分が同じなら同じ登記申請書にまとまる）。
      // 登記申請書の相続人（申請人）は、そのパターンで〔相続人〕と記載される人と常に同じ。
      function normShare(str) {
        const sh = parseShare(str);
        if (!sh) return String(str || "").trim();
        const g = gcd(sh.n, sh.d);
        return (sh.n / g) + "/" + (sh.d / g);
      }
      function acquirerSignature(pattern) {
        const acq = acquirersOf(pattern);
        const multi = acq.length > 1;
        const sig = acq.map((a) => a.id + (multi ? "=" + normShare(getShare(pattern, a)) : "")).sort().join("|");
        return (sig || "(取得者なし)") + (patternBasis(pattern) ? "~" + patternBasis(pattern) : "");
      }
      // ------------------------------------------------------------
      // 登記申請書に記載する持分
      // ------------------------------------------------------------
      // 相続パターンの持分（shares）は「取得者どうしの取得割合」（合計1）。
      //   ・所有権の全部を相続する不動産 … 登記申請書の持分 = 取得割合
      //   ・被相続人が共有持分（例 1/2）だけを持っていた不動産
      //       … 登記申請書の持分 = 被相続人の持分 × 取得割合
      //       （相続人が複数なら合計が被相続人の持分になる。相続人が1人でも持分を記載する）
      // 持分の記載が不要なのは、所有権全部を1人で相続する場合だけ。
      function reduceFrac(n, d) { const g = gcd(n, d) || 1; return { n: n / g, d: d / g }; }
      function propertyShareMap(prop, sp) {
        const hold = holdingOf(prop, sp);
        const full = !!hold && hold.n === hold.d;
        if (!(sp.owners.length > 1 || !full)) return null;
        const map = {};
        sp.owners.forEach((a) => {
          const sh = sp.shares[a.id];
          if (!sh || !hold) { map[a.id] = ""; return; }
          const f = reduceFrac(hold.n * sh.n, hold.d * sh.d);
          map[a.id] = f.n + "/" + f.d;
        });
        return map;
      }
      function ownerName(a) { return (deathKind(a) === "after" ? "亡" : "") + (a.name || "〇〇"); }
      function propertyShareDescription(prop, pattern) {
        const specs = resolveSpecs(pattern);
        if (specs.length === 0) return "（取得者なし）";
        return specs.map((sp) => {
          const map = propertyShareMap(prop, sp);
          const head = sp.isStep2 ? "【亡" + (sp.root.name || "〇〇") + "の分】" : "";
          if (!map) return head + "（単独名義のため持分の記載なし）";
          return head + sp.owners.map((a) => ownerName(a) + " " + (map[a.id] ? shareLabel(map[a.id]).replace("持分", "") : "未定")).join("、");
        }).join(" ／ ");
      }
      function purposeOf(group) {
        const holds = group.properties.map((p) => holdingOf(p, group.vpByProp[p.id]));
        const hasFull = holds.some((h) => h && h.n === h.d);
        const hasShare = holds.some((h) => !h || h.n !== h.d);
        const dn = group.vp.root.name || "〇〇";
        if (hasFull && hasShare) return "所有権移転及び" + dn + "持分全部移転";
        if (hasShare) return dn + "持分全部移転";
        return "所有権移転";
      }
      // 登記申請書内の持分の書き方: none=記載なし / common=全不動産で同じ（相続人欄に記載）/
      // perProperty=不動産ごとに異なる（相続人欄は「持分後記のとおり」、不動産の表示に記載）
      function applicationShareInfo(g) {
        const maps = g.properties.map((pr) => propertyShareMap(pr, g.vpByProp[pr.id]));
        const nonNull = maps.filter((m) => m);
        if (nonNull.length === 0) return { mode: "none", maps, common: null };
        const same = nonNull.length === maps.length && nonNull.every((m) => JSON.stringify(m) === JSON.stringify(nonNull[0]));
        return { mode: same ? "common" : "perProperty", maps, common: same ? nonNull[0] : null };
      }
      function acqShareLabel(ap, a) {
        if (ap.shareInfo.mode === "common") return shareLabel(ap.shareInfo.common[a.id]);
        if (ap.shareInfo.mode === "perProperty") return "持分後記のとおり";
        return "";
      }
      function propertyShareText(ap, pr) {
        if (ap.shareInfo.mode !== "perProperty") return "";
        const map = ap.shareInfo.maps[ap.properties.indexOf(pr)];
        if (!map) return "";
        const acq = ap.owners;
        if (acq.length === 1) return "（" + shareLabel(map[acq[0].id]) + "）";
        return "（持分　" + acq.map((a) => ownerName(a) + shareLabel(map[a.id]).replace("持分", "")).join("　") + "）";
      }
      // 遺産分割協議書: 共有持分を相続する不動産の注記
      function kyoShareNote(g, pr) {
        if (pr.rightKind !== "share") return "";
        const d = parseShare(pr.deceasedShare);
        const sp = resolveSpecs(g.pattern)[0];
        const map = sp && propertyShareMap(pr, sp);
        if (!d || !map) return "";
        return "（被相続人の持分" + zen(d.d) + "分の" + zen(d.n) + "の全部を取得する。取得する持分：" +
          sp.owners.map((a) => ownerName(a) + shareLabel(map[a.id]).replace("持分", "")).join("、") + "）";
      }
      // 課税標準の計算過程（入力画面と登記申請書の内訳に表示）
      // 登記申請書の単位は「申請人（取得者）の組み合わせ」と管轄だけで決まる。
      // 申請人が同じなら、所有権移転と○○持分全部移転、持分が異なる不動産も1通で申請できる。
      function acquirerSetSignature(pattern) {
        const sig = acquirersOf(pattern).map((a) => String(a.id)).sort().join("|");
        return (sig || "(取得者なし)") + (patternBasis(pattern) ? "~" + patternBasis(pattern) : "");
      }
      function patternFor(prop) {
        return successorPatterns.value.find((p) => p.id === prop.patternId) || successorPatterns.value[0];
      }
      // 登記申請書の単位 = (相続パターン・持分 × 管轄登記所)
      // 遺産分割協議書の単位 = 相続パターン・持分
      const kyogishoGroups = computed(() => groupProperties(false).map((g) =>
        Object.assign(g, { acquirers: acquirersOf(g.pattern), shareStatus: sharesStatus(g.pattern) })));
      // 振り分けの確認表: 各不動産が、遺産分割協議書のどの条・どの登記申請書に入るか
      // withOffice = 登記申請書の単位にする。seisei = true のときは「所有権更正」にした不動産だけ、false（既定）のときは、それ以外（相続登記）の不動産だけ
      function groupProperties(withOffice, seisei) {
        const groups = [], index = {};
        const specCache = {};
        const specsOf = (pat) => specCache[pat.id] || (specCache[pat.id] = resolveSpecs(pat));
        registration.value.properties.filter((prop) => withOffice ? (isRealEstate(prop) && (!!seisei === (prop.regKind === "seisei"))) : !patternBasis(patternFor(prop))).forEach((prop) => {
          const pat = patternFor(prop);
          const office = (prop.office || "").trim();
          // 登記申請書: 相続の段階（数次相続では複数）ごとに、申請人の組み合わせ × 管轄で1通。
          // 遺産分割協議書: 取得者と取得割合が同じものを1つの条にまとめる。
          const entries = withOffice
            ? specsOf(pat).map((sp) => ({ key: specKey(sp) + "@" + office, spec: sp }))
            : [{ key: acquirerSignature(pat), spec: null }];
          entries.forEach((en) => {
            if (!index[en.key]) {
              index[en.key] = { key: en.key, pattern: pat, patterns: [], office, properties: [], vp: en.spec, vpByProp: {} };
              groups.push(index[en.key]);
            }
            const g = index[en.key];
            if (!g.patterns.includes(pat)) g.patterns.push(pat);
            g.properties.push(prop);
            if (en.spec) g.vpByProp[prop.id] = en.spec;
          });
        });
        const order = (g) => successorPatterns.value.findIndex((x) => x.id === g.pattern.id);
        return groups.sort((x, y) => order(x) - order(y));
      }
      // 登記申請書の単位 = (相続の段階 × 申請人の組み合わせ × 管轄登記所)
      const buildApplication = (g) => {
        const owners = g.vp.owners;
        const acquirers = owners.filter((o) => deathKind(o) !== "after");   // 申請人になる（生存している）人
        // 住民票コードは、申請人ごとに記載できる。記載した人の分は、その人の住民票の写し（住所証明情報）を省略できる
        const noJumin = acquirers.filter((a) => !(isLegatee(a) && a.kind === "corp") && !(applicantInfo(a).juminCode || "").trim());
        const allJumin = acquirers.length > 0 && noJumin.length === 0;
        const ctxFn = (pr) => { const sp = g.vpByProp[pr.id]; return { holding: holdingOf(pr, sp), dead: deadFraction(sp), other: nonHeirFraction(sp) }; };
        const mode = g.vp.mode || "";
        const legateeOwners = owners.filter(isLegatee);
        const joint = mode === "izo" && legateeOwners.length > 0;   // 相続人以外が受遺者に入る遺贈は、共同申請（遺言執行者または相続人全員が義務者）
        // 「相続させる」旨の遺言の相続登記を、遺言執行者が、法定代理人として申請する（民法1014条2項。法務省民二第68号）
        const byExecutor = mode === "sozoku" && executorInfo.value.byExecutor;
        return Object.assign(g, {
          owners, acquirers,
          mode, joint, legateeOwners, byExecutor,
          // 被相続人の登記簿上の住所・氏名が、最後の住所・氏名と違うのに、変更（更正）登記を作らない不動産
          decRegGapNames: g.properties.filter((pr) => { const i = decRegInfo(pr); return (i.addrDiff || i.nameDiff) && !docs.value.decReg; }).map(propShortName),
          hasCorp: legateeOwners.some((l) => l.kind === "corp"),
          corpNoMissing: legateeOwners.some((l) => l.kind === "corp" && !(l.corpNo || "").trim()),
          obligorHeirs: joint && !will.value.executor.enabled ? estateUnits() : [],     // 遺言執行者がいないときの義務者（相続人全員）
          willDoc: WILL_KINDS[will.value.kind].doc,
          decedentName: g.vp.root.name || "",
          isStep2: g.vp.isStep2,
          causeLines: causeLinesOf(g.vp),
          hasDeadOwner: owners.some((o) => deathKind(o) === "after"),
          purpose: purposeOf(g),
          allJumin,
          juminMissingNames: noJumin.map((a) => a.name || "未入力"),
          juminPartial: noJumin.length > 0 && noJumin.length < acquirers.length,
          shareInfo: applicationShareInfo(g),
          taxLines: g.properties.map((pr) => ({
            id: pr.id, text: propertyTaxLine(pr, holdingOf(pr, g.vpByProp[pr.id])),
            name: ((pr.location || "") + " " + (pr.lotNo || "")).trim() || "不動産",
            exempt: exemptionStatus(pr).applies
          })),
          shareStatus: sharesStatus(g.pattern),
          hasLegalRep: !byExecutor && acquirers.some((a) => !isLegatee(a) && hasLegalRep(a)),
          tax: calcRegistrationTax(g.properties, registration.value.applyExemption, registration.value.applicationDate, ctxFn)
        });
      };
      const applications = computed(() => groupProperties(true).map(skipHozonProps).filter((g) => g.properties.length > 0).map(buildApplication));
      // ------------------------------------------------------------
      // 配偶者居住権。相続登記とは別の書類として作る（同時に連件で申請することも、相続登記が済んでから別に申請することもできる）
      // ------------------------------------------------------------
      //  ・取得の原因は、遺産分割（協議）・遺贈・死因贈与・審判。法定相続や「相続させる」旨の遺言では取得できない（法務省民二第744号）
      //  ・被相続人が配偶者以外の人と共有していた建物には、成立しない（民法1028条1項ただし書）。建物だけ（土地は含まない）
      //  ・所有者が、被相続人名義のままのときは、先に、相続による所有権の移転の登記が必要
      //  ・登録免許税は、建物の固定資産税評価額の1000分の2（目安）
      function spouseRightTermText(pr) {
        const sr = pr.spouseRight || {};
        return sr.term === "years" ? (zen(String(sr.years || "").trim() || "〇") + "年") : "配偶者居住権者の死亡時まで";
      }
      // 登記の原因の種類（法務局の記載例: 遺産分割・遺贈・死因贈与・始期付仮登記）
      const HAIGUSHA_CAUSES = {
        bunkatsu: { label: "遺産分割", purpose: "配偶者居住権設定", dateLabel: "遺産分割協議が成立した日（未入力なら、遺産分割協議書の日付）" },
        izo: { label: "遺贈", purpose: "配偶者居住権設定", dateLabel: "遺言の効力が生じた日（遺言者である被相続人が亡くなった日。未入力なら、被相続人の死亡日）" },
        shiin: { label: "死因贈与", purpose: "配偶者居住権設定", dateLabel: "死因贈与の効力が生じた日（贈与者である被相続人が亡くなった日。未入力なら、被相続人の死亡日）" },
        karitoki: { label: "贈与", purpose: "始期付配偶者居住権設定仮登記", dateLabel: "贈与契約の日" }
      };
      function haigushaCauseKind(sr) { return sr && HAIGUSHA_CAUSES[sr.cause] ? sr.cause : "bunkatsu"; }
      function haigushaInfoOf(pr) {
        const sr = pr.spouseRight || defaultSpouseRight();
        const sp = spouse.value;
        const warnings = [], notes = [];
        const kind = haigushaCauseKind(sr), cs = HAIGUSHA_CAUSES[kind];
        const dd = parseWareki(deceased.value.death);
        if (!spouseIsHeir.value) warnings.push("配偶者がいない（または、相続人でない）ので、配偶者居住権は成立しません。");
        if (dd && dd < new Date(2020, 3, 1)) warnings.push("令和2年4月1日より前に始まった相続には、配偶者居住権はありません。");
        if (kind === "bunkatsu" && !docs.value.kyogisho) warnings.push("配偶者居住権は、遺産分割協議（または、遺言による遺贈・死因贈与、家庭裁判所の審判）で取得します。法定相続分や、「相続させる」旨の遺言では、取得できません。「作成する書類」で、遺産分割協議書も作ってください。");
        if (kind === "izo") notes.push("遺贈の登記原因証明情報には、遺言書を使います。公正証書遺言と、法務局に保管された遺言書を除き、家庭裁判所の検認済証明書のついたものが必要です（法務局の記載例）。");
        if (kind === "shiin") notes.push("死因贈与の登記原因証明情報は、死因贈与契約書などで作ります。贈与者（被相続人）が亡くなった日が、登記の原因の日です（法務局の記載例）。");
        if (kind === "karitoki") {
          notes.push("始期付配偶者居住権設定仮登記は、贈与者が生きているうちに、将来の権利を保全する登記です（法務局の記載例）。");
          if (Ledger.hasDate(deceased.value.death)) warnings.push("被相続人が亡くなっているときは、通常、仮登記ではなく、原因を「死因贈与」にした本登記になります。法務局に確認してください。");
        }
        if (pr.rightKind === "share") warnings.push("被相続人が、配偶者以外の人と共有していた建物には、配偶者居住権は成立しません（配偶者との共有は可）。共有者を確認してください。");
        const pat = patternFor(pr);
        const acq = acquirersOf(pat).filter((x) => deathKind(x) !== "after");
        const owners = acq.some((x) => x.id !== "spouse") ? acq.filter((x) => x.id !== "spouse") : acq;
        if (acq.length === 0) warnings.push("この建物の所有者（取得者）がいません。上部の「管理」で、相続パターンの取得者を選んでください。");
        else if (acq.length === 1 && acq[0].id === "spouse") warnings.push("配偶者が、建物の所有権も取得するので、配偶者居住権は要りません（所有権と、混ざって消えます）。");
        if (!(pr.office || "").trim()) warnings.push("管轄登記所が未入力です。");
        const base = Math.floor(toInt(pr.assessedValue) / 1000) * 1000;
        let tax = Math.floor((base * 2 / 1000) / 100) * 100;
        if (base > 0 && tax < 1000) tax = 1000;
        const hasD = (x) => Ledger.hasDate(x);
        const PH = "令和〇年〇月〇日";
        const contractDate = hasD(sr.contractDate) ? sr.contractDate : PH;
        let causeDate;
        if (kind === "bunkatsu") causeDate = hasD(sr.causeDate) ? sr.causeDate : (hasD(agreement.value.date) ? agreement.value.date : PH);
        else if (kind === "karitoki") causeDate = contractDate;
        else causeDate = hasD(sr.causeDate) ? sr.causeDate : (hasD(deceased.value.death) ? deceased.value.death : PH);
        const deceasedName = deceased.value.name || "〇〇";
        const causeText = kind === "karitoki" ? causeDate + "贈与（始期 " + deceasedName + "の死亡）" : causeDate + cs.label;
        return {
          id: pr.id, pr, spouse: sp, owners, kind, causeLabel: cs.label, purpose: cs.purpose, causeDate, causeText, contractDate, deceasedName,
          termText: spouseRightTermText(pr), special: !!sr.special, timing: sr.timing === "same" ? "same" : "later",
          office: (pr.office || "").trim(), propLines: propertyLines(pr), base, tax, valueMissing: toInt(pr.assessedValue) <= 0, warnings, notes
        };
      }
      const haigushaApps = computed(() => registration.value.properties
        .filter((pr) => isRealEstate(pr) && pr.kind !== "land" && pr.spouseRight && pr.spouseRight.enabled)
        .map((pr) => haigushaInfoOf(pr)));
      // 登記申請書の単位: 同じ登記所の2つ以上の建物は、登記の目的・原因とその日付が同じなら、1通にまとめられる（不動産登記令4条ただし書）。
      // 存続期間・特約・権利者・義務者は、1通の申請情報に1組しか書けないので、これも同じ建物だけをまとめる
      const haigushaBuildings = computed(() => registration.value.properties.filter((pr) => isRealEstate(pr) && pr.kind !== "land"));
      const haigushaGroups = computed(() => {
        const combine = docs.value.haigushaCombine !== false;
        const groups = [];
        haigushaApps.value.forEach((ha) => {
          const key = [ha.office, ha.purpose, ha.causeText, ha.termText, ha.special ? "1" : "0", ha.timing, ha.owners.map((o) => o.id).join(",")].join("|");
          let g = combine ? groups.find((x) => x.key === key) : null;
          if (!g) { g = { key: combine ? key : key + "#" + ha.id, id: ha.id, first: ha, items: [] }; groups.push(g); }
          g.items.push(ha);
        });
        return groups.map((g) => {
          const warnings = [], notes = [];
          g.items.forEach((i) => { i.warnings.forEach((w) => { if (!warnings.includes(w)) warnings.push(w); }); i.notes.forEach((n) => { if (!notes.includes(n)) notes.push(n); }); });
          return Object.assign(g, {
            many: g.items.length > 1, warnings, notes,
            base: g.items.reduce((n, i) => n + i.base, 0), tax: g.items.reduce((n, i) => n + i.tax, 0),
            valueMissing: g.items.some((i) => i.valueMissing), buildingWord: g.items.length > 1 ? "上記各建物" : "上記建物"
          });
        });
      });
      // 振り分けの確認表: 各財産が、遺産分割協議書のどの条・どの登記申請書に入るか
      const allocationRows = computed(() => {
        const apps = applications.value, kys = kyogishoGroups.value;
        return registration.value.properties.map((prop) => {
          const re = isRealEstate(prop);
          const pat = patternFor(prop);
          const sig = acquirerSignature(pat);
          const office = (prop.office || "").trim();
          const acq = acquirersOf(pat);
          const warnings = patternWarnings(pat).slice();
          if (acq.length === 0) warnings.push("取得者がいません");
          if (re && docs.value.toki && !office) warnings.push("管轄登記所が未入力です");
          const st = sharesStatus(pat);
          if (st.needed && !st.ok) warnings.push("持分の合計が1になっていません");
          if (re && prop.rightKind === "share" && !parseShare(prop.deceasedShare)) warnings.push("被相続人の持分が未入力です");
          if (re && propertyValue(prop) <= 0) warnings.push("評価額が未入力です");
          if (!re && !assetSummary(prop)) warnings.push("財産の内容が未入力です");
          const appNos = re ? apps.map((g, i) => (g.properties.includes(prop) ? i + 1 : 0)).filter(Boolean) : [];
          return {
            prop, pattern: pat, office, warnings, re,
            acquirerText: acquirerText({ acquirers: acq, pattern: pat }),
            shareText: propertyShareDescription(prop, pat),
            appNo: appNos[0] || 0, appNos,
            kyoNo: kys.findIndex((g) => g.key === sig) + 1,
            basis: patternBasis(pat)
          };
        });
      });
      // この登記申請書に添付する相続関係説明図（取得者と〔相続人〕が一致するパターン）を開く
      function openDiagramForApplication(ap) {
        activePatternId.value = ap.pattern.id;
        goTo("setsumeizu");
      }

      // renderedPages（各ページのstate）に対応するsvg要素(id="chart-N")
      // すべてに実際の描画を行う。印刷時にも全ページが対象になるよう、
      // 画面上は現在ページだけをCSSで表示し、DOM自体は全ページ分保持する。
      function renderAllPages() {
        renderedPages.value.forEach((pageState, idx) => {
          const svg = document.getElementById("chart-" + idx);
          if (!svg) return;
          DiagramEngine.render(svg, pageState, {
            titleOverride: docType.value === "setsumeizu" ? "相続関係説明図" : null,
            isCertified: docType.value === "ichiranzu",
            pageIndex: idx,
            pageTotal: renderedPages.value.length,
            allPages: renderedPages.value   // 複数ページのとき、全ページで文字の大きさをそろえるため
          });
        });
      }

      function showPreview(type) {
        ensureRolesForPreview(type || "ichiranzu");
        docType.value = type || "ichiranzu";
        currentView.value = "preview";
        if (docType.value === "ichiranzu" || docType.value === "setsumeizu") {
          const isCertified = docType.value === "ichiranzu";
          // 相続関係説明図は、選択中の相続パターンの「相続する／しない」を反映する
          const baseState = currentFullState();
          // 二重資格者: 法定相続情報一覧図は、設定の方式（重複して書く／1つの枠に書く）。相続関係説明図は、いつも資格ごとに書き、同一人物と付記する
          const pageState = Ledger.applyDualDisplay(isCertified ? baseState : applyPatternToState(baseState, activePattern.value), {
            certified: isCertified, mode: dualCapacity.value.ichiranzu.mode, show: dualCapacity.value.ichiranzu.show, policy: dualCapacity.value.policy
          });
          renderedPages.value = DiagramEngine.buildPages(pageState, { isCertified });
          currentPage.value = 0;
          nextTick(renderAllPages);
        }
      }

      // プレビュー画面で相続パターンを切り替える（相続関係説明図のみ）
      function changePreviewPattern(id) {
        activePatternId.value = id;
        showPreview("setsumeizu");
      }

      // 画面上部のナビから、入力画面と各書類を直接切り替える
      function goTo(tab) {
        if (tab === "input") backToInput();
        else showPreview(tab);
      }

      function goToPage(idx) {
        if (idx < 0 || idx >= totalPages.value) return;
        currentPage.value = idx;
      }
      function nextPage() { goToPage(currentPage.value + 1); }
      function prevPage() { goToPage(currentPage.value - 1); }
      // 入力欄へ戻る（ブラウザの戻るボタンと同じ動き。履歴も1つ戻る）
      function backToInput() {
        currentView.value = "input";
      }
      function printDiagram() {
        window.print();
      }

      // ------------------------------------------------------------
      // 保存・読込み（JSONファイルとして書き出し／読み込み）
      // ------------------------------------------------------------
      // ------------------------------------------------------------
      // 被相続人（手続）の切り替え
      // ------------------------------------------------------------
      // 1つの手続 = 1人の被相続人についての全書類（法定相続情報一覧図・相続関係説明図・遺産分割協議書・登記申請書）。
      // 父の死亡後に母が亡くなった場合などは、被相続人ごとに手続を分けて作る。
      // 画面の入力欄は常に「いま開いている被相続人」の分で、切り替えるときに
      // 保存用データへ退避・復元する。
      // ------------------------------------------------------------
      // 保存ファイルの形式（詳細は dev/SAVE_FORMAT.md）
      // ------------------------------------------------------------
      // 仕様変更があっても、過去に保存したファイルを読めるようにするための決まり:
      //  1. 保存するのは入力データだけ。画面の状態（タブ・開閉）や計算結果は保存しない。
      //  2. 項目は追加のみ。削除・名前の変更・意味の変更はしない。やむを得ず変える場合は、
      //     SAVE_VERSION を上げ、旧項目を読み込み時に新項目へ移す処理（applyData 内）を足す。
      //  3. 読み込みは「形式の確認 → 旧項目の変換 → 既定値の補完」の順。未知の項目は無視し、
      //     足りない項目は既定値で補う（エラーにしない）。
      //  4. より新しい版で保存されたファイルは、読める範囲で読み込み、画面に注意を出す。
      const SAVE_FORMAT = "houseki-system-save";
      const SAVE_VERSION = 9;
      const loadNotice = ref("");
      function newCaseId() { return "case_" + Math.random().toString(36).slice(2, 8); }
      function buildSaveData() {
        return JSON.parse(JSON.stringify({
          deceased: deceased.value, spouse: spouse.value, children: children.value,
          siblings: siblings.value, parents: parents.value, creator: creator.value,
          filing: filing.value, extraRelations: extraRelations.value,
          successorPatterns: successorPatterns.value, activePatternId: activePatternId.value,
          registration: registration.value, docs: docs.value, agreement: agreement.value,
          dualCapacity: dualCapacity.value, will: will.value
        }));
      }
      // 続柄は「（長男）」の形にそろえる（カッコなしで保存されたものも、カッコつきにする）
      function normRole(r) {
        const inner = String(r == null ? "" : r).trim().replace(/^[（(]+/, "").replace(/[）)]+$/, "").trim();
        return inner ? "（" + inner + "）" : "";
      }
      function applyData(data) {
        handoffSuspend++;
        try { applyDataInner(data); } finally { handoffSuspend--; }
      }
      function applyDataInner(data) {
        data = data || {};
        deceased.value = Object.assign({ name: "", birth: "", death: "", lastAddr: "", lastHoseki: "" }, data.deceased);
        spouse.value = Object.assign({ role: "", name: "", birth: "", addr: "", death: "", deathTiming: "auto", isApplicant: false, isCreator: false }, data.spouse);
        // 型が崩れていても読み込めるよう、人物の形を整える（substitutes は必ず配列にする）
        const fixPerson = (p) => {
          if (!p || typeof p !== "object") return null;
          p.role = normRole(p.role);
          p.substitutes = (Array.isArray(p.substitutes) ? p.substitutes : []).map(fixPerson).filter(Boolean);
          return p;
        };
        children.value = (Array.isArray(data.children) ? data.children : []).map(fixPerson).filter(Boolean);
        siblings.value = (Array.isArray(data.siblings) ? data.siblings : []).map(fixPerson).filter(Boolean);
        parents.value = (Array.isArray(data.parents) ? data.parents : []).filter((p) => p && typeof p === "object").map((p) => { p.role = normRole(p.role); return p; });
        spouse.value.role = normRole(spouse.value.role);
        creator.value = Object.assign({ date: "", isAgentMode: false, agentAddr: "", agentName: "", agentPick: null }, data.creator);
        // 古いファイル（代理人の選択がない）は、氏名が入っていれば「それ以外の人」として読み込む
        if (creator.value.agentPick == null) creator.value.agentPick = inferAgentPick(creator.value.agentName);
        filing.value = Object.assign({
          applicationDate: "", applicantContact: "",
          purposeRealEstate: false, purposeBankAccount: false, purposeTax: false, purposePension: false,
          purposeOtherChecked: false, purposeOtherText: "",
          copies: "1", deliveryMethod: "window", minorCorrectionConsent: false,
          hasRealEstate: false, realEstateInfo: "",
          officeBasis: "applicantAddress", officeName: "",
          agentOffice: "", agentRelation: "delegate",
          delegationMatter: "法定相続情報一覧図の保管及び交付の申出並びに法定相続情報一覧図の写しの受領に関する一切の件",
          delegationDate: ""
        }, data.filing);
        // 被相続人名義の不動産がないのに、「不動産の所在地」の登記所が選ばれている状態は、直す
        if (!filing.value.hasRealEstate && filing.value.officeBasis === "realEstate") filing.value.officeBasis = "applicantAddress";
        extraRelations.value = Object.assign({
          illegitimateMotherName: "", fatherOtherPartnerName: "", motherOtherPartnerName: ""
        }, data.extraRelations);
        dualCapacity.value = normalizeDual(data.dualCapacity);
        will.value = normalizeWill(data.will);
        normalizeIds();
        syncAgentMode();
        registration.value = Object.assign({
          enabled: false, applicationDate: "", contact: "", lawNumber: "", applyExemption: true,
          omitDetailsWithNumber: false, noIdentifier: false, shareTransfer: false, useNationality: true, applicants: {}, addrChanges: {},
          delegationDate: "", knownOn: "令和〇年〇月〇日", divisionOn: "令和〇年〇月〇日"
        }, data.registration, {
          checklist: (data.registration && data.registration.checklist && typeof data.registration.checklist === "object") ? data.registration.checklist : {},
          hozon: Object.assign({ mode: "heir", blank: false }, (data.registration && data.registration.hozon && typeof data.registration.hozon === "object") ? data.registration.hozon : {}),
          decChange: Object.assign(defaultDecChange(), (data.registration && data.registration.decChange && typeof data.registration.decChange === "object") ? data.registration.decChange : {}),
          agent: Object.assign({ enabled: false, name: "", address: "", pick: null }, data.registration && data.registration.agent),
          properties: (data.registration && Array.isArray(data.registration.properties)) ? data.registration.properties.map(fixAsset).filter(Boolean) : []
        });
        // 古いファイル（代理人の選択がない）は、氏名が入っていれば「それ以外の人」として読み込む
        if (registration.value.agent.pick == null) registration.value.agent.pick = inferAgentPick(registration.value.agent.name);
        const legacyToki = !!(data.registration && data.registration.enabled);
        docs.value = Object.assign({
          ichiranzu: true, moshidesho: true, ininjo: false, setsumeizu: true, kyogisho: false,
          toki: legacyToki, toukiIninjo: false, zoyo: false, zoyoList: [], haigusha: false, haigushaCombine: true, jusho: false, decReg: false, hozon: false, shinkoku: false, seiseiDate: "", junkakutei: false, willDraft: false, willDraftRest: "", willDraftSubst: false, willDraftExec: "", willDraftNote: "", kyogishoDualNote: true, bunkatsu: false, bunkatsuReason: "", bunkatsuDetail: "", bunkatsuHaigusha: false, bunkatsuShoki: false, bunkatsuJigyo: false, bunkatsuKyuJigyo: false, shounin: false, shouninIds: [], shouninOffice: "", shouninFiled: "", shouninReason: "", shouninHaigusha: false, shouninShoki: false, shouninSanrin: false, shouninKyuJigyo: false, houki: false, houkiIds: [], houkiCourt: "", houkiKnow: "death", houkiKnowDate: "", houkiReason: "debt", houkiAssets: "", kennin: false, kenninId: "", kenninCourt: "", kenninHow: "keep", kenninWhere: "", kenninSeal: "no", kenninTel: "", kenninJob: "", izohouki: false, izohoukiId: "", izohoukiTo: "", izohoukiToAddr: "", izohoukiWill: "", izohoukiPart: "all", iryubun: false, iryubunId: "", iryubunName: "", iryubunAddr: "", iryubunCause: "will", iryubunDetail: "", kosekireq: false, kosekiId: "", kosekiCity: "", kosekiHead: "", kosekiKo: true, kosekiJo: false, kosekiKai: false, kosekiCopies: "各1通", setsumeizuCopies: 1, kyogishoCopies: 1
        }, data.docs);
        docs.value.zoyoList = normalizeZoyoList(docs.value.zoyoList);
        docs.value.shareTransferList = normalizeShareTransferList(docs.value.shareTransferList);
        // Ver.5.22の保存ファイル: 「所有権更正登記申請書」（docs.seisei）と順位番号（docs.seiseiRank）を、不動産ごとの登記の種類（regKind）へ移す
        if (docs.value.seisei) {
          registration.value.properties.forEach((pr) => {
            if (!isRealEstate(pr) || pr.regKind) return;
            pr.regKind = "seisei";
            const rk = (docs.value.seiseiRank || {})[pr.id];
            if (rk && !pr.seiseiRank) pr.seiseiRank = rk;
          });
          if (!docs.value.toki) docs.value.toki = true;
        }
        delete docs.value.seisei; delete docs.value.seiseiRank;
        agreement.value = Object.assign({ date: "", otherAssets: "", futureHeirId: "", isDraft: false }, data.agreement);
        if (Array.isArray(data.successorPatterns) && data.successorPatterns.length > 0) {
          successorPatterns.value = data.successorPatterns.map((p) => ({
            id: p.id || newPatternId(),
            name: p.name || "パターン",
            successors: Object.assign({}, p.successors),
            shares: Object.assign({}, p.shares),
            assets: p.assets || "",
            basis: p.basis === "sozoku" || p.basis === "izo" ? p.basis : ""
          }));
          const found = successorPatterns.value.some((p) => p.id === data.activePatternId);
          activePatternId.value = found ? data.activePatternId : successorPatterns.value[0].id;
        } else {
          // v4以前の保存ファイル: 人物ごとの isSuccessor から1つの組み合わせを復元する
          const succ = {};
          forEachPerson((p) => { succ[p.id] = p.isSuccessor !== false; delete p.isSuccessor; });
          const pat = newPattern("パターン1", succ);
          successorPatterns.value = [pat];
          activePatternId.value = pat.id;
        }
        // 旧版の「相続する財産の説明」「不動産以外の遺産」の入力は、相続財産の一覧に移す
        successorPatterns.value.forEach((pt) => {
          if ((pt.assets || "").trim()) {
            registration.value.properties.push(Object.assign(newAsset("other"), { patternId: pt.id, assetName: pt.assets.trim() }));
          }
          pt.assets = "";
        });
        if ((agreement.value.otherAssets || "").trim()) {
          registration.value.properties.push(Object.assign(newAsset("other"), { patternId: successorPatterns.value[0].id, assetName: agreement.value.otherAssets.trim() }));
          agreement.value.otherAssets = "";
        }
        fillDateDefaults();
        const fixedDates = fixPastApplicationDates();
        if (fixedDates.length) {
          notice.value = { open: true, title: "日付を直しました", lines: [fixedDates.join("・") + "が過去の日付だったため、今月に直しました。過去の日付では申請できないので、日を入力し直してください。"] };
        }
        expandedSpouse.value = false;
        expandedChildren.value = [];
        expandedSiblings.value = [];
        expandedParents.value = [];
        expandedSubstitutes.value = [];
      }
      function caseLabel(c) {
        const nm = c.id === activeCaseId.value ? deceased.value.name : (c.data && c.data.deceased && c.data.deceased.name);
        return nm || "被相続人（未入力）";
      }
      function docAvailable(type) {
        const e = docEnabled.value;
        return !!({ ichiranzu: e.ichiranzu, moshidesho: e.moshidesho, ininjo: e.ininjo, setsumeizu: e.setsumeizu,
          kyogisho: e.kyogisho, touki: e.toki, toukiIninjo: e.toukiIninjo, zoyo: e.zoyo, jouto: e.jouto, haigusha: e.haigusha, jusho: e.jusho, decreg: e.decReg, hozon: e.hozon, shinkoku: e.shinkoku, junkakutei: e.junkakutei, bunkatsu: e.bunkatsu, houki: e.houki, iryubun: e.iryubun, kosekireq: e.kosekireq, shounin: e.shounin, willdraft: e.willdraft, izohouki: e.izohouki, kennin: e.kennin })[type];
      }
      function stashActiveCase() {
        const cur = cases.value.find((c) => c.id === activeCaseId.value);
        if (cur) cur.data = buildSaveData();
      }
      function openCase(id) {
        const next = cases.value.find((c) => c.id === id);
        if (!next) return;
        const keep = currentView.value === "preview" ? docType.value : null;
        applyData(next.data || {});
        scheduleMarks(false);
        activeCaseId.value = id;
        if (keep && docAvailable(keep)) showPreview(keep);
        else currentView.value = "input";
      }
      // 上部のプルダウンから被相続人を選ぶ（末尾の「＋ 追加」で新規作成）
      function onCaseSelect(v, ev) {
        if (v === "__add_case__") requestAddCase();
        else if (v === "__new_blank__") addCase();
        else if (v === "__new_copy__") addCaseCopyHeirs();
        else switchCase(v);
        if (ev && ev.target) nextTick(() => { ev.target.value = activeCaseId.value; });
      }
      // 上部のプルダウンから相続パターンを選ぶ（相続パターンの登録は、上部の「管理」のモーダルで行う）
      function onPatternSelect(v, ev) {
        if (v === "__new__") addPattern();
        else activePatternId.value = v;
        if (currentView.value === "preview" && docType.value === "setsumeizu") showPreview("setsumeizu");
        if (ev && ev.target) nextTick(() => { ev.target.value = activePatternId.value; });
      }
      // ------------------------------------------------------------
      // 台帳（人物・不動産の個体管理と、時系列の履歴）。計算は js/ledger.js
      // ------------------------------------------------------------
      //  ・人物の個体ID（pid）と、不動産の個体ID（財産の id）で、手続をまたいで「同じもの」を結ぶ
      //  ・履歴（住所・氏名の変更、不動産の名義の変動）は、台帳（ledger）に日付つきで残す。保存ファイルに入る
      //  ・手続から分かる流れ（被相続人の死亡による相続）は、保存せず、そのつど計算して並べる
      Ledger.shareParser = parseShare;
      // 手続の手引き（js/guide.js の文章）。文章は、HTMLの特殊文字を無害にしてから、**太字** だけを強調にして出す
      const guide = window.GuideData || { asOf: "", intro: "", sections: [] };
      function guideHtml(text) {
        return String(text == null ? "" : text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      }
      // ---- 「？」のモーダルの中身（分類 → テーマ → 項目） ----
      // ブロックの種類は、手続の手引き（js/guide.js）と同じ。raw が真のブロックは、HTMLをそのまま出す（このファイルの中の文章だけ）
      const aboutSections = [
        { title: "このプログラムでできること", blocks: [{ type: "list", raw: true, items: [
          "法務局の見本に沿った<strong>法定相続情報一覧図</strong>（被相続人が上、配偶者が下、作成者は枠で囲む）の作成",
          "<strong>相続関係説明図</strong>、<strong>遺産分割協議書</strong>、<strong>法定相続情報一覧図の申出書</strong>、<strong>相続登記の登記申請書</strong>、<strong>委任状</strong>の作成",
          "数次相続・代襲相続・非嫡出子・半血の兄弟姉妹・二重資格（孫養子など）、未成年者・成年被後見人・被保佐人がいる場合への対応",
          "戸籍謄本の集め方、本人以外の代理人と委任状、法定相続情報一覧図の写しの再交付、提出先ごとの要件、相続登記の期限と必要書類の手引き"
        ] }] },
        { title: "使い方", blocks: [{ type: "ol", raw: true, items: [
          "上のタブの、書類のアイコンで、作りたい書類にチェックを入れます。",
          "人のアイコンのタブで、被相続人と相続人（配偶者・子・親・兄弟姉妹）を入力します。デモを書き換えて、そのまま使うこともできます。",
          "遺産分割協議書や登記申請書を作るときは、「相続財産」「申請情報」のタブも入力します。",
          "上の「（作った書類を選んで表示）」の選択欄で、作った書類を確認して、印刷します。",
          "フロッピーディスクのアイコンで、入力内容を自分のパソコンに保存できます。フォルダのアイコンで、保存した内容を読み込めます。"
        ] }] },
        { title: "入力した内容の扱い（個人情報）", blocks: [{ type: "p", raw: true, text: "このプログラムは、利用者が入力した氏名・住所・生年月日などの<strong>個人情報を、収集しません</strong>。入力した内容は、お使いのブラウザ内の<strong>JavaScriptだけ</strong>で処理し、<strong>外部へ送信されません</strong>。保存は、お使いの機器へのファイル保存です。ブラウザに記録するのは、画面の色（ライトモード・ダークモード）の設定だけです。（画面を動かす部品Vueを読み込むときだけ、インターネットに接続します。）" }] },
        { title: "AIについて（プログラムの作成と、書類の作成）", blocks: [{ type: "p", raw: true, text: "このプログラムは、生成AI（Anthropic社のClaude）を使って作りました（設計・プログラムの作成・動作の確認）。ただし、AIを使ったのは、<strong>プログラムを作るとき</strong>だけです。<strong>書類を作るときに、AIは動いていません</strong>。書類は、プログラムに組み込まれた決まったルール（法務局の見本・記載例など）に従って、入力された内容から作られます。入力した内容が、AIに送られることも、AIの学習に使われることもありません。AIが作ったプログラムなので、誤りが残っていることがあります。提出前に、書類の内容と、法務局の最新の取扱いを確認してください。" }] },
        { title: "相続人が1人だけの場合", blocks: [{ type: "p", raw: true, text: "相続人が1人だけのときは、協議する相手がいないので、遺産分割協議は要りません。その人が全部を単独で相続します（法定相続分は、全部）。ほかの相続人が全員、相続放棄をして、1人になった場合も同じです。ただし、遺言がある場合や、胎児・包括受遺者がいる場合などは、別の扱いになることがあります。" }] },
        { title: "相続人に未成年者がいる場合", blocks: [{ type: "p", raw: true, text: "未成年者は、親権者などの法定代理人が代わりに手続します。親権者と未成年者の両方が相続人で遺産分割協議をするときは、利益が対立するので、家庭裁判所で特別代理人を選任してもらう必要があります。詳しくは、分類「手続の手引き」をご覧ください。" }] },
        { title: "書類を提出する前に", blocks: [{ type: "p", raw: true, text: "このプログラムは、書類の作成を助けるものです。制度や運用は変わることがあり、登記所や提出先によって取扱いが違うこともあります。申出や提出の前に、管轄の登記所と提出先で、最新の取扱いを確認してください。法律の専門家による助言ではありません。" }] }
      ];
      const helpCats = [
        { id: "about", name: "使い方・このプログラムについて" },
        { id: "tabs", name: "各タブの入力のしかた" },
        { id: "tips", name: "注意書き（押印・日付・添付書類など）" },
        { id: "guide", name: "手続の手引き（全体の流れ・期限・戸籍・法定相続情報一覧図の申出・代理人）" },
        { id: "guide2", name: "手続の手引き（相続登記・遺言・配偶者居住権・税金）" },
        { id: "guide3", name: "手続の手引き（相続放棄・特別代理人・未成年者など、家庭裁判所の手続）" },
        { id: "guide4", name: "手続の手引き（相続人申告登記・遺産分割後の登記・遺言書の保管制度）" },
        { id: "guide5", name: "手続の手引き（年金・預貯金・株式など、年金事務所・金融機関の手続）" }
      ];
      // 手続の手引きの節を、2つの分類に分ける（分類 → テーマ（節）→ 項目（節の小見出し）の順に、セレクトボックスで絞り込む）
      const GUIDE_GROUPS = {
        guide: ["flow", "schedule", "koseki", "kosekiread", "who", "apply", "reissue", "destinations", "limits"],
        guide2: ["toki", "kyojuken", "will", "willwords", "willmaking", "executor", "decreg", "tax"],
        guide3: ["capacity", "renounce", "specagent", "auto", "phone"],
        guide4: ["shinkoku", "afterlegal", "yuigonhokan"],   // 節の番号を、表示の順（19〜21）に並べるため、既存の節の番号を変えずに、後ろに足した
        guide5: ["pension", "bank"]
      };
      // 節を、小見出し（type: "h"）ごとの「項目」に分ける。小見出しのない節は、1項目
      function guideItems(sec) {
        const items = [];
        let cur = { title: "概要", blocks: [] };   // 小見出しより前の文章は、「概要」の項目
        sec.blocks.forEach((b) => {
          if (b.type === "h") {
            if (cur.blocks.length > 0) items.push(cur);
            cur = { title: b.text, blocks: [] };
          } else cur.blocks.push(b);
        });
        if (cur.blocks.length > 0) items.push(cur);
        if (items.length === 1) items[0].title = sec.title;
        return items.map((it) => ({ title: it.title, blocks: it.blocks, sources: sec.sources }));
      }
      const helpThemes = computed(() => {
        const c = helpCat.value;
        if (c === "tips") {
          return tipGenres.value.map((g) => ({ name: g.name, items: g.tips.map((t) => ({ key: t.key, title: t.title, kind: t.kind, blocks: [{ type: "list", raw: true, items: t.items }] })) }));
        }
        if (c === "tabs") {
          const flow = inputTabs.value.map((t) => t.label).join(" → ");
          return TAB_HELP_IDS.filter((id) => tabHelp.value[id]).map((id) => {
            const h = tabHelp.value[id];
            const name = id === "pattern" ? "相続パターン（上部の「管理」で入力）" : (id === "ledger" ? "個体・履歴（上部の「管理」で入力）" : h.title);
            return { name, items: [{ title: h.title, blocks: [{ type: "list", raw: true, items: h.items }].concat(id === "docs" || id === "family" || id === "assets" || id === "filing" ? [{ type: "p", text: "入力の順番：" + flow }] : []) }] };
          });
        }
        if (c === "guide" || c === "guide2" || c === "guide3" || c === "guide4" || c === "guide5") {
          const list = c === "guide" ? [{ name: "はじめに", items: [{ title: "手続の手引き（確認日：" + guide.asOf + "）", blocks: [{ type: "note", text: guide.intro }] }] }] : [];
          GUIDE_GROUPS[c].forEach((id) => {
            const s = guide.sections.find((x) => x.id === id);
            if (s) list.push({ name: s.title, items: guideItems(s) });
          });
          return list;
        }
        return aboutSections.map((s) => ({ name: s.title, items: [{ title: s.title, blocks: s.blocks }] }));
      });
      const helpThemeCur = computed(() => helpThemes.value[helpTheme.value] || helpThemes.value[0] || { name: "", items: [] });
      const helpLeaf = computed(() => helpThemeCur.value.items[helpItem.value] || helpThemeCur.value.items[0] || null);
      function helpHtml(b, t) { return b && b.raw ? String(t == null ? "" : t) : guideHtml(t); }
      const ledger = ref(Ledger.emptyLedger());
      const ledgerCauses = ["売買", "贈与", "相続", "遺産分割", "持分移転", "住所変更・更正", "分筆・合筆", "その他"];
      // 全手続の入力データ（開いている手続は、いまの入力内容）
      function ledgerCasesList() {
        return cases.value.map((c) => ({ id: c.id, data: c.id === activeCaseId.value ? buildSaveData() : (c.data || {}) }));
      }
      // 台帳のタブを開いているときだけ計算する
      const ledgerView = computed(() => (manageOpen.value && manageTab.value === "ledger") ? Ledger.buildView(ledgerCasesList(), ledger.value) : null);
      // pid の人物の入力欄（開いている手続は画面の入力欄、ほかの手続は退避したデータ）すべてに fn(人物, 被相続人か) を呼ぶ
      function forEachPersonRecord(pid, fn) {
        cases.value.forEach((c) => {
          if (c.id === activeCaseId.value) {
            if (deceased.value.pid === pid) fn(deceased.value, true);
            forEachPerson((x) => { if (x.pid === pid) fn(x, false); });
          } else if (c.data) {
            if (c.data.deceased && c.data.deceased.pid === pid) fn(c.data.deceased, true);
            Ledger.walkPersons(c.data, (x) => { if (x.pid === pid) fn(x, false); });
          }
        });
      }
      function ledgerPerson(pid) { return (ledger.value.people[pid] = ledger.value.people[pid] || { history: [] }); }
      function ledgerAddHistory(pid, kind) { ledgerPerson(pid).history.push({ id: Ledger.newEntryId(), date: "", kind, value: "", note: "" }); }
      function ledgerRemoveHistory(pid, id) {
        const rec = ledgerPerson(pid), i = rec.history.findIndex((h) => h.id === id);
        if (i >= 0) rec.history.splice(i, 1);
      }
      function ledgerEstate(id) { return (ledger.value.estates[id] = ledger.value.estates[id] || { events: [] }); }
      function ledgerAddEvent(id) { ledgerEstate(id).events.push({ id: Ledger.newEntryId(), date: "", cause: "売買", text: "" }); }
      function ledgerRemoveEvent(id, entryId) {
        const rec = ledgerEstate(id), i = rec.events.findIndex((e) => e.id === entryId);
        if (i >= 0) rec.events.splice(i, 1);
      }
      // 手続によって食い違っている項目を、選んだ値にそろえる（field: name / birth / death / addr）
      function ledgerUnify(pid, field, value) {
        let n = 0;
        forEachPersonRecord(pid, (o, isDec) => {
          const k = (field === "addr" && isDec) ? "lastAddr" : field;
          if (o[k] !== value) { o[k] = value; n++; }
        });
        return n;
      }
      // 履歴の住所を、各手続へ反映する。相続人は「最新の住所」、被相続人は「死亡した日の住所」
      function ledgerApplyAddress(pid) {
        const hist = (ledger.value.people[pid] && ledger.value.people[pid].history) || [];
        let n = 0;
        forEachPersonRecord(pid, (o, isDec) => {
          if (isDec && !Ledger.hasDate(o.death)) return;
          const v = isDec ? Ledger.addressAt(hist, o.death) : Ledger.latestAddress(hist);
          const k = isDec ? "lastAddr" : "addr";
          if (v && o[k] !== v) { o[k] = v; n++; }
        });
        notice.value = { open: true, title: "住所を反映しました", lines: [
          n > 0 ? n + "件の手続の住所を、履歴にそろえました（被相続人は、死亡した日の住所）。" : "履歴から決まる住所は、すでに各手続の入力と同じです（被相続人は、死亡年月日が入力されている手続だけが対象です）。"
        ] };
        return n;
      }
      // 申請人情報（フリガナ・メール・国籍・住民票コード）を、ほかの手続の入力から、空欄のところへ写す
      function ledgerSyncApplicant(pid) {
        const def = defaultApplicant();
        const fields = ["kana", "email", "nationality", "juminCode"];
        const slots = [];       // { obj, key } の表（各手続の、その人の申請人情報）
        cases.value.forEach((c) => {
          const isActive = c.id === activeCaseId.value;
          const data = isActive ? null : c.data;
          let personId = null;
          if (isActive) forEachPerson((x) => { if (x.pid === pid) personId = x.id; });
          else if (data) Ledger.walkPersons(data, (x) => { if (x.pid === pid) personId = x.id; });
          if (personId === null) return;
          let app;
          if (isActive) app = registration.value.applicants;
          else { data.registration = data.registration || {}; app = data.registration.applicants = data.registration.applicants || {}; }
          slots.push({ app, id: personId });
        });
        const isBlank = (k, v) => !v || v === def[k];
        const src = {};
        slots.forEach((sl) => fields.forEach((k) => { const v = (sl.app[sl.id] || {})[k]; if (!isBlank(k, v) && src[k] === undefined) src[k] = v; }));
        let n = 0;
        slots.forEach((sl) => fields.forEach((k) => {
          const cur = (sl.app[sl.id] || {})[k];
          if (src[k] !== undefined && isBlank(k, cur)) { sl.app[sl.id] = Object.assign({}, def, sl.app[sl.id], { [k]: src[k] }); n++; }
        }));
        notice.value = { open: true, title: "申請人情報をそろえました", lines: [n > 0 ? n + "件の空欄に、ほかの手続の入力を写しました。" : "写せる入力はありませんでした（空欄のところだけに写します）。"] };
        return n;
      }
      // 同じ人物かもしれない2つ（氏名と生年月日が同じ）を、同じ人物にまとめる
      function ledgerMerge(keep, drop) {
        if (!window.confirm("この2つを同じ人物としてまとめます。すべての手続で、同じ人として扱われます。よろしいですか？")) return false;
        cases.value.forEach((c) => {
          if (c.id === activeCaseId.value) {
            if (deceased.value.pid === drop) deceased.value.pid = keep;
            forEachPerson((x) => { if (x.pid === drop) x.pid = keep; });
          } else if (c.data) Ledger.replacePid(c.data, drop, keep);
        });
        Ledger.mergeLedgerPeople(ledger.value, drop, keep);
        return true;
      }
      // ---- 二重資格（いま開いている手続）----
      const dualShowFor = (g) => {
        const cur = dualCapacity.value.ichiranzu.show[g.pid];
        return (Array.isArray(cur) && cur.some((c) => g.caps.indexOf(c) >= 0)) ? cur.filter((c) => g.caps.indexOf(c) >= 0) : Ledger.defaultShow(g.caps, dualCapacity.value.policy);
      };
      const dualView = computed(() => {
        if (!(manageOpen.value && manageTab.value === "ledger")) return null;
        const data = { deceased: deceased.value, spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value };
        const map = legalShareMap();
        const firstId = {};
        estateUnitsRaw().forEach((u) => { if (u.pid && firstId[u.pid] === undefined) firstId[u.pid] = u.id; });
        return {
          groups: Ledger.dualGroups(data).map((g) => Object.assign({}, g, {
            share: map[firstId[g.pid]] ? Ledger.fracText(map[firstId[g.pid]]) : "",
            show: dualShowFor(g),
            capNames: g.caps.map((c) => ({ key: c, name: Ledger.CAP_NAMES[c] }))
          })),
          candidates: Ledger.dualCandidates(data),
          hasSpouseSibling: Ledger.dualGroups(data).some((g) => g.caps.indexOf("spouse") >= 0 && (g.caps.indexOf("sibling") >= 0 || g.caps.indexOf("sibling_sub") >= 0))
        };
      });
      // 二重資格の確認（被相続人・相続人タブ）: 自分で気づかなくても、戸籍で見分ける質問と、入力からの自動の気づきを出す
      const dualScreen = computed(() => {
        const data = { deceased: deceased.value, spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value };
        const groups = Ledger.dualGroups(data);
        const has = (g, c) => g.caps.indexOf(c) >= 0;
        const hasPair = (fn) => groups.some(fn);
        const scr = dualCapacity.value.screen;
        const adoptedAny = children.value.some((c) => c && c.isAdopted);
        const deadChild = children.value.some((c) => c && deathKind(c) === "before");
        const qs = [
          { key: "grandchild", q: "被相続人の孫で、被相続人の養子になっている人はいますか？（親が先に亡くなっていて、孫が祖父母の養子にもなっている場合）", look: "孫と、被相続人（祖父母）の戸籍の身分事項欄に「養子縁組」があるかを見ます。", todo: "その孫を、「子（養子）」と、先に亡くなった子の「代襲相続人」の2つの欄に入れ、「同じ人」としてまとめます。", ok: hasPair((g) => has(g, "child") && has(g, "substitute")), suspect: adoptedAny && deadChild ? "養子がいて、先に亡くなった子もいます。その養子は、先に亡くなった子の子（孫）ではありませんか。" : "" },
          { key: "spouseSibling", q: "被相続人の配偶者が、被相続人の兄弟姉妹でもありますか？（配偶者が、被相続人の親と養子縁組をしていた場合など）", look: "配偶者の戸籍の身分事項欄に、被相続人の親との「養子縁組」があるかを見ます。", todo: "", ok: true, okText: "登記実務では、配偶者としての相続分だけを取得し、兄弟姉妹としての資格は認めない取扱いです（昭和23年8月9日民事甲第2371号回答）。入力は、配偶者の欄だけでよく、兄弟姉妹の欄には入れません。", drop: hasPair((g) => has(g, "spouse") && (has(g, "sibling") || has(g, "sibling_sub"))), suspect: "" },
          { key: "adopted", q: "相続人の戸籍に「養子縁組」の記載がある人はいますか？", look: "相続人全員の戸籍の身分事項欄で、「養子縁組」「縁組」の記載を探します。", todo: "その人の欄で「養子」にチェックを入れます（実子と相続分は同じですが、法定相続情報一覧図・相続関係説明図の書き方が変わります）。", ok: adoptedAny || groups.length > 0, suspect: "" }
        ].map((x) => Object.assign(x, { answer: scr[x.key], gap: scr[x.key] === "yes" && !x.ok }));
        const RANK = { child: 1, substitute: 1, parent: 2, sibling: 3, sibling_sub: 3 };
        const mixed = groups.map((g) => ({ g, ranks: g.entries.map((e) => RANK[e.capacity]).filter(Boolean) })).filter((x) => new Set(x.ranks).size > 1)
          .map((x) => ({ pid: x.g.pid, name: x.g.name, capsText: x.g.entries.map((e) => e.label).join("・") }));
        return { qs, mixed, unanswered: qs.filter((x) => !x.answer || x.answer === "unknown").length, gaps: qs.filter((x) => x.gap).length, candidates: Ledger.dualCandidates(data), hints: Ledger.dualHints(data), groups: groups.length };
      });
      // 二重資格の人（同じ個体IDが2つ以上の資格に入っている人）: 個体ID → 資格の名前（一覧のバッジ用）
      const dualPids = computed(() => {
        const data = { deceased: deceased.value, spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value };
        const m = {};
        Ledger.dualGroups(data).forEach((g) => { m[g.pid] = g.caps.map((c) => Ledger.CAP_NAMES[c]).join("・"); });
        return m;
      });
      // 二重資格の人の、氏名・生年月日・死亡・住所は、どの資格の欄で直しても、ほかの資格の欄にも写す（同じ人なので）
      const dualSnap = {};
      const dualSigs = computed(() => {
        const data = { deceased: deceased.value, spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value };
        return Ledger.dualGroups(data).map((g) => g.entries.map((e) => { const q = findPersonById(e.id); return q ? { q, sig: [q.name, q.birth, q.death, q.addr].join("\u0001") } : null; }).filter(Boolean));
      });
      watch(dualSigs, (groups) => {
        groups.forEach((g) => {
          const changed = g.find((x) => dualSnap[x.q.id] !== undefined && dualSnap[x.q.id] !== x.sig);
          if (changed) g.forEach((x) => { if (x !== changed) { x.q.name = changed.q.name; x.q.birth = changed.q.birth; x.q.death = changed.q.death; x.q.addr = changed.q.addr; } });
          g.forEach((x) => { dualSnap[x.q.id] = changed ? changed.sig : x.sig; });
        });
      }, { immediate: true });
      // 配偶者が兄弟姉妹の欄にも入っているとき、兄弟姉妹の欄から外す（登記実務は、配偶者の資格だけ）
      // 順位の違う資格を兼ねる人（子と親、子と兄弟姉妹など）: 登記実務は上の順位の資格だけなので、下の順位の欄から外す
      function dualDropLower(pid) {
        const RANK = { child: 1, substitute: 1, parent: 2, sibling: 3, sibling_sub: 3 };
        const data = { deceased: deceased.value, spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value };
        const g = Ledger.dualGroups(data).find((x) => x.pid === pid); if (!g) return;
        const min = Math.min.apply(null, g.entries.map((e) => RANK[e.capacity]).filter(Boolean));
        const drop = new Set(g.entries.filter((e) => RANK[e.capacity] > min).map((e) => String(e.id)));
        const strip = (arr) => { for (let i = arr.length - 1; i >= 0; i--) { if (drop.has(String(arr[i].id))) arr.splice(i, 1); else if (arr[i].substitutes) strip(arr[i].substitutes); } };
        strip(parents.value); strip(siblings.value);
      }
      // 相続人の一覧（氏名・続柄・生年月日・法定相続分）。入力した内容が、全体として合っているかを、ひと目で確かめる
      const heirOverview = computed(() => {
        const map = legalShareMap();
        return listHeirs().map((h) => {
          const sh = map[h.id];
          return { id: h.id, name: h.name || "（氏名未入力）", role: Ledger.plainRole ? Ledger.plainRole(h.role) : h.role, birth: h.birth || "", share: sh ? sh.d + "分の" + sh.n : "", dual: dualPids.value[h.pid] || "" };
        });
      });
      // 相続人の一覧の行から、その人の入力欄（カード）へ移る。代襲相続人は、その親のカードを開く
      function goHeir(id) {
        const has = (p) => String(p.id) === String(id) || (p.substitutes || []).some(has);
        const top = [].concat(children.value, siblings.value, parents.value).find(has);
        inputTab.value = "family";
        setTimeout(() => {
          const card = top && document.querySelector('.person-item[data-pid="' + top.id + '"]');
          if (card && !card.classList.contains("expanded")) card.click();
          const target = card || document.querySelector('.view-input [data-tab="family"]');
          if (target && target.scrollIntoView) setTimeout(() => target.scrollIntoView({ block: "start", behavior: "smooth" }), 60);
        }, 60);
      }
      function dualDropSibling() {
        const pid = spouse.value && spouse.value.pid; if (!pid) return;
        for (let i = siblings.value.length - 1; i >= 0; i--) if (siblings.value[i].pid === pid) siblings.value.splice(i, 1);
      }
      // 遺産分割協議書に添える「なお書き」: 二重資格の人は、1人として署名するが、どの資格かを明記する（実務の書き方）
      const kyogishoDualNote = computed(() => {
        if (!docs.value.kyogishoDualNote) return [];
        const data = { deceased: deceased.value, spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value };
        return Ledger.dualGroups(data).filter((g) => g.entries.length >= 2).map((g) => (g.name || "氏名未入力") + "は、被相続人の" + g.entries.map((e) => e.label).join("であり、かつ、被相続人の") + "である。");
      });
      function setDualScreen(key, val) { dualCapacity.value.screen[key] = val; }
      // 二重資格の入力を、ボタン1つで済ませる（同じ個体IDの2つ目の資格を、アプリが作る。利用者が2回入力して、まとめる必要がない）
      const dualPick = ref({ grandchild: "", adopted: "" });
      const dualChoices = computed(() => ({
        subs: children.value.flatMap((c) => (c.substitutes || []).map((x) => ({ id: x.id, name: x.name, parentName: c.name || "氏名未入力" }))),
        children: children.value.filter((c) => c && !c.isAdopted).map((c) => ({ id: c.id, name: c.name }))
      }));
      function dualFix(key, id) {
        const extra = { id: 0, isApplicant: false, isCreator: false, substitutes: [] };
        if (key === "grandchild") {
          let src = null; children.value.forEach((c) => (c.substitutes || []).forEach((x) => { if (String(x.id) === String(id)) src = x; }));
          if (!src) return;
          children.value.push(Object.assign({}, src, extra, { id: idCounter++, role: "（子）", isAdopted: true }));
        } else if (key === "spouseSibling") {
          if (!spouse.value || !spouse.value.name) return;
          siblings.value.push(Object.assign({}, spouse.value, extra, { id: idCounter++, role: "（兄弟姉妹）" }));
        } else if (key === "adopted") {
          const c = children.value.find((x) => String(x.id) === String(id)); if (c) c.isAdopted = true;
        }
        dualPick.value[key] = "";
      }
      function findPersonById(id) { let hit = null; forEachPerson((q) => { if (String(q.id) === String(id)) hit = q; }); return hit; }
      // 同じ手続の中の、同じ人（氏名・生年月日が同じ）を、同一人物（二重資格）としてまとめる
      function dualMerge(aId, bId) {
        const a = findPersonById(aId), b = findPersonById(bId);
        if (a && b) b.pid = a.pid;
      }
      // 二重資格を解いて、別の人にする
      function dualSplit(id) { const q = findPersonById(id); if (q) q.pid = Ledger.newPid(); }
      function dualToggleShow(g, cap) {
        const cur = dualShowFor(g).slice();
        const i = cur.indexOf(cap);
        if (i >= 0) { if (cur.length > 1) cur.splice(i, 1); } else cur.push(cap);
        dualCapacity.value.ichiranzu.show[g.pid] = g.caps.filter((c) => cur.indexOf(c) >= 0);
      }
      function dualResetShow(pid) { delete dualCapacity.value.ichiranzu.show[pid]; }

      // ---- 親族関係の台帳（親子・婚姻・縁組）----
      function ledgerImportRelations() {
        const n = Ledger.importRelations(ledgerCasesList(), ledger.value);
        notice.value = { open: true, title: "親族関係を台帳に登録しました", lines: [
          n > 0 ? n + "件の親子・婚姻の関係を、各手続の入力から登録しました。" : "新しく登録する関係はありませんでした。",
          "被相続人の実子は、配偶者の実子でもあるものとして登録しています。違うところ（継子・連れ子など）は、下の一覧で直してください。"
        ] };
        return n;
      }
      function ledgerAddParentChild() { ledger.value.relations.parentChild.push({ id: Ledger.newEntryId(), parent: "", child: "", kind: "natural", adoptedOn: "" }); }
      function ledgerAddMarriage() { ledger.value.relations.marriages.push({ id: Ledger.newEntryId(), a: "", b: "", on: "", endedOn: "" }); }
      function ledgerRemoveRelation(type, id) {
        const list = type === "marriage" ? ledger.value.relations.marriages : ledger.value.relations.parentChild;
        const i = list.findIndex((r) => r.id === id);
        if (i >= 0) list.splice(i, 1);
      }
      const relationView = computed(() => {
        const v = ledgerView.value;
        if (!v) return null;
        const persons = {};
        v.people.forEach((q) => { persons[q.pid] = { name: (q.appearances.map((a) => a.name).find((x) => x) || ""), birth: q.birth, death: q.death }; });
        const rel = ledger.value.relations;
        const complete = { parentChild: rel.parentChild.filter((r) => r.parent && r.child), marriages: rel.marriages.filter((m) => m.a && m.b) };
        const checks = Ledger.checkRelations(complete, persons).map((m) => Object.assign({ caseId: "" }, m));
        ledgerCasesList().forEach((c) => {
          const label = (c.data.deceased && c.data.deceased.name) || "被相続人（未入力）";
          Ledger.checkCase(c.data, label, complete, persons).forEach((m) => checks.push(Object.assign({ caseId: c.id }, m)));
        });
        return {
          options: v.people.map((q) => ({ pid: q.pid, label: (persons[q.pid].name || "（氏名未入力）") + (q.birth ? "（" + q.birth + "）" : "") })),
          checks, parentChild: rel.parentChild, marriages: rel.marriages, activeCaseId: activeCaseId.value
        };
      });
      // 台帳の人物情報（氏名・生年月日・死亡年月日・住所）。足りない人を手続に追加するときに使う
      function personMaster(pid) {
        const v = ledgerView.value;
        const rec = v && v.people.find((q) => q.pid === pid);
        if (!rec) return { name: "", birth: "", death: "", addr: "" };
        const pick = (f) => (rec.appearances.map((a) => a[f]).find((x) => x) || "");
        return { name: pick("name"), birth: pick("birth"), death: pick("death"), addr: pick("addr") };
      }
      // 台帳と食い違う手続（いま開いている手続）を、台帳に合わせて直す
      function ledgerFix(fix) {
        const m = personMaster(fix.pid);
        const fill = (o) => { Object.assign(o, { pid: fix.pid, name: m.name, birth: m.birth, addr: m.addr }); if (m.death) o.death = m.death; };
        const last = (arr) => arr[arr.length - 1];
        const link = ledger.value.relations.parentChild.find((r) => r.parent === deceased.value.pid && r.child === fix.pid);
        if (fix.type === "add_child" || (fix.type === "add_capacity" && fix.capacity === "child")) {
          addChild(); const c = last(children.value); fill(c);
          c.isAdopted = fix.type === "add_child" ? !!fix.adopted : !!(link && link.kind === "adoptive");
          c.role = c.isAdopted ? "（養子）" : "（子）";
        } else if (fix.type === "add_parent") { addParent(); fill(last(parents.value)); }
        else if (fix.type === "add_sibling") { addSibling(); fill(last(siblings.value)); }
        else if (fix.type === "add_spouse") { Object.assign(spouse.value, { pid: fix.pid, name: m.name, birth: m.birth, addr: m.addr }); if (m.death) spouse.value.death = m.death; }
        else if (fix.type === "add_capacity" && fix.capacity === "substitute") {
          const rel = ledger.value.relations;
          const holder = children.value.find((c) => deathKind(c) === "before" && rel.parentChild.some((r) => r.parent === c.pid && r.child === fix.pid));
          if (holder) { addSubstituteTo(holder); const sb = last(holder.substitutes); fill(sb); sb.role = "（代襲者）"; }
          else notice.value = { open: true, title: "追加できません", lines: ["代襲される子（先に亡くなった人）が、この手続に入っていません。先にその人を追加してください。"] };
        } else notice.value = { open: true, title: "自動では追加できません", lines: ["この資格は、人物の欄から手で追加してください。"] };
      }

      function ledgerNotSame(key) { if (ledger.value.notSame.indexOf(key) < 0) ledger.value.notSame.push(key); }

      function switchCase(id) {
        if (id === activeCaseId.value) return;
        stashActiveCase();
        openCase(id);
      }
      // 被相続人（手続）を追加する。入力欄は新しくなり（作成する書類・相続財産・日付なども初期状態）、
      // 引き継ぐのは、data に入れた関係者（人）の情報だけ。origin は「どの人から作ったか」の印
      function addCase(data, origin) {
        demoMode.value = false;
        scheduleMarks(false);
        stashActiveCase();
        const id = newCaseId();
        cases.value.push({ id, data: data || {}, origin: origin || null });
        currentView.value = "input";
        applyData(data || {});
        activeCaseId.value = id;
        inputTab.value = "docs";      // 新しい入力欄は、先に作る書類を選ぶところから
        caseAddOpen.value = false;
      }
      function addCaseBlank() { addCase(); }
      function removeCase(id) {
        if (cases.value.length <= 1) return;
        const target = cases.value.find((c) => c.id === id);
        if (!target) return;
        if (!window.confirm("「" + caseLabel(target) + "」の手続（入力内容）を削除します。よろしいですか？")) return;
        const idx = cases.value.findIndex((c) => c.id === id);
        const wasActive = id === activeCaseId.value;
        cases.value.splice(idx, 1);
        if (wasActive) {
          const next = cases.value[Math.max(0, idx - 1)];
          currentView.value = "input";
          applyData(next.data || {});
          activeCaseId.value = next.id;
        }
      }
      // 現在の相続人（配偶者・子・親・兄弟姉妹）をコピーして、被相続人を追加する
      function addCaseCopyHeirs() {
        const copy = JSON.parse(JSON.stringify({
          spouse: spouse.value, children: children.value, siblings: siblings.value, parents: parents.value
        }));
        const strip = (p) => { p.isApplicant = false; p.isCreator = false; (p.substitutes || []).forEach(strip); };
        strip(copy.spouse); copy.children.forEach(strip); copy.siblings.forEach(strip); copy.parents.forEach(strip);
        addCase(Object.assign({ deceased: { name: "", birth: "", death: "", lastAddr: "", lastHoseki: "" } }, copy));
      }
      // この人を被相続人とする手続を追加する（その人の死亡当時の相続人を流用する）
      //   配偶者 … 被相続人の子（二次相続）
      //   代襲者がいる人 … その代襲者を子として
      //   それ以外 … 相続人は空欄
      function addCaseFromPerson(p) {
        // すでにこの人から作った手続があれば、新しく作らず、その手続を開く
        const exist = linkedCase(p);
        if (exist) { caseAddOpen.value = false; switchCase(exist.id); inputTab.value = "docs"; return; }
        const strip = (x) => { x.isApplicant = false; x.isCreator = false; (x.substitutes || []).forEach(strip); };
        let kids = [];
        if (p.id === "spouse") {
          kids = JSON.parse(JSON.stringify(children.value.filter((c) => !c.death || (c.substitutes || []).length > 0)));
        } else if ((p.substitutes || []).length > 0) {
          kids = JSON.parse(JSON.stringify(p.substitutes));
          kids.forEach((k) => { k.role = "（子）"; k.isAdopted = false; k.isIllegitimate = false; });
        }
        kids.forEach(strip);
        // この人が、いまの手続で取得する不動産は、同じ不動産として、新しい手続に引き継ぐ（持分は、取得する割合）
        const snap = buildSaveData();
        const carried = carryOverEstates(snap, p);
        const data = {
          deceased: { name: p.name || "", birth: p.birth || "", death: p.death || "", lastAddr: p.addr || "", lastHoseki: "", pid: p.pid || Ledger.newPid() },
          children: kids
        };
        // 子（と、その代襲者）の申請人情報（フリガナ・住民票コードなど）も、引き継ぐ
        const appl = {};
        const collect = (arr) => (arr || []).forEach((k) => {
          const a = snap.registration && snap.registration.applicants && snap.registration.applicants[k.id];
          if (a) appl[k.id] = JSON.parse(JSON.stringify(a));
          collect(k.substitutes);
        });
        collect(kids);
        if (carried.length > 0) {
          const pat = newPattern("パターン1");
          carried.forEach((x) => { x.patternId = pat.id; });
          data.successorPatterns = [pat];
          data.activePatternId = pat.id;
        }
        if (carried.length > 0 || Object.keys(appl).length > 0) data.registration = { applicants: appl, properties: carried };
        addCase(data, { caseId: activeCaseId.value, personId: p.id });
        if (carried.length > 0) {
          notice.value = { open: true, title: "不動産を引き継ぎました", lines: [
            (p.name || "この方") + "さんが前の手続で取得する不動産" + carried.length + "件を、この手続の相続財産に引き継ぎました（同じ不動産として、上部の「管理」の「個体・履歴」でつながります）。",
            "被相続人の持分と、評価額を確認してください。"
          ] };
        }
      }
      // いまの手続（snap）で、人物 p が取得する不動産（土地・建物・区分建物）を、p を被相続人とする手続の相続財産にして返す
      function carryOverEstates(snap, p) {
        const out = [];
        const pats = snap.successorPatterns || [];
        ((snap.registration && snap.registration.properties) || []).forEach((pr) => {
          if (!Ledger.REAL_ESTATE[pr.kind]) return;
          const pattern = pats.find((x) => x.id === pr.patternId) || pats[0];
          const units = Ledger.acquirerUnits(snap, pattern);
          const hit = units.find((u) => String(u.id) === String(p.id));
          if (!hit) return;
          const own = Ledger.ownShare(pr);
          const sh = units.length === 1 ? { n: 1, d: 1 } : parseShare(pattern && pattern.shares ? pattern.shares[hit.id] : "");
          const hold = own && sh ? Ledger.reduce(own.n * sh.n, own.d * sh.d) : null;
          const np = JSON.parse(JSON.stringify(pr));
          np.coOwners = [];
          np.decReg = { addr: "", name: "", rank: "" };      // 新しい被相続人の、登記簿上の住所・氏名は、入れ直す
          if (hold && hold.n === hold.d) {
            np.rightKind = "full"; np.deceasedShare = ""; np.valueBasis = "whole";
          } else {
            np.rightKind = "share"; np.deceasedShare = hold ? hold.n + "/" + hold.d : "";
            if (valueIsShareBasis(pr)) {
              // 入力した価額は、前の被相続人の持分の価額。新しい被相続人の持分の価額に直す（直せなければ空欄）
              const scale = (str) => {
                const v = toInt(str);
                if (v <= 0) return str;
                if (!hold || !own) return "";
                return yen(Number(BigInt(v) * BigInt(hold.n) * BigInt(own.d) / (BigInt(hold.d) * BigInt(own.n))));
              };
              np.assessedValue = scale(pr.assessedValue);
              np.landRightValue = scale(pr.landRightValue);
            }
          }
          out.push(np);
        });
        return out;
      }
      // この人から作った手続（あれば）。人物カードのチェックの状態になる
      function linkedCase(p) {
        return cases.value.find((c) => c.origin && c.origin.caseId === activeCaseId.value && c.origin.personId === p.id) || null;
      }
      // 人物カードのチェック: 入れると手続を追加（その手続へ移る）、外すと、その手続を削除（確認あり）
      function toggleCaseFromPerson(p, ev) {
        const on = ev && ev.target ? ev.target.checked : !linkedCase(p);
        if (on) { addCaseFromPerson(p); return; }
        const ex = linkedCase(p);
        if (ex) removeCase(ex.id);
        if (ev && ev.target) nextTick(() => { ev.target.checked = !!linkedCase(p); });
      }
      // 被相続人の追加の選択（旧：選択画面。いまは、ナビの色つきの枠にあるプルダウン）
      const caseAddOpen = ref(false);
      function openCaseAdd() { caseAddOpen.value = true; }
      function closeCaseAdd() { caseAddOpen.value = false; }
      // 新しい被相続人にできる、いまの関係者（「死亡」にチェックが入っている人だけ。代襲者・数次相続人も含む）
      const caseCandidates = computed(() => {
        const list = [];
        const add = (p) => {
          if (!p || !p.name || !p.death) return;
          const linked = !!linkedCase(p);
          list.push({ p, label: ((p.name || "") + (p.role ? " " + p.role : "") + (linked ? "（作成済み）" : "")).trim(), linked });
          (p.substitutes || []).forEach(add);
        };
        add(spouse.value);
        [children, siblings, parents].forEach((g) => g.value.forEach(add));
        return list;
      });
      // 「追加」ボタン: モーダルで、「死亡」にチェックが入っている関係者と、最後に「それ以外」を選ばせる（関係者がいなくても、モーダルは出す）
      function requestAddCase() { caseAddOpen.value = true; }
      function chooseCaseToAdd(index) {
        caseAddOpen.value = false;
        if (index === null || index === undefined || index === "__blank__") { addCase(); return; }
        const cd = caseCandidates.value[Number(index)];
        if (cd) addCaseFromPerson(cd.p);
      }
      function addNextCaseFromSpouse() { if (spouse.value.name) addCaseFromPerson(spouse.value); }

      // ダークモードの切替（js/theme.js）。ボタンのラベルも、theme.js が書き換える
      function toggleTheme() { if (window.ThemeManager) window.ThemeManager.toggleTheme(); }
      function saveToFile() {
        stashActiveCase();
        const snap = buildSaveData();
        // 直下の項目は、いま開いている被相続人の分（旧版の保存形式と互換）。
        // 複数の被相続人は cases にすべて入る。
        const revisedEl = document.getElementById("app-revised");
        const data = Object.assign({
          _format: SAVE_FORMAT, _version: SAVE_VERSION,
          _savedAt: new Date().toISOString(),
          _appRevised: revisedEl ? revisedEl.textContent.trim() : ""
        }, snap, {
          cases: cases.value.map((c) => ({ id: c.id, data: c.data, origin: c.origin || null })),
          activeCaseId: activeCaseId.value,
          ledger: ledger.value
        });
        const json = JSON.stringify(data, null, 2);
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const dateStr = new Date().toISOString().slice(0, 10);
        a.href = url;
        const names = cases.value.map((c) => caseLabel(c)).join("・");
        a.download = `法定相続情報_${names || "未入力"}_${dateStr}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }

      function triggerLoadFile() {
        const input = document.getElementById("load-file-input");
        if (input) input.click();
      }

      function onLoadFileSelected(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            demoMode.value = false;
            scheduleMarks(false);
            const data = JSON.parse(reader.result);
            if (!data || typeof data !== "object" || (data._format && data._format !== SAVE_FORMAT)) {
              throw new Error("not a save file");
            }
            const ver = Number(data._version) || 1;
            loadNotice.value = ver > SAVE_VERSION
              ? "このファイルは、より新しい版（保存形式v" + ver + "）で保存されています。読み込めない項目がある場合があります。"
              : "";
            if (Array.isArray(data.cases) && data.cases.length > 0) {
              cases.value = data.cases.map((c) => ({ id: c.id || newCaseId(), data: c.data || {}, origin: (c.origin && typeof c.origin === "object") ? c.origin : null }));
              cases.value.forEach((c) => Ledger.ensurePids(c.data));      // 個体IDのない古い保存ファイルにも、個体IDを振る
              ledger.value = Ledger.normalizeLedger(data.ledger);
              const act = cases.value.find((c) => c.id === data.activeCaseId) || cases.value[0];
              activeCaseId.value = act.id;
              applyData(act.data);
            } else {
              cases.value = [{ id: "case1", data: null }];
              activeCaseId.value = "case1";
              ledger.value = Ledger.normalizeLedger(data.ledger);
              applyData(data);
            }
            showDemoSelector.value = false;
            currentView.value = "input";
          } catch (e) {
            window.alert("ファイルの読み込みに失敗しました。保存されたJSONファイルを選択してください。");
          } finally {
            event.target.value = "";
          }
        };
        reader.readAsText(file);
      }


      // 「被相続人名義の不動産がある」のチェックを外したら、申出先の登記所の種別から「不動産の所在地」を外す
      watch(() => filing.value.hasRealEstate, (v) => { if (!v && filing.value.officeBasis === "realEstate") filing.value.officeBasis = "applicantAddress"; });
      onUpdated(() => { if (currentView.value === "preview") { fitDocPapers(); updatePaperFit(); } if (DemoMarks) DemoMarks.refresh(); measureNavHeight(); quietAutofill(); });
      onMounted(() => {
        installTipListeners();
        measureNavHeight(); quietAutofill();
        window.addEventListener("resize", measureNavHeight);
        window.addEventListener("resize", () => { if (currentView.value === "preview") updatePaperFit(); });
        if (typeof ResizeObserver !== "undefined") { const nb = document.querySelector(".nav-bar"); if (nb) new ResizeObserver(measureNavHeight).observe(nb); }
        loadSample(0);
        // 起動時は必ず入力欄から（#付きのURLで開き直しても、書類は表示しない）
        if (hashView()) { try { window.location.replace("#"); } catch (e) { /* 無視 */ } }
        window.addEventListener("hashchange", onHashChange);
        document.addEventListener("keydown", (e) => {
          if (e.key !== "Escape") return;
          if (paperNote.value.open) closePaperNote();
          if (caseAddOpen.value) closeCaseAdd();
          if (manageOpen.value) closeManage();
          if (tipsOpen.value) closeTips();
        });
        window.addEventListener("beforeprint", onBeforePrint);
        window.addEventListener("afterprint", removePrintCopies);
      });

      return {
        GUIDE_GROUPS, tokiItem, tokiItems, activeTokiItem, mosItem, mosItems, activeMosItem, marksOn, marksDemo, missingUiOn, toggleMarks, paperNote, openPaperNote, openPaperNoteTip, closePaperNote, guide, guideHtml, helpHtml, aboutSections, helpCats, helpThemes, helpThemeCur, helpLeaf, helpCat, helpTheme, helpItem, onHelpCatChange, onHelpThemeChange, currentFullState, removeSpouse, addSpouse, spouseRow, hosekiAlerts, openTipKey,
        houkiLegateeCandidates, stepNav, goStep, zoyoApplications, shareTransferPlans, shareTransferA, applyShareTransferToPattern, makeShareTransferZoyo, addShareTransferRow, removeShareTransferRow, zoyoProps, zoyoPeople, zoyoPropLabel, addZoyoRow, removeZoyoRow, toggleZoyoProp, deviateInfo, kyogishoWillClause, deviateAllToAgreement, openDeviateNote, roleCandidates, openRoleNote, openCreatorNote, openDeathEstNote, openDualNote, dualStep, jumpMissing, jumpMsg, missingList, checkAllMissing, goMissing, executorInfo, openGuide, decRegInfo, decRegMessage, decRegSummary, decRegApplications, seiseiApplications, seiseiProps, seiseiNotes, expandChild, expandSibling, expandParent, knownAddresses, openNoteHelp, deathMode, isForeigner, looksAbroadAddr, contactLine, abroadAttach, townOf, setTown, townLabel, regKindAll, setRegKindAll, addPatternFor, onPropPatternSelect, patternEmptyFor, propShortName, hozonApplications, shinkokuApplications, junkakuteiApplications, bunkatsuApplications, houkiApplications, houkiCandidates, iryubunApplications, kosekireqApplications, shouninApplications, izohoukiApplications, kenninApplications, docStatusList, existingDocStatus, willDraftModel, willDraftPeople, WILL_PHRASES, WILL_GOALS, willGoalSel, willGoalInfo, willPhraseSel, willPhraseInfo, willTextInput, willTextMatches, applyWillPhrase, isHozon, setHozon, hozonModeOf, decApplicantOptions, DEC_ADDR_CAUSES, haigushaApps, haigushaGroups, haigushaBuildings, HAIGUSHA_CAUSES, haigushaInfoOf, spouseRightTermText, singleHeirNote, minorProcedures, specialAgentDraft, copyText, moshideRealEstateLines, repRoleOptions, legalWarnings, tokiPrep, tokiChecklist, toggleChecklist, setApplicantField, applicantInfo,
        ledger, ledgerView, ledgerCauses, ledgerAddHistory, ledgerRemoveHistory, ledgerAddEvent, ledgerRemoveEvent,
        ledgerUnify, ledgerApplyAddress, ledgerSyncApplicant, ledgerMerge, ledgerNotSame, assessedLabel, propertyValue, valueIsShareBasis, ninCalc, syncAuthorized, depreciationRate,
        dualCapacity, dualView, dualMerge, dualScreen, dualPids, dualDropSibling, dualDropLower, heirOverview, goHeir, kyogishoDualNote, setDualScreen, dualPick, dualChoices, dualFix, dualSplit, dualToggleShow, dualResetShow, relationView,
        ledgerImportRelations, ledgerAddParentChild, ledgerAddMarriage, ledgerRemoveRelation, ledgerFix, estateUnits, legalShareMap, listHeirs,
        currentView, showDemoSelector, expandedSpouse, expandedChildren, expandedSiblings, expandedParents,
        expandedSubstitutes, toggleSubstitute, isSubExpanded,
        deceased, spouse, children, siblings, parents, creator,
        docType, filing, applicantPerson, extraRelations,
        successorPatterns, activePatternId, activePattern, isSucc, setSucc,
        goTo, registration, applications, jushoApplications, jushoCandidates, jushoPeople, coOwnerEntry, toggleCoOwner, setCoOwnerRank, addrChangeInfo, setAddrChangeField, agentCandidates, onCreatorAgentPick, onTokiAgentPick, addProperty, removeProperty, openProps, isPropOpen, toggleProp, setAllProps, propHeading, addFromSelect, canonicalCity, addSiteRight, removeSiteRight,
        applicantInfo, setApplicantField, purposeOf,
        acquirersOf, sharesStatus, getShare, setShare, splitEqually, shareLabel, yen, areaText,
        will, WILL_KINDS, willKindOptions, spouseCanHaveRight, willNeedsKenin, addLegatee, removeLegatee, setPatternBasis, willPatterns, willWarnings, isLegatee, patternBasis, tokiChecklistTitle, nonHeirFraction,
        addMother, removeMother, motherLabel, onIllegitimateChange,
        tip, tipDef, deadApi, demoMode, notice, closeNotice, spouseIsHeir, toggleDead, deathDateEntered, checkHeirStatus, deathJudge, deathJudgeText, deathBadge, substitutesWanted, parseJa, compareJa, checkJaDate, tipsOpen, openTips, closeTips, tipList, tipGenres, onTipEnter, onTipLeave, closeTip,
        docs, agreement, docEnabled, kyogishoAdvice, multiPattern, needShares, fitDocPapers, paperFit, paperScale, isCompactDead, pickDemo, clampCopies, printCopies, linkedCase, toggleCaseFromPerson, caseAddOpen, openCaseAdd, closeCaseAdd, caseCandidates, requestAddCase, chooseCaseToAdd, addCaseBlank, openHelp, closeHelp, tabHelp, currentHelp, tabHelpShort, loadNotice, SAVE_VERSION, inputTab, inputTabs, activeInputTab, filingTab, filingTabs, activeFilingTab, filingGroups, activeFilingGroup, filingTabsInGroup, selectFilingGroup, activeTabTitle, manageOpen, manageTab, openManage, closeManage,
        assetDemos: AssetDemos, applyAssetDemo, isRealEstate, assetKindLabel, assetSummary, assetDemosFor, parseShare, shareInterpret, prefRegions, prefOf, setPref, muniOf, muniGroups, setMunicipality, onPostalInput, prefPriority, filingOfficeAddress, kyoKindWord, copyDateToAll, docCounts, canFillLegal, fillLegalShares, usesPatterns, onPurposeRealEstateChange,
        patternLabel, zen, acquirerText, kyogishoGroups, kyogishoNos, kyogishoSigners,
        futureHeirName, propertyLines, applicantList, joinNames, allocationRows,
        onCaseSelect, onPatternSelect, addCaseCopyHeirs, addCaseFromPerson, patternHeirsText, patternAssetsText, patternDocsText,
        cases, activeCaseId, caseLabel, switchCase, addCase, removeCase, addNextCaseFromSpouse, legalShareMap, openDiagramForApplication,
        acqShareLabel, propertyShareText, kyoShareNote, propertyTaxLine, propertyShareDescription,
        deathKind, patternRows, patternWarnings, isDeadOwner, ownerName, exemptClauseText, estateUnits, onTokiAgentToggle, copyAgentFromIchiranzu,
        exemptionStatus, legalLabel, hasLegalRep, possibleMinor, legalWarnings, kyogishoSignerList,
        addPattern, duplicatePattern, removePattern, changePreviewPattern,
        currentPage, totalPages, renderedPages, goToPage, nextPage, prevPage,
        showChildren, showSiblings, showParents,
        effectiveChildCount, effectiveParentCount,
        parentsBlockedReason, siblingsBlockedReason,
        hasIllegitimateChild, illegitimateApplicable, illegitimateDateStatus,
        hasFatherSideHalfSibling, hasMotherSideHalfSibling,
        toggleChild, toggleSibling, toggleParent,
        toggleCreator, creatorPerson,
        loadSample, addChild, removeChild,
        addSubstituteTo, removeSubstituteFrom,
        addSibling, removeSibling, addSiblingSubstitute, removeSiblingSubstitute,
        addParent, removeParent,
        showPreview, backToInput, printDiagram,
        saveToFile, triggerLoadFile, onLoadFileSelected, toggleTheme
      };
    }
  }).component("substitute-editor", SubstituteEditorComponent).component("date-input", DateInput).component("era-date", EraDate).component("office-picker", OfficePicker).component("address-input", AddressInput).component("paren-input", ParenInput).component("dead-fields", DeadFields)
    .mount("#app");
})();
