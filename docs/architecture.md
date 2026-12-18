# Runtime architecture

`@tommy/web` owns the console, private JSON config loader, service composition and authenticated HTTP commands. `apps/web/services.ts` selects Dev or Prod at startup. Dev uses the in-memory observation session, with the CSV fixture server or the read-only Kite index source. Prod requires Kite, validated session limits and an approved trading date. The real broker is injected only into the Prod session.

## Production order flow

1. `LiveSession` acquires an account-wide OS lock through the service factory. It loads the last SQLite snapshot before preparing for operator commands. A previously active session enters closure with its original settings.
2. The service validates identity, segment, order permissions, egress, funds, instrument mapping and inventory using Kite REST. It checks a fresh underlying quote before offering Start. The authenticated Start request includes the current confirmation identifier. Stop invalidates that identifier immediately.
3. Confirmed Start snapshots the configuration and subscribes the index and nearest-expiry option contracts through one shared SDK WebSocket worker. Only complete minutes observed after the subscription boundary enter the live candle window. Kite historical candles fill the prefix. Ordered consecutive candle ends are required. Market timestamps and session limits use Asia/Kolkata.
4. Strategy `range-reversal-atm-v1` uses the shared 21-bar reversal calculation. For the prior 20 bars it rejects net drift above 30% of travelled distance. The previous candle must touch one outer tenth of the range. The completed reversal candle must move inward by at least a tenth and close inside the range. An upward reversal selects a call and a downward reversal selects a put. Prod chooses nearest expiry, then nearest strike to spot, then the lower strike on a tie. Entry requires a fresh underlying still on the reversal side, a fresh option bid improving by at least one tick for the configured confirmation interval, sufficient depth and an acceptable spread. Signal age, one use per candle and cooldown bound rearming.
5. The session sizes a fixed number of whole lots with one working entry or position across the account. It checks the pending premium cap, capital after losses, reserves, Kite margin estimate, buying power, inventory and current quotes immediately before an entry. Each regular MIS limit order has a fresh tag persisted before the SDK call. A timeout or process restart leaves that tag available for reconciliation.
6. The supervisor polls broker orders, trades and positions. Changes require matching order history. Cumulative quantities and costs are rebuilt from individually identified trades. Acknowledgements alone cannot establish holdings or flatness. Unresolved broker evidence blocks new orders. The close path checks the verified position again and deducts outstanding exit quantities before selling.
7. Discretionary profit exits require the configured basis-point move and time confirmation. Hard-stop moves, first-fill maximum hold, Stop, loss or deadline trigger closure immediately. A working entry remainder is cancelled. Fresh-bid limit exits may remain working or fill partially. Flat completion requires matching terminal orders, trades and net positions.

## Package ownership

| Workspace | Responsibility |
| --- | --- |
| `apps/web` | Config, provider composition, production supervision, HTTP/UI, preflight and CLI |
| `apps/dev-server`, `packages/dev-source` | Local CSV fixtures and cancellable NDJSON stream |
| `packages/contracts` | Market data and broker order contracts |
| `packages/index-engine`, `packages/options` | Shared range reversal and Dev quote-selector state machine |
| `packages/kite` | Supported login, SDK feed isolation, master and quote normalization, order adapter, broker evidence verification |
| `packages/trading-core` | Session policy, holding exits, live SQLite journal and writer lock, offline XState execution/recovery model |

The broker owns order and trade truth. The append-only SQLite journal records the operator session, strategy decisions, claims and verified results. The browser displays a ten-message window. Dev's CSV evaluation uses a separate quote selector with fixture Greeks. Offline model tests and live-service tests exercise their respective entry points. Host configuration and operations are in the [operator runbook](../README.md).
