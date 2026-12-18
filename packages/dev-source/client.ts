import {Observable,share} from 'rxjs';
import type {MarketEvent,MarketSource} from '@tommy/contracts';
export function csvClient(port=4180):MarketSource {
  return {events$:new Observable<MarketEvent>(s=>{const ac=new AbortController();
    void (async()=>{const response=await fetch(`http://127.0.0.1:${port}/events`,{signal:ac.signal,redirect:'error'});
      if(!response.ok||!response.body)throw Error('CSV source unavailable');let buf='';
      for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){buf+=chunk;
        let pos;while((pos=buf.indexOf('\n'))>=0){const event=JSON.parse(buf.slice(0,pos));buf=buf.slice(pos+1);s.next(event);}
        if(buf.length>32768)throw Error('Invalid event size');}if(buf.length)throw Error('Truncated CSV stream');s.complete();
    })().catch(()=>s.error(Error('CSV stream failed')));return ()=>ac.abort();}).pipe(share())};
}
