# Tommy operator console

Tommy supports Zerodha-funded intraday option trading in Prod and candidate recording in Dev. The service boots with entries disabled. Only a confirmed **Start trading** in the authenticated browser can authorize a funded session.

## One configuration file

Copy `deploy/config.example.json` to a private location outside the repository and OneDrive. Put app settings, risk limits and the listed environment variables in that one JSON file. Keep using the same state directory for the account. The generated Kite access token and SQLite journal are runtime data. For a short-session walkthrough and every setting explained, see the [configuration guide](docs/configuration.md).

On Windows, these commands create a first-time Dev configuration with an operator token. Run from the repository root using Node.js 24.14 or later.

```powershell
npm ci
$tommyDir = Join-Path $env:LOCALAPPDATA 'Tommy'
New-Item -ItemType Directory -Force $tommyDir | Out-Null
$tommyConfig = Join-Path $tommyDir 'config.json'
if (Test-Path -LiteralPath $tommyConfig) { throw 'Private config already exists' }
$settings = Get-Content -Raw deploy/config.example.json | ConvertFrom-Json
$settings.env.TOMMY_STATE_DIR = $tommyDir
$settings.env.TOMMY_OPERATOR_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('hex')"
$settings | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 $tommyConfig
Set-Clipboard -Value $settings.env.TOMMY_OPERATOR_TOKEN
npm start -- "$tommyConfig"
```

For Dev/CSV, run `npm run dev:source -- deploy/sample.csv 250` in a second terminal. Open `http://127.0.0.1:4173/`, connect with the operator token and click **Start trading**. The included CSV generates one Dev intent. Dev/Kite supports index observation.

All console and Kite commands accept the same config path. An explicit path takes precedence over `TOMMY_CONFIG`. With neither, they use the bundled Dev example. Nonempty `env` values in the file override process variables. Blank values allow an existing environment variable to supply the setting. The browser receives only the status fields it needs.

## Set up Zerodha

