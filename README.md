# SPY Calendar

Private tool, personal use only. It reads option prices from the **OptionNET Explorer (ONE)** window by screen capture + OCR and keeps the master CSV for the SPY 60/90 call calendar tracker (one trade per month from 2019-01-22 up to today; trades whose short expiry is still ahead stay open).

- **Start:** desktop link "SPY Calendar" or `start_spy_calendar.bat` → http://localhost:6547
- **Storage:** SQLite in `%LOCALAPPDATA%\CLAUDE_SPY_CALENDAR\spy_calendar.sqlite` (not in git, not on Google Drive).
- **Audit PNGs:** `%LOCALAPPDATA%\CLAUDE_SPY_CALENDAR\captures\` (one full ONE frame per capture).
- **Master CSV:** `%LOCALAPPDATA%\CLAUDE_SPY_CALENDAR\exports\spy_calendar_master.csv`; a backup of the old file goes to `exports\backups\` before every write.

## Expiry rule
Monthlies only (3rd Friday; Thursday when it is Good Friday or Juneteenth). Short = the 2nd monthly after entry, long = the 3rd (2/3 months out; 51–60 / 80–95 DTE) (`lib/expiries.js`). 

Entries (Thomas, 2026-11-19): one per month, on the Monday after the monthly expiry (Tuesday when that Monday is MLK Day, Presidents Day or Juneteenth), 09:45 ET (`lib/trades.js`). Strike = SPY Close (red or green in ONE) rounded to $1, read from the SPY panel at capture (editable). If that strike has no bid/ask in one expiry (empty or 0), the strike is rounded to the $5 level (SPY close / 5, rounded, × 5) and the prices are read there; the capture says so. The brief's appendix (`lib/trades.csv`: 28-day entries, mostly weekly expiries, model TP dates) is no longer used, except for the SPY ex-dividend dates.

## Hard rules
- Screen capture only: no network sniffing, no ONE files, memory or process hooks.
- Never invents a number: an unsure read stays empty and is flagged; empty values are written empty with `flag: unread …` in `note`.
- Never places or changes orders.

## Workflow
1. Pick a trade on the left (the page suggests the next open one).
2. **Share ONE window** (the browser asks which window) or **Load screenshot**.
3. Set ONE to the date and slot shown, with both expiries and the strike row visible. Press **Capture** (or Space).
4. Check & confirm: every field is editable; the crop is shown next to it; checks run live. **Enter** accepts.
5. Exit: switch to **Exit**. Each captured day shows value vs. target (1.30 × debit). Not yet → **Log day** (moves to the next trading day). First day at or above target → **Accept as exit (TP)**. No TP before the short expiry → **Go to short expiry**, capture the last slot → **Accept as exit (EXP)**.
6. Import: in the tracker's CSV section, choose `spy_calendar_master.csv` (or **Copy CSV** and paste) and press Import. Always import the whole file.

## Calibration (once, and whenever the ONE layout or window size changes)
Calibration tile → **Grab frame** → pick each zone and drag a box:
- Date / time, ticker (must read SPY, otherwise Accept is blocked), SPY Open/High/Low/Close panel (2 rows x 4 columns; SPY price = Close, High/Low must fit), short and long expiry labels.
- One strike column (blue), then per expiry a bid and an ask column (short = red, long = green). Bid/ask columns take top and height from the strike column; all four share one width; both expiry labels share top, height and width. Draw the strike column tall enough to cover every row you might scroll to; the tool finds the strike row and reads bid/ask of both expiries on the same line.

**Test read** shows what each zone reads. Every move or resize is saved at once (no save button; the status next to Test read shows the last save time), together with the frame size; a capture at another window size is refused.

## OCR
- Prices, strikes, SPY price: digit template matching copied from CODEX_ETFS_OPTIONS (`public/ocr_template_match.js`, `ocr_template_data.js`, ONE light theme at the standard zoom, 2× upscale). Prices must contain a decimal point.
- Date/time and expiry labels: Tesseract.js (loaded from jsDelivr, needs internet). Dates like `9/13/2024` are read as US month/day.

## Tools
- `scripts/make_icon.ps1 -OutIco assets\spy-calendar.ico`: draws the yellow calendar icon and `public/favicon.png`.
- `scripts/create_shortcut.ps1`: creates the desktop link.
- `npm run check`: syntax check of all scripts.

## Profit goal

Adjustable in the TP search tile, +5 % to +95 % of the entry debit (default +30 %), saved at once in the settings table (`tp_pct`). Exits already stored keep the target they were found with (`tp_log.target`, exit note "TP +N%").

## Daily check and price store

- **Capture day** (shortcut D): ONE at the next trading day 09:45, one click. Reads bid/ask of both expiries at the trade's strike and logs the day (no image saved). Stops at Check & confirm for a TP hit, the short expiry day or any check to look at. The search starts the first trading day after entry.
- Every confirmed capture also stores **all visible strike rows** of both expiry columns in the `quotes` table (one_date, slot, expiry, strike, bid, ask). The trade table stays the master CSV.
- Capture day first logs every following day it already finds in `quotes` (same day, 09:45, expiry and strike), without a screenshot, up to the first missing day. TP days and the short expiry day are always confirmed on a real capture.

## Up to 5 option chains

Calibration has chain 1 and 2 (required; keys short_* / long_*) and chains 3–5 (optional; c3_* … c5_*), each with expiry label + bid + ask. Closer to the short expiry (~14 DTE) ONE inserts new chains between short and long, so the long chain moves right or out of view. Every capture reads all chain labels and takes short and long by their label (date, or DTE in brackets); weeklies are skipped. If an expiry is not on screen, move the chains in ONE and capture again: the second read (same trade, day, time and strike) adds the missing leg. The price store keeps every visible monthly chain.
