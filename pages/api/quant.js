const { getClient } = require("../../lib/store");
const { runQuantEngine } = require("../../lib/quantEngine");

export const config = { maxDuration: 60 }; // replayDay fetches every candidate-pool symbol just like the daily cron does, needs the same headroom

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

  // 从固定起始日回放——把引擎当成"那天"重新跑一遍，用于push完新策略代码后
  // 重建整段实盘历史。前端按真实交易日历一天一天调用这个action（不是服务器
  // 一次性跑完，避免单次请求超时），每次只处理一天，累加到quant:campaigns/
  // quant:cash上。调用前端会先调用reset清空账户，再从起始日循环调到今天。
  if (req.method === "POST" && req.body?.action === "replayDay") {
    const date = (req.body.date || "").toString().trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "date required, format YYYY-MM-DD" });
    try {
      const result = await runQuantEngine(client, date);
      return res.status(200).json({ ok: true, date, ...result });
    } catch (e) {
      return res.status(200).json({ ok: false, date, error: e.message });
    }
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

  // wipe all simulated trading history and reset cash to the initial amount —
  // for clearing out bad data from before a bug fix, or just starting over.
  // Does NOT touch the candidate pool (quant:list), only campaigns/cash.
  if (req.method === "POST" && req.body?.action === "reset") {
    const startingCapital = req.body.startingCapital != null ? Number(req.body.startingCapital) : DEFAULT_CAPITAL;
    await client.set("quant:campaigns", JSON.stringify([]));
    await client.set("quant:cash", String(startingCapital));
    await client.set("quant:capitalBase", String(startingCapital));
    return res.status(200).json({ ok: true, cash: startingCapital, capitalBase: startingCapital, campaigns: [] });
  }

  // remove a single bad/unwanted campaign, reversing exactly its net cash
  // effect so the account stays internally consistent (no need to nuke
  // everything just because one or two trades look wrong).
  if (req.method === "POST" && req.body?.action === "deleteCampaign") {
    const { campaignId } = req.body;
    if (!campaignId) return res.status(400).json({ error: "campaignId required" });
    const campaignsRaw = await client.get("quant:campaigns");
    const campaigns = campaignsRaw ? JSON.parse(campaignsRaw) : [];
    const target = campaigns.find((c) => c.id === campaignId);
    if (!target) return res.status(404).json({ error: "campaign not found" });
    const buyCost = target.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.price * e.shares, 0);
    const sellRevenue = target.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.price * e.shares, 0);
    const cashRaw = await client.get("quant:cash");
    let cash = cashRaw !== null && cashRaw !== undefined ? Number(cashRaw) : DEFAULT_CAPITAL;
    cash = cash - sellRevenue + buyCost; // undo exactly what this campaign did to cash
    const remaining = campaigns.filter((c) => c.id !== campaignId);
    await client.set("quant:campaigns", JSON.stringify(remaining));
    await client.set("quant:cash", String(cash));
    return res.status(200).json({ ok: true, campaigns: remaining, cash });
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
