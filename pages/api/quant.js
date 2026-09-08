const { getClient } = require("../../lib/store");

const DEFAULT_CAPITAL = 10000;

export default async function handler(req, res) {
  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message });
  }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });

  if (req.method === "GET") {
    const cashRaw = await client.get("quant:cash");
    const capitalRaw = await client.get("quant:capitalBase");
    const campaignsRaw = await client.get("quant:campaigns");
    const listRaw = await client.get("quant:list");
    return res.status(200).json({
      ok: true,
      cash: cashRaw !== null && cashRaw !== undefined ? Number(cashRaw) : DEFAULT_CAPITAL,
      capitalBase: capitalRaw !== null && capitalRaw !== undefined ? Number(capitalRaw) : DEFAULT_CAPITAL,
      campaigns: campaignsRaw ? JSON.parse(campaignsRaw) : [],
      list: listRaw ? JSON.parse(listRaw) : [],
    });
  }

  // adjust capital: deposit or withdraw simulated cash
  if (req.method === "POST" && req.body?.action === "adjustCapital") {
    const amount = Number(req.body.amount);
    if (!amount) return res.status(400).json({ error: "amount required" });
    const cashRaw = await client.get("quant:cash");
    const capitalRaw = await client.get("quant:capitalBase");
    const cash = (cashRaw !== null && cashRaw !== undefined ? Number(cashRaw) : DEFAULT_CAPITAL) + amount;
    const capitalBase = (capitalRaw !== null && capitalRaw !== undefined ? Number(capitalRaw) : DEFAULT_CAPITAL) + amount;
    await client.set("quant:cash", String(cash));
    await client.set("quant:capitalBase", String(capitalBase));
    return res.status(200).json({ ok: true, cash, capitalBase });
  }

  // manage the quant candidate pool (symbols the strategy engine scans)
  if (req.method === "POST" && req.body?.action === "setList") {
    const list = Array.isArray(req.body.list) ? [...new Set(req.body.list.map((s) => String(s).trim().toUpperCase()))] : [];
    await client.set("quant:list", JSON.stringify(list));
    return res.status(200).json({ ok: true, list });
  }

  // manual campaign action: open / add / exit / close — lets the user record
  // trades themselves too, not only the automated scanner.
  if (req.method === "POST" && req.body?.action === "execute") {
    const { symbol, campaignId, type, price, shares, date, strategy, reason, plannedStop, plannedTarget } = req.body;
    if (!symbol || !type || !price || !shares) return res.status(400).json({ error: "symbol, type, price, shares required" });
    const sym = String(symbol).trim().toUpperCase();
    const campaignsRaw = await client.get("quant:campaigns");
    const campaigns = campaignsRaw ? JSON.parse(campaignsRaw) : [];
    const cashRaw = await client.get("quant:cash");
    let cash = cashRaw !== null && cashRaw !== undefined ? Number(cashRaw) : DEFAULT_CAPITAL;

    const exec = {
      id: Date.now() + "-" + Math.random().toString(36).slice(2, 7),
      type, // 'entry' | 'add' | 'exit'
      price: Number(price),
      shares: Number(shares),
      date: date || new Date().toISOString(),
      reason: reason || "",
    };

    let campaign = campaignId ? campaigns.find((c) => c.id === campaignId) : null;
    if (!campaign && (type === "entry")) {
      campaign = {
        id: Date.now() + "-" + Math.random().toString(36).slice(2, 5),
        symbol: sym,
        strategy: strategy || "手动",
        status: "open",
        openedAt: exec.date,
        closedAt: null,
        plannedStop: plannedStop != null ? Number(plannedStop) : null,
        plannedTarget: plannedTarget != null ? Number(plannedTarget) : null,
        executions: [],
      };
      campaigns.push(campaign);
    }
    if (!campaign) return res.status(400).json({ error: "campaignId required for add/exit" });

    campaign.executions.push(exec);
    if (type === "entry" || type === "add") {
      cash -= exec.price * exec.shares;
    } else if (type === "exit") {
      cash += exec.price * exec.shares;
      const totalBuyShares = campaign.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.shares, 0);
      const totalSellShares = campaign.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.shares, 0);
      if (totalSellShares >= totalBuyShares - 0.0001) {
        campaign.status = "closed";
        campaign.closedAt = exec.date;
      }
    }

    await client.set("quant:campaigns", JSON.stringify(campaigns));
    await client.set("quant:cash", String(cash));
    return res.status(200).json({ ok: true, campaign, cash });
  }

  return res.status(405).json({ error: "method not allowed" });
}
