/**
 * Fetches upcoming earnings, economic events, and geopolitical/disaster news for the morning brief.
 * Uses public APIs and RSS feeds — no auth required.
 */

const SP500_DOW_TICKERS = new Set([
  // Dow 30
  "AAPL","AMGN","AXP","BA","CAT","CRM","CSCO","CVX","DIS","DOW",
  "GS","HD","HON","IBM","INTC","JNJ","JPM","KO","MCD","MMM",
  "MRK","MSFT","NKE","PG","TRV","UNH","V","VZ","WBA","WMT",
  // High-weight S&P names that move ES/MES
  "NVDA","META","GOOGL","GOOG","AMZN","TSLA","AVGO","LLY","ORCL",
  "AMD","NFLX","ADBE","QCOM","TXN","NOW","AMAT","MU","LRCX","KLAC",
  "XOM","BRK.B","BAC","WFC","C","GE","RTX","LMT","DE","UPS","FDX",
]);

async function safeFetch(url, opts = {}) {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; morning-brief/1.0)",
        Accept: "application/json",
        ...opts.headers,
      },
      signal: AbortSignal.timeout(8000),
      ...opts,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function getEarningsCalendar({ days = 3 } = {}) {
  const dates = [];
  for (let i = 0; i < days; i++) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    dates.push(d.toISOString().split("T")[0]);
  }

  const results = [];

  for (const date of dates) {
    const data = await safeFetch(
      `https://api.nasdaq.com/api/calendar/earnings?date=${date}`,
      { headers: { "Accept-Language": "en-US,en;q=0.9" } }
    );

    const rows = data?.data?.rows;
    if (!Array.isArray(rows)) continue;

    for (const row of rows) {
      const ticker = (row.symbol || "").toUpperCase().replace(/\s/g, "");
      if (!SP500_DOW_TICKERS.has(ticker)) continue;
      results.push({
        date,
        ticker,
        company: row.name || ticker,
        time: row.time || "—",
        eps_estimate: row.eps_forecast || null,
        revenue_estimate: row.revenue_forecast || null,
      });
    }
  }

  return results;
}

export async function getEconomicEvents({ days = 2 } = {}) {
  const today = new Date().toISOString().split("T")[0];
  const end = new Date();
  end.setDate(end.getDate() + days);
  const endStr = end.toISOString().split("T")[0];

  const HIGH_KEYWORDS = [
    "non farm payrolls","nonfarm payrolls","nfp","cpi","consumer price index",
    "pce","core pce","fomc","fed rate","interest rate decision","gdp",
    "ism manufacturing","ism services","ism non-manufacturing","retail sales",
    "initial jobless claims","ppi","producer price","durable goods",
    "adp employment","unemployment rate","jolts","beige book",
  ];

  const events = [];
  let api_ok = false;

  // Try ForexFactory public JSON calendar (most reliable public source)
  const ff = await safeFetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json");
  if (Array.isArray(ff)) {
    api_ok = true;
    for (const ev of ff) {
      if ((ev.country || "").toUpperCase() !== "USD") continue;
      if ((ev.impact || "").toLowerCase() !== "high") continue;
      const evDate = (ev.date || "").split("T")[0];
      if (evDate < today || evDate > endStr) continue;
      events.push({
        date: evDate,
        time_et: ev.date ? new Date(ev.date).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: "America/New_York" }) : "—",
        event: ev.title,
        actual: ev.actual || null,
        forecast: ev.forecast || null,
        previous: ev.previous || null,
        impact: "high",
      });
    }
  }

  // Fallback: NASDAQ economic calendar
  if (!api_ok) {
    for (let i = 0; i < days; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const dateStr = d.toISOString().split("T")[0];
      const nd = await safeFetch(
        `https://api.nasdaq.com/api/calendar/economic?date=${dateStr}`,
        { headers: { "Accept-Language": "en-US,en;q=0.9" } }
      );
      const rows = nd?.data?.rows;
      if (!Array.isArray(rows)) continue;
      api_ok = true;
      for (const row of rows) {
        const title = (row.eventName || "").toLowerCase();
        const isHigh = HIGH_KEYWORDS.some((k) => title.includes(k));
        if (!isHigh) continue;
        events.push({
          date: dateStr,
          time_et: row.releaseTime || "—",
          event: row.eventName,
          actual: row.actual || null,
          forecast: row.consensus || null,
          previous: row.previous || null,
          impact: "high",
        });
      }
    }
  }

  return { events, api_ok, range: `${today} → ${endStr}` };
}

