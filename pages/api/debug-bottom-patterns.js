const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { findPivots, detectClassicPatterns } = require("../../lib/analyze");

// 诊断专用接口——W底/圆弧底专用，不改变任何交易逻辑。用法：
//   /api/debug-bottom-patterns?symbol=NVDA&date=2026-08-04
//
// 直接调用真实的 detectClassicPatterns（回测和个股分析用的同一个函数），
// 并且把当天能看到的所有局部低点(PL)/局部高点(PH)也列出来——这样能直接
// 回答"7/29这个低点有没有被识别成pivot low"、"8/4这天有没有识别出W底/
// 圆弧底结构，如果没有，具体是哪个条件没过"。
//
// 关键提醒：结果里的 fired 字段依赖"新鲜度"——只有在 date 当天（或之后
// FRESH_BREAKOUT_BARS=5 个交易日以内）才会显示 fired:true；如果你查的是
// 很久以前的突破日，fired 应该是 true（因为 idx 就是突破发生的那天），
// 但如果你查"今天"这种早已过了突破窗口期的日期，fired 会是 false，这不
// 是bug，是设计如此（"今日经典形态机会"卡片只显示最近5天内的新鲜突破）。
export default async function handler(req, res) {
  try {
    const symbol = (req.query.symbol || "").toString().trim().toUpperCase();
    if (!symbol) return res.status(400).json({ error: "请提供 symbol，例如 ?symbol=NVDA" });
    const dateParam = (req.query.date || "").toString().trim();
    const years = ["1", "2", "3", "5"].includes((req.query.years || "").toString()) ? req.query.years.toString() : "3";

    const dailyResult = await fetchYahoo(symbol, years + "y", "1d");
    const s = toSeries(dailyResult);
    const { dates, open: o, high: h, low: l, close: c, volume: v } = s;
    if (!c || c.length < 60) return res.status(200).json({ ok: false, error: "历史数据不足" });

    const dayStrs = dates.map((d) => d.slice(0, 10));
    let idx;
    if (dateParam) {
      idx = dayStrs.findIndex((d) => d >= dateParam);
      if (idx === -1) idx = dayStrs.length - 1;
    } else {
      idx = dayStrs.length - 1;
    }

    const { pivotHighs, pivotLows } = findPivots(h, l, 4, 4);
    // 只列出这个日期附近的pivot点，不是全部历史——太多了没法看
    const nearbyPL = pivotLows.filter((p) => p.i <= idx && p.i > idx - 200).map((p) => ({ date: dayStrs[p.i], idx: p.i, low: Math.round(p.val * 100) / 100, 距今交易日: idx - p.i }));
    const nearbyPH = pivotHighs.filter((p) => p.i <= idx && p.i > idx - 200).map((p) => ({ date: dayStrs[p.i], idx: p.i, high: Math.round(p.val * 100) / 100, 距今交易日: idx - p.i }));

    const patterns = detectClassicPatterns(dates, o, c, h, l, v, idx);
    const bottomPatterns = patterns.buyPatterns.filter((p) => p.type === "双底 W底" || p.type === "圆弧底");

    return res.status(200).json({
      ok: true,
      symbol,
      queryDate: dayStrs[idx],
      note: "pivotLows/pivotHighs是findPivots识别出的真实局部低点/高点（左右各4根K线都要更低/更高才算，所以一个点要等4根K线之后才能'确认'）；bottomPatterns是detectClassicPatterns对这一天算出的W底和圆弧底结果——如果这里是空数组，说明当天连结构条件都没凑齐（不是新鲜度问题）；如果有条目但fired是false，八成是新鲜度或价格还没真正站上颈线。",
      pivotLows: nearbyPL,
      pivotHighs: nearbyPH,
      bottomPatterns,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.message || "诊断失败" });
  }
}
