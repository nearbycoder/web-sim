import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readFile, readdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { WebSocketServer } from 'ws';
import { androidSession, closeDevice, deviceInfo } from './android.mjs';
import { control } from './control.mjs';
import { installIPA, iosRoot } from './install.mjs';
import { httpGateway } from './http.mjs';

const root = resolve('public');
const port = Number(process.env.PORT || 4173);
const guestHTTP = httpGateway({port});
const types = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.wasm':'application/wasm',
  '.woff2':'font/woff2', '.png':'image/png', '.svg':'image/svg+xml', '.webp':'image/webp',
  '.json':'application/json', '.webmanifest':'application/manifest+json',
};
function local(req) {
  const h = req.headers.host;
  return (h === '127.0.0.1:' + port || h === 'localhost:' + port) &&
    (!req.headers.origin || req.headers.origin === 'http://' + h);
}
async function manifest(reference = false) {
  const device = reference ? await deviceInfo() : null;
  const builds = [];
  for (const id of ['traffic', 'mitts', 'thumb', 'math', 'reading']) {
    try { builds.push(JSON.parse(await readFile(resolve(root, 'builds', id, 'manifest.json'), 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const localApps=await readdir(iosRoot,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  for(const item of localApps) {
    if (!item.isDirectory() || !/^[a-z0-9-]{1,64}$/.test(item.name))continue;
    const app=JSON.parse(await readFile(resolve(iosRoot,item.name,'manifest.json'),'utf8'));
    if (app.id===item.name && app.engine==='IPA')builds.push(app);
  }
  return { device, builds };
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cache-Control','no-cache');
  try {
    if (!local(req)) return res.writeHead(403).end();
    if (req.url === '/api/http') return guestHTTP(req, res);
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(403).end();
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (pathname === '/auth/return.html') {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Frame-Options','DENY')
      res.setHeader('Content-Security-Policy',"frame-ancestors 'none'")
    }
    if (pathname === '/api/builds') {
      const body = await manifest(new URL(req.url,'http://localhost').searchParams.get('reference') === '1');
      return res.writeHead(200, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
    }
    const localApp = /^\/api\/ios\/([a-z0-9-]{1,64})\/(program|assets|icon\.png)$/.exec(pathname);
    if(localApp) {
      const [,id,resource]=localApp;
      if(req.headers['sec-fetch-site']!=='same-origin' ||
         (resource!=='icon.png' && req.headers['x-web-sim-runtime']!=='ios')) return res.writeHead(403).end();
      const path=resolve(iosRoot,id,resource);
      const data=await stat(path);
      if (!data.isFile()) return res.writeHead(404).end();
      res.writeHead(200,{'Cache-Control':'no-store','Content-Length':data.size,
        'Content-Type':resource==='program'?'application/octet-stream':resource==='assets'?types['.json']:'image/png'});
      if (req.method==='HEAD') return res.end();
      return pipeline(createReadStream(path),res,()=>{});
    }
    const file = resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''));
    if (!file.startsWith(root + sep) || pathname.includes('\0') || pathname.split('/').some(part => part.startsWith('.'))) {
      return res.writeHead(404).end();
    }
    const data = await stat(file);
    if (!data.isFile()) return res.writeHead(404).end();
    const tag = '"' + data.size + '-' + Math.floor(data.mtimeMs) + '"';
    res.setHeader('ETag', tag);
    if (req.headers['if-none-match'] === tag) return res.writeHead(304).end();
    const type = types[extname(file)] || 'application/octet-stream';
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', data.size);
    if (req.method === 'HEAD') return res.end();
    pipeline(createReadStream(file), res, () => {});
  } catch (error) {
    const status = error.code === 'ENOENT' ? 404 : error instanceof URIError ? 400 : 500;
    if (status === 500) console.warn(error.message);
    res.writeHead(status).end();
  }
});

const agent = control(port, manifest, installIPA);
const ws = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
server.on('upgrade', (req, socket, head) => {
  if (!local(req) || !req.headers.origin) return socket.destroy();
  if (req.url === '/control') return agent.upgrade(req,socket,head);
  const match = /^\/android\/(traffic|mitts)$/.exec(req.url);
  if (!match) return socket.destroy();
  ws.handleUpgrade(req, socket, head, client => {
    client.on('error', () => {});
    androidSession(client, match[1]).catch(() => client.close(1011, 'Device unavailable.'));
  });
});
server.listen(port, '127.0.0.1', async () => {
  await agent.listen();
  console.log('Web Sim is listening on http://127.0.0.1:' + port);
});
function shutdown() {
  agent.close();
  closeDevice();
  server.close();
  server.closeAllConnections();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
