import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { createServices } from './services.ts';

const pages = [
  ['/', ['text/html', 'index.html']],
  ['/client.js', ['text/javascript', 'client.js']],
  ['/console.css', ['text/css', 'console.css']]
] as const;
const assets = new Map<string, {type: string; body: Buffer}>(pages.map(([route, [type, file]]) =>
  [route, {type, body: readFileSync(new URL(file, import.meta.url))}]));

const digest = (value: string) => createHash('sha256').update(value).digest();

export function consoleServer(services: Awaited<ReturnType<typeof createServices>>, secret: string) {
  const expected = digest(`Bearer ${secret}`);
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const asset = assets.get(req.url ?? '');
    if (req.method === 'GET' && asset) {
      res.writeHead(200, {'Content-Type': asset.type + '; charset=utf-8'}).end(asset.body);
      return;
    }
    if (secret.length < 24) {
      res.writeHead(503).end('Configure TOMMY_OPERATOR_TOKEN (at least 24 characters)');
      return;
    }
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
      res.writeHead(401).end('Enter operator token');
      return;
    }
    if (req.method === 'GET' && req.url === '/status') {
      res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(services.status()));
      return;
    }
    if (req.method === 'POST' && (req.url === '/start' || req.url === '/stop')) {
      if (req.headers.origin !== `http://127.0.0.1:${req.socket.localPort}` || (req.url==='/start' && !services.status().enabled)) {
        res.writeHead(403).end('Control blocked');
        return;
      }
      try {
        if (req.url === '/start') {
          const proof=req.headers['x-tommy-confirmation'];
          if(!services.start(typeof proof==='string'?proof:undefined)){res.writeHead(409).end('Refresh status and confirm Start');return;}
        } else services.stop();
      } catch {res.writeHead(503).end('Command failed. Check console and broker state.');return;}
      res.writeHead(204).end();
      return;
    }
    res.writeHead(404).end();
  });
}
