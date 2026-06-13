/**
 * Morning brief core logic.
 * Reads rules.json, scans watchlist symbols, returns structured data
 * for Claude to apply bias criteria and generate a session brief.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as chart from "./chart.js";
import * as data from "./data.js";
import * as news from "./news.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../../");
const SESSIONS_DIR = join(homedir(), ".tradingview-mcp", "sessions");
const USER_DATA_DIR = resolve(join(homedir(), ".tradingview-mcp"));

function assertSafeRulesPath(p) {
  const resolved = resolve(p);
  const inProject =
    resolved === resolve(join(PROJECT_ROOT, "rules.json")) ||
    resolved.startsWith(resolve(PROJECT_ROOT) + "/");
  const inUserData = resolved.startsWith(USER_DATA_DIR + "/");
  if (!inProject && !inUserData) {
    throw new Error(
      `rules_path must live inside the project (${PROJECT_ROOT}) or ~/.tradingview-mcp/. Got: ${resolved}`,
    );
  }
}

function assertSafeDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(
      `Invalid date: ${dateStr}. Use YYYY-MM-DD (e.g. 2026-05-11).`,
    );
  }
}

function loadRules(rulesPath) {
  if (rulesPath) assertSafeRulesPath(rulesPath);

  const candidates = [
    rulesPath,
    join(PROJECT_ROOT, "rules.json"),
    join(homedir(), ".tradingview-mcp", "rules.json"),
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        return { rules: JSON.parse(readFileSync(p, "utf8")), path: p };
      } catch (e) {
        throw new Error(`Failed to parse rules.json at ${p}: ${e.message}`);
      }
    }
  }

  throw new Error(
    "No rules.json found. Copy rules.example.json to rules.json and fill in your trading rules.\n" +
      "Looked in:\n" +
      candidates
        .filter(Boolean)
        .map((p) => `  - ${p}`)
        .join("\n"),
  );
}

export async function runBrief({ rules_path } = {}) {
  const { rules, path: loadedFrom } = loadRules(rules_path);
  const { watchlist = [], default_timeframe = "240" } = rules;

  if (!watchlist.length) {
    throw new Error(
      "rules.json watchlist is empty. Add at least one symbol to your watchlist array.",
    );
  }

  // Fetch news/earnings in parallel with chart scanning
  const [earningsResult, economicResult, geoResult] = await Promise.allSettled([
    news.getEarningsCalendar({ days: 3 }),
    news.getEconomicEvents({ days: 2 }),
    news.getGeopoliticalNews({ hours: 16 }),
  ]);

  const earnings = earningsResult.status === "fulfilled" ? earningsResult.value : [];
  const economic = economicResult.status === "fulfilled" ? economicResult.value : { events: [], api_ok: false };
  const geopolitical = geoResult.status === "fulfilled" ? geoResult.value : { headlines: [], total_found: 0 };

  // Save current chart state so we can restore after scanning
  let originalSymbol, originalTimeframe;
  try {
    const currentState = await chart.getState();
    originalSymbol = currentState.symbol;
    originalTimeframe = currentState.resolution;
  } catch (_) {}

  const results = [];

  for (const symbol of watchlist) {
    try {
      await chart.setSymbol({ symbol });
      await new Promise((r) => setTimeout(r, 900));
      await chart.setTimeframe({ timeframe: default_timeframe });
      await new Promise((r) => setTimeout(r, 900));

      const [state, indicators, quote] = await Promise.all([
        chart.getState(),
        data.getStudyValues(),
        data.getQuote({}),
      ]);

      results.push({
        symbol,
        timeframe: default_timeframe,
        state,
        indicators,
        quote,
      });
    } catch (err) {
      results.push({ symbol, error: err.message });
    }
  }

  // Restore original chart state
  if (originalSymbol) {
    try {
      await chart.setSymbol({ symbol: originalSymbol });
      if (originalTimeframe)
        await chart.setTimeframe({ timeframe: originalTimeframe });
    } catch (_) {}
  }

  // Flag any high-impact events landing during the NY session ORB window (9:30–11:00am ET)
  const redFlags = (economic.events || []).filter((ev) => {
    if (!ev.time_et || ev.time_et === "—") return false;
    // Only flag events on today's date
    const today = new Date().toISOString().split("T")[0];
    if (ev.date !== today) return false;
    // Parse "HH:MM AM/PM" into 24h hour
    const m = ev.time_et.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!m) return false;
    let hour = parseInt(m[1]);
    const min = parseInt(m[2]);
    if (m[3].toUpperCase() === "PM" && hour !== 12) hour += 12;
    if (m[3].toUpperCase() === "AM" && hour === 12) hour = 0;
    const minutesEt = hour * 60 + min;
    // 9:30am ET = 570 min, 11:00am ET = 660 min
    return minutesEt >= 570 && minutesEt <= 660;
  });

  return {
    success: true,
    generated_at: new Date().toISOString(),
    rules_loaded_from: loadedFrom,
    rules: {
      bias_criteria: rules.bias_criteria || null,
      risk_rules: rules.risk_rules || null,
      notes: rules.notes || null,
    },
    symbols_scanned: results,
    upcoming_earnings: earnings,
    economic_events: economic,
    orb_window_red_flags: redFlags,
    geopolitical_news: geopolitical,
    instruction: [
      "Format the morning brief in this exact order:",
      "",
      "1. CHART BIAS — one line per symbol: SYMBOL | BIAS: [bullish/bearish/neutral] | KEY LEVEL: [price] | WATCH: [what to monitor]",
      "",
      "2. RED FLAGS — if orb_window_red_flags is non-empty, show a prominent block:",
      "   ⚠️  RED FLAG: [event] at [time PT] — hits during ORB window. Do NOT enter before [time+5min PT].",
      "   If empty, omit this section entirely.",
      "",
      "3. ECONOMIC EVENTS — high-impact events for the next 2 days from economic_events.",
      "   Format: [date] [time ET / PT] | [event] | Forecast: [x] Prev: [x] | Impact on MES: [one phrase]",
      "",
      "4. EARNINGS & FINANCIAL NEWS — upcoming_earnings for S&P/Dow names in next 3 days.",
      "   Format: [ticker] | [date] [pre/post market] | EPS est: [x] | Why it matters for MES: [one phrase]",
      "",
      "5. GEOPOLITICAL & MAJOR EVENTS — summarize geopolitical_news headlines.",
      "   Group by: CONFLICT | DISASTER | MACRO",
      "   For each: headline + [MARKET IMPACT: one phrase] if it affects oil, safe-haven flows, or S&P sentiment.",
      "   Skip headlines with no plausible market connection.",
      "",
      "End with one sentence: overall session risk level (low / elevated / high) and why.",
      "Be direct. No preamble. No section is optional except RED FLAGS when empty.",
    ].join(" "),
  };
}

export function saveSession({ brief, date } = {}) {
  const dateStr = date || new Date().toISOString().split("T")[0];
  assertSafeDate(dateStr);
  mkdirSync(SESSIONS_DIR, { recursive: true });
  const filePath = join(SESSIONS_DIR, `${dateStr}.json`);

  const existing = existsSync(filePath)
    ? JSON.parse(readFileSync(filePath, "utf8"))
    : {};
  const record = {
    ...existing,
    date: dateStr,
    saved_at: new Date().toISOString(),
    brief,
  };

  writeFileSync(filePath, JSON.stringify(record, null, 2));
  return { success: true, path: filePath, date: dateStr };
}

export function getSession({ date } = {}) {
  const dateStr = date || new Date().toISOString().split("T")[0];
  assertSafeDate(dateStr);
  const filePath = join(SESSIONS_DIR, `${dateStr}.json`);

  if (existsSync(filePath)) {
    return { success: true, ...JSON.parse(readFileSync(filePath, "utf8")) };
  }

  // Fall back to yesterday
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().split("T")[0];
  const yesterdayPath = join(SESSIONS_DIR, `${yesterdayStr}.json`);

  if (existsSync(yesterdayPath)) {
    return {
      success: true,
      note: "No session for today — returning yesterday",
      ...JSON.parse(readFileSync(yesterdayPath, "utf8")),
    };
  }

  return {
    success: false,
    error: `No session found for ${dateStr} or ${yesterdayStr}`,
    sessions_dir: SESSIONS_DIR,
  };
}
