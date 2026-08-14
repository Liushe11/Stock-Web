const { getClient } = require("../../../lib/store");
const { fetchYahoo, toSeries } = require("../../../lib/fetchYahoo");
const { analyzeStock } = require("../../../lib/analyze");

export const config = { maxDuration: 60 };

const DEDUPE_MS = 1000 * 60 * 60 * 24 * 3; // don't re-alert the same signal on the same symbol within 3 days
const RESEND_FROM = "onboarding@resend.dev"; // Resend's shared test sender; works without a verified domain as long as "to" is your own Resend account email

async function sendAlertEmail(email, records) {
  if (!process.env.RESEND_API_KEY || !email || !records.length) return;
  const rows = records
    .map(
      (r) =>
        `<li><b>${r.symbol}</b> — ${r.type}｜买入价 $${fmt(r.buy)}｜止损 $${fmt(r.stop)}｜目标 $${fmt(r.target)}｜风险 ${fmt(r.risk)}%｜现价 $${fmt(r.price)}</li>`
    )
    .join("");
  const html = `<h2>今日新触发的买点信号</h2><ul>${rows}</ul><p style="color:#888;font-size:12px">数据延迟，非投资建议，请自行复核。</p>`;
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: email,
        subject: `股票买点提醒：${records.map((r) => r.symbol).join(", ")}`,
        html,
      }),
    });
  } catch (e) {
    console.error("resend send failed", e);
  }
}
function fmt(n) {
  return n === null || n === undefined || isNaN(n) ? "—" : Number(n).toFixed(2);
}

export default async function handler(req, res) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.replace("Bearer ", "");
  const validTokens = [process.env.CRON_SECRET, process.env.SCAN_SECRET].filter(Boolean);
  if (!validTokens.length || !validTokens.includes(token)) {
    return res.status(401).json({ error: "unauthorized" });
  }

  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message });
  }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });

  const scanlistRaw = await client.get("scanlist");
  const symbols = scanlistRaw ? JSON.parse(scanlistRaw) : [];
  const emailEnabled = (await client.get("alert:enabled")) === "1";
  const email = await client.get("alert:email");

  const fired = [];
  const errors = [];

  for (const symbol of symbols) {
    try {
      const dailyResult = await fetchYahoo(symbol, "3y", "1d");
      const dailySeries = toSeries(dailyResult);
      if (!dailySeries.close || dailySeries.close.length < 60) continue;

      const meta = dailyResult.meta;
      const analysis = analyzeStock(dailySeries, null, {
        symbol,
        name: meta.longName || meta.shortName || symbol,
        exchange: meta.exchangeName || "",
        currency: meta.currency || "USD",
        price: meta.regularMarketPrice,
        marketTime: new Date((meta.regularMarketTime || Date.now() / 1000) * 1000).toISOString(),
        dataDelayNote: "",
      });

      const candidates = [];
      const cs = analysis.timeframes.swing.classicSignals;
      if (cs && cs.todaySignal) {
        candidates.push({
          type: cs.todaySignal.label,
          buy: cs.todaySignal.buy,
          stop: cs.todaySignal.stop,
          target: cs.todaySignal.target2R,
          risk: cs.todaySignal.risk,
        });
      }
      (analysis.chartPatterns?.buyPatterns || []).forEach((p) => {
        if (p.confirmed) {
          candidates.push({ type: p.type, buy: p.buy, stop: p.stop, target: p.target, risk: p.risk });
        }
      });

      for (const cand of candidates) {
        const seenKey = `alert:seen:${symbol}:${cand.type}`;
        const lastAtRaw = await client.get(seenKey);
        const now = Date.now();
        if (lastAtRaw && now - Number(lastAtRaw) < DEDUPE_MS) continue;
        await client.set(seenKey, String(now));
        const record = { symbol, ...cand, price: analysis.price, at: new Date().toISOString() };
        await client.lPush("alert:history", JSON.stringify(record));
        await client.lTrim("alert:history", 0, 49);
        fired.push(record);
      }
    } catch (e) {
      errors.push({ symbol, error: e.message });
    }
  }

  if (fired.length && emailEnabled && email) {
    await sendAlertEmail(email, fired);
  }

  return res.status(200).json({ scanned: symbols.length, fired: fired.length, results: fired, errors });
}
