# Historical audit before the live execution integration

This audit describes the earlier observation-only release. The current runtime and deployment instructions are in [the architecture](architecture.md) and [the operator runbook](../README.md). The original findings below are retained as engineering history.

Scope covers both applications, all six library packages, startup scripts, manifests, lockfile, tests, browser assets, config examples, deployment unit and operator instructions. Review used local source, installed dependencies, offline fixtures and loopback servers. No funded orders or external account credentials were used.

## Findings requiring work before funded operation

| Priority | Finding and impact | Acceptance evidence |
| --- | --- | --- |
| Blocker | The web service starts an in-memory observation session. The real Kite mutation adapter exists in `packages/kite/orders.ts`. It has no durable dispatcher or account-wide writer on the web path. Raw order updates have no reconciliation subscriber. | Inject an async executor only into eligible Prod sessions. Prove lost-ACK recovery, ownership, trade deduplication, crash safety and absence of duplicate orders through the same service the UI commands. |
| Blocker | Stop unsubscribes from the feed. Verified flatness, max-loss latching and first-fill timers run in separate core tests. Observation has no verified position or broker P&L. | Exercise Stop, loss halt and deadline against pending entries and partial fills. Verify owned positions, working orders and durable halt after restart. |
| High | The Kite adapter subscribes one configured index. It has no option chain, instrument-master resolution, actual lot/expiry verification, compatible Greeks, historical seed or account-wide three-index coordination. Following a gap the strategy requires 21 fresh bars. A first partial minute can enter the warm-up window. | Backfill completed bars using exchange time, validate contract identity and prove synchronized underlying/option freshness for each supported index. |
| High | The web app validates one budget and loss policy. It does not enforce a ten-minute wall-clock warm-up, exchange calendar/cutoffs, holdings-based sizing or account-wide buying power. A connected browser can request multiple observation sessions. | Persist an immutable session config and operator authorization with a unique durable ID. Exercise recovery with a second process and prevent duplicate live writers. |
| High | Feed processing rejects stale tick timestamps, but there is no bounded inter-thread backlog, latency budget or independent silent-feed freshness gate. Gaps can leave the UI showing Observing. | Burst, stall and reconnect tests with queue/latency measurements and explicit feed health independent of session state. |
| High | Dev retains candidate intents in process memory. The ten-row console history is only a display window. Fees, fills, held-out performance and durable real-session reports remain unavailable. | Replay captured decisions and executions from durable records, reproduce the ledger and compare costs with documented fill assumptions. |
| Medium | Preflight validates account, permissions, margin and reported flat inventory at an instant. The systemd unit is a one-shot diagnostic. The repo lacks a supervised web service, scoped backups, retention policy, restore drill and verified VPS egress. | Run a real-host restore, startup and supervised restart drill. Check egress and broker readiness on that host before live activation. |
| Medium | CSV parsing checks the input file; the NDJSON client trusts the shape of each complete local line. A malformed local producer can deliver invalid events or large complete lines. | Validate stream records at the consumer boundary and bound complete and partial frames before accepting a replacement producer. |

## Findings addressed in this migration

- Moved the five root implementation files, including SQLite recovery, into the versioned `@tommy/trading-core` workspace. Tests and preflight import exported modules. Updated the lockfile, TypeScript include list, package dependency graph and Linux preflight path.
- Consolidated the old backend and static web package into one runnable `@tommy/web` application. Config validation rejects Prod/CSV and missing or invalid Kite tokens before provider initialization. Missing credentials never cause a Prod fallback to CSV. DI supplies Dev intent recording without any broker mutation port.
- Inspected the installed Kite SDK 5.3.0 implementation. It retains ticker callbacks at module scope and its retry exhaustion path can call `process.exit(1)`. The shared RxJS wrapper now isolates each live ticker in a worker. Stop releases the subscription and a worker failure leaves the web service available.
- The browser displays the selected environment, actual broker capability, source, underlying, limits, counters and most recent ten decisions or updates. It exposes authenticated Start and Stop. A live-data source alone cannot unlock funded orders.
- The old architecture and audit described a deleted preview and obsolete source paths. The current architecture lists package ownership and the actual runtime connections.

## Verification

- `npm run typecheck`, `node --check apps/web/client.js`, `npm test` and `npm ls --workspaces --depth=1`. The suite covers three valid environment/source combinations, invalid configs, authentication, cross-origin commands, duplicate Start, teardown, ticker callbacks, subscription sharing, worker failure, CSV-to-intent processing, order transitions and SQLite recovery.
- Started both the root and workspace npm entries with an explicit Dev config. Retrieved authenticated status and browser assets on a temporary loopback port. Exercised control routes in HTTP integration tests.
- Sent a binary index tick and a text order update from a loopback WebSocket server through the installed Kite SDK. Both reached the RxJS subscribers on one physical connection.
- The npm advisory endpoint was inaccessible during this audit. The prior README reported four moderate findings and one high finding from an earlier scan. No current advisory count was verified. Live Kite connectivity, exchange behavior, dependency advisories and a real VPS deployment require external verification.
