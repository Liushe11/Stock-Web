const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { findPivots, detectClassicPatterns, computeQuantStrategies } = require("../../lib/analyze");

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

    // 收盘价窗口：直接看这几天的真实收盘价，跟上面每个候选的buy门槛对比，
    // 一眼就知道价格是哪天真正站上颈线×1.005的
    const priceWindow = [];
    for (let i = Math.max(1, idx - 3); i <= Math.min(c.length - 1, idx + 5); i++) {
      priceWindow.push({ date: dayStrs[i], close: Math.round(c[i] * 100) / 100 });
    }

    // 引擎真实输出（含缺口精修后的目标价）——detectClassicPatterns返回的
    // target是"测量目标"的原始值（颈线+(颈线-底部)），没有经过缺口精修；
    // 真正决定能不能自动开仓的，是computeQuantStrategies里精修之后的target
    // 和盈亏比。两边可能不一样：原始测量目标R:R经常算出来才1:1左右（因为
    // 止损到颈线的距离，天生跟颈线到测量目标的距离差不多大），必须靠精修
    // 换成真实缺口/52周高点才可能超过1.5，所以这里额外把engineOutput也
    // 摆出来，别只看上面bottomPatterns里的原始rrRatio就下结论。
    let engineOutput = null;
    try {
      const engineResults = computeQuantStrategies(dates, o, c, h, l, v, idx);
      engineOutput = engineResults
        .filter((r) => r.strategy === "W底反转" || r.strategy === "圆弧底反转")
        .map((r) => ({ 策略: r.strategy, 买入价: r.buy, 止损: r.stop, 精修后目标价: r.target, 盈亏比: r.rewardRiskRatio, 通过门槛: true }));
    } catch (engineErr) {
      engineOutput = { 报错: engineErr.message || String(engineErr) };
    }

    return res.status(200).json({
      ok: true,
      symbol,
      queryDate: dayStrs[idx],
      note: "pivotLows/pivotHighs是findPivots识别出的真实局部低点/高点（左右各4根K线都要更低/更高才算，所以一个点要等4根K线之后才能'确认'）；bottomPatterns是detectClassicPatterns对这一天算出的W底和圆弧底结果，target/rrRatio是精修前的原始测量目标——不是最终会不会开仓的依据；priceWindow是这几天真实收盘价，对照每个候选的buy看哪天真正突破；engineOutput是computeQuantStrategies（回测/实盘真正用的函数）在缺口精修之后的结果，只有出现在这里的才是真的会被自动开仓的信号，空数组说明精修后盈亏比依然没到1.5或者当天没有新鲜突破。",
      priceWindow,
      pivotLows: nearbyPL,
      pivotHighs: nearbyPH,
      bottomPatterns,
      engineOutput,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.message || "诊断失败" });
  }
}
