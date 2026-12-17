// Vercel function: /api/analyze?domain=example.com
// Env: APIFY_TOKEN (required). Optional: Upstash Redis (limits + saved results), SEARCH_MARKETS,
// DAILY_LIMIT, IP_DAILY_LIMIT, GLOBAL_DAILY_MAX, RESULT_TTL_DAYS.
//
// Free Apify plans allow only 5 actor runs at the same time, so this file keeps runs per
// domain low (full check: 1 run + later DR/search fill) and retries when Apify says "busy".
const ACTOR = "s_actors~ahrefs-traffic-checker";   // Ahrefs live check (30-60s)
const SEARCH_ACTOR = "sian.agency~similarweb-website-traffic-scraper"; // Google-search estimate, ~$0.04/market
const DR_ACTOR = "datascraperes~bulk-domain-rating-checker";           // Ahrefs DR, ~$0.0005
const SEO_ACTOR = "s_actors~ahrefs-seo-checker"; // all-in-one Ahrefs: DR, backlinks, top pages, countries, keywords (live checks)
const RUN_TIMEOUT = 280;
const SEARCH_TIMEOUT = 100;
const RETRY_MS = Number(process.env.RETRY_MS) || 4000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function apify(actor, input, timeout, token) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const r = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=${timeout}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input)
    });
    const text = await r.text();
    if (r.status === 402 && /concurrent-runs-limit/.test(text) && attempt < 29) { await sleep(RETRY_MS); continue; }
    if (!r.ok) throw new Error(`Apify ${r.status}: ${text.slice(0, 150)}`);
    let items = [];
    try { items = JSON.parse(text); } catch (e) {}
    return Array.isArray(items) ? items : [];
  }
  throw new Error("Apify abhi masroof hai (5 runs ki limit), thori der baad try karein");
}

async function callAhrefs(domain, token) {
  const items = await apify(ACTOR, { domains: [domain], targets: [domain], urls: [domain], domain, maxItems: 1 }, RUN_TIMEOUT, token);
  if (!items[0]) throw new Error("khali result []");
  return items[0];
}

function hasData(it) {
  const walk = v => {
    if (typeof v === "number") return v > 0;
    if (Array.isArray(v)) return v.some(walk);
    if (v && typeof v === "object") return Object.values(v).some(walk);
    return false;
  };
  return walk(it);
}

// One search-actor call for one market. An empty answer is tried once more (it is often a
// slow or busy moment, not a real "no data").
async function sianOne(domain, market, token) {
  const items = await apify(SEARCH_ACTOR, { operation: "trafficEstimates", domain, market }, SEARCH_TIMEOUT, token);
  return items[0] || null;
}

// If the actor's answer already contains a keyword list, use it (any common field name).
function pickKeywords(it) {
  if (!it || typeof it !== "object") return [];
  for (const key of ["topKeywords", "keywords", "organicKeywords", "topOrganicKeywords", "top_keywords"]) {
    const arr = it[key];
    if (Array.isArray(arr) && arr.length && typeof arr[0] === "object") {
      return arr.map(k => ({
        keyword: k.keyword || k.name || k.query || k.term || "",
        volume: Number(k.volume || k.searchVolume || k.search_volume) || 0,
        traffic: Number(k.traffic || k.estimatedTraffic || k.estimatedValue || k.clicks) || 0,
        position: k.position != null ? Number(k.position) : null
      })).filter(k => k.keyword);
    }
  }
  return [];
}

// The search actor only supports these markets (others give "invalid-input").
const MARKETS = ["US", "GB", "CA", "AU"];
const cleanMarkets = arr => arr.map(x => String(x).trim().toUpperCase()).filter(x => MARKETS.includes(x));

// Keyword rows of the actor's "topKeywords" operation (one row per keyword, or one row holding a list).
function normKeywords(items) {
  if (!items || !items.length) return [];
  const rowLike = o => o && (o.keyword || o.name || o.query || o.term);
  const rows = rowLike(items[0]) ? items : pickKeywords(items[0]);
  return rows.map(k => ({
    keyword: k.keyword || k.name || k.query || k.term || "",
    volume: Number(k.volume || k.searchVolume || k.search_volume) || 0,
    traffic: Number(k.traffic || k.estimatedTraffic || k.estimatedValue || k.clicks) || 0,
    position: k.position != null ? Number(k.position) : null
  })).filter(k => k.keyword).slice(0, 10);
}

