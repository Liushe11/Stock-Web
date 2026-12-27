// pages/api/market-temperature.js
// 市场温度：大盘（SPY/DIA/QQQ/IWM/BTC）+ 板块（把每个板块ETF当个股分析）。
// 每个标的都按同一份checklist算：
//   在 MA20/50/200 上方还是下方 + 均线方向、高低点是否抬高、离阻力/支撑多远、近10日放量下跌天数。
// 再用 lib/horizon.js 给出每个标的"波段/长线"的结构（筑底/上升/顶部/下跌），跟个股分析是同一套判断。
// 最后给大盘一个综合结论（健康度 0-100）。
const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { analyzeOne } = require("../../lib/marketMetrics");

const INDEX_LIST = [
  { symbol: "SPY", name: "标普500 S&P 500" },
  { symbol: "DIA", name: "道琼斯 Dow" },
  { symbol: "QQQ", name: "纳斯达克100 Nasdaq" },
  { symbol: "IWM", name: "罗素2000 Russell" },
  { symbol: "BTC-USD", name: "比特币 Bitcoin" },
];

const SECTOR_LIST = [
  { symbol: "XLK", name: "科技 Technology" },
  { symbol: "SOXX", name: "半导体 Semiconductors" },
  { symbol: "CIBR", name: "网络安全 Cybersecurity" },
  { symbol: "XLF", name: "金融 Financials" },
  { symbol: "XLE", name: "能源 Energy" },
  { symbol: "XLV", name: "医疗 Health Care" },
  { symbol: "XLY", name: "可选消费 Cons. Discretionary" },
  { symbol: "XLP", name: "必需消费 Cons. Staples" },
  { symbol: "XLI", name: "工业 Industrials" },
  { symbol: "XLU", name: "公用事业 Utilities" },
  { symbol: "XLRE", name: "房地产 Real Estate" },
  { symbol: "XLB", name: "材料 Materials" },
  { symbol: "XLC", name: "通讯 Communication" },
];

async function loadOne(symbol, name) {
  try {
    const result = await fetchYahoo(symbol, "2y", "1d");
    const s = toSeries(result);
    if (!s.close || s.close.length < 30) return { symbol, name, error: "数据不足" };
    return { symbol, name, ...analyzeOne(s) };
  } catch (e) {
    return { symbol, name, error: e.message || "拉取失败" };
  }
}

// 大盘综合结论：看 SPY / QQQ / DIA / IWM（不含比特币）
function marketVerdict(indices) {
  const core = indices.filter((x) => !x.error && x.symbol !== "BTC-USD");
  if (!core.length) return null;
  const n = core.length;
  const avg = core.reduce((a, x) => a + x.score, 0) / n;
  const cnt = (f) => core.filter(f).length;
  const above = (p) => cnt((x) => (x.maRows.find((r) => r.period === p) || {}).above);
  const rising = (p) => cnt((x) => (x.maRows.find((r) => r.period === p) || {}).slope === "rising");
  const hhhl = cnt((x) => x.higherHighs && x.higherLows);
  const spy = core.find((x) => x.symbol === "SPY") || core[0];
  const qqq = core.find((x) => x.symbol === "QQQ");

  let tone, label, headline;
  if (avg >= 75) { tone = "up"; label = "强势上升"; headline = "趋势健康：顺势做多，正常仓位；回踩均线是机会。"; }
  else if (avg >= 55) { tone = "base"; label = "偏强但有分歧"; headline = "整体偏强但有分歧：精选强势板块和个股，仓位别太满。"; }
  else if (avg >= 35) { tone = "top"; label = "震荡/转弱"; headline = "震荡或转弱：降低仓位，等突破或企稳确认再动手。"; }
  else { tone = "down"; label = "走弱/下跌"; headline = "大盘走弱：以防守为主，少做多，别抄底；等恐慌放量后的企稳信号。"; }

  const reasons = [];
  reasons.push(`MA20 上方 ${above(20)}/${n} · MA50 上方 ${above(50)}/${n} · MA200 上方 ${above(200)}/${n}`);
  reasons.push(`MA50 向上 ${rising(50)}/${n} · MA200 向上 ${rising(200)}/${n}`);
  reasons.push(`高点低点都在抬高：${hhhl}/${n} 个指数`);
  const dv = core.map((x) => `${x.symbol} ${x.downVolDays}天`).join("，");
  reasons.push(`近10日放量下跌：${dv}`);
  if (spy.distToResistPct != null || spy.distToSupportPct != null) {
    reasons.push(
      `SPY 距上方阻力 ${spy.distToResistPct == null ? "—" : "+" + spy.distToResistPct.toFixed(1) + "%"}，距下方支撑 ${spy.distToSupportPct == null ? "—" : "-" + spy.distToSupportPct.toFixed(1) + "%"}`
    );
  }
  const worstDown = core.reduce((a, x) => Math.max(a, x.downVolDays), 0);
  if (worstDown >= 4) reasons.push("⚠ 放量下跌日偏多，说明有资金在派发，别急着加仓");
  if (qqq && spy && qqq.score - spy.score >= 15) reasons.push("纳指比标普强：成长/科技在领涨");
  if (qqq && spy && spy.score - qqq.score >= 15) reasons.push("标普比纳指强：资金偏向价值/防御，科技在掉队");
  return { score: Math.round(avg), tone, label, headline, reasons };
}

export default async function handler(req, res) {
  try {
    const [indices, sectors] = await Promise.all([
      Promise.all(INDEX_LIST.map((x) => loadOne(x.symbol, x.name))),
      Promise.all(SECTOR_LIST.map((x) => loadOne(x.symbol, x.name))),
    ]);
    // 板块相对强弱：跟SPY比近1个月、近3个月的超额收益
    const spy = indices.find((x) => x.symbol === "SPY" && !x.error);
    if (spy) {
      sectors.forEach((s) => {
        if (s.error) return;
        s.rs1m = s.ret1m != null && spy.ret1m != null ? s.ret1m - spy.ret1m : null;
        s.rs3m = s.ret3m != null && spy.ret3m != null ? s.ret3m - spy.ret3m : null;
      });
    }
    res.setHeader("Cache-Control", "s-maxage=120, stale-while-revalidate=300");
    res.status(200).json({ ok: true, asOf: new Date().toISOString(), verdict: marketVerdict(indices), indices, sectors });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || "市场温度数据获取失败" });
  }
}
