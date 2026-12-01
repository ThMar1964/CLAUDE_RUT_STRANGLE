# RUT Strangle

Private tool, personal use only. Duplicated from SPY Backtests (CLAUDE_SPY_CALENDAR) on 2026-11-30. It drives the **OptionNET Explorer (ONE)** window and reads RUT option prices by screen capture + OCR, for the RUT short strangle / iron condor backtest (rule set: `active/rut-strangle/supporting/kiss-rules.md` in the CLAUDE_ROCKWELL folder).

- **Start:** desktop link "RUT Strangle" or `start_rut_strangle.bat` → http://localhost:6549 (the bat commits + pushes to github.com/ThMar1964/CLAUDE_RUT_STRANGLE, backs up the DB, restarts the ONE helper).
- **Storage:** SQLite in `%LOCALAPPDATA%\CLAUDE_RUT_STRANGLE\rut_strangle.sqlite` (not in git, not on Google Drive). Backup on every start to `%OneDrive%\Backups\CLAUDE_RUT_STRANGLE` (newest 5).
- **ONE helper:** own Windows task "RUT Strangle ONE helper" (install once: `install_one_helper_task.bat`), named pipe `rut_one_ctl`. Never collides with SPY Backtests / Earnings.
- **Pages:** Frames (OCR frames; set **RUT puts** = PUTS bid / ask / delta, copied from SPY's LEAPS put frames) and Auto capture. The SPY pages (Calendar, Bull Call, Wheel) stay in `public/` but are not shown.

## RUT put run (Auto capture → Run "RUT puts")
- **Slots per Mon–Fri week**, each with its own done / failed state (table `rut_put_auto_days`, key day + time):
  - entry: Wednesday 09:45 ET (Thursday when Wednesday is a holiday)
  - last trading day of the week (Friday, Thursday when Friday is a holiday) 09:45 ET
  - the 5-minute bar of the week's HIGH and of the week's LOW (`lib/rut_hilo_5m.json`)
  - slots on the same day + time are read once (e.g. `entry+hi`)
- **Expiries:** only end-of-week expiries (the PM-settled weekly) with 0–35 DTE. If ONE shows the same expiry twice: strike counts within 10 % -> the chain with the tighter bid/ask spreads (median), else the one with more strikes (Thomas 2026-12-01).
- **No RUT price (O/H/L/Last 0.00):** ONE sometimes has no price at a time and shows it later that day. The run steps +30 min until a price shows (max 90 min, not past 15:55) and reads the slot there; the note says "read at HH:MM".
- **Delta:** ONE shows delta in percent (99.99), so the end condition |delta| < 0.5 means 0.5 %.
- **Strikes:** from just above ATM down until, in every wanted expiry, two strikes ≥ 3 % OTM show bid 0.00 or |delta| < 0.5 (ONE's delta in %); never below RUT −35 %.
- **Stored:** `rut_put_auto` (one_date, slot, expiry, strike, bid, ask, delta, rut). Nothing else is written by the run.
- Calls (the other side of the strangle) come later with the same run on ONE's CALL screen.

## Data (lib/)
- `rut_daily.json` (^RUT, Yahoo), `vix_daily.json` (^VIX), `vix3m_daily.json` (^VIX3M), `rvx_daily.json` (RVX, Cboe CSV): `node --use-system-ca scripts/data/daily_fetch.js`
- `rut_hilo_5m.json`: weekly high / low 5-minute bar. Massive's `I:RUT` is not in our plan (403), so the timing comes from **IWM** 5-minute bars (same 5 minutes). 09:30 / 15:55 bars are read at 09:35 / 15:50; half days end at 12:55 (read 12:50). `node --use-system-ca scripts/data/hilo_fetch.js` (needs POLYGON_API_KEY)
- `holidays.json`: our holiday list is the truth (copied from SPY Backtests incl. the 2021-12-31 fix).

## Hard rules (unchanged from SPY Backtests)
- Screen capture only: no network sniffing, no ONE files, memory or process hooks.
- Never invents a number: an unsure read stays empty.
- Today and the last two trading days are never sent to ONE (the server refuses them).
- Clicks only on marked control points (Frames → Controls), never inside the price grid. Never places or changes orders.

## Tools
- `scripts/make_icon.ps1 -OutIco assets\rut-strangle.ico`: draws the green "RUT" icon and `public/favicon.png`.
- `scripts/create_shortcut.ps1`: creates the desktop link.
- `npm run check`: syntax check.
