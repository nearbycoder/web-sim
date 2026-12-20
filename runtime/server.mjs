import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { WebSocketServer } from 'ws';
import { androidSession, closeDevice, deviceInfo, referenceRoute } from './android.mjs';
import { control } from './control.mjs';
import { installBuild, installedBuilds, refreshInstalledIcons, iosRoot, androidRoot } from './install.mjs';
import { publicIssuers } from './android/issuers.mjs';
import { httpGateway } from './http.mjs';
import { network, networkCall, networkValue } from './http-protocol.mjs';

const root = resolve('public'), rootPrefix = root + sep;
const port = Number(process.env.PORT || 4173);
const guestHTTP = httpGateway({port});
const resolver = { resolve: path => resolve(root, path) };
async function manifest(reference = false) {
  const [device, builds] = await Promise.all([reference ? deviceInfo() : null, installedBuilds()]);
  return { device, builds };
}

const server = createServer(async (req, res) => {
  try {
    const mode = networkCall((r, s) => network.server_prepare(r, s, port), req, res);
    if (mode === 1) return guestHTTP(req, res);
    if (mode) return res.writeHead(mode).end();
    const url = new URL(req.url, 'http://localhost');
    const route = networkValue(network.server_route, req, res, url, decodeURIComponent(url.pathname), rootPrefix, resolver);
    if (route.status) return res.writeHead(route.status).end();
    if (route.kind === 'builds') {
      const body = await manifest(route.reference);
      return res.writeHead(200, { 'Content-Type': route.type, 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
    }
    if (route.kind === 'issuers') {
      const list = publicIssuers();
      if (!list) return res.writeHead(204).end();
      return res.writeHead(200, { 'Content-Type': route.type }).end(req.method === 'HEAD' ? undefined : JSON.stringify(list));
    }
    const file = route.kind === 'app' ? resolve(route.os === 'ios' ? iosRoot : androidRoot, route.id, route.resource) : route.file;
    const data = await stat(file);
    if (!data.isFile()) return res.writeHead(404).end();
    if (route.kind === 'app') {
      res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Length': data.size, 'Content-Type': route.type });
    } else if (networkCall((r, s, e) => network.server_static(r, s, e, data.size, Math.floor(data.mtimeMs)), req, res, extname(file)) === 304) {
      return res.writeHead(304).end();
    }
    if (req.method === 'HEAD') return res.end();
    pipeline(createReadStream(file), res, () => {});
  } catch (error) {
    const status = network.server_error_status(String(error.code || ''), error instanceof URIError);
    if (status === 500) console.warn(error.message);
    res.writeHead(status).end();
  }
});

const agent = control(port, manifest, installBuild);
const ws = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
server.on('upgrade', (req, socket, head) => {
  if (!networkCall(r => network.is_local(r, port, true), req)) return socket.destroy();
  if (req.url === '/control') return agent.upgrade(req, socket, head);
  const abort = () => socket.destroy();
  socket.once('error', abort);
  referenceRoute(req.url).then(id => {
    socket.off('error', abort);
    if (!id || socket.destroyed) return socket.destroy();
    ws.handleUpgrade(req, socket, head, client => {
      client.on('error', () => {});
      androidSession(client, id).catch(() => client.close(1011, 'Device unavailable.'));
    });
  }).catch(abort);
});
await refreshInstalledIcons().catch(() => console.warn('Could not refresh Android launcher icons.'));
server.listen(port, '127.0.0.1', async () => {
  await agent.listen();
  console.log('Web Sim is listening on http://127.0.0.1:' + port);
});
const shutdown = () => { agent.close(); closeDevice(); server.close(); server.closeAllConnections(); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
