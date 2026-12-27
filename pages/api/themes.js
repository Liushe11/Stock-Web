// pages/api/themes.js
// 概念板块：
//   GET /api/themes            → 所有板块的汇总（checklist + 健康度 + 结构）
//   GET /api/themes?id=drone   → 单个板块的完整图表数据 + 成分股明细
const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { analyzeOne, mapPool, buildBasket } = require("../../lib/marketMetrics");
const { buildHorizons } = require("../../lib/horizon");
const { THEMES } = require("../../lib/themes");

export const config = { maxDuration: 60 };

async function loadSeries(symbol) {
  try {
    const r = await fetchYahoo(symbol, "2y", "1d");
    const s = toSeries(r);
    return s && s.close && s.close.length > 30 ? s : null;
  } catch (e) { return null; }
}

export default async function handler(req, res) {
  try {
    const id = (req.query.id || "").toString();
    if (id) {
      const theme = THEMES.find((t) => t.id === id);
      if (!theme) return res.status(404).json({ ok: false, error: "没有这个板块" });
      const series = await mapPool(theme.symbols, 8, loadSeries);
      const basket = buildBasket(series);
      if (!basket) return res.status(200).json({ ok: false, error: "这个板块能拉到数据的股票不足3只" });
      const horizons = buildHorizons(basket, null);
      const members = [];
      theme.symbols.forEach((sym, i) => {
        const s = series[i];
        if (!s) { members.push({ symbol: sym, error: true }); return; }
        const m = analyzeOne(s);
        members.push({
          symbol: sym, price: m.price, todayPct: m.todayPct, mtdPct: m.mtdPct, ytdPct: m.ytdPct,
          above50: (m.maRows.find((r) => r.period === 50) || {}).above, above20: (m.maRows.find((r) => r.period === 20) || {}).above,
          swing: m.swing, score: m.score,
        });
      });
      res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
      return res.status(200).json({
        ok: true,
        data: { symbol: theme.id.toUpperCase(), name: theme.name, price: basket.close[basket.close.length - 1], horizons, quantSignalsToday: [], chartPatterns: null },
        members,
      });
    }

    // 汇总：所有成分股去重后一次性拉，再按板块合成
    const all = [...new Set(THEMES.flatMap((t) => t.symbols))];
    const fetched = await mapPool(all, 10, loadSeries);
    const bySym = {};
    all.forEach((s, i) => { bySym[s] = fetched[i]; });
    const themes = THEMES.map((t) => {
      const list = t.symbols.map((s) => bySym[s]).filter(Boolean);
      const basket = buildBasket(list);
      if (!basket) return { symbol: t.id.toUpperCase(), id: t.id, name: t.name, error: "数据不足" };
      const m = analyzeOne(basket);
      // 今日领涨/领跌成分股
      const movers = t.symbols
        .map((s) => (bySym[s] ? { symbol: s, todayPct: ((bySym[s].close.at(-1) - bySym[s].close.at(-2)) / bySym[s].close.at(-2)) * 100 } : null))
        .filter(Boolean)
        .sort((a, b) => b.todayPct - a.todayPct);
      return { symbol: t.id.toUpperCase(), id: t.id, name: t.name, count: list.length, top: movers[0] || null, ...m, price: m.price };
    });
    const spy = await loadSeries("SPY");
    if (spy) {
      const sm = analyzeOne(spy);
      themes.forEach((t) => {
        if (t.error) return;
        t.rs1m = t.ret1m != null && sm.ret1m != null ? t.ret1m - sm.ret1m : null;
        t.rs3m = t.ret3m != null && sm.ret3m != null ? t.ret3m - sm.ret3m : null;
      });
    }
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=1200");
    return res.status(200).json({ ok: true, asOf: new Date().toISOString(), themes });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || "概念板块获取失败" });
  }
}
