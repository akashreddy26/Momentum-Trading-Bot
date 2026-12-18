import { KiteConnect,type Connect } from 'kiteconnect';
import type { Limit,OrderPort } from '@tommy/contracts';
export class UncertainMutation extends Error {constructor(){super('Uncertain mutation; reconcile before further effects');}}
export class KiteOrders implements OrderPort {
  readonly api:Connect;
  constructor(key:string,access:string,timeout:number,client?:Connect){this.api=client??new KiteConnect({api_key:key,access_token:access,timeout});}
  async place(o:Limit){
    if(!['NFO','BFO'].includes(o.exchange)||!['BUY','SELL'].includes(o.side)||!/^\w+(CE|PE)$/.test(o.symbol)||!/^\w{1,20}$/.test(o.tag)||
      ![o.units,o.lot,o.tickPaise,o.limitPaise].every(v=>Number.isSafeInteger(v)&&v>0)||o.units%o.lot||o.limitPaise%o.tickPaise)throw Error('Invalid option limit');
    try{const r=await this.api.placeOrder('regular',{exchange:o.exchange,tradingsymbol:o.symbol,transaction_type:o.side,product:'MIS',order_type:'LIMIT',validity:'DAY',quantity:o.units,price:o.limitPaise/100,tag:o.tag});
      if(!/^\d+$/.test(String(r.order_id)))throw Error();return {orderId:String(r.order_id)};}catch{throw new UncertainMutation();}
  }
  async cancel(id:string){if(!/^\d+$/.test(id))throw Error('Invalid order ID');try{const r=await this.api.cancelOrder('regular',id);if(String(r.order_id)!==id)throw Error();return {orderId:id};}catch{throw new UncertainMutation();}}
  profile(){return this.api.getProfile();} async margins(){return (await this.api.getMargins()).equity;}
  orders(){return this.api.getOrders();} trades(){return this.api.getTrades();} positions(){return this.api.getPositions();} history(id:string){return this.api.getOrderHistory(id);}
}