async function fetchKeywords(domain, markets, token) {
  const errs = [];
  for (const market of markets) {
    try {
      const items = await apify(SEARCH_ACTOR, { operation: "topKeywords", domain, market, maxKeywords: 10 }, SEARCH_TIMEOUT, token);
      const k = normKeywords(items);
      if (k.length) return { list: k, errs };
      errs.push("keywords " + market + ": khali");
    } catch (e) { errs.push("keywords " + market + ": " + String(e.message).slice(0, 90)); }
  }
  return { list: [], errs };
}

async function searchFill(domain, token, marketsOverride) {
  const markets = cleanMarkets(marketsOverride || (process.env.SEARCH_MARKETS || "US,GB").split(","));
  if (!markets.length) return { _failed: true, errors: ["koi supported market nahi (US, GB, CA, AU)"] };
  const errs = [];
  const rows = await Promise.all(markets.map(async market => {
    try {
      const it = await sianOne(domain, market, token);
      return it ? { market, total: Number(it.totalMonthlyVisits) || 0, organic: Number(it.organicMonthlyVisits) || 0, kw: Number(it.organicKeywordCount) || 0, da: it.domainAuthority != null ? Number(it.domainAuthority) : null, kwList: pickKeywords(it) } : (errs.push(market + ": khali jawab"), null);
    } catch (e) { errs.push(market + ": " + String(e.message).slice(0, 110)); return null; }
  }));
  const ok = rows.filter(Boolean);
  if (!ok.length) return { _failed: true, errors: errs.length ? errs : ["actor ne khali jawab diya"] };
  // Keywords: try the best market first, then the others.
  const order = ok.slice().sort((a, b) => b.organic - a.organic).map(m => m.market);
  const kwTry = order.concat(markets.filter(m => !order.includes(m)));
  const kwRes = await fetchKeywords(domain, kwTry, token);
  const organic = ok.reduce((t, m) => t + m.organic, 0);
  const da = ok.map(m => m.da).filter(x => x != null && isFinite(x));
  const kwAll = kwRes.list.length ? kwRes.list : [].concat(...ok.map(m => m.kwList)).sort((a, b) => b.traffic - a.traffic).slice(0, 10);
  return {
    totalVisits: ok.reduce((t, m) => t + (m.total || m.organic), 0),
    organicTraffic: organic,
    organicKeywords: Math.max(0, ...ok.map(m => m.kw)),
    domainRating: da.length ? Math.max(...da) : null,
    topKeywords: kwAll,
    countryTraffic: ok.filter(m => m.organic > 0).sort((a, b) => b.organic - a.organic)
      .map(m => ({ country: m.market, organicTraffic: m.organic, sharePercent: organic ? +(m.organic / organic * 100).toFixed(1) : 0 })),
    _enriched: ok.map(m => m.market).join(",")
  };
}

const first = (o, ks) => { for (const k of ks) if (o && o[k] != null && o[k] !== "") return o[k]; return null; };
const numOf = v => { const x = Number(v); return isFinite(x) ? x : 0; };
const posNum = (o, ks) => { for (const k of ks) { const x = Number(o && o[k]); if (isFinite(x) && x > 0) return x; } return null; };

