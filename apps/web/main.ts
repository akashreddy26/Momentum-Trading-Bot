import { loadFile } from './config.ts';
import { createServices, parseConfig } from './services.ts';
import { consoleServer } from './server.ts';

const config = parseConfig(loadFile(process.argv[2]));
const port = Number(process.env.TOMMY_PORT ?? '4173');
const secret = process.env.TOMMY_OPERATOR_TOKEN ?? '';
const services = await createServices(config, secret, undefined, ()=>parseConfig(loadFile(process.argv[2],false)));
const server = consoleServer(services, secret);
server.listen(port, '127.0.0.1', () => console.log(`${config.mode} console listening on http://127.0.0.1:${port}`));
let quitting=false;
for (const signal of ['SIGINT','SIGTERM'] as const) process.on(signal,async()=>{
  if(quitting)return;
  quitting=true;
  try {await services.shutdown();} finally {server.close();}
});
