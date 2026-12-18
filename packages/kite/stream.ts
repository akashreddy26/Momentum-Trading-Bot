import { Worker } from 'node:worker_threads';
import type { Tick, Ticker } from 'kiteconnect';
import { Observable, share } from 'rxjs';
export type FeedEvent = {kind:'ticks'; received:number; ticks:readonly Tick[]} | {kind:'order'; value:unknown} | {kind:'connected'|'gap'};

export function tickerEvents(tokens:readonly number[], create:()=>Ticker):Observable<FeedEvent> {
  const ids=[...new Set(tokens)];
  if(!ids.length || ids.length>3000 || ids.some(n=>!Number.isSafeInteger(n)||n<=0)) throw Error('Invalid ticker subscriptions');
  return new Observable<FeedEvent>(subscriber=>{
    const ticker=create();
    ticker.on('connect',()=>{if(subscriber.closed)return; ticker.subscribe(ids);ticker.setMode(ticker.modeFull,ids);subscriber.next({kind:'connected'});});
    ticker.on('ticks',(ticks:Tick[])=>subscriber.next({kind:'ticks',received:Date.now(),ticks}));
    ticker.on('order_update',(value:unknown)=>subscriber.next({kind:'order',value}));
    for(const name of ['disconnect','error','close'] as const){
      const gap=()=>subscriber.next({kind:'gap'});
      if(name==='disconnect')ticker.on('disconnect',gap);else if(name==='error')ticker.on('error',gap);else ticker.on('close',gap);
    }
    ticker.on('noreconnect',()=>subscriber.error(Error('Ticker reconnect exhausted')));
    ticker.connect();return ()=>{ticker.autoReconnect(false);ticker.disconnect();};
  }).pipe(share());
}
// The SDK owns module-global listeners and can exit on reconnect exhaustion.
// One worker per shared feed bounds their lifetime to the session.
export function sdkTicker(key: string, access: string, tokens: readonly number[]): Observable<FeedEvent> {
  return new Observable<FeedEvent>(subscriber => {
    const worker = new Worker(new URL('./ticker-worker.ts', import.meta.url), {workerData: {key, access, tokens}});
    worker.on('message', (event: FeedEvent) => subscriber.next(event));
    worker.on('error', () => subscriber.error(Error('Kite feed worker failed')));
    worker.on('exit', () => subscriber.error(Error('Kite feed worker stopped')));
    return () => { void worker.terminate(); };
  }).pipe(share());
}
