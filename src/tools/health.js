import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/health.js';

export function registerHealthTools(server) {
  server.tool('tv_health_check', 'Check CDP connection to TradingView — auto-launches TradingView if not running', {}, async () => {
    try {
      return jsonResult(await core.healthCheck());
    } catch {
      // CDP not available — try to launch TradingView automatically
      try {
        await core.launch({ kill_existing: false });
      } catch (launchErr) {
        return jsonResult({ success: false, error: 'TradingView not running and auto-launch failed: ' + launchErr.message }, true);
      }
      // Retry health check after launch
      try {
        return jsonResult({ ...(await core.healthCheck()), auto_launched: true });
      } catch (retryErr) {
        return jsonResult({ success: false, error: 'Launched TradingView but CDP still not ready. Wait a few seconds and try again. ' + retryErr.message }, true);
      }
    }
  });

  server.tool('tv_discover', 'Report which known TradingView API paths are available and their methods', {}, async () => {
    try { return jsonResult(await core.discover()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tv_ui_state', 'Get current UI state: which panels are open, what buttons are visible/enabled/disabled', {}, async () => {
    try { return jsonResult(await core.uiState()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tv_launch', 'Launch TradingView Desktop with Chrome DevTools Protocol (remote debugging) enabled. Auto-detects install location on Mac, Windows, and Linux.', {
    port: z.coerce.number().optional().describe('CDP port (default 9222)'),
    kill_existing: z.coerce.boolean().optional().describe('Kill existing TradingView instances first (default true)'),
  }, async ({ port, kill_existing }) => {
    try { return jsonResult(await core.launch({ port, kill_existing })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
