/**
 * Trailing Stop Monitor
 * Rules:
 *  - Trigger only on candle CLOSE (5-min)
 *  - If candle closes 2+ points above last trigger, move SL up 2 points
 *  - SL only moves UP, never down
 */
import { execSync } from 'child_process';

const STEP = 2.0;
const POLL_MS = 10000;       // check every 10 seconds
const CANDLE_SECONDS = 300;  // 5-min candles
const CLI = 'node src/cli/index.js';

function run(cmd) {
  try {
    return JSON.parse(execSync(`${CLI} ${cmd}`, { timeout: 10000 }).toString());
  } catch { return null; }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function getCandle() {
  // Returns the most recent CLOSED candle (index 1 = last completed bar)
  const result = run('ohlcv --count 2 --summary false');
  if (!result?.bars?.length) return null;
  // bars[0] is current forming candle, bars[1] is last closed candle
  // Actually bars are returned newest-first, so bars[1] = last closed
  const bars = result.bars || result.data || [];
  if (bars.length < 2) return null;
  return bars[1]; // last fully closed candle
}

async function getLastClosedCandleClose() {
  try {
    const raw = execSync(`${CLI} ohlcv --count 2`, { timeout: 10000 }).toString();
    const result = JSON.parse(raw);
    const bars = result.bars || result.data || result.ohlcv || [];
    if (bars.length >= 2) return bars[1].close ?? bars[1][4] ?? null;
    if (bars.length === 1) return bars[0].close ?? bars[0][4] ?? null;
    return null;
  } catch(e) {
    // fallback: use quote close
    try {
      const q = JSON.parse(execSync(`${CLI} quote`, { timeout: 10000 }).toString());
      return q?.close ?? null;
    } catch { return null; }
  }
}

function jsExec(code) {
  // Collapse multiline JS to a single line for CLI compat
  const oneline = code.replace(/\s+/g, ' ').trim();
  return execSync(`${CLI} ui eval "${oneline.replace(/"/g, '\\"')}"`, { timeout: 10000 }).toString();
}

async function moveSL(newPrice) {
  const priceStr = newPrice.toFixed(2);
  console.log(`[TRAIL] Triggering SL move to ${priceStr}...`);

  // Click Modify on SL order — find the row containing "Stop Loss" text, then click its Modify button
  jsExec(`var rows=document.querySelectorAll('tr');var clicked=false;for(var i=0;i<rows.length;i++){if(rows[i].textContent.includes('Stop Loss')){var btn=rows[i].querySelector('button[aria-label="Modify Order\\u2026"]');if(btn){btn.click();clicked=true;break;}}}if(!clicked){var b=document.querySelectorAll('button[aria-label="Modify Order\\u2026"]');if(b.length>=2)b[1].click();else if(b.length===1)b[0].click();} 'ok'`);

  await sleep(1000);

  // Set the SL input value — SL is the input with the LOWER value (TP is higher)
  jsExec(`var inputs=document.querySelectorAll('input');var matches=[];for(var i=0;i<inputs.length;i++){var r=inputs[i].getBoundingClientRect();var v=parseFloat((inputs[i].value||'').replace(',',''));if(r.width>100&&v>7000&&v<8000)matches.push({el:inputs[i],v:v});}matches.sort(function(a,b){return a.v-b.v;});if(matches.length){var sl=matches[0].el;var s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value');s.set.call(sl,'${priceStr}');sl.dispatchEvent(new Event('input',{bubbles:true}));sl.dispatchEvent(new Event('change',{bubbles:true}));sl.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}));} 'set'`);

  await sleep(600);

  // Get Confirm button coords and click it physically
  const raw = jsExec(`var b=document.querySelectorAll('button');var r=null;for(var i=0;i<b.length;i++){if(b[i].textContent.trim()==='Confirm'){var rc=b[i].getBoundingClientRect();r=JSON.stringify({x:Math.round(rc.x+rc.width/2),y:Math.round(rc.y+rc.height/2)});break;}} r`);
  const coords = JSON.parse(JSON.parse(raw).result);
  execSync(`${CLI} ui mouse --x ${coords.x} --y ${coords.y}`, { timeout: 10000 });

  console.log(`[TRAIL] ✅ SL moved to ${priceStr}`);
}

async function main() {
  let triggerPrice = 7618.50;  // last candle close that triggered
  let currentSL = 7613.00;     // current stop loss (confirmed)
  let lastCandleTime = null;   // track which candle we last processed

  console.log(`[TRAIL] ═══════════════════════════════════════`);
  console.log(`[TRAIL] Trailing Stop Monitor ARMED`);
  console.log(`[TRAIL] Trigger: Candle CLOSE only`);
  console.log(`[TRAIL] Step: ${STEP} points`);
  console.log(`[TRAIL] Baseline: ${triggerPrice} | SL: ${currentSL}`);
  console.log(`[TRAIL] First trigger: candle closes above ${(triggerPrice + STEP).toFixed(2)}`);
  console.log(`[TRAIL] ═══════════════════════════════════════`);

  while (true) {
    await sleep(POLL_MS);

    try {
      // Get last closed candle
      const raw = execSync(`${CLI} ohlcv --count 3`, { timeout: 10000 }).toString();
      const result = JSON.parse(raw);
      const bars = result.bars || result.data || result.ohlcv || [];

      if (!bars.length) {
        console.log('[TRAIL] No bar data, retrying...');
        continue;
      }

      // Last closed candle is bars[1] (bars[0] is forming)
      const lastClosed = bars.length >= 2 ? bars[1] : bars[0];
      const candleTime = lastClosed.time ?? lastClosed[0];
      const candleClose = lastClosed.close ?? lastClosed[4];

      // Skip if we already processed this candle
      if (candleTime === lastCandleTime) {
        console.log(`[TRAIL] Waiting for next candle close... (last: ${candleClose} @ ${new Date(candleTime * 1000).toLocaleTimeString()})`);
        continue;
      }

      // New candle closed
      lastCandleTime = candleTime;
      console.log(`[TRAIL] New candle closed: ${candleClose} | SL: ${currentSL} | Trigger at: ${(triggerPrice + STEP).toFixed(2)}`);

      // Check rule: candle close must be 2+ points above trigger price
      if (candleClose >= triggerPrice + STEP) {
        const newSL = currentSL + STEP;

        // SL only moves UP
        if (newSL > currentSL) {
          await moveSL(newSL);
          currentSL = newSL;
          triggerPrice = candleClose;  // reset trigger to new close
          console.log(`[TRAIL] New SL: ${currentSL} | Next trigger: candle closes above ${(triggerPrice + STEP).toFixed(2)}`);
        }
      }

    } catch(e) {
      console.log(`[TRAIL] Error: ${e.message}`);
    }
  }
}

main().catch(console.error);
