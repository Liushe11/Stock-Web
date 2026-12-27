// lib/screenFilters.js
// 选股器的筛选条件（A 个人选股、B 量化选池共用同一套）。
// 前端和每天自动更新选池的后台任务用的是同一份代码，所以"你在页面上看到的选池"和"后台实际选出来的"一定一致。
// 每个条件 = 一个下拉框；每个选项有稳定的 id（保存的预设/规则用 id 记录，不怕以后调整顺序）。
const o = (id, label, test) => ({ id, label, test });
const n = (v) => (v == null ? NaN : v);

function buildFilters(meta) {
  const sectors = (meta && meta.sectors) || [];
  const themes = (meta && meta.themes) || [];
  return [
    { key: "sector", group: "基础", label: "行业板块", options: sectors.map((s) => o(s, s, (m) => m.sector === s)) },
    { key: "theme", group: "基础", label: "概念板块", options: themes.map((t) => o(t.id, t.name.split(" ")[0], (m) => (m.themes || []).includes(t.id))) },
    { key: "price", group: "基础", label: "股价", options: [
      o("p5", "≥ $5", (m) => m.price >= 5), o("p10", "≥ $10", (m) => m.price >= 10), o("p20", "≥ $20", (m) => m.price >= 20),
      o("p10_50", "$10 – $50", (m) => m.price >= 10 && m.price <= 50), o("p50_200", "$50 – $200", (m) => m.price >= 50 && m.price <= 200), o("p200", "≥ $200", (m) => m.price >= 200),
    ] },
    { key: "dvol", group: "基础", label: "日均成交额", options: [
      o("dv10", "≥ $10M", (m) => m.dvol >= 1e7), o("dv30", "≥ $30M", (m) => m.dvol >= 3e7), o("dv100", "≥ $100M", (m) => m.dvol >= 1e8), o("dv500", "≥ $500M", (m) => m.dvol >= 5e8), o("dv1000", "≥ $1B", (m) => m.dvol >= 1e9),
    ] },

    { key: "ma20", group: "趋势", label: "MA20", options: [o("above", "价格在上方", (m) => m.ma20.above), o("below", "价格在下方", (m) => !m.ma20.above)] },
    { key: "ma50", group: "趋势", label: "MA50", options: [o("above", "价格在上方", (m) => m.ma50.above), o("below", "价格在下方", (m) => !m.ma50.above)] },
    { key: "ma200", group: "趋势", label: "MA200", options: [o("above", "价格在上方", (m) => m.ma200.above), o("below", "价格在下方", (m) => !m.ma200.above)] },
    { key: "ma50s", group: "趋势", label: "MA50 方向", options: [o("rising", "向上", (m) => m.ma50.slope === "rising"), o("flat", "走平", (m) => m.ma50.slope === "flat"), o("falling", "向下", (m) => m.ma50.slope === "falling")] },
    { key: "ma200s", group: "趋势", label: "MA200 方向", options: [o("rising", "向上", (m) => m.ma200.slope === "rising"), o("flat", "走平", (m) => m.ma200.slope === "flat"), o("falling", "向下", (m) => m.ma200.slope === "falling")] },
    { key: "swing", group: "趋势", label: "波段结构（日线）", options: [o("up", "↗ 上升", (m) => m.sw && m.sw.key === "up"), o("base", "筑底", (m) => m.sw && m.sw.key === "base"), o("top", "顶部震荡", (m) => m.sw && m.sw.key === "top"), o("down", "↘ 下跌", (m) => m.sw && m.sw.key === "down")] },
    { key: "long", group: "趋势", label: "长线结构（周线）", options: [o("up", "↗ 上升", (m) => m.lg && m.lg.key === "up"), o("base", "筑底", (m) => m.lg && m.lg.key === "base"), o("top", "顶部震荡", (m) => m.lg && m.lg.key === "top"), o("down", "↘ 下跌", (m) => m.lg && m.lg.key === "down")] },
    { key: "tone", group: "趋势", label: "分析页建议", options: [o("buy", "可买入", (m) => m.tone === "buy"), o("buyhold", "可买入 / 持有", (m) => m.tone === "buy" || m.tone === "hold"), o("wait", "观望", (m) => m.tone === "wait"), o("avoid", "回避 / 减仓", (m) => m.tone === "avoid" || m.tone === "reduce")] },
    { key: "hhhl", group: "趋势", label: "高点低点", options: [o("both", "高点低点都在抬高", (m) => m.hh && m.hl), o("none", "高点低点都在走低", (m) => !m.hh && !m.hl)] },
    { key: "pull20", group: "趋势", label: "回踩形态", options: [
      o("pull20", "回踩 MA20 附近（±3%）且 MA50 向上", (m) => m.ma50.above && m.ma50.slope === "rising" && Math.abs(n(m.ma20.dist)) <= 3),
      o("pull50", "回踩 MA50 附近（±3%）且 MA200 向上", (m) => m.ma200.above && m.ma200.slope === "rising" && Math.abs(n(m.ma50.dist)) <= 3),
    ] },

    { key: "chg", group: "动量", label: "今日涨跌", options: [o("u0", "上涨", (m) => m.chg > 0), o("u2", "涨 > 2%", (m) => m.chg > 2), o("u5", "涨 > 5%", (m) => m.chg > 5), o("d2", "跌 > 2%", (m) => m.chg < -2), o("d5", "跌 > 5%", (m) => m.chg < -5)] },
    { key: "r1m", group: "动量", label: "近1个月涨幅", options: [o("u0", "> 0%", (m) => m.r1m > 0), o("u10", "> 10%", (m) => m.r1m > 10), o("u20", "> 20%", (m) => m.r1m > 20), o("d10", "< -10%", (m) => m.r1m < -10)] },
    { key: "r3m", group: "动量", label: "近3个月涨幅", options: [o("u0", "> 0%", (m) => m.r3m > 0), o("u20", "> 20%", (m) => m.r3m > 20), o("u50", "> 50%", (m) => m.r3m > 50), o("d20", "< -20%", (m) => m.r3m < -20)] },
    { key: "rsi", group: "动量", label: "RSI(14)", options: [o("os", "< 30 超卖", (m) => m.rsi < 30), o("lo", "< 40", (m) => m.rsi < 40), o("hi", "> 60", (m) => m.rsi > 60), o("ob", "> 70 超买", (m) => m.rsi > 70)] },
    { key: "hi52", group: "动量", label: "距52周高点", options: [o("new", "创新高附近（≤ 2%）", (m) => m.hi52 >= -2), o("w5", "≤ 5%", (m) => m.hi52 >= -5), o("w10", "≤ 10%", (m) => m.hi52 >= -10), o("w25", "≤ 25%", (m) => m.hi52 >= -25), o("far", "已跌 > 30%", (m) => m.hi52 <= -30)] },
    { key: "lo52", group: "动量", label: "距52周低点", options: [o("near", "离低点 < 20%", (m) => m.lo52 < 20), o("far", "离低点 > 100%", (m) => m.lo52 > 100)] },

    { key: "relvol", group: "量价", label: "相对成交量（今日/20日均量）", options: [o("g15", "> 1.5倍 放量", (m) => m.relVol > 1.5), o("g2", "> 2倍", (m) => m.relVol > 2), o("g3", "> 3倍", (m) => m.relVol > 3), o("l07", "< 0.7倍 缩量", (m) => m.relVol < 0.7)] },
    { key: "vtag", group: "量价", label: "量价信号（日线）", options: [o("rush", "放量突破 · 资金抢筹", (m) => m.volTag === "抢筹"), o("nov", "无量突破（易失败）", (m) => m.volTag === "无量突破"), o("wash", "缩量整理 · 洗盘", (m) => m.volTag === "洗盘"), o("take", "回调缩量 · 获利兑现", (m) => m.volTag === "获利兑现"), o("dist", "高位放量滞涨 · 派发", (m) => m.volTag === "派发")] },
    { key: "plat", group: "量价", label: "平台整理", options: [o("inside", "正在平台内整理", (m) => m.plat === "inside"), o("up", "向上突破平台", (m) => m.plat === "up"), o("down", "向下跌破平台", (m) => m.plat === "down")] },
    { key: "dvdays", group: "量价", label: "近10日放量下跌天数", options: [o("z", "0 天", (m) => m.dvDays === 0), o("l1", "≤ 1 天", (m) => m.dvDays <= 1), o("g3", "≥ 3 天（派发迹象）", (m) => m.dvDays >= 3)] },

    { key: "atr", group: "风险", label: "日均波幅 ATR%", options: [o("l2", "< 2%（稳）", (m) => m.atr < 2), o("l4", "< 4%", (m) => m.atr < 4), o("g6", "> 6%（很猛）", (m) => m.atr > 6)] },
    { key: "risk", group: "风险", label: "买点止损距离", options: [o("l5", "< 5%", (m) => m.risk != null && m.risk < 5), o("l8", "< 8%", (m) => m.risk != null && m.risk < 8), o("l12", "< 12%", (m) => m.risk != null && m.risk < 12)] },
  ];
}

