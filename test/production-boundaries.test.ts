import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateHolding, readPolicy } from '@tommy/trading-core/engine/policy';
import { KiteOrders, UncertainMutation } from '@tommy/kite/orders';
import { LiveKite } from '@tommy/kite/live';
import { reversal } from '@tommy/index-engine/reversal';

const raw = JSON.parse(readFileSync(new URL('../deploy/config.example.json',import.meta.url),'utf8')).policy;
const p = readPolicy(raw), h = {now:1000,firstFillMs:500,units:10,entryNotionalPaise:100000n,bidPaise:10000,sessionNetPaise:0n,targetSince:null,stop:false,flatten:false};
test('P1 exact session INR and timing validation',()=>{
  assert.equal(readPolicy({...raw,maxCapitalINR:'1000.01'}).capitalPaise,100001);
  for(const patch of [{maxSessionLossINR:'25000.01'},{maxCapitalINR:'1e6'},{maxCapitalINR:25000},{maxHoldMs:0},{ackTimeoutMs:raw.entryTimeoutMs},{targetConfirmMs:raw.maxHoldMs},{unknown:true}]) assert.throws(()=>readPolicy({...raw,...patch}));
});
test('P2 target confirmation, gaps and repeated packets',()=>{
  const evalAt = (bidPaise:number|null,targetSince:number|null,now:number)=>evaluateHolding(p,{...h,bidPaise,targetSince,now});
  assert.equal(evalAt(10000,null,1000).reason,'hold');
  assert.deepEqual(evalAt(10400,null,1000),{reason:'confirm-target',targetSince:1000});
  assert.equal(evalAt(10400,1000,1000).reason,'confirm-target');
  assert.equal(evalAt(10400,1000,4000).reason,'profit-target');
  assert.deepEqual(evalAt(null,1000,2000),{reason:'await-fresh-bid',targetSince:null});
  assert.deepEqual(evalAt(10399,1000,2000),{reason:'hold',targetSince:null});
});
test('P3 partial fill never extends holding deadline; safety exits have priority',()=>{
  assert.equal(evaluateHolding(p,{...h,now:500+p.maxHoldMs,units:20,entryNotionalPaise:200000n,bidPaise:null}).reason,'max-hold');
  assert.equal(evaluateHolding(p,{...h,bidPaise:9800}).reason,'hard-stop');
  assert.equal(evaluateHolding(p,{...h,sessionNetPaise:-50000n}).reason,'session-loss');
  assert.equal(evaluateHolding(p,{...h,flatten:true,bidPaise:null}).reason,'flatten-deadline');
  assert.equal(evaluateHolding(p,{...h,stop:true,bidPaise:null}).reason,'operator-stop');
  assert.throws(()=>evaluateHolding(p,{...h,firstFillMs:1001}));
});
const order = {exchange:'NFO',symbol:'TEST26CE',side:'BUY',units:100,lot:50,tickPaise:5,limitPaise:10005,tag:'T123'} as const;
test('S1 range-edge momentum candidates; reject gaps, stale bars and breakout',()=>{
  const bars=Array.from({length:21},(_,i)=>({end:(i+1)*60000,low:100,high:200,close:i%2?130:170}));
  bars[19]={end:1200000,low:100,high:150,close:120};
  const now=1260000; assert.equal(reversal(bars,now),'CALL');
  const inverted=bars.map(b=>({...b,low:300-b.high,high:300-b.low,close:300-b.close})); assert.equal(reversal(inverted,now),'PUT');
  assert.equal(reversal(bars.slice(1),now),null); assert.equal(reversal(bars,now+5001),null);
  assert.equal(reversal([...bars.slice(0,20),{end:now,high:210,low:120,close:210}],now),null);
});
test('K4 SDK placement and cancel map acknowledgements without fills',async()=>{
  let placed=0,cancelled=0;
  const spy={placeOrder:async(v:string,o:{quantity:number;price:number})=>{placed++; assert.equal(v,'regular');assert.equal(o.quantity,100);assert.equal(o.price,100.05);return {order_id:'123'};},cancelOrder:async()=>{cancelled++;return {order_id:'123'};}};
  const broker=new KiteOrders('key','access',5000,spy as unknown as import('kiteconnect').Connect);
  assert.deepEqual(await broker.place(order),{orderId:'123'});assert.deepEqual(await broker.cancel('123'),{orderId:'123'});assert.equal(placed,1);assert.equal(cancelled,1);
});
test('K5 ambiguous mutation never retried; invalid order never submitted',async()=>{
  let calls=0;const fail=async()=>{calls++;throw Error('timeout');};const broker=new KiteOrders('key','access',5000,{placeOrder:fail,cancelOrder:fail} as unknown as import('kiteconnect').Connect);
  await assert.rejects(broker.place({...order,units:1}));assert.equal(calls,0);await assert.rejects(broker.place(order),UncertainMutation);assert.equal(calls,1);await assert.rejects(broker.cancel('123'),UncertainMutation);assert.equal(calls,2);
});

test('live instrument resolution and buying power use the exchange master and detailed margin response',async t=>{
  const old={...process.env};
  t.after(()=>{for(const name of ['KITE_USER_ID','KITE_API_KEY','TOMMY_STATE_DIR']){
    if(old[name]===undefined)delete process.env[name];else process.env[name]=old[name];}});
  Object.assign(process.env,{KITE_USER_ID:'TEST',KITE_API_KEY:'fixture',TOMMY_STATE_DIR:'unused'});
  const broker=new LiveKite(5000);
  const spec={symbol:'NIFTY 50',exchange:'NSE',derivatives:'NFO'} as const;
  const contract={instrument_token:'456',name:'NIFTY',segment:'NFO-OPT',instrument_type:'CE',tradingsymbol:'TEST26CE',
    exchange:'NFO',expiry:new Date('2026-12-15'),tick_size:0.05,lot_size:50,strike:25000};
  const chain=[contract,{...contract,expiry:new Date('2026-12-08')}];
  let detail='';
  Object.assign(broker.api,{
    getInstruments:async(exchange:string)=>exchange==='NSE'?[{instrument_token:'123',exchange:'NSE',segment:'INDICES',tradingsymbol:'NIFTY 50'}]:chain,
    getMargins:async()=>({equity:{enabled:true,net:26000,available:{live_balance:25000}}}),
    orderMargins:async(_orders:unknown,mode:string)=>{detail=mode;return [{total:10000,charges:{total:30}}];}
  });
  await broker.loadMarket('NIFTY',123,spec,'2026-12-10');assert.equal(broker.contracts.length,1);
  assert.deepEqual(broker.contracts[0],{token:456,exchange:'NFO',symbol:'TEST26CE',expiry:'2026-12-15',lot:50,
    right:'CALL',strike:2500000,tickPaise:5});
  assert.deepEqual(await broker.available(order),{available:2500000,required:1003000});assert.equal(detail,'full');
  await assert.rejects(broker.loadMarket('NIFTY',999,spec,'2026-12-10'),/mismatch/);
  chain.push({...contract});await assert.rejects(broker.loadMarket('NIFTY',123,spec,'2026-12-10'),/ambiguous/);
});
