import { parentPort, workerData } from 'node:worker_threads';
import { KiteTicker } from 'kiteconnect';
import { tickerEvents } from './stream.ts';

const port = parentPort;
if (!port) throw Error('Ticker worker requires a parent');
const {key, access, tokens} = workerData;
const feed = tickerEvents(tokens, () => new KiteTicker({
  api_key: key, access_token: access, reconnect: true, max_retry: 10, max_delay: 10
}));
feed.subscribe({
  next: event => port.postMessage(event),
  error: () => port.close()
});
