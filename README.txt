LIVE MARKET DASHBOARD — RELEASE NOTES
=====================================

[![GitHub Sponsors](https://img.shields.io/github/sponsors/YOUR_GITHUB_USERNAME?style=flat&logo=github)](https://github.com/sponsors/YOUR_GITHUB_USERNAME)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20this%20project-FF5E5B?logo=kofi&logoColor=white)](https://ko-fi.com/YOUR_KOFU_USERNAME)

WHAT'S NEW
----------
1. Yahoo-style market strip across the top:
   - S&P 500
   - S&P/TSX Composite
   - Dow 30
   - Nasdaq
   - Russell 2000
   - VIX
   - USD/CAD
   - Gold

   Click any market item to load it into the first detailed chart.

2. Portfolio / positions tracker:
   - Symbol
   - Shares
   - Average cost
   - Live price
   - Market value
   - Day profit/loss
   - Total profit/loss
   - Total return

   Examples: AAPL, NVDA, RY.TO, SHOP.TO, PNG.V

   Portfolio totals are separated by currency (for example CAD and USD), so
   Canadian and U.S. holdings are not incorrectly added together.

3. Better 1-day charts:
   - 1-minute Yahoo intraday data
   - Pulls recent minute history and isolates the latest exchange-local session
   - Displays how many intraday points were loaded
   - Live Yahoo ticks continue to extend the chart at the right edge
   - Larger chart area for more visible intraday movement

INSTALL / UPGRADE IN CHROME
---------------------------
New install:
1. Unzip the ZIP somewhere permanent.
2. Open chrome://extensions
3. Turn on Developer mode.
4. Click Load unpacked.
5. Select the extension folder (the one that contains manifest.json).
6. Click the extension icon to open the dashboard.

Upgrade your existing copy:
1. Close the dashboard tab.
2. Replace the files in your existing extension folder with the
   files from this version.
3. Open chrome://extensions
4. Click Reload on Live Market Dashboard.
5. Reopen the dashboard.

Microsoft Edge uses the same process at edge://extensions.

NOTES
-----
- Yahoo Finance market data availability follows Yahoo's own exchange coverage.
- The extension reconnects to Yahoo's live stream automatically.
- If streaming is unavailable, chart/quote data can fall back to Yahoo's chart feed.
- This is intended for personal/informational use and is not affiliated with Yahoo.


VERSION 1.2 FIXES
-----------------
- 1D chart y-axis now hugs the actual session low/high instead of adding a large vertical range.
- Daily percentage change is recalculated from current price versus the previous regular-session close.


VERSION 1.3 FIXES
-----------------
- 1D history now uses regular-session minute data only (no pre/post mixing).
- 1D chart floor is exactly the lowest valid regular-session price.
- Added robust outlier filtering so malformed 0.x live ticks cannot collapse the y-axis.
- Corrected Yahoo market-hours enum mapping: 0 pre, 1 regular, 2 post, 3 extended.
- 1D percentage is always recomputed from regular-market price vs chartPreviousClose / previous regular close.
- Pre/post live ticks no longer overwrite the normal daily quote or 1D line.


VERSION 1.4
-----------
- Restored the original v1 daily percentage/current-price calculation that matched Yahoo best.
- Portfolio section now has a persistent Collapse/Expand control and can also be toggled by clicking its header.
- Added a small live intraday sparkline underneath every major-market ticker in the top strip.
- Kept the corrected 1D chart floor and outlier filtering from v1.3.


VERSION 1.5
-----------
- Fixed incorrect stock-card daily percentage for symbols such as HIVE.TO.
- Stock cards now ignore Yahoo stream previous_close/change_percent fields.
- Daily move is calculated from the live/current price versus Yahoo chartPreviousClose.
- All v1.4 layout, portfolio collapse, sparklines, and 1D chart behavior are unchanged.


VERSION 1.6
-----------
- FIXED DAILY %: Yahoo's chartPreviousClose is the close before the first bar of the
  REQUESTED range (a 5d request returns a close from ~5 sessions ago). The daily move is
  now anchored to chartPreviousClose from a dedicated range=1d request, for every chart
  range. Previous close is refreshed every 3 minutes so a tab left open overnight stays correct.
- Headline price and daily % use regular-session prices only. Pre/post-market prices are
  shown separately in the card header (price and % vs the regular close).
- Market strip and portfolio rows use the same corrected calculation (stream
  previous_close / change_percent are no longer used anywhere).
- Chart colour: 1D follows today's move; other ranges follow the move over that range.
- Add as many charts as you like (+ Add stock, max 24) and remove any with the x on its card.
  The layout is saved. Choose 1-4 columns with the Columns selector.


VERSION 1.7
-----------
WATCHLIST VIEW
- New Charts / Watchlist switch in the top bar (your choice is remembered).
- The watchlist is a compact table of every stock you track: price, change, day %, day range,
  volume and a live intraday sparkline with a dotted previous-close line.
- Click a row to jump to that stock's full chart. Click a column heading to sort
  (first click, reverse on second click, card order on third). Add a ticker straight from the
  watchlist header; use the x on a row to remove it.
- Watchlist and charts are the same list of stocks, so adding or removing in one updates the other.

RELIABILITY
- Requests are limited to 6 at a time and retried with backoff (about 0.6s, then 1.8s) on
  rate limiting (429), server errors and network drops. After an HTTP 429 all requests pause
  briefly. A bad ticker (404 / no data) fails immediately without retrying.
- Each card shows a badge when something is off: "Stale" (live feed down or refresh failing
  while the market is open), "Cached" (showing saved data while Yahoo loads) or "Error".
  A note appears next to the feed status when Yahoo is throttling or unreachable.
- Chart history is cached in browser storage (up to 150 entries, 7 days; 1D data up to 18 hours),
  so charts appear instantly when you open the dashboard and then refresh. Cached data is
  labelled until fresh data arrives.
- Exchange pills under the title show US, TSX, TSXV (etc.) as Open with a closing countdown,
  Pre-market / After hours, or Closed with the next open, based on your tracked stocks.
- Daily % logic from v1.6 is unchanged.


VERSION 1.8
-----------
MARKET STRIP (rebuilt)
- Add: click + at the right end of the strip, search a name or type a symbol (indexes ^FTSE, futures
  GC=F, currencies CAD=X, crypto BTC-USD all work). A symbol Yahoo doesn't know is rejected.
- Remove: hover a chip and click x. Reorder: drag chips. Reset: the arrow button restores the defaults.
  Your list is saved (up to 16 items).
- Click a chip to open that symbol in a chart: it jumps to the card if you already have one, otherwise
  opens a new card. It no longer overwrites your first chart. The portfolio "Chart" button does the same.
- Hover a chip and click i for a data-details panel: the price and where it came from (live tick or
  snapshot), the previous close used, every previous-close candidate Yahoo reports (chartPreviousClose,
  previousClose, the last two daily-bar closes) with the % each would give, session hours, and data age.
  Use it to compare a chip with Yahoo's own page.
- Accuracy checks: each chip's previous close is cross-checked against Yahoo's daily bars (every 30 min).
  A chip shows a warning mark when they disagree. Chips also show Closed, Stale or "Data ~Nm old"
  next to the symbol. A failed refresh no longer wipes a chip: it keeps its last good numbers and is
  flagged Stale.

SEARCH
- The ticker box on every chart card, the watchlist Add field and the strip + button search Yahoo by
  company name or symbol. Use the arrow keys and Enter, or click a result. With nothing highlighted,
  Enter works as before and uses what you typed.
- Search uses Yahoo's search endpoint. If it is unavailable you can still type exact symbols.


VERSION 1.9
-----------
NAMED WATCHLISTS
- Tabs above the charts / watchlist switch between lists. + New list, Rename, Duplicate and Delete
  manage them (up to 12 lists, up to 24 stocks each; you can't delete the last list).
- Your existing stocks become a list called "Main" the first time you run v1.9. The old saved
  list is left untouched in browser storage as a backup, but v1.9 no longer updates it.
- The strip, the portfolio and the history cache are shared by all lists, so switching is fast.

DRAG TO REORDER
- Charts: hold the grip (the dots at the top-left of a card) and drop it on another card.
- Watchlist table: drag a row onto another row. Turn column sorting off first (click the sorted
  heading until the arrow disappears); sorting and manual order can't both apply.
- The order is saved per watchlist.

CANDLESTICKS AND VOLUME
- Each card has Line / Candles and Vol buttons next to the range buttons; the choice is saved with
  the card. Candles use Yahoo's open/high/low/close for each bar. Dense ranges are grouped into
  wider candles so they stay readable. Hover a candle for O/H/L/C, volume and time.
- Volume bars go under the price chart (green when the bar closed up, red when down). They are
  hidden automatically for symbols with no volume data (most indexes and currencies).
- The newest bar updates from live ticks (price, high and low). Its volume comes from Yahoo's
  last refresh, so the right-most volume bar can lag until the next refresh.
- The history cache now keeps OHLC and volume, so it is larger; it holds up to 100 entries.


VERSION 2.0  (rename + About panel)
-----------------------------------
RENAME
- The extension is now "Live Market Dashboard". The name, title, toolbar tooltip, descriptions, error
  messages and status text no longer use Yahoo's name. The only places that still mention it are the
  data-source disclosure in the About panel, the privacy policy, and the technical host permissions
  the extension needs to fetch prices. Internal code names are unchanged.
- To use a different name, change it in three places: "name" and "default_title" in manifest.json,
  APP_NAME at the top of dashboard.js, and the <title> and the heading in dashboard.html.
- New toolbar/store icons live in the icons folder (simple original artwork, no logos).
- Your saved data is kept: storage keys did not change. Reload the extension from the SAME folder.
  (A copy installed from the Chrome Web Store is a separate install with its own empty storage.)

ABOUT PANEL
- Click About in the top bar, or "About & privacy" in the footer. It explains what the tool is,
  where the data comes from and that it can be delayed or wrong, that it is not investment advice,
  that it is an independent project, and what is stored and sent (privacy).
- A short data disclaimer also sits in the footer of the page.

SUPPORT LINK (off until you add one)
- Open dashboard.js and set SUPPORT_URL near the top, for example:
      const SUPPORT_URL = "https://your-support-page.example/you";
  Only plain https links are accepted. While it is empty, the Support section of the About panel is
  hidden, so there is never a dead button. No other change is needed.

PRIVACY POLICY
- PRIVACY_POLICY.md describes exactly what the extension stores and sends. Put your email address where
  it says [your email address], then host the file somewhere public (for example a GitHub repository
  or GitHub Pages) if you publish to the Chrome Web Store, which asks for a policy link.

BEFORE PUBLISHING (checklist)
- Check the Chrome Web Store for any extension already using the name "Live Market Dashboard".
- Don't use Yahoo's name, logo or look in the store listing, screenshots or description.
- Keep the data disclaimer wording in the listing too.


VERSION 2.1  (backup & restore)
-------------------------------
- About > "Your data" has Export backup and Restore from file.
- A backup is one JSON file with your watchlists (and which one is open), the market strip, your
  portfolio positions and layout choices. It doesn't include cached prices, which reload by themselves.
  It stays on your computer; nothing is uploaded.
- Restore checks the file first and shows what it contains (for example "3 watchlists (14 stocks),
  8 market-strip items, 5 positions"). If you confirm, it first downloads a safety copy of your CURRENT
  data (named ...-before-restore-<date>.json), then replaces the matching data and reloads the page.
  Restore never touches a section the file doesn't contain.
- A bad file (not a backup, damaged, too large, or made by a newer version) is refused with a message and
  nothing changes.
- A small yellow dot appears on the About button when you have more than one watchlist or any
  positions and have never backed up, or your last backup is over 60 days old. It goes away after you
  export one.
- Moving to another computer: export a backup, install the extension there, then restore the file.


VERSION 2.2  (moving averages + 52-week range)
----------------------------------------------
MOVING AVERAGES
- Each card has an MA group next to the chart buttons: 20, 50 and 200. Click to turn each one on or off
  (yellow, blue and purple). Your choice is saved with the card, in backups and in copied watchlists.
- An average is the simple average of the closing prices of the bars on screen: 1-minute bars on 1D,
  30-minute bars on 1M, daily bars on 6M/YTD/1Y, weekly bars on 5Y. In candle mode it uses the
  candles you can see. A line only starts once there are enough bars, so the 200 needs a long range
  (1Y or 5Y); on short ranges its label says "n/a" instead of drawing something misleading.
- The latest value of each average is shown at the top-left of the chart, and hovering adds the values
  at that point to the tooltip.

52-WEEK RANGE
- Under each card's stats is a bar from the 52-week low to the 52-week high with a dot for the current
  price. Hover it to see how far the price is below the high and above the low.
- It uses the feed's own 52-week figures when it provides them. If it doesn't, it makes one extra
  one-year request (at most every 6 hours) and takes the highest high and lowest low from that.
  A new high or low made today moves the range straight away.


VERSION 2.3  (change over the selected range)
---------------------------------------------
- Under each card's daily change there is now a second line for the range you are viewing, for example
  "1M +12.22%" (shown on 5D, 1M, 6M, YTD, 1Y and 5Y; on 1D it would repeat the daily move, so it is hidden).
  Hover it to see the starting price, the current price and the change in dollars.
- The range is measured from the close just before its first bar, which is how Yahoo reports it. If that
  figure ever looks implausible compared with the first bar, the first bar's close is used instead.
- Hovering the chart adds the same measure for the hovered point: "+3.10% since range start" (or
  "vs prev close" on 1D).
- While a new range is loading, the line shows a dash instead of the previous range's number.


VERSION 2.4  (light theme + colour-blind friendly colours)
----------------------------------------------------------
- The top-bar About button is now Settings. Its panel has a new Appearance section at the top.
- THEME: Dark (the original look, still the default), Light, or Match my system (follows your operating
  system and changes live when it does). Charts, sparklines, tooltips, popups and every control follow
  the theme. The chosen theme is applied before the page is drawn, so there is no flash on opening.
- UP / DOWN COLOURS: "Green up, red down" (default) or "Colour-blind friendly": blue for up, orange for
  down. The blue/orange pair stays distinguishable for the common kinds of red-green colour blindness.
  In this mode rising candles are drawn hollow and falling candles filled, so direction doesn't rely on
  colour alone. Prices always carry a + or - sign as well.
- The colour setting changes direction colours only: price changes, chart lines and candles, volume
  bars, the sparklines, the tick flash and the 52-week bar. Status colours (the live dot, errors,
  warnings, badges) keep their own colours. In colour-blind mode the moving averages become neutral
  greys told apart by line style (solid, dashed, dotted) instead of colour, so they can't be confused
  with the blue/orange pair; the chart legend shows a small sample of each line style.
- Both settings are saved, included in backups, and restored with them.
- New file: theme-boot.js (must sit next to dashboard.html; it's in the zip).
- Checked, not assumed: the palettes were measured. Text colours meet a 4.5:1 contrast ratio on every
  surface in all four combinations, and a simulation of red-green colour blindness shows the default
  green/red pair nearly indistinguishable while blue/orange stays clearly separated. These checks are
  part of the automated tests.
- For developers: every colour now lives in one place at the top of dashboard.css (the light theme and
  the colour-blind palette are small override blocks), and the chart code reads those same variables.
