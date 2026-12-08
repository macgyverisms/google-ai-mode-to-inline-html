// ==UserScript==
// @name         Google AIモード ログ → インラインHTML変換
// @namespace    https://example.local/ai-mode-export
// @version      2.8.1
// @description  Google AI モードの会話を、吹き出し・見出し・表などの見た目を保ったまま style 属性だけの HTML に変換してコピー／保存します。アメブロなど CSS が使えないブログ向けで、文字数を節約します。LINE 用のテキストにも変換できます。
// @author       macgyverisms
// @license      MIT
// @homepageURL  https://github.com/macgyverisms/google-ai-mode-to-inline-html
// @supportURL   https://github.com/macgyverisms/google-ai-mode-to-inline-html/issues
// @match        https://www.google.com/*
// @match        https://www.google.co.jp/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @connect      *
// @run-at       document-idle
// @inject-into  content
// @updateURL    https://raw.githubusercontent.com/macgyverisms/google-ai-mode-to-inline-html/main/google-ai-mode-to-inline-html.user.js
// @downloadURL  https://raw.githubusercontent.com/macgyverisms/google-ai-mode-to-inline-html/main/google-ai-mode-to-inline-html.user.js
// ==/UserScript==

(function () {
  'use strict';

  const SCRIPT_VERSION = '2.8.1';
  // iPhone / iPad（iPadOS は Mac と同じ UA なのでタッチ点数で判別）
  const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const narrow = () => matchMedia('(max-width: 600px)').matches;

  // ---- 設定 ----------------------------------------------------------
  const CONFIG = {
    // 回答内の画像（カルーセル等）の扱い（コピー用）
    //   'none'  : 入れない（アメブロ向け。文字数を消費しない）
    //   'link'  : 元の画像URLを参照（1枚150字程度。data: 形式の画像は入らない）
    //   'embed' : base64(data URI) で埋め込む（1枚で数万字になることもある）
    // どの場合も変換画面のプレビューには画像を表示し、編集で残した画像だけが保存ファイルに埋め込まれる
    imageMode: 'none',
    // 「.html で保存」したファイルの画像の扱い（文字数制限がないので埋め込み）
    saveImageMode: 'embed',
    // 埋め込む画像の解像度（表示サイズに対する倍率）と JPEG 品質。
    // 大きくすると高精細になるが HTML の文字数も増える
    imageScale: 1.5,
    jpegQuality: 0.82,
    // 引用（出典チップ「サイト名 +1」）を入れるか。変換画面のチェックボックスでも切り替えられ、
    // そちらの選択はブラウザに記憶される。入れる場合は HTML では（<a>サイト名</a>）、
    // LINE 用テキストでは（サイト名 URL）の形になる（URL ぶん文字数が増える）
    citations: false,
    // 追加質問の送信ボタンが出ない問題（Safari＋コンテンツブロッカー等）の補助
    sendAssist: true,
  };

  const TRANSPARENT = /^(rgba\(0, 0, 0, 0\)|transparent)$/;
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'BUTTON', 'INPUT',
    'TEXTAREA', 'SELECT', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'LINK', 'META',
  ]);

  // ---- 会話の検出 ----------------------------------------------------

  // 質問の吹き出し: 背景色あり＋角丸が非対称（例: 24px 4px 24px 24px）
  function isBubble(el) {
    const cs = getComputedStyle(el);
    if (TRANSPARENT.test(cs.backgroundColor)) return false;
    const r = cs.borderRadius.split(' ');
    return r.length === 4 && new Set(r).size > 1 && parseFloat(r[0]) >= 12;
  }

  // 画面に出ない見出し「〇〇 に対する AI モードの回答」
  const ANSWER_HEAD = /\s*に対する\s*AI\s*モードの回答$/;
  const answerHeads = root => [...root.querySelectorAll('h1,h2,h3,h4,[role="heading"]')]
    .filter(e => ANSWER_HEAD.test(e.textContent.trim()));
  const OWN_UI = '[id^="aimode-"]';

  // 変換時に読み飛ばす要素（目安の検出で回答範囲に入ってしまう質問の吹き出しなど）
  const SKIP_ELS = new Set();

  // 文字のある吹き出し（入れ子は外側だけ）
  function textBubbles(root) {
    const all = [...root.querySelectorAll('div')]
      .filter(d => !d.closest(OWN_UI) && isBubble(d) && d.innerText.trim());
    return all.filter(b => !all.some(o => o !== b && o.contains(b)));
  }

  function questionOf(bubble, box) {
    let q = bubble ? (bubble.querySelector('[role="heading"]') || bubble).innerText.trim() : '';
    if (!q && box) {
      const h = answerHeads(box)[0];
      if (h) q = h.textContent.trim().replace(ANSWER_HEAD, '').trim();
    }
    return q;
  }

  function findTurns() {
    SKIP_ELS.clear();
    const turns = [...document.querySelectorAll('div.tonYlb')]
      .filter(t => !t.parentElement.closest('div.tonYlb'));
    if (!turns.length) return findTurnsLoose();
    return turns.flatMap(splitTurn).map(t => {
      // 通常検索から AI モードに切り替えた場合などは、空の吹き出し状の要素が先にあるので、文字のあるものだけ
      const bubble = textBubbles(t)[0] || null;
      const answer = t.querySelector('.pWvJNd') || t.querySelector('.mZJni');
      return { bubble, question: questionOf(bubble, t), answer: answer ? [answer] : [] };
    }).filter(t => t.question || t.answer.length);
  }

  // 通常検索の結果から AI モードで続けて質問した場合などは、1つの tonYlb に複数の往復が入る。
  // 隠し見出しを目印に、見出しを1つだけ含む最大の要素ごとに分ける
  function splitTurn(t) {
    const heads = answerHeads(t);
    if (heads.length < 2) return [t];
    return heads.map(h => {
      let box = h;
      while (box.parentElement !== t && !heads.some(o => o !== h && box.parentElement.contains(o))) box = box.parentElement;
      return box;
    });
  }

  // ページ上部の見出し帯や、画面に出ている質問欄を含むか（各往復の中には非表示の編集欄がある）
  const hasPageChrome = el => !!el.querySelector('header, [role="banner"]') ||
    [...el.querySelectorAll('textarea')].some(t => t.getBoundingClientRect().height > 0);

  // PC 版と画面構造が違う場合（iPhone 等のモバイル版）の目安の検出。
  // 質問の吹き出し（なければ隠し見出し）を目印に、目印を1つだけ含む最大の祖先を1往復とみなす
  function findTurnsLoose() {
    let marks = textBubbles(document.body);
    const byBubble = marks.length > 0;
    if (!byBubble) marks = answerHeads(document.body);
    if (!marks.length) {
      // 質問の目印がなければ、回答の本文欄だけでも書き出す
      const answers = [...document.querySelectorAll('.pWvJNd, .mZJni')]
        .filter((a, _, all) => !all.some(o => o !== a && o.contains(a)));
      return answers.map(a => ({ bubble: null, question: '', answer: [a] }));
    }
    const others = m => marks.filter(o => o !== m);
    const boxes = marks.map(m => {
      let box = m;
      while (box.parentElement && box.parentElement !== document.body &&
        !others(m).some(o => box.parentElement.contains(o)) &&
        !hasPageChrome(box.parentElement)) box = box.parentElement;
      return box;
    });
    // 最後の往復は上限の目印がないので、ほかの往復と同じ階層にそろえる
    if (boxes.length > 1) {
      const level = boxes[0].parentElement;
      const last = boxes.length - 1;
      for (let e = marks[last]; e && e !== document.body; e = e.parentElement) {
        if (e.parentElement === level) { boxes[last] = e; break; }
      }
    }
    return marks.map((m, i) => {
      const box = boxes[i];
      const bubble = byBubble ? m : null;
      let answer;
      const inner = box.querySelector('.pWvJNd') || box.querySelector('.mZJni');
      if (inner) answer = [inner];
      else if (box.innerText.trim().length - (bubble ? bubble.innerText.trim().length : 0) > 20) answer = [box];
      else {
        // 吹き出しと回答が兄弟要素の場合：次の往復の手前までを回答とする
        answer = [];
        for (let s = box.nextElementSibling; s && !boxes.includes(s) && !marks.some(o => s.contains(o)); s = s.nextElementSibling) {
          if (!hasPageChrome(s)) answer.push(s);
        }
      }
      if (bubble) SKIP_ELS.add(bubble);
      return { bubble, question: questionOf(bubble, box), answer };
    }).filter(t => t.question || t.answer.length);
  }

  // 会話が見つからないときの診断情報（不具合報告用。本文は含めない）
  function diagnose() {
    const chain = e => {
      const out = [];
      for (; e && e !== document.documentElement; e = e.parentElement) {
        const cls = [...e.classList].slice(0, 2).join('.');
        out.push(`${e.tagName.toLowerCase()}${cls ? '.' + cls : ''}(${e.childElementCount})`);
      }
      return out.join(' < ');
    };
    const allBubbles = [...document.querySelectorAll('div')].filter(d => !d.closest(OWN_UI) && isBubble(d));
    const lines = [
      `script=${SCRIPT_VERSION} ua=${navigator.userAgent}`,
      `path=${location.pathname} udm=${new URLSearchParams(location.search).get('udm')} width=${innerWidth}`,
      `tonYlb=${document.querySelectorAll('div.tonYlb').length} pWvJNd=${document.querySelectorAll('.pWvJNd').length} mZJni=${document.querySelectorAll('.mZJni').length} bubbles=${allBubbles.length} textBubbles=${textBubbles(document.body).length} heads=${answerHeads(document.body).length}`,
    ];
    allBubbles.slice(0, 4).forEach((b, i) => {
      const cs = getComputedStyle(b);
      lines.push(`bubble${i}: bg=${cs.backgroundColor} r=${cs.borderRadius} len=${b.innerText.trim().length}`, `  ${chain(b)}`);
    });
    answerHeads(document.body).slice(0, 3).forEach((h, i) => lines.push(`head${i}: ${chain(h)}`));
    return lines.join('\n');
  }

  // ---- ユーティリティ ------------------------------------------------

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = s => esc(s).replace(/"/g, '&quot;');
  const px = v => parseFloat(v) || 0;
  const tagOf = el => el.tagName.toUpperCase();

  // rgb(…) → #rrggbb / #rgb（短い方）
  function hex(rgb) {
    const m = rgb.match(/\d+(\.\d+)?/g);
    if (!m) return rgb;
    const h = m.slice(0, 3).map(v => (+v).toString(16).padStart(2, '0')).join('');
    return h[0] === h[1] && h[2] === h[3] && h[4] === h[5] ? `#${h[0]}${h[2]}${h[4]}` : `#${h}`;
  }

  const em = (size, base) => `${+(size / base).toFixed(2)}em`.replace(/^0\./, '.');

  // Google の長いリンク（テキスト断片指定など）を短くする
  function cleanHref(href) {
    try {
      const u = new URL(href);
      if (/^\/url$/.test(u.pathname) && u.searchParams.get('q')) return cleanHref(u.searchParams.get('q'));
      u.hash = u.hash.startsWith('#:~:') ? '' : u.hash;
      return u.href;
    } catch (_) {
      return href;
    }
  }

  function isHidden(el, cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
    if (cs.opacity === '0') return true;
    if (el.hasAttribute('data-ignore-copy') || SKIP_ELS.has(el)) return true;
    if (cs.position === 'absolute' || cs.position === 'fixed') {
      // スクリーンリーダー専用テキスト等
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return true;
    }
    if (cs.display !== 'contents') {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0 && !el.textContent.trim()) return true;
    }
    return false;
  }

  // ---- 書式（太字・斜体・色・サイズ）---------------------------------
  //
  // 本文の基準（色・サイズ）と同じものは出力せず、違う部分だけを
  // <b> <i> <u> <s> や短い style で表す。

  let BASE = { size: 16, color: 'rgb(0, 0, 0)' };

  // 目で見て分かる差だけを書式として残す（わずかな差は文字数の無駄なので無視）
  function fmtOf(cs) {
    const size = px(cs.fontSize);
    return {
      bold: +cs.fontWeight >= 600,
      italic: cs.fontStyle === 'italic',
      color: visibleColor(cs.color) ? hex(cs.color) : null,
      size: Math.abs(size / BASE.size - 1) < 0.15 ? null : size,
    };
  }

  // 有彩色（赤・青など）か、本文よりはっきり薄い色のときだけ true
  function visibleColor(rgb) {
    const c = rgb.match(/\d+/g)?.slice(0, 3).map(Number);
    const b = BASE.color.match(/\d+/g)?.slice(0, 3).map(Number);
    if (!c || !b) return false;
    const chroma = Math.max(...c) - Math.min(...c);
    const light = v => (v[0] + v[1] + v[2]) / 3;
    return chroma > 40 || Math.abs(light(c) - light(b)) > 70;
  }

  const ROOT_FMT = { bold: false, italic: false, color: null, size: null };

  // from → to への差分を開きタグ・閉じタグにする
  function fmtTags(from, to, extra) {
    const style = [];
    if (to.size !== from.size && to.size) style.push(`font-size:${em(to.size, from.size || BASE.size)}`);
    if (to.color !== from.color && to.color) style.push(`color:${to.color}`);
    if (extra) style.push(extra);
    let open = '', close = '';
    if (style.length) { open += `<span style="${style.join(';')}">`; close = '</span>' + close; }
    if (to.bold && !from.bold) { open += '<b>'; close = '</b>' + close; }
    if (to.italic && !from.italic) { open += '<i>'; close = '</i>' + close; }
    return [open, close];
  }

  // ---- 出典チップ -----------------------------------------------------

  function isSourceChip(el) {
    return el.classList.contains('WBgIic') || el.classList.contains('Wg1cdb');
  }

  function renderChip(el) {
    if (!CONFIG.citations) return '';
    // チップ本体は button（例: "富士山NET +1"）。アイコンだけのチップは省略
    const btn = el.querySelector('button') || el;
    const parts = [];
    const tw = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) {
      const p = n.parentElement;
      if (p.closest('[aria-hidden="true"]')) continue;
      if (isHidden(p, getComputedStyle(p))) continue;
      const t = n.textContent.trim();
      if (t) parts.push(t);
    }
    // 「+1」（ほかの出典の数）は、リンク先が1つしか取れないので除く
    const label = parts.join(' ').replace(/\s+/g, ' ').replace(/\s*\+\d+$/, '').trim();
    if (!label) return '';
    const a = el.querySelector('a[href^="http"]');
    const href = a ? cleanHref(a.href) : '';
    if (CONFIG.citeAsText) return esc(`（${label}${href ? ' ' + href : ''}）`);
    return href ? `（<a href="${escAttr(href)}">${esc(label)}</a>）` : esc(`（${label}）`);
  }

  // ---- 数式（LaTeX）---------------------------------------------------
  //
  // アメブロでの実験結果（Mac の Safari / Chrome）に合わせた変換方針:
  //   ・記号だけ → Unicode 文字（→ α ≤ など）。上付き・下付きは Unicode（² ₂）か <sup>/<sub>
  //   ・分数・根号 → MathML（両ブラウザで表示できる。タグが長いので必要なときだけ）
  //   ・ラベル付き矢印（\xrightarrow）→ inline-block＋罫線（MathML の伸びる矢印は Chrome で伸びない）
  //   ・SVG は禁止タグなので使わない
  // 変換できない式は、ページにある MathML（KaTeX 等が埋め込むもの）を整理して使い、
  // それもなければ LaTeX の原文を残す。

  const TEX_SYM = {
    // 矢印
    to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐',
    Leftrightarrow: '⇔', implies: '⟹', impliedby: '⟸', iff: '⟺', longrightarrow: '⟶', longleftarrow: '⟵',
    Longrightarrow: '⟹', Longleftarrow: '⟸', longleftrightarrow: '⟷', mapsto: '↦', uparrow: '↑', downarrow: '↓',
    updownarrow: '↕', nearrow: '↗', searrow: '↘', rightleftharpoons: '⇌', hookrightarrow: '↪',
    // ギリシャ文字
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
    vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ',
    sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    // 関係・演算
    le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', sim: '∼', simeq: '≃', cong: '≅', equiv: '≡',
    propto: '∝', ll: '≪', gg: '≫', in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
    cup: '∪', cap: '∩', setminus: '∖', emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', neg: '¬', lnot: '¬',
    land: '∧', wedge: '∧', lor: '∨', vee: '∨', times: '×', div: '÷', pm: '±', mp: '∓', cdot: '·', ast: '∗', star: '⋆',
    circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗', perp: '⊥', parallel: '∥', mid: '∣', angle: '∠', triangle: '△',
    infty: '∞', partial: '∂', nabla: '∇', sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
    therefore: '∴', because: '∵', prime: '′', degree: '°', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
    ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋',
    lceil: '⌈', rceil: '⌉', vert: '|', Vert: '‖', lvert: '|', rvert: '|', lbrace: '{', rbrace: '}', backslash: '\\',
    checkmark: '✓', square: '□', blacksquare: '■', dagger: '†', S: '§', P: '¶', textbackslash: '\\',
    // 空白
    quad: ' ', qquad: '  ', ',': ' ', ':': ' ', ';': ' ', '>': ' ', ' ': ' ', '!': '',
    // 記号のエスケープ
    '{': '{', '}': '}', '%': '%', '$': '$', '&': '&', '#': '#', '_': '_', '|': '‖',
  };
  // 立体で書く関数名
  const TEX_FUNC = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'log', 'ln', 'lg', 'exp', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'gcd', 'deg', 'arg', 'Pr', 'mod', 'bmod']);
  // 1文字に付ける記号（結合文字）
  const TEX_ACCENT = { bar: '̄', overline: '̅', hat: '̂', widehat: '̂', tilde: '̃', widetilde: '̃',
    vec: '⃗', dot: '̇', ddot: '̈', acute: '́', grave: '̀', breve: '̆', check: '̌' };
  const TEX_TEXT = new Set(['text', 'textrm', 'textnormal', 'mathrm', 'textit', 'mathit', 'textbf', 'mathbf', 'boldsymbol',
    'textsf', 'mathsf', 'texttt', 'mathtt', 'operatorname', 'mbox', 'hbox', 'textup', 'mathbb', 'mathcal', 'mathfrak', 'mathscr']);
  const TEX_IGNORE = new Set(['left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr',
    'displaystyle', 'textstyle', 'scriptstyle', 'limits', 'nolimits', 'middle']);
  const SUP_MAP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ' };
  const SUB_MAP = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' };

  // LaTeX → 構文木。対応していない命令があれば例外を投げる
  function parseTex(src) {
    let i = 0;
    const fail = why => { throw new Error('tex:' + why); };
    const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    function cmdName() {
      i++; // '\'
      if (i >= src.length) fail('end');
      if (/[a-zA-Z]/.test(src[i])) { const s = i; while (i < src.length && /[a-zA-Z]/.test(src[i])) i++; return src.slice(s, i); }
      return src[i++];
    }
    function rawGroup() { // { ... } の中身を文字列のまま（\text 用）
      ws();
      if (src[i] !== '{') { const c = src[i++]; if (c === undefined) fail('arg'); return c; }
      let depth = 0; const s = ++i;
      for (; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === '{') depth++;
        else if (src[i] === '}') { if (!depth) { i++; return src.slice(s, i - 1); } depth--; }
      }
      fail('brace');
    }
    function optArg() { // [ ... ]
      ws();
      if (src[i] !== '[') return null;
      i++;
      const items = seq(']');
      if (src[i] !== ']') fail('bracket');
      i++;
      return { t: 'group', items };
    }
    function arg() {
      ws();
      if (src[i] === '{') { i++; const items = seq('}'); if (src[i] !== '}') fail('brace'); i++; return { t: 'group', items }; }
      const a = atom();
      if (!a) fail('arg');
      return a;
    }
    function atom() {
      ws();
      if (i >= src.length) return null;
      const c = src[i];
      if (c === '{') return arg();
      if (c === '}' || c === ']' || c === '&') return null;
      if (c === '^' || c === '_') fail('script');
      if (c === '~') { i++; return { t: 'ch', s: ' ' }; }
      if (c !== '\\') { i++; return { t: 'ch', s: c === '-' ? '−' : c === "'" ? '′' : c }; }
      const name = cmdName();
      if (name === '\\') fail('newline');
      if (TEX_IGNORE.has(name)) { ws(); if (/^(left|right|middle|big|Big|bigg|Bigg)/.test(name) && src[i] === '.') i++; return atom(); }
      if (Object.hasOwn(TEX_SYM, name)) return { t: 'ch', s: TEX_SYM[name] };
      if (TEX_FUNC.has(name)) return { t: 'text', s: name };
      if (TEX_TEXT.has(name)) return { t: 'text', s: texPlain(rawGroup()) };
      if (name in TEX_ACCENT) {
        const a = arg();
        const s = flatText(a);
        if (s === null || [...s].length !== 1) fail('accent');
        return { t: 'ch', s: s + TEX_ACCENT[name] };
      }
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') return { t: 'frac', n: arg(), d: arg() };
      if (name === 'sqrt') { const idx = optArg(); return { t: 'sqrt', idx, x: arg() }; }
      if (name === 'xrightarrow' || name === 'xleftarrow' || name === 'xLeftarrow' || name === 'xRightarrow' || name === 'xleftrightarrow') {
        const under = optArg();
        const over = arg();
        const head = { xrightarrow: '→', xleftarrow: '←', xRightarrow: '⇒', xLeftarrow: '⇐', xleftrightarrow: '↔' }[name];
        return { t: 'arrow', head, left: name === 'xleftarrow' || name === 'xLeftarrow', over, under };
      }
      if (name === 'overset' || name === 'stackrel') {
        const over = arg(), base = arg();
        const b = flatText(base);
        if (b !== null && /^[→←⇒⇐↔⟶⟵]$/.test(b)) return { t: 'arrow', head: b.replace('⟶', '→').replace('⟵', '←'), left: /[←⇐⟵]/.test(b), over, under: null };
        fail('overset');
      }
      if (name === 'underset') {
        const under = arg(), base = arg();
        const b = flatText(base);
        if (b !== null && /^[→←⇒⇐↔⟶⟵]$/.test(b)) return { t: 'arrow', head: b.replace('⟶', '→').replace('⟵', '←'), left: /[←⇐⟵]/.test(b), over: null, under };
        fail('underset');
      }
      if (name === 'not') { const a = atom(); const s = a && flatText(a); if (s && [...s].length === 1) return { t: 'ch', s: s + '̸' }; fail('not'); }
      fail('cmd ' + name);
    }
    function seq(end) {
      const items = [];
      for (;;) {
        ws();
        if (i >= src.length || src[i] === end) return items;
        if (src[i] === '^' || src[i] === '_') {
          let base = items.pop() || { t: 'ch', s: '' };
          if (base.t !== 'script') base = { t: 'script', base, sub: null, sup: null };
          while (src[i] === '^' || src[i] === '_') {
            const k = src[i++] === '^' ? 'sup' : 'sub';
            if (base[k]) fail('double script');
            base[k] = arg();
            ws();
          }
          items.push(base);
          continue;
        }
        if (src[i] === "'" && items.length) { i++; items.push({ t: 'ch', s: '′' }); continue; }
        const a = atom();
        if (!a) { if (src[i] === end) return items; fail('unexpected ' + src[i]); }
        items.push(a);
      }
    }
    const items = seq(undefined);
    if (i < src.length) fail('trailing');
    return { t: 'group', items };
  }

  // \text{…} の中身（中の \% などだけ戻す）
  const texPlain = s => s.replace(/\\([%$&#_{}])/g, '$1').replace(/\\ /g, ' ').replace(/~/g, ' ');

  // 文字だけでできた部分なら文字列、そうでなければ null
  function flatText(n) {
    if (n.t === 'ch' || n.t === 'text') return n.s;
    if (n.t === 'group') {
      let s = '';
      for (const c of n.items) { const t = flatText(c); if (t === null) return null; s += t; }
      return s;
    }
    return null;
  }

  // 文字数の見積もり（ラベル付き矢印の長さ合わせ用。全角=1、半角=0.55）
  const textEm = s => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 0xff ? 1 : 0.55), 0);
  const ARROW_SPAN = 'display:inline-block;text-align:center;line-height:1.1;vertical-align:middle';

  // 構文木 → HTML（Unicode・<sup>/<sub>・inline-block、分数・根号だけ MathML）
  function texHtml(n) {
    switch (n.t) {
      case 'ch': return n.s === ',' ? ', ' : esc(n.s);
      case 'text': return esc(n.s);
      case 'group': return n.items.map(texHtml).join('').replace(/ +$/, '');
      case 'script': {
        let h = texHtml(n.base);
        for (const k of ['sub', 'sup']) {
          if (!n[k]) continue;
          const s = flatText(n[k]);
          const map = k === 'sup' ? SUP_MAP : SUB_MAP;
          if (s !== null && s && [...s].every(ch => map[ch])) h += [...s].map(ch => map[ch]).join('');
          else h += `<${k}>${texHtml(n[k])}</${k}>`;
        }
        return h;
      }
      case 'sqrt': {
        const s = flatText(n.x);
        if (!n.idx && s !== null && /^[\w.αβγθπ]+$/.test(s) && [...s].length <= 3) return '√' + esc(s);
        return `<math>${texMml(n)}</math>`;
      }
      case 'frac': return `<math>${texMml(n)}</math>`;
      case 'arrow': {
        const over = n.over && n.over.items !== undefined && !n.over.items.length ? null : n.over;
        const label = [over, n.under].filter(Boolean);
        if (!label.length) return n.head === '→' ? '⟶' : n.head === '←' ? '⟵' : n.head;
        const width = Math.max(...label.map(l => textEm(flatText(l) ?? ' '.repeat(6))));
        const dashes = '─'.repeat(Math.max(1, Math.round(width * 0.7) - 1));
        const line = n.head === '↔' ? `←${dashes}→` : n.left ? n.head + dashes : dashes + n.head;
        const small = l => `<span style="font-size:.7em">${texHtml(l)}</span>`;
        return ` <span style="${ARROW_SPAN}">${over ? small(over) + '<br>' : ''}${line}${n.under ? '<br>' + small(n.under) : ''}</span> `;
      }
    }
    return '';
  }

  // 構文木 → MathML（分数・根号の中身用）。ラベル付き矢印は MathML では Chrome で崩れるので例外
  function texMml(n) {
    switch (n.t) {
      case 'ch':
        if (/^\d+$/.test(n.s)) return `<mn>${n.s}</mn>`;
        if (!n.s.trim()) return '<mspace width=".3em"></mspace>';
        if (/^[\p{L}]\p{M}*$/u.test(n.s)) return `<mi>${esc(n.s)}</mi>`;
        return `<mo>${esc(n.s)}</mo>`;
      case 'text': return /^\d+$/.test(n.s) ? `<mn>${n.s}</mn>` : `<mtext>${esc(n.s)}</mtext>`;
      case 'group': {
        // 連続する数字は1つの <mn> にまとめる
        const parts = [];
        for (const c of n.items) {
          const m = texMml(c);
          const prev = parts[parts.length - 1];
          if (prev && /^<mn>[\d.]+<\/mn>$/.test(prev) && (/^<mn>\d+<\/mn>$/.test(m) || m === '<mo>.</mo>')) parts[parts.length - 1] = prev.replace('</mn>', (m === '<mo>.</mo>' ? '.' : m.slice(4, -5)) + '</mn>');
          else parts.push(m);
        }
        return parts.length === 1 ? parts[0] : `<mrow>${parts.join('')}</mrow>`;
      }
      case 'script': {
        const b = texMml(n.base);
        if (n.sub && n.sup) return `<msubsup>${b}${texMml(n.sub)}${texMml(n.sup)}</msubsup>`;
        return n.sup ? `<msup>${b}${texMml(n.sup)}</msup>` : `<msub>${b}${texMml(n.sub)}</msub>`;
      }
      case 'frac': return `<mfrac>${texMml(n.n)}${texMml(n.d)}</mfrac>`;
      case 'sqrt': return n.idx ? `<mroot>${texMml(n.x)}${texMml(n.idx)}</mroot>` : `<msqrt>${texMml(n.x)}</msqrt>`;
    }
    throw new Error('tex:mml ' + n.t);
  }

  // LaTeX → HTML。変換できなければ null
  function texToHtml(tex) {
    try {
      return texHtml(parseTex(tex.trim()));
    } catch (e) {
      if (!/^tex:/.test(e.message)) console.warn('[AIモード変換] 数式の変換に失敗', tex, e);
      return null;
    }
  }

  // ページ上の MathML を、表示に要る最小限のタグ・属性に整理する
  const MML_KEEP_ATTR = { math: ['display'], mo: ['stretchy'], mspace: ['width'], mpadded: [], mstyle: ['displaystyle'], mtd: ['columnspan'], mi: ['mathvariant'] };
  function cleanMathml(math) {
    const out = (n) => {
      if (n.nodeType === Node.TEXT_NODE) return esc(n.textContent.trim() ? n.textContent : '');
      if (n.nodeType !== Node.ELEMENT_NODE) return '';
      const name = n.localName;
      if (name === 'annotation' || name === 'annotation-xml') return '';
      if (name === 'semantics') return [...n.childNodes].map(out).join('');
      const keep = MML_KEEP_ATTR[name] || [];
      let attrs = '';
      for (const a of keep) {
        const v = n.getAttribute(a);
        if (v === null) continue;
        if (name === 'mi' && a === 'mathvariant' && (v !== 'normal' || [...n.textContent].length > 1)) continue; // 既定と同じなら省く
        if (name === 'math' && v !== 'block') continue;
        attrs += ` ${a}="${escAttr(v)}"`;
      }
      return `<${name}${attrs}>${[...n.childNodes].map(out).join('')}</${name}>`;
    };
    return out(math);
  }

  // 数式の要素か（KaTeX / MathJax / 素の MathML / Google の math-inline 等）
  function isMathEl(el) {
    const tag = tagOf(el);
    if (tag === 'MATH' || tag === 'MJX-CONTAINER' || tag === 'MATH-INLINE' || tag === 'MATH-BLOCK') return true;
    const cl = el.classList;
    return cl.contains('katex') || cl.contains('katex-display') || cl.contains('MathJax') || cl.contains('MathJax_Display') ||
      el.hasAttribute('data-math') || el.hasAttribute('data-latex') || el.hasAttribute('data-tex');
  }

  function texOf(el) {
    const ann = el.querySelector('annotation[encoding="application/x-tex"], annotation[encoding="TeX"]');
    if (ann) return ann.textContent;
    for (const a of ['data-math', 'data-latex', 'data-tex']) if (el.hasAttribute(a)) return el.getAttribute(a);
    const src = el.querySelector('.math-src');
    if (src) return src.textContent;
    const scr = el.querySelector('script[type^="math/tex"]') || (el.nextElementSibling?.matches?.('script[type^="math/tex"]') ? el.nextElementSibling : null);
    return scr ? scr.textContent : null;
  }

  function isDisplayMath(el) {
    const tag = tagOf(el);
    return tag === 'MATH-BLOCK' || el.classList.contains('katex-display') || el.classList.contains('MathJax_Display') ||
      el.getAttribute('display') === 'block' || el.getAttribute('display') === 'true' ||
      !!el.querySelector(':scope > math[display="block"], .katex-mathml > math[display="block"]');
  }

  function renderMath(el) {
    const tex = texOf(el);
    const display = isDisplayMath(el);
    let h = tex !== null ? texToHtml(tex) : null;
    if (h === null) {
      const math = tagOf(el) === 'MATH' ? el : el.querySelector('math');
      if (math) {
        h = cleanMathml(math);
        if (display && !/^<math display=/.test(h)) h = h.replace(/^<math>/, '<math display="block">');
      } else if (tex !== null) {
        h = esc(display ? `\\[${tex}\\]` : `\\(${tex}\\)`);
      } else {
        h = esc(el.textContent);
      }
    }
    return { html: h, display };
  }

  // 本文中に LaTeX の原文（\( … \) / \[ … \]）が文字のまま書かれている場合も変換する
  const TEX_IN_TEXT = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;
  function textHtml(s) {
    if (!s.includes('\\')) return esc(s);
    let h = '', last = 0;
    for (const m of s.matchAll(TEX_IN_TEXT)) {
      const conv = texToHtml(m[1] ?? m[2]);
      if (conv === null) continue;
      h += esc(s.slice(last, m.index)) + conv;
      last = m.index + m[0].length;
    }
    return h + esc(s.slice(last));
  }

  // ---- 本体: DOM → HTML ---------------------------------------------
  //
  // ブロック要素は入れ子の div をやめて平らに展開する。
  // 文字の並び（run）は段落 <p> に、リスト・表・区切り線・画像列はそのまま出す。
  // 結果は {type:'run'|'block', html} の配列。

  function collect(el, fmt, items) {
    let run = '';
    const flush = () => {
      if (run.replace(/<br>|\s|&nbsp;/g, '')) {
        const [o, c] = fmtTags(ROOT_FMT, fmt);
        items.push({ type: 'run', html: o + run.trim() + c });
      }
      run = '';
    };
    for (const node of kids(el)) {
      if (node.nodeType === Node.TEXT_NODE) {
        run += textHtml(node.textContent.replace(/[ \t\r\n\f]+/g, ' '));
        continue;
      }
      if (isSourceChip(node)) { run += renderChip(node); continue; }
      if (isMathEl(node)) {
        if (isHidden(node, getComputedStyle(node))) continue;
        const m = renderMath(node);
        // 別行の数式（display）は1段落にする
        if (m.display) { flush(); items.push({ type: 'run', html: m.html }); } else run += m.html;
        continue;
      }
      const cs = getComputedStyle(node);
      if (isHidden(node, cs)) continue;
      if (isInline(node, cs)) {
        run += inline(node, cs, fmt);
        continue;
      }
      flush();
      block(node, cs, items);
    }
    flush();
  }

  // 子ノード列。display:contents の要素は透過して、その子を直接並べる
  function* kids(el) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { yield node; continue; }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(tagOf(node))) continue;
      if (!isSourceChip(node) && !isMathEl(node) && getComputedStyle(node).display === 'contents') yield* kids(node);
      else yield node;
    }
  }

  function isInline(el, cs) {
    if (tagOf(el) === 'BR' || tagOf(el) === 'IMG') return true;
    return /^inline/.test(cs.display) && !(isImageOnlyBlock(el, cs));
  }

  function inlineOf(el, fmt) {
    let html = '';
    for (const c of kids(el)) {
      if (c.nodeType === Node.TEXT_NODE) { html += textHtml(c.textContent.replace(/[ \t\r\n\f]+/g, ' ')); continue; }
      if (isSourceChip(c)) { html += renderChip(c); continue; }
      const cs = getComputedStyle(c);
      if (isHidden(c, cs)) continue;
      html += isMathEl(c) ? renderMath(c).html : inline(c, cs, fmt);
    }
    return html;
  }

  function inline(el, cs, fmt) {
    const tag = tagOf(el);
    if (tag === 'BR') return '<br>';
    if (tag === 'IMG') return renderImg(el);
    const f = fmtOf(cs);
    // 中にブロックがある inline-block 等は改行区切りで中身を出す
    let inner;
    if (/^inline-(block|flex|grid)/.test(cs.display) && [...el.children].some(c => !/^inline|contents|none/.test(getComputedStyle(c).display))) {
      const sub = [];
      collect(el, f, sub);
      inner = sub.map(s => s.html).join('<br>');
      return inner;
    }
    inner = inlineOf(el, f);
    if (!inner.trim()) return inner;

    let extra = '';
    if (!TRANSPARENT.test(cs.backgroundColor)) extra = `background:${hex(cs.backgroundColor)}`;
    const [o, c] = fmtTags(fmt, f, extra);
    let html = o + inner + c;

    const parentDeco = el.parentElement ? getComputedStyle(el.parentElement).textDecorationLine : 'none';
    const deco = cs.textDecorationLine || 'none';
    if (deco.includes('underline') && !parentDeco.includes('underline') && tag !== 'A') html = `<u>${html}</u>`;
    if (deco.includes('line-through') && !parentDeco.includes('line-through')) html = `<s>${html}</s>`;
    if (tag === 'SUP' || tag === 'SUB') html = `<${tag.toLowerCase()}>${html}</${tag.toLowerCase()}>`;
    if (tag === 'CODE' || tag === 'KBD') html = `<code>${html}</code>`;
    if (tag === 'A' && /^https?:/.test(el.href) && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(el.href)) {
      html = `<a href="${escAttr(cleanHref(el.href))}">${html}</a>`;
    }
    return html;
  }

  // ブロック要素を items に追加
  function block(el, cs, items) {
    const tag = tagOf(el);
    const f = fmtOf(cs);
    if (isImageOnlyBlock(el, cs)) {
      const h = renderImageStrip(el);
      if (h) items.push({ type: 'block', html: h });
      return;
    }
    if (tag === 'HR') { items.push({ type: 'block', html: '<hr>' }); return; }
    if (tag === 'UL' || tag === 'OL') { items.push({ type: 'block', html: list(el, cs, f) }); return; }
    if (tag === 'TABLE') { items.push({ type: 'block', html: table(el) }); return; }
    if (tag === 'PRE' || /^pre/.test(cs.whiteSpace)) {
      const t = esc(el.innerText).replace(/\n/g, '<br>');
      items.push({ type: 'block', html: `<p style="font-family:monospace">${t}</p>` });
      return;
    }
    // その他のブロック（div / p / h1-6 / li 以外の list-item 等）は展開する
    collect(el, f, items);
  }

  // 段落列を連結。段落内（li / td）では <p> の代わりに <br> で区切る。
  // 本文では段落の間に <br> を挟む（アメブロの <p> は余白 0 のため）
  function join(items, compact) {
    let html = '';
    let prev = null;
    for (const it of items) {
      if (it.type === 'run') {
        // アメブロは <p> の上下余白が 0 なので、段落が続くときは間に空行（<br>）を入れる
        if (compact) html += (prev === 'run' ? '<br>' : '') + it.html;
        else html += `${prev === 'run' ? '<br>' : ''}<p>${it.html}</p>`;
      } else {
        html += it.html;
      }
      prev = it.type;
    }
    return html;
  }

  function list(el, cs, fmt) {
    const tag = tagOf(el).toLowerCase();
    let lis = '';
    for (const li of el.children) {
      const lcs = getComputedStyle(li);
      if (isHidden(li, lcs)) continue;
      const items = [];
      collect(li, fmtOf(lcs), items);
      const inner = join(items, true);
      if (inner) lis += `<li>${inner}</li>`;
    }
    const type = cs.listStyleType;
    const attr = tag === 'ul' && type === 'circle' ? ' type="circle"' : tag === 'ul' && type === 'square' ? ' type="square"' : '';
    return lis ? `<${tag}${attr}>${lis}</${tag}>` : '';
  }

  function table(el) {
    const rows = [...el.rows];
    if (!rows.length) return '';
    const tw = el.getBoundingClientRect().width || 1;
    let html = '';
    rows.forEach((tr, ri) => {
      const cells = [...tr.cells];
      // 行の下線（セルの border-bottom）は tr にまとめて1回だけ指定
      let line = '';
      const ccs = cells[0] && getComputedStyle(cells[0]);
      if (ccs && px(ccs.borderBottomWidth) > 0 && ccs.borderBottomStyle !== 'none') {
        line = ` style="border-bottom:${ccs.borderBottomWidth} solid ${hex(ccs.borderBottomColor)}"`;
      }
      html += `<tr valign="top"${line}>`;
      for (const c of cells) {
        const cs = getComputedStyle(c);
        const items = [];
        const f = fmtOf(cs);
        const isTh = tagOf(c) === 'TH';
        // th は既定で太字なので、その分は書式差分から除く
        collect(c, isTh ? { ...f, bold: false } : f, items);
        let attrs = isTh ? ' align="left"' : '';
        if (ri === 0) attrs += ` width="${Math.round(c.getBoundingClientRect().width / tw * 100)}%"`;
        const span = ['colspan', 'rowspan'].map(a => {
          const n = parseInt(c.getAttribute(a), 10);
          return n > 1 ? ` ${a}="${n}"` : '';
        }).join('');
        const t = isTh ? 'th' : 'td';
        html += `<${t}${attrs}${span}>${join(items, true)}</${t}>`;
      }
      html += '</tr>';
    });
    return `<table cellpadding="6" style="border-collapse:collapse;width:100%">${html}</table>`;
  }

  // ---- 画像（base64 埋め込み） -----------------------------------------

  // 変換中に見つけた画像。HTML にはいったん目印を置き、後で data URI に差し替える
  let imageJobs = [];

  function registerImage(img, style, fixed) {
    const r = img.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height);
    if (!w || !h) return '';
    const id = imageJobs.length;
    imageJobs.push({ img, w, h });
    // fixed=false の画像は狭い画面で縮むよう max-width を付ける
    const s = [fixed ? '' : 'max-width:100%;height:auto', style].filter(Boolean).join(';');
    return `<img src="\u0000IMG${id}\u0000" width="${w}"${s ? ` style="${s}"` : ''}>`;
  }

  function renderImg(el) {
    if (CONFIG.imageMode === 'none') return '';
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) return '';
    const rad = getComputedStyle(el).borderRadius;
    return registerImage(el, px(rad) ? `border-radius:${rad}` : '');
  }

  // 文字を含まず画像だけで構成されたブロック（画像カルーセル等）
  function isImageOnlyBlock(el, cs) {
    if (/^inline/.test(cs.display) || tagOf(el) === 'TABLE') return false;
    if (el.textContent.trim() || !el.querySelector('img')) return false;
    return [...el.querySelectorAll('img')].some(i => i.getBoundingClientRect().width >= 48);
  }

  // 画面で見えている画像だけを、元と同じく1行に並べる（幅は割合指定なので狭い画面でも縮む）
  function renderImageStrip(el) {
    if (CONFIG.imageMode === 'none') return '';
    // 横スクロールで隠れている画像を除くため、はみ出しを切り取る要素の範囲で判定
    // （el 自身が display:contents で幅0のこともあるので、幅のある要素だけ見る）
    let clip = { left: -Infinity, right: Infinity };
    const clipper = [el, ...el.querySelectorAll('*')].find(e => {
      if (e.tagName === 'IMG') return false;
      const c = getComputedStyle(e);
      return c.display !== 'contents' && c.overflowX !== 'visible' && e.getBoundingClientRect().width > 0;
    }) || (() => {
      for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
        if (getComputedStyle(e).overflowX !== 'visible' && e.getBoundingClientRect().width > 0) return e;
      }
      return null;
    })();
    if (clipper) {
      const r = clipper.getBoundingClientRect();
      clip = { left: r.left, right: r.right };
    }
    // カルーセルの角丸は、画像ではなく外枠で付いていることが多い
    let clipRadius = '';
    for (let e = el; e && e !== el.parentElement?.parentElement; e = e.parentElement) {
      const c = getComputedStyle(e);
      if (px(c.borderRadius) > 0 && c.overflow !== 'visible') { clipRadius = c.borderRadius; break; }
    }
    const imgs = [...el.querySelectorAll('img')].filter(i => {
      const c = getComputedStyle(i);
      if (c.display === 'none' || c.visibility === 'hidden') return false;
      const r = i.getBoundingClientRect();
      if (r.width < 48 || r.height < 48) return false;
      const visible = Math.min(r.right, clip.right) - Math.max(r.left, clip.left);
      return visible >= r.width * 0.5;
    });
    if (!imgs.length) return '';
    const GAP = 1; // %
    const widths = imgs.map(i => i.getBoundingClientRect().width);
    const sum = widths.reduce((a, b) => a + b, 0);
    const avail = 99.5 - GAP * (imgs.length - 1); // 端数で折り返さないよう少し余裕を残す
    const rowW = Number.isFinite(clip.right - clip.left) ? clip.right - clip.left : sum;
    const scale = Math.min(1, (rowW * avail / 100) / sum);
    const r0 = clipRadius ? clipRadius.split(' ')[0] : '';
    const html = imgs.map((i, k) => {
      const c = getComputedStyle(i);
      // 外枠の角丸は、左端の画像の左側と右端の画像の右側にだけ付ける
      let radius = px(c.borderRadius) ? c.borderRadius : '';
      if (r0 && imgs.length === 1) radius = r0;
      else if (r0 && k === imgs.length - 1) radius = `0 ${r0} ${r0} 0`;
      else if (r0 && k === 0 && !radius) radius = `${r0} 0 0 ${r0}`;
      const s = [`width:${+(widths[k] * scale / rowW * 100).toFixed(1)}%;height:auto`,
        k < imgs.length - 1 ? `margin-right:${GAP}%` : '', radius ? `border-radius:${radius}` : '']
        .filter(Boolean).join(';');
      return registerImage(i, s, true);
    }).join('');
    return `<div style="line-height:0;margin-bottom:1em">${html}</div>`;
  }

  function gmRequest() {
    if (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function') return GM.xmlHttpRequest;
    if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
    return null;
  }

  function gmFetchBlob(url) {
    const req = gmRequest();
    if (!req) return Promise.resolve(null);
    return new Promise(resolve => {
      try {
        req({
          method: 'GET', url, responseType: 'blob', timeout: 20000,
          onload: r => {
            const ok = (r.status >= 200 && r.status < 300) || r.status === 0;
            const body = r.response;
            if (!ok || !body) return resolve(null);
            resolve(body instanceof Blob ? body : new Blob([body]));
          },
          onerror: () => resolve(null),
          ontimeout: () => resolve(null),
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function loadBlob(src) {
    try {
      const res = await fetch(src, { mode: 'cors', credentials: 'omit' });
      if (res.ok) return await res.blob();
    } catch (_) { /* CORS 等で失敗したら GM_xmlhttpRequest へ */ }
    return gmFetchBlob(src);
  }

  // 表示サイズ×imageScale まで縮小して data URI 化（小さい画像は透過を保つため PNG）
  function encode(source, natW, natH, job) {
    const scale = Math.min(1, (job.w * CONFIG.imageScale) / natW);
    const cw = Math.max(1, Math.round(natW * scale));
    const ch = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    const small = job.w <= 64;
    if (!small) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
    }
    ctx.drawImage(source, 0, 0, cw, ch);
    return small ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', CONFIG.jpegQuality);
  }

  async function toDataUri(job) {
    const img = job.img;
    const src = img.currentSrc || img.src || '';
    if (!src) return null;
    // data: や同一オリジンの画像はそのまま canvas に描ける
    if (img.complete && img.naturalWidth) {
      try { return encode(img, img.naturalWidth, img.naturalHeight, job); } catch (_) { /* tainted */ }
    }
    if (/^data:/.test(src)) return src;
    const blob = await loadBlob(src);
    if (!blob) return null;
    try {
      const bmp = await createImageBitmap(blob);
      return encode(bmp, bmp.width, bmp.height, job);
    } catch (_) {
      return null;
    }
  }

  // 変換画面での編集用の画像URL（data: は長いので blob: にして短くする）
  function workSrc(job) {
    const src = job.img.currentSrc || job.img.src || '';
    if (!/^data:/.test(src)) return src;
    try {
      const [head, body] = src.split(',');
      const type = head.match(/^data:([^;]+)/)?.[1] || 'image/png';
      const bin = /;base64$/.test(head) ? atob(body) : decodeURIComponent(body);
      const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
      return URL.createObjectURL(new Blob([bytes], { type }));
    } catch (_) {
      return src;
    }
  }

  async function resolveImages(html) {
    if (CONFIG.imageMode === 'work') {
      // 編集用：画像は表示できるURLにし、どの画像かを data-aimg で覚えておく
      const jobs = imageJobs;
      html = html.replace(/<img src="\u0000IMG(\d+)\u0000"/g, (tag, id) => {
        const src = workSrc(jobs[+id]);
        return src ? `<img data-aimg="${id}" src="${escAttr(src)}"` : '<img';
      }).replace(/<img(?! data-aimg)[^>]*>/g, '');
      return { html, total: jobs.length, failed: 0, linked: 0, jobs };
    }
    // 'link' のときは埋め込まず、下の処理で元URLを使う
    const results = CONFIG.imageMode === 'embed'
      ? await Promise.all(imageJobs.map(toDataUri))
      : imageJobs.map(() => null);
    let failed = 0, linked = 0;
    html = html.replace(/<img src="\u0000IMG(\d+)\u0000"[^>]*>/g, (tag, id) => {
      let uri = results[+id];
      if (!uri) {
        // 埋め込めなかったら、外部URLの画像はリンクのまま使う
        const src = imageJobs[+id].img.currentSrc || imageJobs[+id].img.src || '';
        if (/^https?:/.test(src) && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(src)) {
          uri = escAttr(src);
          linked++;
        } else {
          failed++;
          return '';
        }
      }
      return tag.replace(`\u0000IMG${id}\u0000`, uri);
    });
    // 画像がすべて取れなかった画像列は空の div になるので除去
    html = html.replace(/<div style="line-height:0;margin-bottom:1em"><\/div>/g, '');
    return { html, total: imageJobs.length, failed, linked };
  }

  // ---- 質問の吹き出し -------------------------------------------------

  function renderQuestion(turn) {
    const b = turn.bubble;
    const cs = b ? getComputedStyle(b) : null;
    // 吹き出し内の実際の余白（入れ子のpaddingを合算）
    let padV = 12, padH = 16;
    if (b) {
      padV = 0; padH = 0;
      for (let e = b; e && e.childElementCount; e = e.firstElementChild) {
        const c = getComputedStyle(e);
        padV += px(c.paddingTop); padH += px(c.paddingLeft);
        if (e.innerText.trim() !== b.innerText.trim()) break;
      }
      padV = padV || 12; padH = padH || 16;
    }
    const bg = cs ? hex(cs.backgroundColor) : '#f0f2f5';
    const radius = cs ? cs.borderRadius : '24px 4px 24px 24px';
    const lines = turn.question.split('\n').map(esc).join('<br>');
    // 幅は割合指定で狭い画面でもはみ出さない。
    // display:inline-block が除去されても margin-left:auto で右寄せを保つ
    return `<div style="text-align:right;margin:1em 0">` +
      `<div style="display:inline-block;max-width:85%;margin-left:auto;text-align:left;` +
      `background:${bg};border-radius:${radius};padding:${padV}px ${padH}px">${lines}</div></div>`;
  }

  // ---- 全体の組み立て ------------------------------------------------

  async function buildHtml(opts = {}) {
    const saved = { ...CONFIG };
    Object.assign(CONFIG, opts);
    try {
      return await buildHtmlInner();
    } finally {
      // 一時的に足した項目（citeAsText 等）も消して元に戻す
      for (const k of Object.keys(CONFIG)) if (!(k in saved)) delete CONFIG[k];
      Object.assign(CONFIG, saved);
    }
  }

  async function buildHtmlInner() {
    imageJobs = [];
    const turns = findTurns();
    if (!turns.length) {
      const err = new Error('AIモードの会話が見つかりませんでした。');
      err.diag = diagnose();
      throw err;
    }
    BASE = dominantText(turns.flatMap(t => t.answer));
    const ROOT = { bold: false, italic: false, color: null, size: null };
    const body = turns.map(t => {
      const q = t.question ? renderQuestion(t) : '';
      const items = [];
      for (const a of t.answer) collect(a, ROOT, items);
      return q + join(items, false);
    }).join('');
    // 長い英数字が狭い画面ではみ出さないよう、全体に折り返し指定だけ付ける
    const html = `<div style="overflow-wrap:anywhere">${tidy(body)}</div>`;
    return resolveImages(html);
  }

  // ---- LINE 用プレーンテキスト ----------------------------------------
  //
  // 上で作った簡潔なHTMLを、記号で構造を表したテキストに機械的に変換する。

  const SEP = '━━━━━━━━━━';

  async function buildLineText(opts = {}) {
    const { html } = await buildHtml({ imageMode: 'none', citeAsText: true, ...opts });
    const doc = new DOMParser().parseFromString(trustedHtml(`<body>${html}</body>`), 'text/html');
    const root = doc.body.firstElementChild;
    const lines = [];
    let turn = 0;
    for (const node of root.children) {
      const style = node.getAttribute('style') || '';
      const tag = tagOf(node);
      if (tag === 'DIV' && style.startsWith('text-align:right')) {
        if (turn++) lines.push('', SEP);
        lines.push('【質問】', ...textLines(node), '', '【回答】');
      } else if (tag === 'P') {
        lines.push(...paragraph(node), '');
      } else if (tag === 'UL' || tag === 'OL') {
        lines.push(...listLines(node, 0), '');
      } else if (tag === 'TABLE') {
        lines.push(...tableLines(node), '');
      }
      // HR・画像列は出力しない
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  // 要素内の文字を行の配列に（<br> で改行、ネストしたリストは除外）
  function textLines(el) {
    let s = '';
    const walk = n => {
      for (const c of n.childNodes) {
        if (c.nodeType === Node.TEXT_NODE) s += c.textContent;
        else if (c.nodeType !== Node.ELEMENT_NODE) continue;
        else if (tagOf(c) === 'BR') s += '\n';
        else if (tagOf(c) === 'MATH') s += mathText(c);
        else if (tagOf(c) === 'SUP' || tagOf(c) === 'SUB') s += scriptText(textLines(c).join(' '), tagOf(c) === 'SUP');
        else if (tagOf(c) === 'SPAN' && c.getAttribute('style') === ARROW_SPAN) s += arrowText(c);
        else if (!/^(UL|OL|IMG)$/.test(tagOf(c))) walk(c);
      }
    };
    walk(el);
    return s.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  }

  // 上付き・下付き → Unicode（² ₂）にできなければ ^(…) / _(…)
  function scriptText(t, up) {
    const map = up ? SUP_MAP : SUB_MAP;
    if (t && [...t].every(ch => map[ch])) return [...t].map(ch => map[ch]).join('');
    return (up ? '^' : '_') + ([...t].length > 1 ? `(${t})` : t);
  }

  // ラベル付き矢印（inline-block の2〜3段）→ 「─ラベル→」の1行
  function arrowText(span) {
    const rows = [''];
    for (const c of span.childNodes) {
      if (c.nodeType === Node.ELEMENT_NODE && tagOf(c) === 'BR') rows.push('');
      else rows[rows.length - 1] += c.nodeType === Node.ELEMENT_NODE && tagOf(c) === 'MATH' ? mathText(c) : c.textContent;
    }
    const k = rows.findIndex(r => /─/.test(r));
    if (k < 0) return rows.join(' ');
    const line = rows[k];
    const label = rows.filter((_, j) => j !== k).map(r => r.trim()).filter(Boolean).join('／');
    if (/^[←⇐]/.test(line) && /[→⇒]$/.test(line)) return `${line[0]}─${label}─${line.slice(-1)}`;
    if (/^[←⇐]/.test(line)) return `${line[0]}─${label}─`;
    return `─${label}─${line.slice(-1)}`;
  }

  // MathML → 1行の文字（LINE 用）。分数は (a)/(b)、根号は √(x)
  function mathText(n) {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent.trim();
    if (n.nodeType !== Node.ELEMENT_NODE) return '';
    const kids = [...n.children];
    const sub = c => mathText(c);
    const wrap = c => { const t = sub(c); return [...t].length > 1 ? `(${t})` : t; };
    const script = (c, map) => scriptText(sub(c), map === SUP_MAP);
    switch (n.localName) {
      case 'mfrac': return `${wrap(kids[0])}/${wrap(kids[1])}`;
      case 'msqrt': return `√${[...kids.map(sub).join('')].length > 1 ? `(${kids.map(sub).join('')})` : kids.map(sub).join('')}`;
      case 'mroot': return `${sub(kids[1])}√${wrap(kids[0])}`;
      case 'msup': return sub(kids[0]) + script(kids[1], SUP_MAP);
      case 'msub': return sub(kids[0]) + script(kids[1], SUB_MAP);
      case 'msubsup': return sub(kids[0]) + script(kids[1], SUB_MAP) + script(kids[2], SUP_MAP);
      case 'mover': case 'munder': return `${sub(kids[0])}(${sub(kids[1])})`;
      case 'munderover': return `${sub(kids[0])}(${sub(kids[1])}〜${sub(kids[2])})`;
      case 'mspace': return ' ';
      case 'mtable': return `[${kids.map(sub).join('; ')}]`;
      case 'mtr': return kids.map(sub).join(', ');
      case 'annotation': case 'annotation-xml': return '';
    }
    return [...n.childNodes].map(mathText).join('');
  }

  function paragraph(p) {
    const lines = textLines(p);
    if (!lines.length) return [];
    const text = p.textContent.trim();
    const only = p.children.length === 1 && p.firstElementChild.textContent.trim() === text ? p.firstElementChild : null;
    const size = only && tagOf(only) === 'SPAN' ? parseFloat((only.getAttribute('style') || '').match(/font-size:([\d.]+)em/)?.[1]) : 0;
    if (size > 1.05) return ['■ ' + lines.join(' ')];
    const allBold = only && (tagOf(only) === 'B' || only.querySelector(':scope > b')?.textContent.trim() === text);
    // 全体が太字の短い行だけを小見出しとみなす（太字の強調文は除く）
    if (allBold && text.length <= 50 && !/[。．.！？!?]$/.test(text)) return ['◆ ' + lines.join(' ')];
    return lines;
  }

  function listLines(list, depth) {
    const out = [];
    const indent = '　'.repeat(depth);
    [...list.children].forEach((li, i) => {
      const mark = tagOf(list) === 'OL' ? `${i + 1}. ` : '・';
      textLines(li).forEach((l, k) => out.push(k ? `${indent}　${l}` : `${indent}${mark}${l}`));
      for (const sub of li.querySelectorAll(':scope > ul, :scope > ol')) out.push(...listLines(sub, depth + 1));
    });
    return out;
  }

  // 表は「▼ 1列目」＋「見出し：値」の縦並びにする（スマホで読みやすい）
  function tableLines(table) {
    const rows = [...table.rows];
    if (!rows.length) return [];
    const hasHead = [...rows[0].cells].every(c => tagOf(c) === 'TH');
    const heads = hasHead ? [...rows[0].cells].map(c => textLines(c).join(' ')) : [];
    const out = [];
    for (const tr of rows.slice(hasHead ? 1 : 0)) {
      const cells = [...tr.cells].map(textLines);
      out.push(`▼ ${(cells[0] || []).join(' ')}`);
      cells.slice(1).forEach((ls, k) => {
        if (!ls.length) return;
        const h = heads[k + 1];
        out.push(`　${h ? `${h}：` : ''}${ls[0]}`, ...ls.slice(1).map(l => `　　${l}`));
      });
    }
    return out;
  }

  // 本文として最も多く使われている文字サイズ・色（＝出力では指定しない基準）
  function dominantText(roots) {
    const sizes = new Map(), colors = new Map();
    for (const root of roots) {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = tw.nextNode())) {
        const len = n.textContent.trim().length;
        if (!len || !n.parentElement) continue;
        // 画面に出ない文字・読み飛ばす要素（質問の吹き出し等）は数えない
        if (!n.parentElement.getClientRects().length || [...SKIP_ELS].some(s => s.contains(n))) continue;
        const cs = getComputedStyle(n.parentElement);
        sizes.set(cs.fontSize, (sizes.get(cs.fontSize) || 0) + len);
        colors.set(cs.color, (colors.get(cs.color) || 0) + len);
      }
    }
    const top = m => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return { size: px(top(sizes)) || 16, color: top(colors) || 'rgb(0, 0, 0)' };
  }

  // 冗長な空白・タグの整理
  function tidy(html) {
    let prev;
    do {
      prev = html;
      html = html
        .replace(/<(b|i|u|s)><\/\1>/g, '')
        .replace(/<\/(b|i|u|s)>(\s*)<\1>/g, '$2') // </b><b> の連結
        .replace(/<span style="[^"]*"><\/span>/g, '')
        .replace(/<p>\s*<\/p>/g, '');
    } while (html !== prev);
    return html.replace(/ {2,}/g, ' ').replace(/\s*<br>\s*/g, '<br>').replace(/<p>\s+/g, '<p>').replace(/\s+<\/p>/g, '</p>');
  }

  // ---- UI ------------------------------------------------------------

  function fileName() {
    const t = (document.title || 'ai-mode').replace(/ - Google 検索$|- Google Search$/, '').trim();
    return `${t.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'ai-mode'}.html`;
  }

  function download(html) {
    const doc = `<!DOCTYPE html>\n<html lang="ja"><head><meta charset="utf-8"><title>${esc(document.title)}</title></head><body>\n${html}\n</body></html>\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
    a.download = fileName();
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      // iOS は 16px 未満の入力欄を選択すると画面が拡大されるので 16px にする
      ta.style.cssText = 'position:fixed;top:-1000px;font-size:16px';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }

  function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  }

  // Trusted Types が強制されるページ向け
  let ttPolicy;
  function trustedHtml(s) {
    if (!window.trustedTypes) return s;
    try {
      ttPolicy = ttPolicy || trustedTypes.createPolicy('aimode-export', { createHTML: x => x });
      return ttPolicy.createHTML(s);
    } catch (_) {
      return s;
    }
  }

  // アメブロの文字数（全角を2文字として数える）
  function amebaLength(s) {
    const wide = [...s].filter(ch => ch.charCodeAt(0) > 0x7f).length;
    return wide * 2 + (s.length - wide);
  }

  // プレビューで編集したHTMLを取り出す。ブラウザが編集時に自動で足す書式
  // （font-family や rgb() の色を持つ span、font タグ）は文字数の無駄なので取り除く。
  // このスクリプトの出力は色を #hex で書き、font-family は使わないので区別できる
  const AUTO_STYLE = /^\s*(font-family|font-variant[\w-]*|letter-spacing|line-height|text-indent|text-transform|white-space|word-spacing|orphans|widows|caret-color|-webkit-[\w-]+|text-decoration-[\w-]+|background-color|color|font-size)\s*:/i;
  function cleanEditedHtml(body) {
    const root = body.cloneNode(true);
    root.removeAttribute('contenteditable');
    for (const e of [...root.querySelectorAll('[style]')]) {
      const style = e.getAttribute('style');
      if (!/font-family|rgba?\(|-webkit-/.test(style)) continue;
      // ブラウザが付けた style なので、本文の書式を写しただけの指定はすべて捨てる
      const kept = style.split(';').filter(d => d.trim() && !AUTO_STYLE.test(d) && !/^\s*font-(weight|style)\s*:\s*(normal|400)\s*$/i.test(d));
      if (kept.length) e.setAttribute('style', kept.map(d => d.trim().replace(/\s*:\s*/, ':')).join(';'));
      else e.removeAttribute('style');
    }
    for (const e of [...root.querySelectorAll('span:not([style]), font')]) e.replaceWith(...e.childNodes);
    // 表示用に補われた tbody は省略できるので外す
    return root.innerHTML.replace(/<\/?tbody>/g, '').trim();
  }

  // 変換画面の編集用HTML → 出力用HTML。
  // mode: 'none'（画像を除く）| 'link'（元の画像URL）| 'embed'（埋め込み）。
  // 編集で消した画像は data-aimg ごと消えているので、残っている画像だけが対象になる。
  // 埋め込みは画像の取得を待つので Promise を返し、それ以外はその場で文字列を返す
  const WORK_IMG = /<img data-aimg="(\d+)" src="[^"]*"([^>]*)>/g;
  function finalizeHtml(work, jobs, mode) {
    const original = id => jobs[+id] ? (jobs[+id].img.currentSrc || jobs[+id].img.src || '') : '';
    const linkOf = id => /^https?:/.test(original(id)) && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(original(id)) ? original(id) : '';
    const put = uris => work
      .replace(WORK_IMG, (_, id, rest) => uris[id] ? `<img src="${escAttr(uris[id])}"${rest}>` : '')
      .replace(/<div style="line-height:0;margin-bottom:1em"><\/div>/g, '');
    const ids = [...work.matchAll(WORK_IMG)].map(m => m[1]);
    if (mode !== 'embed' || !ids.length) {
      const uris = {};
      if (mode === 'link') for (const id of ids) uris[id] = linkOf(id);
      return put(uris);
    }
    return Promise.all(ids.map(async id => [id, (jobs[+id] && await toDataUri(jobs[+id])) || linkOf(id)]))
      .then(pairs => put(Object.fromEntries(pairs)));
  }

  // 引用の有無の選択を記憶（ブラウザの保存領域が使えない場合は記憶しないだけ）
  const PREF_KEY = 'aimode-export-citations';
  try {
    const v = localStorage.getItem(PREF_KEY);
    if (v !== null) CONFIG.citations = v === '1';
  } catch (_) { /* 記憶なし */ }
  function setCitations(on) {
    CONFIG.citations = on;
    try { localStorage.setItem(PREF_KEY, on ? '1' : '0'); } catch (_) { /* 記憶なし */ }
  }

  // 「引用を入れる」チェックボックス。切り替えたら onChange で作り直す
  function citationToggle(onChange, canChange = () => true) {
    const lab = el('label', 'display:inline-flex;align-items:center;gap:4px;margin-left:auto;font:13px sans-serif;color:#1f1f1f;cursor:pointer');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = CONFIG.citations;
    cb.onchange = async () => {
      if (!canChange()) { cb.checked = !cb.checked; return; }
      setCitations(cb.checked);
      cb.disabled = true;
      try { await onChange(); } finally { cb.disabled = false; }
    };
    lab.append(cb, document.createTextNode('引用リンクを入れる'));
    return lab;
  }

  const BTN = 'font:13px/1 sans-serif;padding:8px 14px;border-radius:18px;border:1px solid #c4c7c5;background:#fff;color:#1f1f1f;cursor:pointer;margin-left:8px';

  // エラー表示。診断情報があればコピーできるようにする（alert では選択・コピーしにくい）
  function showError(e) {
    if (!e.diag) { alert(e.message); return; }
    const overlay = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483646;display:flex;align-items:center;justify-content:center');
    overlay.id = 'aimode-error';
    const panel = el('div', 'background:#fff;width:min(640px,94vw);max-height:80vh;border-radius:16px;display:flex;flex-direction:column;padding:16px;gap:10px;box-shadow:0 8px 32px rgba(0,0,0,.3);font:14px/1.6 sans-serif;color:#1f1f1f');
    const msg = el('div', '', `${e.message}\n画面の構造が想定と違うようです。下の診断情報をコピーして、不具合の相談に添えてください（会話の本文は含みません）。`);
    msg.style.whiteSpace = 'pre-wrap';
    const ta = el('textarea', 'height:40vh;font:12px/1.5 monospace;border:1px solid #e0e0e0;border-radius:8px;padding:8px;resize:none');
    ta.value = e.diag;
    ta.readOnly = true;
    const row = el('div', 'display:flex;justify-content:flex-end;align-items:center');
    const status = el('span', 'flex:1;color:#188038');
    const bCopy = el('button', BTN, '診断情報をコピー');
    const bClose = el('button', BTN, '閉じる');
    bCopy.onclick = async () => { status.textContent = (await copy(e.diag)) ? 'コピーしました' : 'コピー失敗'; };
    bClose.onclick = () => overlay.remove();
    overlay.onclick = ev => { if (ev.target === overlay) overlay.remove(); };
    row.append(status, bCopy, bClose);
    panel.append(msg, ta, row);
    overlay.append(panel);
    document.body.append(overlay);
  }

  async function openDialog() {
    const trigger = document.getElementById('aimode-export-btn');
    const label = trigger.textContent;
    trigger.textContent = '変換中…';
    trigger.disabled = true;
    // 画面上では画像も表示した編集用HTML（work）を扱い、コピー・文字数・保存の時点で
    // finalizeHtml で画像を除く／埋め込む
    let work, jobs;
    try {
      ({ html: work, jobs } = await buildHtml({ imageMode: 'work' }));
    } catch (e) {
      showError(e);
      return;
    } finally {
      trigger.textContent = label;
      trigger.disabled = false;
    }
    const overlay = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483646;display:flex;align-items:center;justify-content:center');
    const panel = el('div', 'background:#fff;width:min(920px,94vw);height:88vh;height:88dvh;border-radius:16px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.3)');
    const bar = el('div', 'display:flex;flex-wrap:wrap;row-gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid #e0e0e0;font:600 14px sans-serif;color:#1f1f1f');
    const title = el('div', 'flex:1 1 240px');
    const status = el('span', 'font-weight:400;color:#188038;margin-right:8px;order:9');
    const bCopy = el('button', BTN, 'HTMLをコピー');
    const bSave = el('button', BTN, '.html で保存');
    const bClose = el('button', BTN, '閉じる');
    bar.append(title, status, bCopy, bSave, bClose);

    const tabs = el('div', 'display:flex;gap:4px;padding:8px 16px 0;font:13px sans-serif');
    const tPrev = el('button', BTN + ';margin:0;background:#e8f0fe', 'プレビュー');
    const tSrc = el('button', BTN + ';margin:0', 'ソース');
    const preview = el('iframe', 'flex:1;border:none;width:100%');
    const src = el('textarea', 'flex:1;display:none;margin:8px 16px 16px;font:12px/1.5 monospace;border:1px solid #e0e0e0;border-radius:8px;padding:8px;resize:none');
    src.spellcheck = false;
    // プレビュー・ソースのどちらでも編集でき、文字数は編集に合わせて数え直す
    let edited = false, previewStale = false;
    // 保存用の準備（iOS の Safari は、押してから時間がたつとダウンロードを受け付けないので、
    // 画像の埋め込みに時間がかかったときは、準備ができてからもう一度押してもらう）
    let saveReady = null, saveFor = null, preparing = false;

    // コピー用（画像は CONFIG.imageMode に従う。既定は入れない）
    const copyHtml = () => CONFIG.imageMode === 'embed' ? null : finalizeHtml(work, jobs, CONFIG.imageMode);
    const imageCount = () => [...work.matchAll(WORK_IMG)].length;

    const updateTitle = () => {
      const out = copyHtml() ?? work;
      const amebaCount = amebaLength(out);
      const n = imageCount();
      const imgNote = n ? ` / 画像${n}枚${CONFIG.imageMode === 'none' ? '（コピーには含まず、保存時に埋め込み）' : ''}` : '';
      title.textContent = `インラインHTML（${out.length.toLocaleString()}文字・アメブロ換算${amebaCount.toLocaleString()}${imgNote}${edited ? '・編集済み' : ''}）`;
      title.style.color = amebaCount > 60000 ? '#c5221f' : '';
      bSave.textContent = n && CONFIG.saveImageMode === 'embed' ? '.html で保存（画像込み）' : '.html で保存';
    };
    const changed = () => {
      edited = true;
      saveReady = null;
      updateTitle();
    };
    // プレビューは本文書式を指定しない出力なので、一般的なブログ本文に近い書式で表示
    const renderPreview = () => {
      previewStale = false;
      const doc = `<!DOCTYPE html><meta charset="utf-8"><style>p{margin:0}</style><body style="margin:0 auto;padding:8px 16px;max-width:680px;background:#fff;font:16px/1.8 sans-serif;color:#333">${work}</body>`;
      try {
        preview.srcdoc = trustedHtml(doc);
      } catch (_) {
        preview.src = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
      }
    };
    preview.onload = () => {
      const d = preview.contentDocument;
      if (!d?.body) return;
      d.body.contentEditable = 'true';
      d.body.style.outline = 'none';
      d.body.addEventListener('input', () => {
        work = cleanEditedHtml(d.body);
        src.value = work;
        changed();
      });
    };
    src.addEventListener('input', () => {
      work = src.value;
      previewStale = true;
      changed();
    });

    // 変換結果を画面に反映（引用の切り替え時にも呼ぶ）
    const show = () => {
      renderPreview();
      src.value = work;
      edited = false;
      saveReady = null;
      updateTitle();
    };
    tabs.append(tPrev, tSrc, citationToggle(async () => {
      status.textContent = '変換中…';
      try {
        ({ html: work, jobs } = await buildHtml({ imageMode: 'work' }));
        show();
        status.textContent = '';
      } catch (e) {
        status.textContent = `変換失敗: ${e.message}`;
      }
    }, () => !edited || confirm('編集した内容は失われます。作り直しますか？')));
    show();
    const hint = el('div', 'padding:6px 16px 0;font:12px sans-serif;color:#5f6368',
      'プレビューもソースも直接編集できます（文字数は編集に合わせて変わります）。画像も文章と同じように残す・消すを選べます');

    tPrev.onclick = () => { if (previewStale) renderPreview(); preview.style.display = ''; src.style.display = 'none'; tPrev.style.background = '#e8f0fe'; tSrc.style.background = '#fff'; };
    tSrc.onclick = () => { preview.style.display = 'none'; src.style.display = ''; tSrc.style.background = '#e8f0fe'; tPrev.style.background = '#fff'; };
    bCopy.onclick = async () => {
      let out = copyHtml();
      if (out === null) { status.textContent = '画像を埋め込み中…'; out = await finalizeHtml(work, jobs, 'embed'); }
      status.textContent = (await copy(out)) ? 'コピーしました' : 'コピー失敗（手動でコピーしてください）';
    };
    // 保存ファイルは文字数制限がないので、編集後に残っている画像を saveImageMode（既定は埋め込み）で出力する
    bSave.onclick = async () => {
      if (saveReady && saveFor === work) { download(saveReady); return; }
      if (preparing) return;
      const r = finalizeHtml(work, jobs, CONFIG.saveImageMode);
      if (typeof r === 'string') { download(r); return; }
      preparing = true;
      status.textContent = '画像を埋め込み中…';
      try {
        const forWork = work;
        const html = await r;
        saveReady = html;
        saveFor = forWork;
        if (IS_IOS) {
          bSave.textContent = '保存する（準備完了）';
          status.textContent = '画像を埋め込みました。もう一度「保存する」を押してください';
        } else {
          download(html);
          status.textContent = '画像を埋め込んで保存しました';
        }
      } catch (e) {
        status.textContent = `保存失敗: ${e.message}`;
      } finally {
        preparing = false;
      }
    };
    const close = () => {
      if (edited && !confirm('編集した内容は失われます。閉じますか？')) return;
      overlay.remove();
      // 編集用に作った画像の blob: URL を解放
      for (const m of work.matchAll(/src="(blob:[^"]+)"/g)) URL.revokeObjectURL(m[1]);
    };
    bClose.onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };

    panel.append(bar, tabs, hint, preview, src);
    overlay.append(panel);
    document.body.append(overlay);
  }

  async function openLineDialog() {
    const trigger = document.getElementById('aimode-line-btn');
    const label = trigger.textContent;
    trigger.textContent = '変換中…';
    trigger.disabled = true;
    let text;
    try {
      text = await buildLineText();
    } catch (e) {
      showError(e);
      return;
    } finally {
      trigger.textContent = label;
      trigger.disabled = false;
    }

    const overlay = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483646;display:flex;align-items:center;justify-content:center');
    const panel = el('div', 'background:#fff;width:min(640px,94vw);height:88vh;height:88dvh;border-radius:16px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.3)');
    const bar = el('div', 'display:flex;flex-wrap:wrap;row-gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid #e0e0e0;font:600 14px sans-serif;color:#1f1f1f');
    const title = el('div', 'flex:1 1 240px');
    const status = el('span', 'font-weight:400;color:#188038;margin-right:8px;order:9');
    const bCopy = el('button', BTN, 'コピー');
    const bSave = el('button', BTN, '.txt で保存');
    const bClose = el('button', BTN, '閉じる');
    bar.append(title, status, bCopy);
    // 共有シート（iPhone なら LINE アプリへ直接送れる）
    if (navigator.share) {
      const bShare = el('button', BTN, '共有');
      bShare.onclick = () => navigator.share({ text }).catch(() => {});
      bar.append(bShare);
    }
    bar.append(bSave, bClose);
    const ta = el('textarea', `flex:1;margin:12px 16px 16px;font:${IS_IOS ? 16 : 14}px/1.6 sans-serif;border:1px solid #e0e0e0;border-radius:8px;padding:10px;resize:none;white-space:pre-wrap`);
    ta.spellcheck = false;
    let edited = false;
    const updateTitle = () => { title.textContent = `LINE用テキスト（${text.length.toLocaleString()}文字${edited ? '・編集済み' : ''}）`; };
    const show = () => {
      edited = false;
      ta.value = text;
      updateTitle();
    };
    ta.addEventListener('input', () => { text = ta.value; edited = true; updateTitle(); });
    show();
    const opts = el('div', 'display:flex;padding:8px 16px 0');
    opts.append(citationToggle(async () => {
      status.textContent = '変換中…';
      try {
        text = await buildLineText();
        show();
        status.textContent = '';
      } catch (e) {
        status.textContent = `変換失敗: ${e.message}`;
      }
    }, () => !edited || confirm('編集した内容は失われます。作り直しますか？')));
    const hint = el('span', 'flex:1;align-self:center;font:12px sans-serif;color:#5f6368', '直接編集できます');
    opts.prepend(hint);

    bCopy.onclick = async () => { status.textContent = (await copy(text)) ? 'コピーしました' : 'コピー失敗（手動でコピーしてください）'; };
    bSave.onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = fileName().replace(/\.html$/, '.txt');
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    };
    const close = () => { if (!edited || confirm('編集した内容は失われます。閉じますか？')) overlay.remove(); };
    bClose.onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };

    panel.append(bar, opts, ta);
    overlay.append(panel);
    document.body.append(overlay);
  }

  // ---- 送信ボタン補助 -------------------------------------------------
  //
  // 追加質問欄（textarea）に文字があるのに送信ボタンが表示されない場合に、
  // ① input イベントを送り直す → ② ボタンを強制表示 → ③ 代わりの「送信（補助）」ボタンを出す
  // の順に対処する。③ はボタンが拡張機能の CSS で消されていても、本物のボタンの click() を呼ぶ。

  function sendButtonsFor(ta) {
    let box = ta;
    for (let i = 0; i < 8 && box; i++) {
      box = box.parentElement;
      const b = box?.querySelectorAll('button[aria-label="送信"],button[aria-label="Send"],button[aria-label="Submit"]');
      if (b?.length) return [...b];
    }
    return [];
  }

  const shown = b => getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 0;

  let assistBusy = false;
  function assistSend(ta) {
    const btns = sendButtonsFor(ta);
    const proxy = document.getElementById('aimode-send-proxy');
    if (!btns.length) return;
    if (!ta.value.trim()) {
      // 空になったら強制表示を解除
      btns.forEach(b => b.style.removeProperty('display'));
      proxy?.remove();
      return;
    }
    if (btns.some(b => shown(b) && !b.disabled)) { proxy?.remove(); return; }
    if (assistBusy) return;
    assistBusy = true;
    // ① 入力されたことを通知し直す
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' }));
    setTimeout(() => {
      assistBusy = false;
      const now = sendButtonsFor(ta);
      if (now.some(b => shown(b) && !b.disabled)) return;
      // ② 強制表示
      const real = now[0];
      real.disabled = false;
      real.style.setProperty('display', 'flex', 'important');
      if (shown(real)) return;
      // ③ 代わりのボタン
      if (!document.getElementById('aimode-send-proxy')) {
        const r = ta.getBoundingClientRect();
        const p = el('button', `position:fixed;left:${Math.round(r.right - 120)}px;top:${Math.round(r.bottom + 8)}px;z-index:2147483645;font:600 13px sans-serif;padding:8px 14px;border-radius:18px;border:none;background:#0b57d0;color:#fff;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.25)`, '送信（補助）');
        p.id = 'aimode-send-proxy';
        p.onclick = () => {
          const b = sendButtonsFor(ta)[0];
          if (b) { b.disabled = false; b.click(); }
          p.remove();
        };
        document.body.append(p);
      }
    }, 150);
  }

  function setupSendAssist() {
    if (!CONFIG.sendAssist) return;
    const handler = e => {
      const ta = e.target;
      if (!(ta instanceof HTMLTextAreaElement)) return;
      setTimeout(() => assistSend(ta), 60);
    };
    for (const t of ['input', 'compositionend', 'keyup', 'paste', 'focus']) document.addEventListener(t, handler, true);
  }

  const FLOAT ='position:fixed;bottom:20px;z-index:2147483645;font:600 13px sans-serif;padding:10px 16px;border-radius:22px;border:none;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25);cursor:pointer';

  // スマートフォン等の狭い画面では、下部の質問欄と重ならないよう右端の中ほどに縦に並べる
  const FLOAT_NARROW = 'position:fixed;right:6px;z-index:2147483645;font:600 12px sans-serif;padding:8px 10px;border-radius:16px;border:none;color:#fff;box-shadow:0 2px 6px rgba(0,0,0,.25);cursor:pointer;opacity:.92';

  // AIモードのページか（会話要素がある、URL が AI モード、または隠し見出しがある）
  function isAiModePage() {
    if (document.querySelector('div.tonYlb')) return true;
    if (/[?&]udm=50(&|$)/.test(location.search)) return true;
    return answerHeads(document.body).length > 0;
  }

  function ensureButton() {
    const has = isAiModePage();
    const small = narrow();
    const buttons = [
      { id: 'aimode-export-btn', label: small ? 'HTML化' : 'ログをHTML化', css: small ? 'top:38%;background:#0b57d0' : 'right:20px;background:#0b57d0', onclick: openDialog },
      { id: 'aimode-line-btn', label: small ? 'LINE用' : 'LINE用テキスト', css: small ? 'top:calc(38% + 42px);background:#06c755' : 'right:150px;background:#06c755', onclick: openLineDialog },
    ];
    for (const b of buttons) {
      let btn = document.getElementById(b.id);
      const css = `${small ? FLOAT_NARROW : FLOAT};${b.css}`;
      if (has && !btn) {
        btn = el('button', css, b.label);
        btn.id = b.id;
        btn.onclick = b.onclick;
        btn.dataset.small = small;
        document.body.append(btn);
      } else if (has && btn && btn.dataset.small !== String(small) && !btn.disabled) {
        // 画面の向きを変えた場合など
        btn.style.cssText = css;
        btn.textContent = b.label;
        btn.dataset.small = small;
      } else if (!has && btn) {
        btn.remove();
      }
    }
  }

  // 他スクリプトから呼べるように公開（デバッグ・ブックマークレット用）
  window.__aiModeToInlineHtml = buildHtml;
  window.__aiModeToLineText = buildLineText;

  // 読み込まれたことの確認用（Safari の Web インスペクタ等で見える）
  console.info('[AIモード変換] スクリプト読み込み済み', SCRIPT_VERSION, location.href.slice(0, 60));
  document.documentElement.dataset.aimodeExport = SCRIPT_VERSION;

  // 起動。どれかが失敗しても残りは動かす（一度の例外でボタンが二度と出なくなるのを防ぐ）
  const safely = (name, fn) => () => {
    try { fn(); } catch (e) { console.warn(`[AIモード変換] ${name} でエラー`, e); }
  };
  const tick = safely('ボタン表示', ensureButton);
  setInterval(tick, 1500);
  safely('送信補助', setupSendAssist)();
  // body がまだない・作り直された場合や、通常検索から AI モードへ画面内で切り替わった場合に備え、
  // 表示状態の変化や履歴の移動でもすぐ確認する
  const start = () => document.body ? tick() : setTimeout(start, 200);
  start();
  addEventListener('pageshow', tick);
  addEventListener('popstate', () => setTimeout(tick, 300));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
})();
