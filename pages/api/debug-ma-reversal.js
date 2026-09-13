const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { sma } = require("../../lib/analyze");

// 诊断专用接口——不改变任何交易逻辑，只是把 computeMAReversalBreakoutAt 内部
// 每一步的真实中间值摊开给你看，回答"这天到底为什么没触发/触发了"这类问题，
// 不用再靠我这边猜数字。用法（浏览器直接打开，手机也行）：
//   /api/debug-ma-reversal?symbol=INTC&date=2025-08-22
//   /api/debug-ma-reversal?symbol=INTC&date=2025-08-22&before=10&after=5
// symbol: 股票代码
// date: 你想查看的日期（YYYY-MM-DD），默认取窗口正中间
// before/after: 这个日期前后各显示多少个交易日，默认前10后5
// years: 拉取多少年历史数据用于计算均线，默认3年（够算MA200，一般不用改）
export default async function handler(req, res) {
  try {
    const symbol = (req.query.symbol || "").toString().trim().toUpperCase();
    if (!symbol) return res.status(400).json({ error: "请提供 symbol，例如 ?symbol=INTC" });
    const dateParam = (req.query.date || "").toString().trim();
    const before = Math.min(60, Math.max(0, parseInt(req.query.before, 10) || 10));
    const after = Math.min(60, Math.max(0, parseInt(req.query.after, 10) || 5));
    const years = ["1", "2", "3", "5"].includes((req.query.years || "").toString()) ? req.query.years.toString() : "3";

    const dailyResult = await fetchYahoo(symbol, years + "y", "1d");
    const s = toSeries(dailyResult);
    const { dates, open: o, close: c, volume: v } = s;
    if (!c || c.length < 60) return res.status(200).json({ ok: false, error: "历史数据不足" });

    const dayStrs = dates.map((d) => d.slice(0, 10));
    let centerIdx;
    if (dateParam) {
      // 找到 >= 目标日期的第一个交易日（如果目标日期本身不是交易日，比如周末，就往后找最近的一个）
      centerIdx = dayStrs.findIndex((d) => d >= dateParam);
      if (centerIdx === -1) centerIdx = dayStrs.length - 1;
    } else {
      centerIdx = dayStrs.length - 1;
    }

    const ma20 = sma(c, 20);
    const ma50 = sma(c, 50);
    const ma200 = sma(c, 200);

    const startIdx = Math.max(1, centerIdx - before); // 从1开始，因为要看"昨天"
    const endIdx = Math.min(c.length - 1, centerIdx + after);

    const rows = [];
    for (let idx = startIdx; idx <= endIdx; idx++) {
      const price = c[idx];
      const prevPrice = c[idx - 1];
      const row = {
        date: dayStrs[idx],
        close: round2(price),
        prevClose: round2(prevPrice),
        ma20: round2(ma20[idx]),
        ma50: round2(ma50[idx]),
        ma200: round2(ma200[idx]),
      };

      [50, 200].forEach((maPeriod) => {
        const ma = maPeriod === 50 ? ma50 : ma200;
        const key = `MA${maPeriod}`;
        if (ma[idx] === null || ma[idx - 1] === null) {
          row[key] = { 判定: "数据不足（这个位置MA还算不出来）" };
          return;
        }
        const crossedUpToday = price > ma[idx] && prevPrice <= ma[idx - 1];
        if (!crossedUpToday) {
          row[key] = {
            触发: false,
            原因: price <= ma[idx] ? "今日收盘价没有站上这条均线" : "今日虽然在均线上方，但昨日收盘已经在均线上方了——不是'第一次'上穿",
          };
          return;
        }
        const fasterPeriod = maPeriod >= 150 ? 50 : 20;
        const fasterMA = fasterPeriod === 50 ? ma50 : ma20;
        const fasterNow = fasterMA[idx];
        const fasterHasCaughtUp = fasterNow !== null && fasterNow >= ma[idx];
        const stopCase = fasterHasCaughtUp ? "B" : "A";
        const trailMA = fasterHasCaughtUp ? fasterMA : ma;
        const stopRef = trailMA[idx];
        const sanityPass = stopRef !== null && stopRef < price;
        row[key] = {
          触发: sanityPass,
          今日上穿: true,
          情况: stopCase,
          更快均线: `MA${fasterPeriod} = ${round2(fasterNow)}`,
          止损锚点: `${sanityPass ? "" : "(被拒绝) "}${stopCase === "A" ? `MA${maPeriod}` : `MA${fasterPeriod}`} = ${round2(stopRef)}`,
          原因: sanityPass ? "正常触发" : "止损锚点没有真的低于现价，被卫生检查挡掉了（这是需要重点确认的地方）",
        };
      });

      rows.push(row);
    }

    return res.status(200).json({
      ok: true,
      symbol,
      centerDate: dayStrs[centerIdx],
      note: "MA50/MA200每个字段里的'触发'为true表示这天computeMAReversalBreakoutAt会真的返回一个信号；false并附带'原因'说明具体是哪个条件没过。",
      rows,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.message || "诊断失败" });
  }
}

function round2(n) {
  return n === null || n === undefined || isNaN(n) ? null : Math.round(n * 100) / 100;
}
