// pages/api/market-temperature.js
// “市场温度”tab的后端：大盘指数 + 板块轮动，每个都按用户给的checklist算一遍：
//   指数/板块在20/50/200日线上方还是下方、均线向上走平还是向下、
//   高点低点是否一个比一个高、距离最近阻力/支撑多远、近期放量下跌天数多不多。
// 跟个股分析完全复用同一套 fetchYahoo/sma/findPivots，不是另起一套逻辑。
const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { sma, findPivots } = require("../../lib/analyze");

const INDEX_LIST = [
  { symbol: "SPY", name: "标普500 S&P 500" },
  { symbol: "DIA", name: "道琼斯 Dow" },
  { symbol: "QQQ", name: "纳斯达克100 Nasdaq" },
  { symbol: "IWM", name: "罗素2000 Russell" },
  { symbol: "BTC-USD", name: "比特币 Crypto" },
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

function slopeLabel(arr, idx, lookback = 10) {
  if (idx < lookback || arr[idx] == null || arr[idx - lookback] == null) return "unknown";
  const chg = (arr[idx] - arr[idx - lookback]) / arr[idx - lookback];
  if (chg > 0.003) return "rising";
  if (chg < -0.003) return "falling";
  return "flat";
}

function pctChange(a, b) {
  if (a == null || b == null || b === 0) return null;
  return ((a - b) / b) * 100;
}

function analyzeOne(dates, close, high, low, volume) {
  const idx = close.length - 1;
  const price = close[idx];
  const ma20 = sma(close, 20);
  const ma50 = sma(close, 50);
  const ma200 = sma(close, 200);

  const maRows = [20, 50, 200].map((period, i) => {
    const arr = [ma20, ma50, ma200][i];
    const val = arr[idx];
    return {
      period,
      value: val,
      above: val == null ? null : price >= val,
      slope: slopeLabel(arr, idx, period === 200 ? 15 : 10),
    };
  });

  // 高点/低点是否一个比一个高：用最近两个pivot high和两个pivot low比较
  const { pivotHighs, pivotLows } = findPivots(high, low, 4, 4);
  const recentHighs = pivotHighs.slice(-3);
  const recentLows = pivotLows.slice(-3);
  let higherHighs = null;
  if (recentHighs.length >= 2) higherHighs = recentHighs[recentHighs.length - 1].val > recentHighs[recentHighs.length - 2].val;
  let higherLows = null;
  if (recentLows.length >= 2) higherLows = recentLows[recentLows.length - 1].val > recentLows[recentLows.length - 2].val;

  // 最近阻力/支撑：价格上方最近的pivot high，下方最近的pivot low
  const resistAbove = pivotHighs.filter((p) => p.val > price).sort((a, b) => a.val - b.val)[0];
  const supportBelow = pivotLows.filter((p) => p.val < price).sort((a, b) => b.val - a.val)[0];

  // 近10日放量下跌天数：收阴 且 量 >= 1.5倍20日均量
  const vol20 = sma(volume, 20);
  let downVolDays = 0;
  for (let i = Math.max(0, idx - 9); i <= idx; i++) {
    if (close[i] < close[i - 1] && vol20[i] && volume[i] >= vol20[i] * 1.5) downVolDays++;
  }

  const todayPct = pctChange(close[idx], close[idx - 1]);
  // 本月：找本月第一个交易日
  const curMonth = dates[idx].slice(0, 7);
  let monthStartIdx = idx;
  for (let i = idx; i >= 0 && dates[i].slice(0, 7) === curMonth; i--) monthStartIdx = i;
  const mtdPct = pctChange(close[idx], close[monthStartIdx - 1] != null ? close[monthStartIdx - 1] : close[monthStartIdx]);
  // 今年：找今年第一个交易日
  const curYear = dates[idx].slice(0, 4);
  let yearStartIdx = idx;
  for (let i = idx; i >= 0 && dates[i].slice(0, 4) === curYear; i--) yearStartIdx = i;
  const ytdPct = pctChange(close[idx], close[yearStartIdx - 1] != null ? close[yearStartIdx - 1] : close[yearStartIdx]);

  // 迷你小图用的数据：最近20根收盘价（跟moomoo自选股列表里那个小趋势图一个作用，纯展示用，不是分析依据）
  const sparkline = close.slice(Math.max(0, idx - 19), idx + 1);

  return {
    price,
    asOfDate: dates[idx],
    todayPct,
    mtdPct,
    ytdPct,
    maRows,
    higherHighs,
    higherLows,
    resistAbove: resistAbove ? resistAbove.val : null,
    supportBelow: supportBelow ? supportBelow.val : null,
    distToResistPct: resistAbove ? pctChange(resistAbove.val, price) : null,
    distToSupportPct: supportBelow ? pctChange(price, supportBelow.val) : null,
    downVolDays,
    sparkline,
  };
}

async function loadOne(symbol, name) {
  try {
    const result = await fetchYahoo(symbol, "1y", "1d");
    const s = toSeries(result);
    if (!s.close || s.close.length < 30) return { symbol, name, error: "数据不足" };
    const metrics = analyzeOne(s.dates, s.close, s.high, s.low, s.volume);
    return { symbol, name, ...metrics };
  } catch (e) {
    return { symbol, name, error: e.message || "拉取失败" };
  }
}

module.exports = async function handler(req, res) {
  try {
    const [indices, sectors] = await Promise.all([
      Promise.all(INDEX_LIST.map((x) => loadOne(x.symbol, x.name))),
      Promise.all(SECTOR_LIST.map((x) => loadOne(x.symbol, x.name))),
    ]);
    res.status(200).json({ ok: true, asOf: new Date().toISOString(), indices, sectors });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || "市场温度数据获取失败" });
  }
};
