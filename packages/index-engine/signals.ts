import { distinctUntilChanged, filter, map, scan, type Observable } from 'rxjs';
import { reversal } from './reversal.ts';
import type { UnderlyingBar,MarketEvent,Signal } from '@tommy/contracts';

export function indexSignals(source:Observable<MarketEvent>,index:string):Observable<Signal> {
  return source.pipe(filter(e=>e.kind==='gap'||(e.kind==='bar'&&e.bar.index===index)),
    scan((bars:UnderlyingBar[],e)=>{
      if(e.kind!=='bar')return []; const b=e.bar,prior=bars.at(-1);
      if(prior&&b.end<=prior.end)return bars;
      return [...(prior&&b.end-prior.end!==60000?[]:bars.slice(-20)),b];
    },[]),distinctUntilChanged(),map(bars=>{const b=bars.at(-1);if(!b)return null;
      const right=reversal(bars,b.end);return right?{right,index,at:b.end,spot:b.close}:null;}),filter((s):s is Signal=>s!==null));
}