/*
 * app.js
 * 画面制御。入力・分析・描画・シェアを担当します。
 * 外部通信は行いません（シェアはユーザーの操作によるリンク遷移のみ）。
 */
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const input = $("reviewInput");
  const charCount = $("charCount");
  const results = $("results");
  const scoreNumber = $("scoreNumber");
  const gaugeFg = $("gaugeFg");
  const rankBadge = $("rankBadge");
  const rankDesc = $("rankDesc");
  const reasonList = $("reasonList");
  const highlightBox = $("highlightBox");
  const shareX = $("shareX");
  const shareLine = $("shareLine");
  const copyBtn = $("copyBtn");

  const GAUGE_LEN = 2 * Math.PI * 80; // r=80 の円周
  const PAGE_URL = location.protocol.startsWith("http") ? location.href.split("#")[0] : "https://YOUR_USERNAME.github.io/review-lens/";
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  gaugeFg.style.strokeDasharray = `${GAUGE_LEN} ${GAUGE_LEN}`;
  gaugeFg.style.strokeDashoffset = GAUGE_LEN;

  const SAMPLE_BAD = `★★★★★ 大変満足しております！！
品質を保証します。非常に満足しています。最高の品質で、言葉では言い表せないほどです。絶対におすすめ！！

★★★★★ 最高です！！
非常に満足しています。期待以上の商品でした。絶対におすすめ！！

★★★★★ 感動しました！
言うことなしです。非の打ち所がない品質で、リピート確定です！！

★★★★★ 神商品！
大変満足しております。最高の品質を保証します。また購入させていただきます。

★★★★★ 最高
完璧です。

★★★★★ 素晴らしい
コスパ最高！！もう手放せません。

★★★★★ 最高！！！
最高です。`;

  const SAMPLE_GOOD = `★★★★☆
届いてすぐ使いました。思ったより生地は薄めですが、洗濯しても型崩れせず、部屋着として満足しています。サイズはMでちょうど良かったです。

★★★☆☆
色は写真の通りでした。ボタンの付け根が少し心配なので、長く使えるかは様子見です。値段を考えると、まあ妥当かなと思います。

★★★★★
前に使っていたものが壊れたので買い替えました。取っ手が持ちやすく、収納にも困りません。配送も予定より一日早かったです。

★★★☆☆
説明書がわかりにくかったので、組み立てに少し時間がかかりました。完成後の安定感は良いです。

★★★★☆
子どもが毎日使っています。洗いやすいのがありがたいです。`;

  /* ---------- 入力補助 ---------- */
  function updateCount() {
    charCount.textContent = `${input.value.length.toLocaleString("ja-JP")} / 50,000文字`;
  }

  input.addEventListener("input", updateCount);

  $("sampleBad").addEventListener("click", () => {
    input.value = SAMPLE_BAD;
    updateCount();
    input.focus();
  });

  $("sampleGood").addEventListener("click", () => {
    input.value = SAMPLE_GOOD;
    updateCount();
    input.focus();
  });

  $("clearBtn").addEventListener("click", () => {
    input.value = "";
    updateCount();
    results.hidden = true;
    input.focus();
  });

  $("runBtn").addEventListener("click", run);

  /* ---------- 実行 ---------- */
  function run() {
    const res = ReviewAnalyzer.analyze(input.value);
    if (!res) {
      alert("レビュー文章を入力してから分析を実行してください。");
      input.focus();
      return;
    }
    render(res);
  }

  function countUp(el, to) {
    if (reduceMotion) { el.textContent = String(to); return; }
    const start = performance.now();
    const duration = 1000;
    const step = now => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = String(Math.round(to * eased));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function render(res) {
    const { score, rank, reasons, ranges, text, stats } = res;

    // ゲージ
    gaugeFg.setAttribute("class", `gauge-fg ${rank.cls}`);
    gaugeFg.style.strokeDashoffset = String(GAUGE_LEN * (1 - score / 100));
    countUp(scoreNumber, score);

    // 判定
    rankBadge.textContent = rank.label;
    rankBadge.className = `rank-badge ${rank.cls}`;
    rankDesc.textContent = rank.desc;

    // 統計
    $("statCount").textContent = `${stats.count}件`;
    $("statRated").textContent = `${stats.rated}件`;
    $("statAvg").textContent = stats.avgRating === null ? "-" : `${stats.avgRating.toFixed(1)}★`;

    // 根拠（textContent のみ使用し、HTML として解釈させない）
    reasonList.textContent = "";
    for (const r of reasons) {
      const li = document.createElement("li");
      li.textContent = r;
      reasonList.appendChild(li);
    }

    // ハイライト（テキストは textContent で組み立て）
    highlightBox.textContent = "";
    if (!ranges.length) {
      highlightBox.textContent = text;
    } else {
      let pos = 0;
      for (const r of ranges) {
        if (r.start > pos) highlightBox.appendChild(document.createTextNode(text.slice(pos, r.start)));
        const mark = document.createElement("mark");
        mark.className = r.strong ? "hl-strong" : "hl-mid";
        mark.title = r.label;
        mark.textContent = text.slice(r.start, r.end);
        highlightBox.appendChild(mark);
        pos = r.end;
      }
      if (pos < text.length) highlightBox.appendChild(document.createTextNode(text.slice(pos)));
    }

    // シェア（レビュー本文は含めない）
    const shareText = buildShareText(score, rank);
    shareX.href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(PAGE_URL)}`;
    shareLine.href = `https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(PAGE_URL)}&text=${encodeURIComponent(shareText)}`;
    copyBtn.dataset.copy = `${shareText}\n${PAGE_URL}`;
    copyBtn.textContent = "結果テキストをコピー";

    // 表示
    results.hidden = false;
    results.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    requestAnimationFrame(() => {
      gaugeFg.style.strokeDashoffset = String(GAUGE_LEN * (1 - score / 100));
    });
  }

  function buildShareText(score, rank) {
    return `ReviewLens の分析結果：不自然度 ${score}%（${rank.label}）。※参考値であり、真偽を断定するものではありません。`;
  }

  /* ---------- コピー ---------- */
  copyBtn.addEventListener("click", async () => {
    const text = copyBtn.dataset.copy || "";
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_) { /* フォールバックへ */ }

    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
      document.body.removeChild(ta);
    }

    copyBtn.textContent = ok ? "コピーしました" : "コピーできませんでした";
    setTimeout(() => { copyBtn.textContent = "結果テキストをコピー"; }, 1800);
  });

  updateCount();
})();
