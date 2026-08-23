const { getClient } = require("../../lib/store");

export default async function handler(req, res) {
  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message });
  }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });

  if (req.method === "GET") {
    const symbolQ = (req.query.symbol || "").toString().trim().toUpperCase();
    if (symbolQ) {
      const raw = await client.get(`positions:${symbolQ}`);
      return res.status(200).json({ ok: true, symbol: symbolQ, transactions: raw ? JSON.parse(raw) : [] });
    }
    const listRaw = await client.get("positions:symbols");
    const symbols = listRaw ? JSON.parse(listRaw) : [];
    const positions = {};
    for (const s of symbols) {
      const raw = await client.get(`positions:${s}`);
      positions[s] = raw ? JSON.parse(raw) : [];
    }
    return res.status(200).json({ ok: true, positions });
  }

  if (req.method === "POST") {
    const { symbol, type, price, shares, date, note } = req.body || {};
    if (!symbol || !type || !price || !shares) {
      return res.status(400).json({ error: "缺少必填字段：symbol, type, price, shares" });
    }
    const sym = String(symbol).trim().toUpperCase();
    const raw = await client.get(`positions:${sym}`);
    const txns = raw ? JSON.parse(raw) : [];
    txns.push({
      id: Date.now() + "-" + Math.random().toString(36).slice(2, 7),
      type: type === "sell" ? "sell" : "buy",
      price: Number(price),
      shares: Number(shares),
      date: date || new Date().toISOString(),
      note: note || "",
    });
    txns.sort((a, b) => new Date(a.date) - new Date(b.date));
    await client.set(`positions:${sym}`, JSON.stringify(txns));

    const listRaw = await client.get("positions:symbols");
    const list = listRaw ? JSON.parse(listRaw) : [];
    if (!list.includes(sym)) {
      list.push(sym);
      await client.set("positions:symbols", JSON.stringify(list));
    }
    return res.status(200).json({ ok: true, symbol: sym, transactions: txns });
  }

  if (req.method === "DELETE") {
    const { symbol, id } = req.body || {};
    if (!symbol || !id) return res.status(400).json({ error: "缺少 symbol 或 id" });
    const sym = String(symbol).trim().toUpperCase();
    const raw = await client.get(`positions:${sym}`);
    let txns = raw ? JSON.parse(raw) : [];
    txns = txns.filter((t) => t.id !== id);
    await client.set(`positions:${sym}`, JSON.stringify(txns));
    return res.status(200).json({ ok: true, symbol: sym, transactions: txns });
  }

  return res.status(405).json({ error: "method not allowed" });
}