// One all-in-one Ahrefs run: DR, backlinks, referring domains, top pages, top countries, top keywords.
async function callSeo(domain, token, dbg) {
  dbg = dbg || {};
  try {
    const items = await apify(SEO_ACTOR, { targets: [domain], includeBacklinks: true, includeTopPages: false }, 150, token);
    const r = items[0];
    if (!r) { dbg.err = "actor ne khali jawab diya (0 rows)"; return null; }
    const arr = k => (Array.isArray(r[k]) ? r[k] : []);
    const keywords = arr("topKeywords").map(k => {
      const pos = first(k, ["position", "rank"]);
      return { keyword: String(first(k, ["keyword", "name", "query"]) || ""), volume: numOf(first(k, ["volume", "searchVolume"])),
        traffic: numOf(first(k, ["traffic", "estimatedTraffic"])), position: pos != null ? numOf(pos) : null };
    }).filter(k => k.keyword);
    const cs = arr("topCountries").map(c => ({ country: String(first(c, ["country", "countryCode", "code", "name"]) || ""),
      traffic: numOf(first(c, ["traffic", "organicTraffic", "visits"])), share: first(c, ["share", "sharePercent", "percent", "percentage"]) }));
    const tt = cs.reduce((t, c) => t + c.traffic, 0);
    let ss = cs.reduce((t, c) => t + (c.share != null ? numOf(c.share) : 0), 0);
    const scale = ss > 0 && ss <= 1.5 ? 100 : 1;   // shares given as fractions
    const countries = cs.filter(c => c.country).map(c => ({ country: c.country, organicTraffic: c.traffic,
      sharePercent: c.share != null ? +(numOf(c.share) * scale).toFixed(1) : (tt ? +(c.traffic / tt * 100).toFixed(1) : 0) })).filter(c => c.sharePercent > 0);
    const topPages = arr("topPages").map(p => ({ url: String(first(p, ["url", "page", "path", "name"]) || ""),
      traffic: numOf(first(p, ["traffic", "estimatedTraffic", "organicTraffic"])) })).filter(p => p.url);
    const competitors = arr("competitors").map(c => ({ domain: String(first(c, ["domain", "website", "name"]) || ""),
      organicTraffic: numOf(first(c, ["organicTraffic", "traffic"])), organicTrafficChange: numOf(first(c, ["organicTrafficChange", "trafficChange", "change"])),
      pages: numOf(first(c, ["pages"])) })).filter(c => c.domain);
    return { raw: r, keywords, countries, topPages, competitors,
      dr: posNum(r, ["domainRating", "dr", "DR", "targetDomainRating"]),
      backlinks: posNum(r, ["backlinks", "targetBacklinks"]),
      refdomains: posNum(r, ["referringDomains", "refdomains", "targetReferringDomains"]),
      dofollow: posNum(r, ["dofollowBacklinksPercent", "targetDofollowBacklinksPercent", "dofollowPercent"]),
      organicKeywords: posNum(r, ["organicKeywords", "keywordsCount", "keywords"]),
      trafficValue: posNum(r, ["trafficValueUsd", "trafficValue"]) };
  } catch (e) { dbg.err = String(e.message).slice(0, 300); return null; }
}

async function callDR(domain, token) {
  try {
    const items = await apify(DR_ACTOR, { targets: [domain] }, 60, token);
    const v = items[0] ? Number(items[0].domainRating) : NaN;
    return isFinite(v) ? v : null;
  } catch (e) { return null; }
}

function redisClient() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const tk = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !tk) return null;
  return async cmd => {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j.result;
  };
}

async function admit(rd, domain, cid, ip, day) {
  const PER = Number(process.env.DAILY_LIMIT) || 8;
  const PER_IP = Number(process.env.IP_DAILY_LIMIT) || 40;
  const GLOBAL = Number(process.env.GLOBAL_DAILY_MAX) || 20;
  try {
    const uk = "lim:" + (cid || ip || "anon") + ":" + day, ik = "ip:" + ip + ":" + day, gk = "glob:" + day;
    if (await rd(["SISMEMBER", uk, domain])) return { ok: true };
    if ((await rd(["SCARD", uk])) >= PER)
      return { ok: false, msg: `Aaj ki limit poori ho gayi: ek din mein sirf ${PER} nayi domains check ho sakti hain. Pehle check ki hui domains dobara free khulti hain. Kal dobara koshish karein.` };
    if (ip && (await rd(["SCARD", ik])) >= PER_IP && !(await rd(["SISMEMBER", ik, domain])))
      return { ok: false, msg: "Is network se aaj bohat zyada checks ho chuke hain. Kal dobara koshish karein." };
    if ((Number(await rd(["GET", gk])) || 0) >= GLOBAL)
      return { ok: false, msg: "Aaj is tool ki total limit poori ho gayi. Pehle check ki hui domains free hain, nayi domains kal check karein." };
    const added = await rd(["SADD", uk, domain]);
    await rd(["EXPIRE", uk, 172800]);
    if (ip) { await rd(["SADD", ik, domain]); await rd(["EXPIRE", ik, 172800]); }
    if (added === 1) { await rd(["INCR", gk]); await rd(["EXPIRE", gk, 172800]); }
    return { ok: true };
  } catch (e) { return { ok: true }; }
}

