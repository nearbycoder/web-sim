#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { deliver } from './client.mjs';
import { comparePng } from './compare.mjs';
import { agent } from './rules.mjs';
import { commands } from './protocol.mjs';
import manifest from '../package.json' with {type:'json'};

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};
const LOCATION_PRESETS = new Set(['walk', 'drive', 'run', 'city-loop']);
async function prepareArgs(name, args) {
  if (name === 'picker_respond' && args?.file && !args?.dataBase64) {
    const filePath = resolve(args.file);
    const bytes = await readFile(filePath);
    if (bytes.byteLength > 10 * 1024) {
      throw new Error('picker_respond file exceeds the 10 KiB inline control channel limit; use sample for built-in photos.');
    }
    return {
      ...args,
      file: filePath,
      fileName: args.fileName || basename(filePath),
      mimeType: args.mimeType || MIME_BY_EXT[extname(filePath).toLowerCase()] || 'application/octet-stream',
      dataBase64: bytes.toString('base64'),
    };
  }
  if (name === 'location' && typeof args?.route === 'string' && !args.stop && !args.gpx) {
    const route = args.route.trim();
    if (!LOCATION_PRESETS.has(route) && !route.startsWith('<')) {
      try {
        const gpx = await readFile(resolve(route), 'utf8');
        return { ...args, gpx };
      } catch (error) {
        if (error?.code === 'ENOENT') throw new Error(`Location GPX route file not found: ${args.route}`);
        throw error;
      }
    }
  }
  if (name === 'screenshot' && args?.compare !== undefined) {
    return {
      ...args,
      compare: resolve(args.compare),
      ...(args.diffOut !== undefined ? { diffOut: resolve(args.diffOut) } : {}),
    };
  }
  return args;
}
async function attachComparison(prepared, image, payload) {
  if (!prepared?.compare || !image) return payload;
  let baseline;
  try {
    baseline = await readFile(prepared.compare);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`Baseline screenshot not found: ${prepared.compare}`);
    throw error;
  }
  const actual = Buffer.from(image.data, 'base64');
  const diffPath = prepared.diffOut !== undefined ? resolve(prepared.diffOut) : undefined;
  const comparison = comparePng(actual, baseline, { diff: Boolean(diffPath) });
  const diffPng = comparison.diffPng;
  delete comparison.diffPng;
  if (diffPath && diffPng) {
    await mkdir(dirname(diffPath), { recursive: true });
    await writeFile(diffPath, Buffer.from(diffPng));
    comparison.diffPath = diffPath;
  }
  comparison.baseline = prepared.compare;
  return {
    ...payload,
    compare: comparison,
    diffPixels: comparison.diffPixels,
    diffPercentage: comparison.diffPercentage,
    changedBBox: comparison.changedBBox,
    ...(diffPath ? { diffPath } : {}),
  };
}

const server = new McpServer({name:agent.mcp_name(),version:manifest.version},{instructions:agent.mcp_instructions()});
for (const [name, {description,schema,read}] of Object.entries(commands)) {
  server.registerTool(agent.mcp_prefix() + agent.mcp_tool_command(name), {
    description,inputSchema:schema,
    annotations:{readOnlyHint:read,destructiveHint:agent.changes_session(name) || name === 'clear_data',openWorldHint:false},
  }, async (args, {signal}) => {
    try {
      const prepared = await prepareArgs(name, args);
      const {result,image} = await deliver(name,prepared,{signal,mcp:true});
      let payload = result;
      if (name === 'screenshot') payload = await attachComparison(prepared, image, payload);
      if (name === 'record' && result && typeof result.dataBase64 === 'string') {
        const {dataBase64, ...meta} = result;
        payload = {...meta, hasData: dataBase64.length > 0};
      }
      const content = [{type:'text',text:JSON.stringify(payload)},...(image ? [image] : [])];
      const failed = payload && typeof payload === 'object' && payload.ok === false && (name === 'assert' || name === 'batch');
      return failed ? {isError:true,content} : {content};
    } catch (error) { return {isError:true,content:[{type:'text',text:error.message}]}; }
  });
}

function resourceContents(uri, payload) {
  return {contents:[{uri:String(uri),mimeType:'application/json',text:JSON.stringify(payload)}]};
}
server.registerResource('sessions', 'web-sim://sessions', {
  title:'Web Sim sessions',
  description:'Connected Web Sim tabs with session IDs, apps and device profiles.',
  mimeType:'application/json',
}, async (uri, {signal}) => {
  const {result} = await deliver('sessions', {}, {signal});
  return resourceContents(uri, result);
});
server.registerResource('devices', 'web-sim://devices', {
  title:'Web Sim devices',
  description:'Available device display profiles and dimensions.',
  mimeType:'application/json',
}, async (uri, {signal}) => {
  const {result} = await deliver('devices', {}, {signal});
  return resourceContents(uri, result);
});
server.registerResource('active-tree', 'web-sim://active/tree', {
  title:'Active Web Sim view tree',
  description:'Live accessibility inspection of the active session including the view hierarchy tree and bounds diagnostics.',
  mimeType:'application/json',
}, async (uri, {signal}) => {
  let session = process.env.WEB_SIM_SESSION;
  if (!session) {
    const {result: sessions} = await deliver('sessions', {}, {signal});
    if (!Array.isArray(sessions) || sessions.length === 0) throw new Error('No connected tabs. Open Web Sim or use open.');
    if (sessions.length > 1) throw new Error('Specify WEB_SIM_SESSION to choose a tab for web-sim://active/tree.');
    session = sessions[0]?.session;
  }
  const {result} = await deliver('inspect', {session,tree:true,bounds:true}, {signal});
  return resourceContents(uri, {session, ...result});
});
await server.connect(new StdioServerTransport());