// Keywords that signal a market-moving geopolitical or disaster event
const GEO_CONFLICT_KEYWORDS = [
  "war","attack","missile","airstrike","air strike","strike","invasion","troops",
  "military","ceasefire","cease-fire","escalat","nuclear","sanctions","blockade",
  "conflict","combat","offensive","uprising","coup","assassin",
  // Regions/actors that move oil and risk sentiment
  "iran","ukraine","russia","china","taiwan","israel","gaza","hamas","hezbollah",
  "north korea","opec","strait of hormuz","red sea","nato","middle east",
];

const GEO_DISASTER_KEYWORDS = [
  "earthquake","tsunami","hurricane","typhoon","cyclone","tornado","flood","flooding",
  "volcano","eruption","wildfire","wildfire","disaster","magnitude","7.","8.","9.",
];

const GEO_ECONOMIC_KEYWORDS = [
  "tariff","trade war","default","debt crisis","currency crisis","bank run",
  "oil price","oil spike","oil surge","supply shock","recession","fed chair",
  "rate hike","rate cut","emergency rate",
];

// RSS sources — public, no auth
const RSS_FEEDS = [
  { name: "Reuters World",  url: "https://feeds.reuters.com/reuters/worldnews" },
  { name: "Reuters Business", url: "https://feeds.reuters.com/reuters/businessnews" },
  { name: "BBC World",      url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { name: "AP Top News",    url: "https://feeds.apnews.com/rss/apf-topnews" },
];

function parseRssItems(xml) {
  const items = [];
  const itemRx = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRx.exec(xml)) !== null) {
    const block = m[1];
    const title   = (/<title><!\[CDATA\[(.*?)\]\]><\/title>/.exec(block) ||
                     /<title>(.*?)<\/title>/.exec(block) || [])[1] || "";
    const pubDate = (/<pubDate>(.*?)<\/pubDate>/.exec(block) || [])[1] || "";
    const link    = (/<link>(.*?)<\/link>/.exec(block)    || [])[1] || "";
    const desc    = (/<description><!\[CDATA\[(.*?)\]\]><\/description>/.exec(block) ||
                     /<description>(.*?)<\/description>/.exec(block) || [])[1] || "";
    items.push({ title: title.trim(), pubDate, link: link.trim(), desc: desc.trim() });
  }
  return items;
}

function scoreHeadline(title, desc) {
  const text = (title + " " + desc).toLowerCase();
  let score = 0;
  let categories = [];
  for (const kw of GEO_CONFLICT_KEYWORDS)  { if (text.includes(kw)) { score += 2; if (!categories.includes("conflict"))  categories.push("conflict");  } }
  for (const kw of GEO_DISASTER_KEYWORDS)  { if (text.includes(kw)) { score += 2; if (!categories.includes("disaster"))  categories.push("disaster");  } }
  for (const kw of GEO_ECONOMIC_KEYWORDS)  { if (text.includes(kw)) { score += 1; if (!categories.includes("macro"))    categories.push("macro");     } }
  return { score, categories };
}

export async function getGeopoliticalNews({ hours = 16 } = {}) {
  const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000);
  const seen = new Set();
  const headlines = [];

  await Promise.allSettled(
    RSS_FEEDS.map(async ({ name, url }) => {
      const text = await safeFetch(url, { headers: { Accept: "application/rss+xml, text/xml, */*" } })
        .then(() => null) // safeFetch parses JSON — need raw text instead
        .catch(() => null);

      // safeFetch does JSON parse — use raw fetch for RSS
      let raw = null;
      try {
        const res = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0", Accept: "application/rss+xml, text/xml" },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) raw = await res.text();
      } catch { return; }

      if (!raw) return;

      for (const item of parseRssItems(raw)) {
        const key = item.title.substring(0, 60).toLowerCase();
        if (seen.has(key)) continue;

        // Age filter
        if (item.pubDate) {
          const age = new Date(item.pubDate);
          if (!isNaN(age) && age < cutoff) continue;
        }

        const { score, categories } = scoreHeadline(item.title, item.desc);
        if (score < 2) continue;

        seen.add(key);
        headlines.push({
          source: name,
          title: item.title,
          published: item.pubDate,
          link: item.link,
          categories,
          score,
        });
      }
    })
  );

  // Sort highest score first
  headlines.sort((a, b) => b.score - a.score);

  return {
    headlines: headlines.slice(0, 12),
    total_found: headlines.length,
    lookback_hours: hours,
    sources_checked: RSS_FEEDS.map((f) => f.name),
  };
}