function toDashboard(domain, a) {
  const num = v => (typeof v === "number" && isFinite(v) ? v : 0);
  const visits = num(a.visits);
  const est = {};
  (a.visitsHistory || []).forEach(h => { if (h && h.month) est[h.month + "-01"] = num(h.visits); });
  if (!Object.keys(est).length && a.dataMonth) est[a.dataMonth + "-01"] = visits;

  const map = { direct: "Direct", search: "SearchOrganic", referral: "Referrals", social: "SocialOrganic", llm: "GenAi" };
  const ch = a.trafficChannels || [];
  const total = ch.reduce((t, c) => t + num(c.visits), 0);
  const sources = {};
  if (total > 0) ch.forEach(c => {
    const k = map[String(c.channel).toLowerCase()] || c.channel;
    sources[k] = (sources[k] || 0) + num(c.visits) / total;
  });

  const countries = (a.countryTraffic || []).map(c => ({ CountryCode: c.country, Value: num(c.sharePercent) / 100 }));
  const kws = a.topKeywords || [];

  return Object.assign({}, a, {
    domain,
    title: a.siteTitle || domain,
    description: "",
    visits,
    estimatedMonthlyVisits: est,
    trafficSources: sources,
    topCountryShares: countries,
    topKeywords: kws.map(k => ({ name: k.keyword, esitmatedValue: num(k.traffic), volume: num(k.volume), position: k.position != null ? num(k.position) : null, cpc: null })),
    keywordVolumes: kws.map(k => ({ name: k.keyword, volume: num(k.volume) })),
    globalRank: a.trafficRank || null,
    pagesPerVisit: visits && a.pageViews ? num(a.pageViews) / visits : null,
    dataAvailable: true,
    snapshotDate: (a.dataMonth || "") + "-01T00:00:00+00:00"
  });
}

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  if (req.query.schema) {
    try {
      const r = await fetch(`https://api.apify.com/v2/acts/${SEARCH_ACTOR}/builds/default`, { headers: { Authorization: `Bearer ${token}` } });
      const j = await r.json();
      const sch = j && j.data && j.data.inputSchema ? j.data.inputSchema : JSON.stringify(j).slice(0, 3000);
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ actor: SEARCH_ACTOR, inputSchema: String(sch).slice(0, 8000) });
    } catch (e) { return res.status(502).json({ error: e.message }); }
  }

  if (req.query.sian) {
    // Debug: /api/analyze?domain=x.com&sian=1&market=US shows the search actor's raw answer
    // (all its fields). Optional &operation=... to try another operation. Costs about $0.04.
    try {
      const input = { operation: String(req.query.operation || "trafficEstimates"), domain, market: String(req.query.market || "US").toUpperCase() };
      const items = await apify(SEARCH_ACTOR, input, SEARCH_TIMEOUT, token);
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ input, count: items.length, item: items[0] || null });
    } catch (e) { return res.status(502).json({ error: e.message }); }
  }

  if (req.query.seo) {
    // Debug: /api/analyze?domain=x.com&seo=1 runs only the all-in-one SEO checker and shows its raw answer.
    const input = { targets: [domain], includeBacklinks: true, includeTopPages: false };
    try {
      const t0 = Date.now();
      const items = await apify(SEO_ACTOR, input, 150, token);
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ input, seconds: Math.round((Date.now() - t0) / 1000), count: items.length, item: items[0] || null });
    } catch (e) { return res.status(200).json({ input, error: String(e.message).slice(0, 400) }); }
  }

  const rd = redisClient();
  if (rd && !req.query.raw) {
    const fresh = !!req.query.fresh;
    const day = new Date().toISOString().slice(0, 10);
    const cid = String(req.headers["x-client-id"] || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 64);
    const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    try {
      const c = fresh ? null : await rd(["GET", "res:" + domain]);
      if (c) {
        const o = JSON.parse(c); o._cached = true;
        res.setHeader("Cache-Control", "s-maxage=86400");
        return res.status(200).json(o);
      }
    } catch (e) {}
    const adm = await admit(rd, domain, cid, ip, day);
    if (!adm.ok) { res.setHeader("Cache-Control", "no-store"); return res.status(429).json({ error: adm.msg }); }
  }

  // Run at the same time: Ahrefs live traffic check + the all-in-one SEO checker (4 runs at most).
  const seoDbg = {};
  const seoP = callSeo(domain, token, seoDbg);
  let it;
  try {
    it = await callAhrefs(domain, token);
    if (!hasData(it)) throw new Error("Ahrefs ke paas is site ka data nahi");
  } catch (e) {
    return res.status(502).json({ error: `${domain} ka traffic data nahi mila. ${e.message}` });
  }
  const within = (p, ms, fb) => Promise.race([p, new Promise(r => setTimeout(() => r(fb), ms))]);
  // If Ahrefs gave no keywords/countries (small site), start the Google-search estimate now, so it runs
  // while we wait for the SEO checker (no extra waiting time).
  const lacking = !(it.topKeywords || []).length || !(it.countryTraffic || []).length;
  const fillP = lacking ? searchFill(domain, token) : null;
  const failed = { _failed: true, errors: ["search estimate der se aaya, chhoda gaya"] };
  const [seo, fillRaw] = await Promise.all([within(seoP, 45000, null), fillP ? within(fillP, 45000, failed) : Promise.resolve(null)]);
  if (!seo) it._seoError = seoDbg.err || "SEO checker ka jawab waqt par nahi aaya (actor abhi chal raha tha)";
  if (seo) {
    if (!(Number(it.domainRating) > 0) && seo.dr) it.domainRating = seo.dr;
    if (seo.backlinks) it.backlinks = seo.backlinks;
    if (seo.refdomains) it.referringDomains = seo.refdomains;
    if (seo.dofollow != null) it.dofollowPercent = seo.dofollow;
    if (!(Number(it.organicKeywords) > 0) && seo.organicKeywords) it.organicKeywords = seo.organicKeywords;
    if (!(Number(it.trafficValueUsd) > 0) && seo.trafficValue) it.trafficValueUsd = seo.trafficValue;
    if (seo.topPages.length) it.topPages = seo.topPages;
    if (!(it.topKeywords || []).length && seo.keywords.length) it.topKeywords = seo.keywords;
    if (!(it.countryTraffic || []).length && seo.countries.length) it.countryTraffic = seo.countries;
    if (!(it.competitors || []).length && seo.competitors.length) it.competitors = seo.competitors;
    if (req.query.raw) it._seoRaw = seo.raw;
  }
  let fill = null;
  if (fillRaw && !fillRaw._failed) {
    fill = fillRaw;
    if (!(Number(it.organicKeywords) > 0)) it.organicKeywords = fill.organicKeywords;
    if (!(it.topKeywords || []).length && fill.topKeywords.length) it.topKeywords = fill.topKeywords;
    // Google-search countries are only US/GB/CA/AU. Do not use them if Ahrefs already named the real top countries.
    if (!(it.countryTraffic || []).length && !(it.topVisitorCountries || []).length) it.countryTraffic = fill.countryTraffic;
    if (!(Number(it.domainRating) > 0) && fill.domainRating != null) it.domainRating = fill.domainRating;
    it._enriched = fill._enriched;
  } else if (fillRaw) it._fillError = (fillRaw.errors || []).join(" | ");
  if (!(Number(it.domainRating) > 0)) {
    const dr = await within(callDR(domain, token), 8000, null);
    if (dr != null) it.domainRating = dr;
  }
  if (it._enriched && !(Number(it.organicTraffic) > 0)) it.organicTraffic = fill.organicTraffic;
  if (!(Number(it.organicTraffic) > 0) || it._enriched) {
    const sc = (it.trafficChannels || []).find(c => String(c.channel).toLowerCase() === "search");
    if (sc && Number(sc.visits) > 0) it.organicTraffic = Math.round(Number(sc.visits));
  }

  if (req.query.raw) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ _actor: ACTOR, raw: it });
  }
  const out = Object.assign(toDashboard(domain, it), { _source: "ahrefs", _actor: ACTOR });
  if (rd && (seo || fill)) {
    const days = Number(process.env.RESULT_TTL_DAYS) || 7;
    try { await rd(["SET", "res:" + domain, JSON.stringify(out), "EX", days * 86400]); } catch (e) {}
  }
  res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
  return res.status(200).json(out);
};

module.exports._toDashboard = toDashboard;
