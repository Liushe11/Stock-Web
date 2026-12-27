// pages/api/market-temperature.js
// 市场温度：大盘（SPY/DIA/QQQ/IWM/BTC）+ 板块（把每个板块ETF当个股分析）。
// 每个标的都按同一份checklist算：
//   在 MA20/50/200 上方还是下方 + 均线方向、高低点是否抬高、离阻力/支撑多远、近10日放量下跌天数。
// 再用 lib/horizon.js 给出每个标的"波段/长线"的结构（筑底/上升/顶部/下跌），跟个股分析是同一套判断。
// 最后给大盘一个综合结论（健康度 0-100）。
const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { sma, findPivots } = require("../../lib/analyze");
const { buildHorizons } = require("../../lib/horizon");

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

function slopeLabel(arr, idx, lookback) {
  if (idx < lookback || arr[idx] == null || arr[idx - lookback] == null) return "unknown";
  const chg = (arr[idx] - arr[idx - lookback]) / arr[idx - lookback];
  if (chg > 0.003) return "rising";
  if (chg < -0.003) return "falling";
  return "flat";
}
function pct(a, b) {
  if (a == null || b == null || b === 0) return null;
  return ((a - b) / b) * 100;
}

// 健康度 0-100：均线位置 55 + 均线方向 20 + 高低点 15 + 放量下跌 10
function healthScore(m) {
  let s = 0;
  const get = (p) => m.maRows.find((r) => r.period === p) || {};
  const m20 = get(20), m50 = get(50), m200 = get(200);
  if (m20.above) s += 15;
  if (m50.above) s += 20;
  if (m200.above) s += 20;
  const sl = (r, full, half) => (r.slope === "rising" ? full : r.slope === "flat" ? half : 0);
  s += sl(m20, 5, 2) + sl(m50, 10, 5) + sl(m200, 5, 2);
  if (m.higherHighs) s += 7;
  if (m.higherLows) s += 8;
  s += m.downVolDays <= 1 ? 10 : m.downVolDays === 2 ? 6 : m.downVolDays === 3 ? 3 : 0;
  return s;
}

function analyzeOne(series) {
  const { dates, close, high, low, volume } = series;
  const idx = close.length - 1;
  const price = close[idx];
  const mas = { 20: sma(close, 20), 50: sma(close, 50), 200: sma(close, 200) };
  const maRows = [20, 50, 200].map((period) => {
    const arr = mas[period];
    const val = arr[idx];
    return {
      period,
      value: val,
      above: val == null ? null : price >= val,
      distPct: val == null ? null : pct(price, val),
      slope: slopeLabel(arr, idx, period === 200 ? 15 : 10),
    };
  });

  const { pivotHighs, pivotLows } = findPivots(high, low, 4, 4);
  const rh = pivotHighs.slice(-2), rl = pivotLows.slice(-2);
  const higherHighs = rh.length >= 2 ? rh[1].val > rh[0].val : null;
  const higherLows = rl.length >= 2 ? rl[1].val > rl[0].val : null;
  const resistAbove = pivotHighs.filter((p) => p.val > price).sort((a, b) => a.val - b.val)[0];
  const supportBelow = pivotLows.filter((p) => p.val < price).sort((a, b) => b.val - a.val)[0];

  const vol20 = sma(volume, 20);
  let downVolDays = 0;
  for (let i = Math.max(1, idx - 9); i <= idx; i++) {
    if (close[i] < close[i - 1] && vol20[i] && volume[i] >= vol20[i] * 1.5) downVolDays++;
  }

  const curMonth = dates[idx].slice(0, 7);
  let mi = idx;
  for (let i = idx; i >= 0 && dates[i].slice(0, 7) === curMonth; i--) mi = i;
  const curYear = dates[idx].slice(0, 4);
  let yi = idx;
  for (let i = idx; i >= 0 && dates[i].slice(0, 4) === curYear; i--) yi = i;
  const back = (n) => (idx - n >= 0 ? close[idx - n] : null);

  const out = {
    price,
    asOfDate: dates[idx],
    todayPct: pct(close[idx], close[idx - 1]),
    mtdPct: pct(close[idx], mi > 0 ? close[mi - 1] : close[mi]),
    ytdPct: pct(close[idx], yi > 0 ? close[yi - 1] : close[yi]),
    ret1m: pct(close[idx], back(21)),
    ret3m: pct(close[idx], back(63)),
    maRows,
    higherHighs,
    higherLows,
    resistAbove: resistAbove ? resistAbove.val : null,
    supportBelow: supportBelow ? supportBelow.val : null,
    distToResistPct: resistAbove ? pct(resistAbove.val, price) : null,
    distToSupportPct: supportBelow ? pct(price, supportBelow.val) : null,
    downVolDays,
    sparkline: close.slice(Math.max(0, idx - 29), idx + 1),
  };
  out.score = healthScore(out);

  // 跟个股分析同一套结构判断（波段 / 长线）
  try {
    const H = buildHorizons({ dates, open: series.open, high, low, close, volume }, null);
    const pick = (v) => (v && v.available ? { key: v.structure.key, label: v.structure.label, icon: v.structure.icon, tone: v.structure.tone, mode: v.structure.modeText } : null);
    out.swing = pick(H.swing);
    out.long = pick(H.long);
  } catch (e) { out.swing = null; out.long = null; }
  return out;
}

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
