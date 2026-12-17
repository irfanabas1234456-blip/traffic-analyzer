// Turns the /api/analyze answer (Ahrefs data) into what the dashboard draws.
window.fromApify = function (j, v) {
  const n = x => (typeof x === "number" && isFinite(x) ? x : 0);
  const R = x => Math.round(x);
  const COL = ["#15803d", "#2563eb", "#f59e0b", "#7c3aed", "#0891b2", "#65a30d"];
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
  // Small sites: Ahrefs gives only the visitors' top countries (no shares). Show them in rank order.
  const tv = (j.topVisitorCountries || []).filter(Boolean);
  const rankOnly = !cl.length && tv.length > 0;
  if (rankOnly) tv.slice(0, 5).forEach((c, i) => cl.push([cname(c), 0, FLAG(c)]));

  // Key insights
  const sign = x => (x >= 0 ? "+" : "−") + K(Math.abs(x));
  const ins = [];
  if (j.visitsChange != null) ins.push(["📈", "Visits vs last month", sign(n(j.visitsChange))]);
  if (j.organicTrafficChange != null) ins.push(["🌱", "Organic vs last month", sign(n(j.organicTrafficChange))]);
  if (chItems.length) ins.push(["🏆", "Top channel", chItems[0][0] + " " + chItems[0][1] + "%"]);
  if (ct.length) ins.push(["🌐", "Top organic country", cl[0][0] + " " + cl[0][1] + "%"]);
  else if (rankOnly) ins.push(["🌐", "Top visitor country", cl[0][0]]);
  if (!ins.length) ins.push(["ℹ️", "Ahrefs ke paas is site ka zyada data nahi", "—"]);

  // Keywords
  const kt = { head: "Traffic", rows: (j.topKeywords || []).map(k => [k.keyword || k.name, K(n(k.volume)), K(n(k.traffic != null ? k.traffic : k.esitmatedValue)), k.position != null ? k.position : null]) };

  // Right-hand list: competitors, else channels
  const comp = (j.competitors || []).filter(c => c && c.domain);
  const al = comp.length
    ? { title: "Competitors (organic)", rows: comp.map(c => [c.domain, K(Math.round(n(c.organicTraffic)))]) }
    : { title: "Traffic Channels", rows: chn.map(c => [String(c.channel).replace(/^./, x => x.toUpperCase()), K(Math.round(n(c.visits)))]) };

  note("");   // no info line under the header once the data is ready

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
    cl, ins, kt, al, clRank: rankOnly, j
  };
};

// Extra cards under the charts: backlinks / popularity, top pages; keyword table with position.
function extras(d) {
  const j = d.j || {}, n = x => (typeof x === "number" && isFinite(x) ? x : 0);
  const old = document.getElementById("xtra"); if (old) old.remove();
  const pop = [];
  if (n(j.organicTraffic)) pop.push(["Organic traffic", K(n(j.organicTraffic))]);
  if (n(j.trafficValueUsd)) pop.push(["Traffic value", "$" + K(n(j.trafficValueUsd))]);
  if (n(j.organicKeywords)) pop.push(["Organic keywords", K(n(j.organicKeywords))]);
  if (n(j.referringDomains)) pop.push(["Referring domains", K(n(j.referringDomains))]);
  if (n(j.backlinks)) pop.push(["Backlinks", K(n(j.backlinks))]);
  if (n(j.dofollowPercent)) pop.push(["Dofollow backlinks", Math.round(n(j.dofollowPercent)) + "%"]);
  const pages = (j.topPages || []).map(p => [p.url || p.page || p.path || p.name || "", n(p.traffic != null ? p.traffic : (p.estimatedTraffic != null ? p.estimatedTraffic : p.organicTraffic))]).filter(p => p[0]).slice(0, 5);
  let html = "";
  if (pop.length) html += '<div class="card"><div class="hd">Backlinks &amp; Popularity</div><table>' + pop.map(r => "<tr><td>" + r[0] + '</td><td class="r">' + r[1] + "</td></tr>").join("") + "</table></div>";
  if (pages.length) html += '<div class="card"><div class="hd">Top Pages</div><table><tr><th>Page</th><th class="r">Estimated Traffic</th></tr>' + pages.map(p => "<tr><td>" + p[0] + '</td><td class="r">' + K(p[1]) + "</td></tr>").join("") + "</table></div>";
  if (html) { const el = document.createElement("div"); el.className = "two"; el.id = "xtra"; el.innerHTML = html; document.querySelector(".two").insertAdjacentElement("afterend", el); }
  if (d.kt.rows.some(r => r[3] != null))
    document.getElementById("kt").innerHTML = '<tr><th>Keyword</th><th class="r">Pos.</th><th class="r">Volume</th><th class="r">' + d.kt.head + "</th></tr>" +
      d.kt.rows.map(r => "<tr><td>" + r[0] + '</td><td class="r">' + (r[3] != null ? r[3] : "—") + '</td><td class="r">' + r[1] + '</td><td class="r">' + r[2] + "</td></tr>").join("");
}

// One request: the dashboard shows everything together once the data is ready.
window.load = async function (v) {
  const b = $("#f button"); b.disabled = true; b.textContent = "⏳ Check ho raha hai...";
  note("Poora data aa raha hai, lagbhag 1 minute lagta hai...");
  let cid = "";
  try { cid = localStorage.getItem("ta_cid") || ""; if (!cid) { cid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); localStorage.setItem("ta_cid", cid); } } catch (e) {}
  try {
    const r = await fetch("/api/analyze?domain=" + encodeURIComponent(v), { headers: { "X-Client-Id": cid } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    D = window.fromApify(j, v); render();
    // No shares known (small site): show only flag + country name, no bar and no %.
    extras(D);
    if (D.clRank) $("#cl").innerHTML = D.cl.map(c => `<div class="cty"><span>${c[2]}</span><span>${c[0]}</span></div>`).join("");
  } catch (e) { note("Error: " + e.message + " (dashboard par agar data hai to wo pichhli domain ka hai)"); }
  finally { b.disabled = false; b.textContent = "🔍 Analyze"; }
};
