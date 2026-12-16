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
    if (!r.ok) return res.status(502).json({ error: `Apify error ${r.status} (token ya credit check karein)` });
    const item = (await r.json())[0];
    if (!item || item.status === "error") return res.status(502).json({ error: "Is domain ka data nahi mila" });
    // Cache 24h on Vercel's edge so repeated lookups do not use Apify credit
    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
    return res.status(200).json(item);
  } catch (e) {
    return res.status(502).json({ error: "Server error: " + e.message });
  }
};