1. Use an account and app eligible for self-operated API trading. Enable MIS, LIMIT orders and the derivatives exchange for the chosen index. The paid Connect subscription provides the streaming and historical data used here. Complete the developer app setup, including its redirect URL. [Kite requirements](https://kite.trade/terms/) · [Subscription and charges](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/what-are-the-charges-for-kite-apis)
2. Register the trading host's static public IPv4 in the Zerodha Developer Console. Copy the registered value into `live.registeredIPv4`. The service compares it with the IPv4 observed by AWS from the host. Use direct outbound routing for both AWS and Kite. The broker independently enforces its allowlist on order requests. [Zerodha static IP instructions](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/static-ip)
3. Set `mode` to `prod` and `index` to `NIFTY`, `BANKNIFTY` or `SENSEX`. Prod automatically uses Kite and selects the nearest listed option expiry for the session. Set `indexToken` to the underlying's current master token. Prod trades one chosen index and permits one open strategy position at a time. Enter `KITE_API_KEY`, `KITE_API_SECRET`, `KITE_USER_ID`, the operator token and an absolute private state directory under `env`. [Instrument master](https://kite.trade/docs/connect/v3/market-quotes/)
4. Review the `policy` and `live` limits. Set `live.tradingDate` to the day you plan to click Start, e.g. `"2026-12-10"` for 10 December 2026. Use the earliest applicable broker or exchange deadline in IST, allowing at least five minutes between flatten and that deadline. The example gives regular-session times. Check holidays, special sessions and the day's RMS updates before choosing a date. [Holiday calendar](https://zerodha.com/marketintel/holiday-calendar/) · [Square-off timings](https://support.zerodha.com/category/trading-and-markets/trading-faqs/market-sessions/articles/intraday-auto-square-off-timings)
5. Validate the file, open the generated Kite login URL and exchange the fresh request token from the registered redirect. On Linux the helper reads it with terminal echo disabled. The access token is saved privately in `TOMMY_STATE_DIR/kite-session.json`. Repeat login when Kite expires the token. [Kite login flow](https://kite.trade/docs/connect/v3/user/)

```sh
npm run kite:preflight -- /etc/tommy/config.json --config-only
bash deploy/login.sh /etc/tommy/config.json
npm run kite:preflight -- /etc/tommy/config.json
```

On Windows, run `npm run kite:login -- "$tommyConfig" --url` to obtain the URL. After browser login, supply the request token through stdin.

```powershell
$requestToken = Read-Host 'Fresh request token' -AsSecureString
[System.Net.NetworkCredential]::new('', $requestToken).Password | npm run kite:login -- "$tommyConfig"
npm run kite:preflight -- "$tommyConfig"
npm start -- "$tommyConfig"
```

Preflight checks broker identity, permissions, egress, available funds and flat account inventory. `npm run kite:feed -- /etc/tommy/config.json` is a read-only stream diagnostic. Use a dedicated account during a session. Other working orders or unexplained positions block execution.

## Run and stop a funded session

Connect to the console and wait for **Ready**. Check the account, index, capital and loss threshold in the Start confirmation. After confirmation, the service observes ten elapsed minutes and requires 21 consecutive completed one-minute candles and fresh underlying and option quotes. Missing or stale inputs keep entries gated. The sample policy and strategy parameters are examples for operator review.

The placement acknowledgement timeout bounds the Kite request. A missing acknowledgement starts reconciliation by durable order tag. The working-entry timeout cancels the unfilled remainder. Maximum holding time starts at the first broker fill. A confirmed profit target, hard premium stop, maximum hold, loss halt, manual Stop or flatten deadline can initiate a limit exit. The loss threshold triggers liquidation. Execution price and final loss depend on available liquidity.

**Stop trading** closes the entry gate immediately. Keep the process running while it reconciles, cancels open entries and exits verified holdings. The status shows the last verified open quantity and outstanding references. Net P&L uses confirmed trades, broker-calculated estimated charges and a configurable closing-cost reserve. An unavailable executable price leaves open-position net P&L unknown. A browser refresh or tab close leaves server state intact.

A session keeps its original config. Prod rereads strategy and risk settings before the next Start. Restart the service after changing account credentials, port, environment, state directory or broker request timeout. Finish and verify the current session before changing account or storage location.

## Lightsail deployment and recovery

Use one Linux host in Mumbai with attached static IPv4, synchronized time, a dedicated `tommy` OS user, key-based SSH and persistent local disk. Restrict public ingress to SSH from your management address. Compare the current IPv4 bundle, snapshots, tax and Kite subscription against the operating budget before provisioning. [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/)

Install Node.js 24.14+ and the application under `/opt/tommy`. Run `npm ci --omit=dev` at its root. Check the Node executable path in `deploy/tommy.service`. On a new host, create private directories and install the template once, then edit it as the service user. Run login and preflight as that same user.

```sh
sudo install -d -o tommy -g tommy -m 700 /etc/tommy /var/lib/tommy
sudo -u tommy cp --no-clobber deploy/config.example.json /etc/tommy/config.json
sudo chmod 600 /etc/tommy/config.json
sudo -u tommy -H vi /etc/tommy/config.json
sudo -u tommy bash deploy/login.sh /etc/tommy/config.json
sudo -u tommy /usr/local/bin/node apps/web/preflight.ts /etc/tommy/config.json
sudo install -m 644 deploy/tommy.service /etc/systemd/system/tommy.service
sudo systemctl daemon-reload
sudo systemctl enable --now tommy
systemctl status tommy
```

Forward the service port with `ssh -N -L 4173:127.0.0.1:4173 user@STATIC_IP` from the operator computer. Open the local loopback URL. Use the same local and remote port. For health, check service status and the authenticated console's account, freshness, progress and outstanding orders. Starting systemd launches the console with entries gated.

After a crash the journal restores the previous session and requests closure. Fresh login can restore broker access. During graceful shutdown the service allows up to 90 seconds for closure plus any in-flight request. When an order remains ambiguous, an exit is rejected, or evidence spans a broker day boundary, inspect Kite's order history, trades and net positions using the displayed references or strategy tags. Cancel working entries and close only the remaining verified quantity after accounting for working exits. If evidence still conflicts, keep the service stopped, save the ledger and reconcile with Zerodha. Never clear a journal to enable another Start. [Kite order lifecycle](https://kite.trade/docs/connect/v3/orders/)

Back up the account ledger using SQLite's online backup facility. Store encrypted backups outside the host with restricted access. Restore to a separate directory, run `PRAGMA integrity_check`, and compare the latest session ID, stop reason, references and quantities with the original. Preserve historical order records. Activate a restored ledger only after independent broker reconciliation and with every other writer stopped.

Run `npm run typecheck` and `npm test` for offline verification. These commands use fixtures and loopback services. Deployment-host acceptance requires its own read-only account, egress, feed and recovery checks.
