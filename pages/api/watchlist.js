const { getClient } = require("../../lib/store");

const DEFAULT_FOLDERS = [{ id: "default", name: "我的自选", symbols: [] }];

export default async function handler(req, res) {
  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message });
  }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });

  if (req.method === "GET") {
    const raw = await client.get("watchlist:folders");
    const folders = raw ? JSON.parse(raw) : DEFAULT_FOLDERS;
    return res.status(200).json({ ok: true, folders });
  }

  if (req.method === "POST") {
    const folders = Array.isArray(req.body?.folders) ? req.body.folders : DEFAULT_FOLDERS;
    // normalize symbols to uppercase, dedupe within each folder
    const clean = folders.map((f) => ({
      id: f.id,
      name: f.name,
      symbols: [...new Set((f.symbols || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))],
    }));
    await client.set("watchlist:folders", JSON.stringify(clean));
    // scanlist for the cron job is just the union of all symbols across folders
    const scanlist = [...new Set(clean.flatMap((f) => f.symbols))];
    await client.set("scanlist", JSON.stringify(scanlist));
    return res.status(200).json({ ok: true, folders: clean });
  }

  return res.status(405).json({ error: "method not allowed" });
}
