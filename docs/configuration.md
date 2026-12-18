# Tommy configuration guide

For a short live session, set up the account and trading host once. On each day you choose to trade, set **`live.tradingDate`** and review your index and risk limits. You choose the actual start and stop times in the browser. Use one private copy of the [configuration template](../deploy/config.example.json) outside the repository and OneDrive.

## A short session, from Start to Stop

Suppose you want to run Tommy from **11:00 to 11:30 IST on 10 December 2026**. Set `"tradingDate": "2026-12-10"` under `live`. When the console shows **Ready**, confirm **Start trading** at 11:00. The earliest possible entry is 11:10, after ten elapsed minutes of warm-up. Tommy also needs 21 consecutive completed one-minute candles, fresh quotes and a confirmed signal. If you stop during warm-up, there will be no new entry.

At 11:30, click **Stop trading**. Tommy immediately blocks entries, cancels working entries and tries to close verified holdings. Wait for broker-confirmed flatness before shutting down. The afternoon cutoffs are backstops if you leave the session running. Closing the browser leaves the session running.

**Contract expiry is automatic.** Tommy reads the selected index's option contracts from Kite and chooses the earliest listed expiry on or after the trading day. An expiry today is eligible. Once a reversal is confirmed, Tommy looks for a call on an upward reversal or a put on a downward reversal. It chooses the strike closest to the index level, with the lower strike winning an exact tie. You never need to enter an expiry or roll the config to the next contract. [Kite instrument master](https://kite.trade/docs/connect/v3/market-quotes/)

## App settings

| Field | Example | What it controls |
| --- | --- | --- |
| `mode` | `"dev"` | Dev uses the local CSV feed and records candidate orders. Set `"prod"` for Zerodha market data and eligibility for funded orders after confirmed Start. The app selects the feed from the mode. |
| `index` | `"NIFTY"` | Choose one underlying per session. Use `NIFTY` for NIFTY 50, `BANKNIFTY` for NIFTY BANK, or `SENSEX` for SENSEX. |
| `indexToken` | `256265` | Kite's numeric instrument ID for the **underlying index**. If you change the index, update this number to match. Prod verifies the pair against the instrument master and resolves the option tokens itself. |

## Live session settings

These fields are inside `live` and are required for Prod. The bundled Dev file leaves the date and IP blank.

