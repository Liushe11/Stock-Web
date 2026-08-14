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
    const email = await client.get("alert:email");
    const enabled = await client.get("alert:enabled");
    return res.status(200).json({ email: email || "", enabled: enabled === "1" });
  }

  if (req.method === "POST") {
    const { email, enabled } = req.body || {};
    await client.set("alert:email", email || "");
    await client.set("alert:enabled", enabled ? "1" : "0");
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: "method not allowed" });
}
