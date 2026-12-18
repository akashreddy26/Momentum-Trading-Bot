import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {rows} from '@tommy/dev-source/csv';
export function csvServer(file:string,pace:number){
  if(!Number.isSafeInteger(pace)||pace<0||pace>60000)throw Error('Invalid event pace');
  return createServer(async(req,res)=>{
    if(req.method!=='GET'||req.url!=='/events'){res.writeHead(404).end();return;}
    const ac=new AbortController();res.on('close',()=>ac.abort());
    res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
    try{for await(const event of rows(file)){if(ac.signal.aborted)break;
      if(!res.write(JSON.stringify(event)+'\n'))await once(res,'drain',{signal:ac.signal});
      if(pace)await delay(pace,undefined,{signal:ac.signal});}res.end();}catch{res.destroy();}
  });
}
if(import.meta.main){const path=process.argv[2];if(!path)throw Error('Usage: npm run dev:source -- path.csv [paceMs]');
  csvServer(path,Number(process.argv[3]??250)).listen(4180,'127.0.0.1',()=>console.log('CSV source ready on loopback port 4180'));}