#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { run } from './client.mjs';
import { commands } from './protocol.mjs';

const server = new McpServer({name:'web-sim',version:'0.1.0'}, {
  instructions:'Use sessions to find the running Web Sim tab. Use install with a local development IPA path to add a build. If no tab is open, use open with a build and device. Call wait before inspecting the first frame. Coordinates exclude the bezel and start at the top left. Use inspect for accessible views or screenshot for Unity games.',
});
for (const [name, {description,schema,read}] of Object.entries(commands)) {
  server.registerTool('sim_' + name, {
    description,inputSchema:schema,
    annotations:{readOnlyHint:read,destructiveHint:name === 'close' || name === 'restart' || name === 'install',openWorldHint:false},
  }, async (args, {signal}) => {
    try {
      const result = await run(name,args,{signal});
      const content = [];
      if (name === 'screenshot') {
        content.push({type:'image',data:result.png,mimeType:'image/png'});
        delete result.png;
      }
      content.unshift({type:'text',text:JSON.stringify(result)});
      return {content};
    } catch (error) {
      return {isError:true,content:[{type:'text',text:error.message}]};
    }
  });
}
await server.connect(new StdioServerTransport());
