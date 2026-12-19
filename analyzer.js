/*
 * analyzer.js
 * ブラウザ内で完結する軽量なレビュー文章分析エンジンです（外部通信は一切行いません）。
 *
 * 処理の流れ
 *  1. レビュー単位への分割（空行区切り、評価行での補助分割）
 *  2. 辞書照合による重み付きスコア（dictionary.js）
 *  3. 記号の過剰使用・短文率・★評価の偏り・TF-IDF類似度による統計的異常検知
 *  4. 上記を統合して 0〜100% の不自然度を算出
 *
 * 注意：結果は言語的・統計的特徴に基づく参考値であり、真偽や不正を断定するものではありません。
 */
const ReviewAnalyzer = (() => {
  "use strict";

  const MAX_CHARS = 50000;
  const MAX_REVIEWS = 300;
  const SHORT_CHARS = 20;

  const RANK = {
    OK:     { key: "ok",     label: "自然",     cls: "rank-ok",     desc: "目立った定型表現や統計的な偏りは少なく、一般的なレビューの傾向に近いと考えられます。" },
    WARN:   { key: "warn",   label: "やや注意", cls: "rank-warn",   desc: "一部に定型的・過剰な表現や偏りが見られます。内容を一件ずつ確認することをおすすめします。" },
    DANGER: { key: "danger", label: "要注意",   cls: "rank-danger", desc: "定型表現や統計的な偏りが複数見られます。あくまで参考値として扱い、他の情報と合わせてご判断ください。" }
  };

  const clamp01 = v => Math.max(0, Math.min(1, v));
  const avg = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const pct = v => `${Math.round(v * 100)}%`;
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // 辞書をコンパイル（正規表現は g フラグ付き）
  const DICT = (typeof REVIEW_DICTIONARY !== "undefined" ? REVIEW_DICTIONARY : [])
    .map(e => ({ ...e, pattern: new RegExp(e.re ? e.t : escapeRe(e.t), "g") }));

  function normalize(raw) {
    return String(raw || "").replace(/\r\n?/g, "\n").slice(0, MAX_CHARS).trim();
  }

  /* ---------- 辞書照合 ---------- */
  function findMatches(text) {
    const hits = [];
    for (const entry of DICT) {
      entry.pattern.lastIndex = 0;
      let m;
      while ((m = entry.pattern.exec(text)) !== null) {
        if (m[0].length === 0) { entry.pattern.lastIndex++; continue; }
        hits.push({ entry, start: m.index, end: m.index + m[0].length });
      }
    }
    return hits;
  }

  // 同一語の出現は最大2回まで加点（連呼で無限に上がらないように）
  function dictScore(hits) {
    const counts = new Map();
    for (const h of hits) counts.set(h.entry, (counts.get(h.entry) || 0) + 1);
    let raw = 0;
    for (const [entry, n] of counts) raw += entry.w * Math.min(n, 2);
    return { raw, score: 1 - Math.exp(-raw / 8) };
  }

  /* ---------- レビュー分割 ---------- */
  const RATING_ONLY = /^[★☆\s\d.つ星点\/5５]+$/;

  function splitReviews(text) {
    let blocks = text.split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean);

    // 評価記号だけの行は、直後の本文と結合する
    const merged = [];
    let pending = "";
    for (const b of blocks) {
      if (RATING_ONLY.test(b)) { pending += b + "\n"; continue; }
      merged.push((pending + b).trim());
      pending = "";
    }
    if (pending.trim()) merged.push(pending.trim());
    blocks = merged;

    // 空行がない貼り付けは、★で始まる行を新しいレビューの開始とみなす
    if (blocks.length <= 1) {
      const lines = text.split("\n").map(s => s.trim()).filter(Boolean);
      const out = [];
      let cur = [];
      for (const line of lines) {
        if (/^[★☆]/.test(line) && cur.length) { out.push(cur.join("\n")); cur = []; }
        cur.push(line);
      }
      if (cur.length) out.push(cur.join("\n"));
      if (out.length > 1) blocks = out;
    }

    return blocks.filter(Boolean).slice(0, MAX_REVIEWS);
  }

  function extractRating(block) {
    const stars = (block.match(/★/g) || []).length;
    if (stars >= 1) return Math.min(stars, 5);
    const m = block.match(/(?:評価|星)[:：]?\s*([1-5])|([1-5])\s*(?:つ星)|([1-5])\.0\b/);
    return m ? Number(m[1] || m[2] || m[3]) : null;
  }

  /* ---------- 類似度（TF-IDF相当 × コサイン類似度） ---------- */
  function bigrams(s) {
    const t = s.replace(/[\s★☆！!。、,.…・\-]/g, "");
    const m = new Map();
    for (let i = 0; i < t.length - 1; i++) {
      const g = t.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  }

  function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (const [k, v] of a) {
      na += v * v;
      if (b.has(k)) dot += v * b.get(k);
    }
    for (const v of b.values()) nb += v * v;
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  // 他のレビューと類似度0.5以上の文章を持つレビューの割合
  function duplicateRatio(blocks) {
    const n = blocks.length;
    if (n < 2) return 0;
    const grams = blocks.map(bigrams);
    const df = new Map();
    for (const g of grams) for (const k of g.keys()) df.set(k, (df.get(k) || 0) + 1);
    const vecs = grams.map(g => {
      const total = [...g.values()].reduce((a, b) => a + b, 0) || 1;
      const v = new Map();
      for (const [k, c] of g) {
        const idf = Math.log((n + 1) / (df.get(k) + 1)) + 1;
        v.set(k, (c / total) * idf);
      }
      return v;
    });
    let dup = 0;
    for (let i = 0; i < n; i++) {
      let max = 0;
      for (let j = 0; j < n; j++) {
        if (i !== j) max = Math.max(max, cosine(vecs[i], vecs[j]));
      }
      if (max >= 0.5) dup++;
    }
    return dup / n;
  }

  /* ---------- 区間の統合（ハイライト用） ---------- */
  function mergeRanges(list) {
    list.sort((a, b) => a.start - b.start || b.end - a.end);
    const out = [];
    for (const r of list) {
      const last = out[out.length - 1];
      if (last && r.start < last.end) {
        last.end = Math.max(last.end, r.end);
        if (r.w > last.w) {
          last.w = r.w;
          last.strong = r.strong;
          last.label = r.label;
        }
      } else {
        out.push({ ...r });
      }
    }
    return out;
  }

  /* ---------- メイン解析 ---------- */
  function analyze(raw) {
    const text = normalize(raw);
    if (!text) return null;

    const blocks = splitReviews(text);
    const n = blocks.length;

    // レビュー単位の特徴量
    const features = blocks.map(block => {
      const hits = findMatches(block);
      const dict = dictScore(hits);
      const excl = (block.match(/[！!]/g) || []).length;
      const stars = (block.match(/[★☆]/g) || []).length;
      const symbol = 0.6 * clamp01(excl / 4) + 0.4 * clamp01(Math.max(0, stars - 5) / 8);
      const chars = block.replace(/\s/g, "").length;
      return {
        hits,
        dict,
        symbol,
        short: chars < SHORT_CHARS,
        rating: extractRating(block)
      };
    });

    // 辞書エントリごとの出現回数（全体）
    const entryCounts = new Map();
    for (const f of features) {
      for (const h of f.hits) entryCounts.set(h.entry, (entryCounts.get(h.entry) || 0) + 1);
    }

    // 統計指標
    const dictScores = features.map(f => f.dict.score);
    const dictComp = 0.5 * avg(dictScores) + 0.5 * Math.max(0, ...dictScores);
    const symbolAvg = avg(features.map(f => f.symbol));
    const rated = features.map(f => f.rating).filter(r => r !== null);
    const fiveRatio = rated.length ? rated.filter(r => r === 5).length / rated.length : 0;
    const ratingAnomaly = rated.length >= 3 ? clamp01((fiveRatio - 0.6) / 0.4) : 0;
    const shortRatio = features.filter(f => f.short).length / n;
    const dupRatio = duplicateRatio(blocks);

    // 総合スコア（重み付け統合）
    const total =
      0.55 * dictComp +
      0.10 * symbolAvg +
      0.15 * ratingAnomaly +
      0.10 * shortRatio +
      0.10 * dupRatio;
    const score = Math.round(clamp01(total) * 100);
    const rank = score >= 55 ? RANK.DANGER : score >= 30 ? RANK.WARN : RANK.OK;

    // 根拠の整理
    const reasons = [];
    const sortedEntries = [...entryCounts]
      .sort((a, b) => b[0].w * b[1] - a[0].w * a[1])
      .slice(0, 6);
    for (const [entry, cnt] of sortedEntries) reasons.push(`${entry.l}（${cnt}回）`);
    if (symbolAvg >= 0.3) reasons.push("感嘆符（！）や★記号が過剰に使われています");
    if (rated.length >= 3 && fiveRatio >= 0.8) {
      reasons.push(`★5の割合が${pct(fiveRatio)}と偏っています（評価の集中）`);
    }
    if (shortRatio >= 0.4) reasons.push(`${SHORT_CHARS}文字未満の短文レビューが${pct(shortRatio)}を占めています`);
    if (dupRatio >= 0.2) reasons.push(`互いに類似した文章のレビューが${pct(dupRatio)}見られます`);
    if (!reasons.length) reasons.push("目立った定型表現や統計的な偏りは検出されませんでした");

    // ハイライト範囲（全文に対して照合）
    const ranges = mergeRanges(
      findMatches(text).map(h => ({
        start: h.start,
        end: h.end,
        strong: h.entry.w >= 4,
        w: h.entry.w,
        label: h.entry.l
      }))
    );

    return {
      score,
      rank,
      reasons,
      ranges,
      text,
      stats: {
        count: n,
        rated: rated.length,
        avgRating: rated.length ? avg(rated) : null,
        fiveRatio
      }
    };
  }

  return { analyze, RANK };
})();