| Field | Example | What it controls |
| --- | --- | --- |
| `tradingDate` | `"2026-12-10"` | The day you permit a manual Start, in India time. Enter one quoted date in `YYYY-MM-DD` format. Choose an open exchange day. Change it for your next trading day. [Exchange holiday calendar](https://zerodha.com/marketintel/holiday-calendar/) |
| `registeredIPv4` | `"203.0.113.10"` (illustrative) | Enter the static public IPv4 of the computer **running Tommy**, as registered in your Zerodha Developer Console. If the app runs on Lightsail and you open the browser on your laptop, enter the Lightsail address. |
| `entryCutoffIST` | `"14:55"` | At this time Tommy blocks new buys and requests cancellation of outstanding buys. A new session needs more than ten minutes before this cutoff. With the example, confirm Start before 14:45. |
| `flattenIST` | `"15:05"` | At this time Tommy starts closing any remaining strategy position, even if you leave the browser open. You can always Stop earlier. |
| `brokerDeadlineIST` | `"15:25"` | The last boundary for Tommy to submit a closing sell. Set it using the earlier applicable broker or exchange deadline for the day. If exposure remains at that time, the console calls for intervention in Kite. [Zerodha square-off timings](https://support.zerodha.com/category/trading-and-markets/trading-faqs/market-sessions/articles/intraday-auto-square-off-timings) |

All three times use quoted 24-hour `HH:MM` in IST. The app accepts starts from 09:15. The entry cutoff must be later than 09:25 and earlier than flatten. Flatten must be by 15:15 and leave at least five minutes before the broker deadline.

**Why enter the IP twice?** Zerodha enforces the registered address when it receives an API order. Tommy uses the local copy for an earlier check. During preflight and before a new buy, it asks AWS which public IPv4 it sees for the host and compares that result with your config. A mismatch blocks the entry. Registration happens in Zerodha's Developer Console. A successful comparison only confirms that the host and config agree. Zerodha allows read-only market data and account requests from other addresses. [Zerodha static IP FAQ](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/kite-connect-api-faqs)

### Position size and entry filters

These settings are also inside `live`. Amounts in INR use quoted positive decimal strings with up to two decimal places. Times ending in `Ms` use integer milliseconds. For fields ending in `Bps`, 100 basis points equals 1%.

| Field | Template value | How Tommy uses it |
| --- | --- | --- |
| `lotsPerEntry` | `1` | Number of whole option lots for one buy. Tommy gets units per lot from Kite. If the configured quantity exceeds the budget or available depth, it skips the buy. |
| `maxPendingINR` | `"10000.00"` | Maximum budget for a proposed buy, including cost reserves. Tommy also checks session capital, losses and broker buying power. Only one working entry or open strategy position is permitted at a time. |
| `exitCostReserveINR` | `"60.00"` | Estimated cost allowance. Tommy deducts one reserve when valuing an open holding. Before buying, it checks that premium plus two reserves fits the entry budget. |
| `maxSpreadBps` | `50` | Maximum gap between best bid and best ask, as a percentage of the bid. At a ₹100 bid, a ₹100.50 ask is just within the example's 0.50% limit. |
| `confirmMs` | `1000` | After the first eligible option quote, wait at least one second for a quote whose bid has improved by at least one price tick. |
| `maxSignalAgeMs` | `10000` | A reversal signal expires ten seconds after its completed candle ends. Option confirmation and final entry checks must fit inside that window. |
| `cooldownMs` | `60000` | Minimum time between buy attempts. After a buy attempt, the example waits at least one minute and requires a new signal candle. |

## Risk and exit policy

These fields are inside `policy`. Percent thresholds refer to the option premium. The session loss limit is an amount in rupees across the session.

| Field | Template value | How Tommy uses it |
| --- | --- | --- |
| `version` | `1` | Version of the policy file format. The supported value is the number `1`. |
| `maxCapitalINR` | `"25000.00"` | Session capital budget. Prod checks that available broker funds cover it before offering Start. |
| `maxSessionLossINR` | `"500.00"` | At net session P&L of −₹500 or below, Tommy records a halt and starts closing exposure. Enter a positive amount up to the capital budget. Final loss can exceed the threshold while orders fill. |
| `ackTimeoutMs` | `5000` | Five-second broker request timeout. If the placement outcome is uncertain, Tommy checks the broker records before taking further action. |
| `entryTimeoutMs` | `20000` | After 20 seconds from the recorded order attempt, request cancellation of the unfilled remainder. The order supervisor also applies this timer to working exits. Must exceed `ackTimeoutMs`. |
| `maxHoldMs` | `480000` | Start closing a position eight minutes after its **first verified fill**. Later partial fills keep the original clock. You can run several trades during one browser session. |
| `profitTargetBps` | `400` | A 4% gain in executable bid versus average entry premium begins profit-exit confirmation. For a ₹100 entry, the target bid is ₹104. |
| `targetConfirmMs` | `3000` | The profit target must continue to hold on fresh observations for three seconds before Tommy requests an exit. Must be shorter than `maxHoldMs`. |
| `hardStopBps` | `200` | A 2% decline in the bid from average entry premium triggers an immediate exit request. For a ₹100 entry, a bid of ₹98 triggers it. Actual fills depend on liquidity. |

## Environment values in the same file

All values under `env` are strings. A nonempty file value overrides the corresponding process environment variable. A blank value lets the process environment supply it.

| Field | What to enter |
| --- | --- |
| `TOMMY_PORT` | Local browser port, e.g. `"4173"`. Use the same port in an SSH tunnel to a remote host. |
| `TOMMY_OPERATOR_TOKEN` | A private random token of at least 24 characters. Enter it in the browser to authenticate to Tommy. The runbook includes a generator. |
| `TOMMY_STATE_DIR` | An existing absolute, private directory on persistent disk, e.g. `"/var/lib/tommy"`. Kite login and Prod use it for the saved access token and account journal. Keep it outside the repo and synced folders. |
| `KITE_API_KEY` | API key for your Kite Connect app. |
| `KITE_API_SECRET` | The app secret used to exchange a fresh login request token for an access token. Keep it in the private file. |
| `KITE_USER_ID` | Your Zerodha trading account's user ID. Tommy checks that the logged-in account matches. |

**Validate your file** with `npm run kite:preflight -- "/path/to/config.json" --config-only`. The path argument takes precedence over the optional `TOMMY_CONFIG` process variable. Prod snapshots the effective settings at Start and rereads trading settings for the next session. Restart the service after changing environment values, deployment mode or broker request timeout. [Login, deployment and recovery instructions](../README.md)

**Migrating an older file.** The old `source` field selected the market-data provider. You can remove it from a Dev/CSV or Prod/Kite file. Existing Dev files that explicitly request Kite keep their read-only index feed. An old `tradingDates` list allowed the operator to approve several possible session days in advance. To switch, replace the entire list field with one `tradingDate` string. Existing lists retain their original restrictions. Use only one of the two date fields.
