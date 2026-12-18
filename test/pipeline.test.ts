import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {from,filter,firstValueFrom,timeout,Subject} from 'rxjs';
import {csvServer} from '../apps/dev-server/main.ts';
import {csvClient} from '@tommy/dev-source/client';
import {ObservationSession,DevIntentLog} from '../apps/web/session.ts';
import {rows} from '@tommy/dev-source/csv';
import {select} from '@tommy/options/select';
import type {FeedEvent} from '@tommy/kite/stream';
import {indexSource} from '@tommy/kite/data';
const csv=fileURLToPath(new URL('../deploy/sample.csv',import.meta.url));
test('CSV HTTP → index signal → validated option → exactly one local intent',async t=>{
  const server=csvServer(csv,0).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(done=>server.close(()=>done())));const addr=server.address();assert(addr&&typeof addr==='object');
  const log=new DevIntentLog(),session=new ObservationSession(csvClient(addr.port),'NIFTY',2500000,log);
  const done=firstValueFrom(session.view.pipe(filter(s=>s.message==='Source complete'),timeout(5000)));
  session.start();await done;
  assert.equal(session.view.value.events,22);assert.equal(session.view.value.intents,1);
  assert.equal(log.entries[0]?.side,'BUY');
});
test('options alone cannot authorize an intent; budget, direction, theta and quote age veto',async()=>{
  for await(const e of rows(csv)){if(e.kind!=='option')continue;const session=new ObservationSession({events$:from([e,e])},'NIFTY',2500000,new DevIntentLog());session.start();
    assert.equal(session.view.value.intents,0);const q=e.quote,s={index:q.index,spot:q.strike,right:q.right,at:q.at};
    assert.equal(select(s,[q],1,q.at),undefined);assert.equal(select({...s,right:'PUT'},[q],2500000,q.at),undefined);
    assert.equal(select(s,[{...q,thetaDaily:-q.ask}],2500000,q.at),undefined);assert.equal(select(s,[q],2500000,q.at+3000),undefined);
  }
});
test('SDK index ticks close one completed bar, ignore unrelated ticks and reset on disconnect',()=>{
  const feed=new Subject<FeedEvent>();const seen:string[]=[];indexSource(feed,'NIFTY',42).events$.subscribe(e=>seen.push(e.kind));
  for(const [at,token] of [[60000,42],[119999,43],[120000,42]] as const)feed.next({kind:'ticks',received:at,ticks:[{instrument_token:token,tradable:false,mode:'full',last_price:100,ohlc:{high:100,low:100,open:100,close:100},change:0,exchange_timestamp:new Date(at)}]});
  feed.next({kind:'gap'});assert.deepEqual(seen,['bar','gap']);
});
