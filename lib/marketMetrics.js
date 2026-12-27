// lib/marketMetrics.js
// 市场温度共用的计算：单个标的的checklist/健康度/结构，以及"概念板块篮子"（等权指数）的合成。
const { sma, findPivots } = require("./analyze");
const { buildHorizons } = require("./horizon");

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


// 限制并发的 map，避免一次性打爆 Yahoo
async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = null; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// 概念板块 = 一篮子股票的"等权、每日再平衡"指数。
// 每天：指数涨幅 = 成分股当日涨幅的平均；open/high/low 同理（相对各自前收）；成交量 = 成分股成交额之和。
// 用涨幅链接而不是直接平均价格，所以中途上市/缺数据的成分股不会让指数跳变。
function buildBasket(seriesList) {
  const list = seriesList.filter((s) => s && s.close && s.close.length > 30);
  if (list.length < 3) return null;
  const ref = list.reduce((a, s) => (s.dates.length > a.dates.length ? s : a), list[0]);
  const maps = list.map((s) => {
    const m = new Map();
    s.dates.forEach((d, i) => m.set(d, i));
    return m;
  });
  const out = { dates: [], open: [], high: [], low: [], close: [], volume: [] };
  let level = 100;
  for (let k = 1; k < ref.dates.length; k++) {
    const d = ref.dates[k], pd = ref.dates[k - 1];
    let n = 0, o = 0, h = 0, l = 0, c = 0, vol = 0;
    list.forEach((s, j) => {
      const i = maps[j].get(d), pi = maps[j].get(pd);
      if (i == null || pi == null) return;
      const pc = s.close[pi];
      if (!pc || s.close[i] == null || s.open[i] == null) return;
      n++;
      o += s.open[i] / pc; h += s.high[i] / pc; l += s.low[i] / pc; c += s.close[i] / pc;
      vol += (s.volume[i] || 0) * s.close[i];
    });
    if (n < Math.max(2, Math.ceil(list.length * 0.5))) continue;
    out.dates.push(d);
    out.open.push(level * (o / n));
    out.high.push(level * (h / n));
    out.low.push(level * (l / n));
    level = level * (c / n);
    out.close.push(level);
    out.volume.push(vol);
  }
  return out.close.length > 30 ? out : null;
}

module.exports = { analyzeOne, healthScore, slopeLabel, pct, mapPool, buildBasket };
