const { analyzeStock } = require("../../lib/analyze");
const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");

export default async function handler(req, res) {
  const symbolRaw = (req.query.symbol || "").toString().trim().toUpperCase();
  if (!symbolRaw) {
    return res.status(400).json({ error: "请提供股票代码，例如 ?symbol=AAPL" });
  }

  try {
    const dailyResult = await fetchYahoo(symbolRaw, "3y", "1d");
    const dailySeries = toSeries(dailyResult);
    if (!dailySeries.dates.length || !dailySeries.close) {
      return res.status(404).json({ error: "该代码没有可用的历史数据" });
    }

    let intradaySeries = null;
    try {
      const intradayResult = await fetchYahoo(symbolRaw, "5d", "5m");
      intradaySeries = toSeries(intradayResult);
    } catch (e) {
      intradaySeries = null;
    }

    const meta = dailyResult.meta;
    const now = Date.now();
    const marketTimeMs = (meta.regularMarketTime || Math.floor(now / 1000)) * 1000;
    const delayMinutes = Math.max(0, Math.round((now - marketTimeMs) / 60000));

    const analysis = analyzeStock(dailySeries, intradaySeries, {
      symbol: symbolRaw,
      name: meta.longName || meta.shortName || symbolRaw,
      exchange: meta.exchangeName || meta.fullExchangeName || "",
      currency: meta.currency || "USD",
      price: meta.regularMarketPrice,
      marketTime: new Date(marketTimeMs).toISOString(),
      dataDelayNote: `数据截至约 ${delayMinutes} 分钟前（延迟数据，非逐笔实时）`,
    });

    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
    return res.status(200).json(analysis);
  } catch (err) {
    console.error(err);
    const status = err.notFound ? 404 : 500;
    return res.status(status).json({ error: err.message || "抓取或分析失败" });
  }
}
