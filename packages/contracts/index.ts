import type { Observable } from 'rxjs';
export type Bar = Readonly<{end:number; high:number; low:number; close:number}>;
export type UnderlyingBar = Bar & {index:string};
export type Signal = {index:string; at:number; spot:number; right:'CALL'|'PUT'};
export type ContractQuote = {index:string; token:number; right:Signal['right']; strike:number; step:number; at:number; expiry:number;
  bid:number; ask:number; lot:number; askSize:number; delta:number; thetaDaily:number; vegaPoint:number};
export type MarketEvent = {kind:'bar'; bar:UnderlyingBar} | {kind:'option'; quote:ContractQuote} | {kind:'gap'};
export interface MarketSource { readonly events$:Observable<MarketEvent> }
export type Limit = Readonly<{exchange:'NFO'|'BFO';symbol:string;side:'BUY'|'SELL';units:number;limitPaise:number;tickPaise:number;lot:number;tag:string}>;
export interface OrderPort {place(order:Limit):Promise<{orderId:string}>;cancel(id:string):Promise<{orderId:string}>}