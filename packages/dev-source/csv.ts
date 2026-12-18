import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import type {MarketEvent} from '@tommy/contracts';
// Deliberately narrow CSV dialect; instrument names cannot contain commas. All prices in paise.
export const header='kind,index,time,high,low,close,token,right,strike,step,expiry,bid,ask,lot,askSize,delta,thetaDaily,vegaPoint';
export async function* rows(path:string):AsyncGenerator<MarketEvent>{
  const file=createReadStream(path,{encoding:'utf8'}),lines=createInterface({input:file,crlfDelay:Infinity});let row=0,last=0;
  try{for await(const line of lines){row++;if(row===1){if(line.replace(/^\uFEFF/,'')!==header)throw Error('CSV header mismatch');continue;}
    const c=line.split(',');const num=(i:number)=>{if(!c[i]?.trim()||!Number.isFinite(Number(c[i])))throw Error(`Invalid number at CSV row ${row}`);return Number(c[i]);};
    const index=c[1],at=num(2);if(c.length!==18||!index||!Number.isSafeInteger(at)||at<last)throw Error(`Invalid CSV row ${row}`);last=at;
    if(c[0]==='bar'){const high=num(3),low=num(4),close=num(5);if(at%60000||![high,low,close].every(Number.isSafeInteger)||low<=0||close<low||close>high)throw Error('Invalid OHLC');yield {kind:'bar',bar:{index,end:at,high,low,close}};}
    else if(c[0]==='option'&&(c[7]==='CALL'||c[7]==='PUT'))yield {kind:'option',quote:{index,at,token:num(6),right:c[7],strike:num(8),step:num(9),expiry:num(10),bid:num(11),ask:num(12),lot:num(13),askSize:num(14),delta:num(15),thetaDaily:num(16),vegaPoint:num(17)}};
    else throw Error(`Invalid event at CSV row ${row}`);
  }if(row<2)throw Error('Empty CSV');}finally{lines.close();file.destroy();}
}