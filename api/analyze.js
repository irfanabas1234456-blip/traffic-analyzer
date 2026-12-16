// Vercel serverless function: /api/analyze?domain=example.com
// Needs env var APIFY_TOKEN (Vercel > Project > Settings > Environment Variables)
//
// Step 1: Similarweb estimates (Apify actors, tried in order).
// Step 2: ONLY if Similarweb answers "no data" (small sites), fall back to a
//         Google-search based estimate for each market in FALLBACK_MARKETS.
// If Similarweb fails (timeout, 403 etc.) an error is returned, not a low estimate.
const SIMILARWEB_ACTORS = [
  "meka.im~similarweb-scraper",
  "lagenuina_agency~similarweb-scraper",
  "verbatim-labs~similarweb-traffic"
];
const SEARCH_ACTOR = "sian.agency~similarweb-website-traffic-scraper";

// Returns the first dataset item, or null when the actor returns an empty list.
async function callActor(actor, input, token, timeout) {
  const r = await fetch(
    `https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=${timeout}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout((timeout + 2) * 1000)
    }
  );
  const text = await r.text();
  if (!r.ok) throw new Error(`Apify ${r.status}: ${text.slice(0, 120)}`);
  const items = JSON.parse(text);
  if (!Array.isArray(items)) throw new Error("ghalat jawab");
  return items[0] || null;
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
      const it = await callActor(SEARCH_ACTOR, { operation: "trafficEstimates", domain, market }, token, 27);
      if (!it) throw new Error("khali result");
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

// ---- Google Analytics (your own sites): real data instead of estimates ----
const crypto = require("crypto");
const CHANNELS = { "Direct": "Direct", "Organic Search": "SearchOrganic", "Paid Search": "SearchPaid",
  "Organic Social": "SocialOrganic", "Paid Social": "SocialPaid", "Referral": "Referrals", "Email": "Mail",
  "AI Assistant": "GenAi", "Display": "DisplayAds", "Affiliates": "Affiliate" };

function gaProperty(domain) {
  for (const pair of (process.env.GA_PROPERTIES || "").split(",")) {
    const [d, id] = pair.split("=").map(x => (x || "").trim().toLowerCase());
    if (d.replace(/^www\./, "") === domain && id) return id;
  }
  return null;
}

async function googleToken() {
  const key = JSON.parse(process.env.GA_SERVICE_ACCOUNT);
  const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: key.client_email,
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const sig = crypto.createSign("RSA-SHA256").update(body).sign(key.private_key, "base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: body + "." + sig }) });
  const j = await r.json();
  if (!r.ok) throw new Error("Google login: " + (j.error_description || j.error));
  return j.access_token;
}

async function gaData(domain, id) {
  const token = await googleToken();
  const report = (dimension, metrics, startDate, extra) => Object.assign({
    dateRanges: [{ startDate, endDate: "yesterday" }],
    metrics: metrics.map(name => ({ name })),
    dimensions: dimension ? [{ name: dimension }] : [] }, extra);
  const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${id}:batchRunReports`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [
      report("yearMonth", ["sessions"], "365daysAgo"),
      report(null, ["sessions", "bounceRate", "screenPageViewsPerSession", "averageSessionDuration"], "30daysAgo"),
      report("sessionDefaultChannelGroup", ["sessions"], "30daysAgo"),
      report("countryId", ["sessions"], "30daysAgo", { orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 5 })
    ] }) });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Analytics " + r.status);
  const [months, totals, channels, countries] = j.reports.map(x => (x.rows || []).map(row => ({
    d: row.dimensionValues && row.dimensionValues[0].value, m: row.metricValues.map(v => Number(v.value)) })));
  if (!totals[0] || !totals[0].m[0]) throw new Error("Analytics mein pichhle 30 din ka koi data nahi");
  const [sessions, bounce, pages, seconds] = totals[0].m;
  // The unfinished current month is left out when complete months exist.
  const current = new Date().toISOString().slice(0, 7).replace("-", "");
  months.sort((a, b) => a.d.localeCompare(b.d));
  const full = months.filter(x => x.d < current);
  const monthly = {};
  for (const x of full.length ? full : months) monthly[`${x.d.slice(0, 4)}-${x.d.slice(4)}-01`] = x.m[0];
  const sources = {};
  for (const c of channels) if (CHANNELS[c.d]) sources[CHANNELS[c.d]] = c.m[0] / sessions;
  return { _source: "google-analytics", domain, dataAvailable: true, visits: sessions, bounceRate: bounce,
    pagesPerVisit: pages, timeOnSite: seconds, estimatedMonthlyVisits: monthly, trafficSources: sources,
    topCountryShares: countries.filter(c => c.d.length === 2).map(c => ({ CountryCode: c.d, Value: c.m[0] / sessions })) };
}

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const gaId = gaProperty(domain);
  if (gaId) {
    res.setHeader("Cache-Control", "private, no-store");
    if (!process.env.DASH_PASSWORD) return res.status(503).json({ error: "Pehle Vercel mein DASH_PASSWORD set karein" });
    try { return res.status(200).json(await gaData(domain, gaId)); }
    catch (e) { return res.status(502).json({ error: "Google Analytics: " + e.message }); }
  }

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  const t0 = Date.now(), tried = [];
  let noData = false;
  for (const actor of SIMILARWEB_ACTORS) {
    const left = Math.floor(24 - (Date.now() - t0) / 1000);
    if (left < 5) break; // keep time for the fallback step
    try {
      const it = await callActor(actor, { domains: [domain], maxItems: 1, maxDomains: 1 }, token, Math.min(left, 18));
      if (it && it.status === "error") throw new Error(String(it.error || it.message || "error row").slice(0, 120));
      if (it && similarwebHasData(it)) {
        it._actor = actor;
        res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
        return res.status(200).json(it);
      }
      tried.push(actor + " -> is domain ka data nahi");
      noData = true;
      break;
    } catch (e) { tried.push(actor + " -> " + e.message); }
  }

  if (!noData)
    return res.status(502).json({ error: "Similarweb se jawab nahi aaya, dobara Analyze dabayein", tried });

  const markets = await searchEstimate(domain, token);
  const ok = markets.filter(m => !m.error);
  if (!ok.length)
    return res.status(502).json({ error: "Kisi source se data nahi mila", tried, markets: markets.map(m => m.market + " -> " + m.error) });
  const out = { _source: "search-estimate", domain, markets, tried };
  // Cache only complete results, so a failed market does not keep the total low for a day.
  if (ok.length === markets.length && ok.some(m => m.total > 0 || m.orgKw > 0 || m.paidKw > 0))
    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
  return res.status(200).json(out);
};