function applyFilters(rows, defs, sel) {
  const active = [];
  defs.forEach((d) => {
    const id = sel && sel[d.key];
    const opt = id && d.options.find((x) => x.id === id);
    if (opt) active.push(opt);
  });
  return rows.filter((m) => active.every((opt) => { try { return !!opt.test(m); } catch (e) { return false; } }));
}

// 量化选池的默认规则：流动性够 + 站上MA50/MA200 + MA50向上 + 日线结构"上升" + 离52周高点不太远
const DEFAULT_POOL_RULE = { price: "p10", dvol: "dv30", ma50: "above", ma200: "above", ma50s: "rising", swing: "up", hi52: "w25" };

// 内置的个人选股预设（用户自己存的预设另外保存）
const BUILTIN_PRESETS = [
  { name: "趋势回踩（等买点）", sel: { price: "p10", dvol: "dv30", ma200: "above", swing: "up", pull20: "pull20" } },
  { name: "平台放量突破", sel: { price: "p10", dvol: "dv30", plat: "up", vtag: "rush" } },
  { name: "强势新高", sel: { price: "p10", dvol: "dv30", ma50: "above", ma200: "above", hi52: "new", relvol: "g15" } },
  { name: "超卖观察（筑底）", sel: { price: "p10", dvol: "dv30", rsi: "lo", swing: "base" } },
];

module.exports = { buildFilters, applyFilters, DEFAULT_POOL_RULE, BUILTIN_PRESETS };
