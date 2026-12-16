// Vercel serverless function: /api/analyze?domain=example.com
// Needs env var APIFY_TOKEN (Vercel > Project > Settings > Environment Variables)
const ACTOR = "lagenuina_agency~similarweb-scraper";

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  try {
    const r = await fetch(
      `https://api.apify.com/v2/acts/${ACTOR}/run-sync-get-dataset-items?timeout=45`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ domains: [domain], maxItems: 1 })
      }
    );
    const text = await r.text();
    if (!r.ok) return res.status(502).json({ error: `Apify error ${r.status}`, detail: text.slice(0, 300) });
    let items;
    try { items = JSON.parse(text); } catch (e) { items = []; }
    const item = items[0];
    if (!item) return res.status(502).json({ error: "Actor ne koi result nahi diya", detail: text.slice(0, 300) });
    if (item.status === "error")
      return res.status(502).json({
        error: "Actor error",
        detail: String(item.error || item.message || item.reason || JSON.stringify(item)).slice(0, 300)
      });
    // Cache 24h on Vercel's edge so repeated lookups do not use Apify credit
    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
    return res.status(200).json(item);
  } catch (e) {
    return res.status(502).json({ error: "Server error: " + e.message });
  }
};
