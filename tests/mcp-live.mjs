// Usage: node tests/mcp-live.mjs <session>
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';
const session = process.argv[2];
const client = new Client({name:'web-sim-test',version:'1.0.0'});
await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('agent/mcp.mjs')]}));
try {
  const {tools} = await client.listTools();
  console.log('Tools',tools.map(tool => tool.name).join(', '));
  const command = async (name,args = {}) => {
    const result = await client.callTool({name:'sim_' + name,arguments:args});
    assert.ok(!result.isError, result.content[0].text);
    return result.content;
  };
  const list = JSON.parse((await command('sessions'))[0].text);
  if (session) {
    assert.ok(list.some(item=>item.session === session));
    const status = JSON.parse((await command('status',{session}))[0].text);
    assert.equal(status.session,session);
    const shot = await command('screenshot',{session,maxWidth:360});
    const png = Buffer.from(shot[1].data,'base64');
    assert.equal(png.toString('ascii',1,4),'PNG');
    assert.equal(png.readUInt32BE(16),Math.min(status.width,360));
    console.log('MCP image verified',status.app,status.device,png.length,'bytes');
  }
} finally { await client.close(); }
