const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

async function fetchYahoo(symbol, range, interval) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=${range}&interval=${interval}&includePrePost=false`;
  const resp = await fetch(url, { headers: { "User-Agent": UA } });
  if (!resp.ok) throw new Error(`上游数据源返回 HTTP ${resp.status}`);
  const json = await resp.json();
  const result = json?.chart?.result?.[0];
  if (!result) {
    const errMsg = json?.chart?.error?.description || "未找到该代码的数据";
    const e = new Error(errMsg);
    e.notFound = true;
    throw e;
  }
  return result;
}

function toSeries(result) {
  const ts = result.timestamp || [];
  const q = result.indicators.quote[0];
  const dates = ts.map((t) => new Date(t * 1000).toISOString());
  return {
    dates,
    open: q.open,
    high: q.high,
    low: q.low,
    close: q.close,
    volume: q.volume,
  };
}

module.exports = { fetchYahoo, toSeries };
