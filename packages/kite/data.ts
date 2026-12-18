import {Observable} from 'rxjs';
import type {MarketEvent,MarketSource,UnderlyingBar} from '@tommy/contracts';
import type {FeedEvent} from './stream.ts';
// A later dated tick closes the previous bucket. Never synthesize missing minutes.
export function indexSource(feed:Observable<FeedEvent>,index:string,token:number):MarketSource{
  return {events$:new Observable<MarketEvent>(out=>{
    let bar:UnderlyingBar|undefined, latest=-1;
    const sub=feed.subscribe({next:e=>{
      if(e.kind==='gap'){bar=undefined;latest=-1;out.next({kind:'gap'});return;}
      if(e.kind!=='ticks')return;
      for(const t of e.ticks){if(t.instrument_token!==token||!('exchange_timestamp' in t))continue;
        const at=t.exchange_timestamp?.getTime(),px=Math.round(t.last_price*100);
        if(at===undefined||!Number.isFinite(at)||at<latest||e.received-at>5000||at>e.received||!Number.isSafeInteger(px)||px<=0)continue;
        latest=at;const end=(Math.floor(at/60000)+1)*60000;
        if(bar&&bar.end!==end){if(end-bar.end===60000)out.next({kind:'bar',bar});else out.next({kind:'gap'});bar=undefined;}
        bar=bar?{...bar,high:Math.max(bar.high,px),low:Math.min(bar.low,px),close:px}:{index,end,high:px,low:px,close:px};
      }
    },error:e=>out.error(e),complete:()=>out.complete()});return ()=>sub.unsubscribe();})};
}