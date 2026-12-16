// Vercel serverless function: /api/analyze?domain=example.com
// Needs env var APIFY_TOKEN (Vercel > Project > Settings > Environment Variables)
//
// Step 1: Similarweb estimates (Apify actors, tried in order).
// Step 2: if Similarweb has no data for the domain (small sites), fall back to a
//         Google-search based estimate (sian.agency actor) for each market in FALLBACK_MARKETS.
const SIMILARWEB_ACTORS = [
  "meka.im~similarweb-scraper",
  "lagenuina_agency~similarweb-scraper",
  "verbatim-labs~similarweb-traffic"
];
const SEARCH_ACTOR = "sian.agency~similarweb-website-traffic-scraper";

async function callActor(actor, input, token, timeout) {
  const r = await fetch(
    `https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=${timeout}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input)
    }
  );
  const text = await r.text();
  if (!r.ok) throw new Error(`Apify ${r.status}: ${text.slice(0, 120)}`);
  let items = [];
  try { items = JSON.parse(text); } catch (e) {}
  if (!items[0]) throw new Error("khali result");
  return items[0];
}

function similarwebHasData(it) {
  if (it.dataAvailable === false || it.status === "no_data") return false;
  const m = it.estimatedMonthlyVisits;
  return !!(m && Object.values(m).some(v => v > 0)) || Number(it.totalVisits) > 0;
}

async function searchEstimate(domain, token) {
  const markets = (process.env.FALLBACK_MARKETS || "US,GB,CA,AU").split(",").map(s => s.trim()).filter(Boolean);
  return Promise.all(markets.map(async market => {
    try {
      const it = await callActor(SEARCH_ACTOR, { operation: "trafficEstimates", domain, market }, token, 30);
      const organic = it.organicMonthlyVisits || 0, paid = it.paidMonthlyVisits || 0;
      return {
        market, organic, paid,
        total: it.totalMonthlyVisits != null ? it.totalMonthlyVisits : organic + paid,
        orgKw: it.organicKeywordCount || 0, paidKw: it.paidKeywordCount || 0,
        da: it.domainAuthority != null ? it.domainAuthority : null,
        hasData: it.hasData, message: it.message || null
      };
    } catch (e) { return { market, error: e.message }; }
  }));
}

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  const t0 = Date.now(), tried = [];
  for (const actor of SIMILARWEB_ACTORS) {
    if (Date.now() - t0 > 12000) break; // keep time for the fallback step
    try {
      const it = await callActor(actor, { domains: [domain], maxItems: 1, maxDomains: 1 }, token, 20);
      if (it.status === "error") throw new Error(String(it.error || it.message || "error row").slice(0, 120));
      if (similarwebHasData(it)) {
        it._actor = actor;
        res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
        return res.status(200).json(it);
      }
      tried.push(actor + " -> is domain ka data nahi");
      break; // Similarweb answered: no data. No need to ask the other Similarweb actors.
    } catch (e) { tried.push(actor + " -> " + e.message); }
  }

  const markets = await searchEstimate(domain, token);
  const ok = markets.filter(m => !m.error);
  if (!ok.length)
    return res.status(502).json({ error: "Kisi source se data nahi mila", tried, markets: markets.map(m => m.market + " -> " + m.error) });
  const out = { _source: "search-estimate", domain, markets, tried };
  if (ok.some(m => m.total > 0 || m.orgKw > 0 || m.paidKw > 0))
    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
  return res.status(200).json(out);
};
