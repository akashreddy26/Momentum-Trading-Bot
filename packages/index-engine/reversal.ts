// Research signal v1: exactly 21 completed one-minute index bars. No look-ahead.
// Price units are integer paise of index points. No broker access or side effects.
export type Bar = Readonly<{end:number; high:number; low:number; close:number}>;
export function reversal(bars:readonly Bar[], now:number): 'CALL'|'PUT'|null {
  if (bars.length!==21 || !Number.isSafeInteger(now)) return null;
  for(let i=0;i<bars.length;i++) {
    const b=bars[i]!;
    if (![b.end,b.high,b.low,b.close].every(Number.isSafeInteger) || b.low<=0 || b.low>b.close || b.close>b.high ||
      b.end%60000!==0 || b.end>now || (i>0 && b.end-bars[i-1]!.end!==60000)) return null;
  }
  const last=bars[20]!, prev=bars[19]!, history=bars.slice(0,20);
  if (now-last.end>5000) return null;
  const hi=Math.max(...history.map(b=>b.high)), lo=Math.min(...history.map(b=>b.low)), width=BigInt(hi-lo);
  const travel=history.slice(1).reduce((sum,b,i)=>sum+BigInt(Math.abs(b.close-history[i]!.close)),0n);
  // Reject a one-way or flat tape. At most 30% of path travelled may be net drift.
  if (!width || !travel || BigInt(Math.abs(prev.close-history[0]!.close))*10n>travel*3n) return null;
  if (last.close>=hi || last.close<=lo) return null; // not a breakout strategy
  const touchLow=BigInt(prev.low-lo)*10n<=width, touchHigh=BigInt(hi-prev.high)*10n<=width;
  if (touchLow===touchHigh) return null; // ambiguous wide reversal candle
  const delta=BigInt(last.close-prev.close);
  if (touchLow && delta*10n>=width) return 'CALL';
  if (touchHigh && -delta*10n>=width) return 'PUT';
  return null;
}