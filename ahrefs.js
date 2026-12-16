// Turns the /api/analyze answer (Ahrefs data) into what the dashboard draws.
window.fromApify = function (j, v) {
  const n = x => (typeof x === "number" && isFinite(x) ? x : 0);
  const R = x => Math.round(x);
  const COL = ["#dc2626", "#2563eb", "#16a34a", "#f59e0b", "#7c3aed", "#0891b2"];
  const cname = c => { try { return RN.of(String(c).toUpperCase()) || c; } catch (e) { return c; } };
  const mlabel = m => { const p = String(m).split("-"); return MONTHS[(+p[1] || 1) - 1] || m; };

  // Monthly total visits (chart)
  let hist = (j.visitsHistory || []).map(h => ({ m: h.month, v: n(h.visits) }));
  if (!hist.length && j.estimatedMonthlyVisits)
    hist = Object.entries(j.estimatedMonthlyVisits).map(([d, x]) => ({ m: d.slice(0, 7), v: n(x) }));
  const visits = n(j.visits) || (hist.length ? hist[hist.length - 1].v : 0);

  // KPIs
  const kpis = [
    ["📊", "Total Visits", K(visits), null, "k0"],
    ["🌱", "Organic Traffic", K(n(j.organicTraffic)), null, "k1"],
    ["💰", "Traffic Value", "$" + K(n(j.trafficValueUsd)), null, "k2"],
    ["👥", "Unique Visitors", K(n(j.uniqueVisitors)), null, "k3"],
    ["⭐", "DR", j.domainRating != null ? j.domainRating : "—", null, "k4"]
  ];

  // Overview table
  const rows = [
    ["Total visits", K(visits)],
    ["Page views", K(n(j.pageViews))],
    ["Pages / visit", visits && j.pageViews ? (n(j.pageViews) / visits).toFixed(2) : "—"],
    ["Organic keywords", K(n(j.organicKeywords))],
    ["Traffic rank", j.trafficRank ? "#" + j.trafficRank : "—"],
    ["Data month", j.dataMonth || "—"]
  ];

  // Donut 1: channels
  const chn = (j.trafficChannels || []).filter(c => n(c.visits) > 0);
  const tot = chn.reduce((t, c) => t + n(c.visits), 0);
  const chItems = chn.map((c, i) => [String(c.channel).replace(/^./, s => s.toUpperCase()), +(n(c.visits) / tot * 100).toFixed(1), COL[i % COL.length]]);

  // Country list + donut 2 (Ahrefs shares are for organic search traffic)
  const ct = (j.countryTraffic || []);
  const cl = ct.map(c => [cname(c.country), n(c.sharePercent), FLAG(c.country)]);
  const cItems = ct.slice(0, 5).map((c, i) => [cname(c.country), n(c.sharePercent), COL[i % COL.length]]);

  // Key insights
  const sign = x => (x >= 0 ? "+" : "−") + K(Math.abs(x));
  const ins = [];
  if (j.visitsChange != null) ins.push(["📈", "Visits vs last month", sign(n(j.visitsChange))]);
  if (j.organicTrafficChange != null) ins.push(["🌱", "Organic vs last month", sign(n(j.organicTrafficChange))]);
  if (chItems.length) ins.push(["🏆", "Top channel", chItems[0][0] + " " + chItems[0][1] + "%"]);
  if (cl.length) ins.push(["🌐", "Top organic country", cl[0][0] + " " + cl[0][1] + "%"]);
  if (!ins.length) ins.push(["ℹ️", "Ahrefs ke paas is site ka zyada data nahi", "—"]);

  // Keywords
  const kt = { head: "Traffic", rows: (j.topKeywords || []).map(k => [k.keyword || k.name, K(n(k.volume)), K(n(k.traffic != null ? k.traffic : k.esitmatedValue))]) };

  // Right-hand list: competitors, else channels
  const comp = (j.competitors || []).filter(c => c && c.domain);
  const al = comp.length
    ? { title: "Competitors (organic)", rows: comp.map(c => [c.domain, K(Math.round(n(c.organicTraffic)))]) }
    : { title: "Traffic Channels", rows: chn.map(c => [String(c.channel).replace(/^./, x => x.toUpperCase()), K(Math.round(n(c.visits)))]) };

  note('Ahrefs ka andaza (Apify) "' + v + '"' + (j.dataMonth ? ", " + j.dataMonth : "") + ". Ye site ke asli Analytics visits nahi, andaza hai." + (j._fast ? " JALDI WALA ANDAZA (Google search, " + j._enriched + "): poora Ahrefs data aa raha hai..." : j._enriched ? " Organic = Ahrefs ke Search channel ka hissa. Keywords aur mulk Google search ka andaza hain (" + j._enriched + ")." : ""));

  return {
    visits: hist.map(h => h.v),
    labels: hist.map(h => mlabel(h.m)),
    end: visits,
    kpis,
    pt: { title: "Overview", rows },
    donuts: [
      ["Traffic Channels", K(visits), "visits", chItems],
      ["Organic by Country", K(n(j.organicTraffic)), "organic", cItems]
    ],
    cl, ins, kt, al
  };
};

// Show the quick estimate first (~10s), then replace it with the full Ahrefs data.
window.load = async function (v) {
  const b = $("#f button"); b.disabled = true; b.textContent = "⏳ Check ho raha hai...";
  note("Jaldi wala andaza aa raha hai, poora Ahrefs data 1 minute tak lagta hai...");
  let cid = "";
  try { cid = localStorage.getItem("ta_cid") || ""; if (!cid) { cid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); localStorage.setItem("ta_cid", cid); } } catch (e) {}
  const get = u => fetch(u, { headers: { "X-Client-Id": cid } }).then(async r => ({ ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) }));
  const q = "/api/analyze?domain=" + encodeURIComponent(v);
  try {
    const full = get(q);
    full.catch(() => {});
    const fast = await get(q + "&fast=1").catch(() => null);
    if (fast && fast.ok) { D = window.fromApify(fast.j, v); render(); }
    const r = await full;
    if (!r.ok) {
      if (fast && fast.ok) { note("Jaldi wala andaza dikh raha hai. Poora Ahrefs data nahi aaya: " + (r.j.error || r.status)); return; }
      throw new Error(r.j.error || r.status);
    }
    D = window.fromApify(r.j, v); render();
  } catch (e) { note("Error: " + e.message + " (dashboard par agar data hai to wo pichhli domain ka hai)"); }
  finally { b.disabled = false; b.textContent = "🔍 Analyze"; }
};
