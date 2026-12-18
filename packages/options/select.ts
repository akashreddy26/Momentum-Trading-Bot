import type { ContractQuote,Signal } from '@tommy/contracts';
export function moneyness(s:Signal,q:ContractQuote) {
  if(Math.abs(s.spot-q.strike)*2<=q.step)return 'ATM';
  return (s.spot>q.strike)===(q.right==='CALL')?'ITM':'OTM';
}
// Prices and theta use paise; vega is paise per one percentage point of IV.
export function select(s:Signal, quotes:readonly ContractQuote[], budget:number,now:number) {
  if(!Number.isSafeInteger(budget)||budget<=0||now<s.at||now-s.at>5000)return undefined;
  return quotes.filter(q=>q.index===s.index&&q.right===s.right&&q.at<=now&&now-q.at<=2000&&q.expiry>now&&
    [q.strike,q.step,q.token,q.lot,q.askSize,q.bid,q.ask].every(v=>Number.isSafeInteger(v)&&v>0)&&
    q.bid<=q.ask&&q.askSize>=q.lot&&BigInt(q.ask)*BigInt(q.lot)<=BigInt(budget)&&
    (q.ask-q.bid)*400<=q.ask+q.bid&&q.delta*(q.right==='CALL'?1:-1)>=0.4&&Math.abs(q.delta)<=0.7&&
    q.thetaDaily<=0&&-q.thetaDaily<=0.1*q.ask&&q.vegaPoint>=0&&q.vegaPoint<=0.15*q.ask)
    .sort((a,b)=>a.expiry-b.expiry||Math.abs(Math.abs(a.delta)-0.55)-Math.abs(Math.abs(b.delta)-0.55)||a.token-b.token)[0];
}