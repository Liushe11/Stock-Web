// lib/screenCore.js
// 选股器/量化选池的核心：给每只股票算一行"指标快照"。
// 复用个股分析同一套结构判断（horizon.js），所以选股器看到的"上升/筑底/可买入"和个股分析页是同一个结论。
const { fetchYahoo, toSeries } = require("./fetchYahoo");
const { sma } = require("./analyze");
const { analyzeOne, mapPool } = require("./marketMetrics");
const { buildHorizons } = require("./horizon");
const { SECTORS } = require("./universe");
const { THEMES } = require("./themes");

const BATCH_SIZE = 40;

function universe() {
  const map = new Map();
  Object.entries(SECTORS).forEach(([sector, str]) => {
    str.split(/\s+/).filter(Boolean).forEach((sym) => { if (!map.has(sym)) map.set(sym, { sym, sector, themes: [] }); });
  });
  THEMES.forEach((t) => t.symbols.forEach((sym) => {
    if (!map.has(sym)) map.set(sym, { sym, sector: "其他", themes: [] });
    map.get(sym).themes.push(t.id);
  }));
  return [...map.values()];
}
function universeMeta() {
  const u = universe();
  const sectors = [...new Set(u.map((x) => x.sector))];
  return { total: u.length, batchSize: BATCH_SIZE, batches: Math.ceil(u.length / BATCH_SIZE), sectors, themes: THEMES.map((t) => ({ id: t.id, name: t.name })) };
}

function rsi14(close) {
  const n = close.length - 1;
  if (n < 15) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= 14; i++) { const d = close[i] - close[i - 1]; if (d >= 0) g += d; else l -= d; }
  g /= 14; l /= 14;
  for (let i = 15; i <= n; i++) {
    const d = close[i] - close[i - 1];
    g = (g * 13 + Math.max(d, 0)) / 14;
    l = (l * 13 + Math.max(-d, 0)) / 14;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
function atrPct(high, low, close) {
  const n = close.length - 1;
  if (n < 15) return null;
  let sum = 0;
  for (let i = n - 13; i <= n; i++) sum += Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
  return ((sum / 14) / close[n]) * 100;
}
const r1 = (v) => (v == null || isNaN(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || isNaN(v) ? null : Math.round(v * 100) / 100);

function screenMetrics(info, result) {
  const s = toSeries(result);
  if (!s.close || s.close.length < 80) return null;
  const { high, low, close, volume } = s;
  const n = close.length - 1;
  const base = analyzeOne(s);
  const H = buildHorizons(s, null);
  const sw = H.swing && H.swing.available ? H.swing : null;
  const lg = H.long && H.long.available ? H.long : null;
  const ret = (k) => (n - k >= 0 ? ((close[n] / close[n - k]) - 1) * 100 : null);
  const hi252 = Math.max(...high.slice(Math.max(0, n - 251)));
  const lo252 = Math.min(...low.slice(Math.max(0, n - 251)));
  const vol20 = sma(volume, 20);
  const avgVol = vol20[n - 1] || vol20[n];
  const relVol = avgVol ? volume[n] / avgVol : null;
  const ma = (p) => { const r = base.maRows.find((x) => x.period === p) || {}; return { above: !!r.above, dist: r1(r.distPct), slope: r.slope || "unknown" }; };
  const pickS = (v) => (v ? { key: v.structure.key, label: v.structure.label, icon: v.structure.icon, tone: v.structure.tone } : null);
  const meta = result.meta || {};
  return {
    sym: info.sym, name: meta.longName || meta.shortName || info.sym, sector: info.sector, themes: info.themes,
    price: r2(close[n]), chg: r1(base.todayPct), r5: r1(ret(5)), r1m: r1(ret(21)), r3m: r1(ret(63)), r6m: r1(ret(126)), ytd: r1(base.ytdPct),
    ma20: ma(20), ma50: ma(50), ma200: ma(200),
    hi52: r1(((close[n] / hi252) - 1) * 100), lo52: r1(((close[n] / lo252) - 1) * 100),
    rsi: r1(rsi14(close)), atr: r1(atrPct(high, low, close)),
    dvol: Math.round((avgVol || 0) * close[n]), relVol: r1(relVol), dvDays: base.downVolDays,
    hh: !!base.higherHighs, hl: !!base.higherLows,
    sw: pickS(sw), lg: pickS(lg),
    tone: sw ? sw.advice.tone : null, verdict: sw ? sw.advice.verdict : null, risk: sw ? r1(sw.advice.riskPct) : null,
    volTag: sw && sw.volume ? sw.volume.tag || null : null,
    plat: sw && sw.overlays.platform ? sw.overlays.platform.status || null : null,
    score: base.score,
    spark: base.sparkline.slice(-20).map(r2),
  };
}

async function computeRows(infos, concurrency = 10) {
  const out = await mapPool(infos, concurrency, async (info) => {
    try {
      const r = await fetchYahoo(info.sym, "2y", "1d");
      return screenMetrics(info, r);
    } catch (e) { return null; }
  });
  return out.filter(Boolean);
}

// 保存选池：记录新增/移出；如果开了"喂给量化引擎"，同步写 quant:list
async function savePoolState(client, rule, rows) {
  const prevRaw = await client.get("screener:pool");
  const prev = prevRaw ? JSON.parse(prevRaw) : null;
  const prevSet = new Set(prev ? prev.symbols : []);
  const symbols = rows.map((r) => r.sym);
  const added = symbols.filter((s) => !prevSet.has(s));
  const removed = prev ? prev.symbols.filter((s) => !symbols.includes(s)) : [];
  const pool = { asOf: new Date().toISOString(), symbols, rows, added, removed };
  await client.set("screener:pool", JSON.stringify(pool));
  await client.set("screener:poolRule", JSON.stringify(rule || {}));
  const auto = (await client.get("screener:poolAuto")) === "1";
  if (auto) await client.set("quant:list", JSON.stringify(symbols));
  return { pool, auto };
}

module.exports = { BATCH_SIZE, universe, universeMeta, computeRows, screenMetrics, savePoolState };
