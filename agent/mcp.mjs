#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { deliver } from './client.mjs';
import { agent } from './rules.mjs';
import { commands } from './protocol.mjs';
import manifest from '../package.json' with {type:'json'};

const server = new McpServer({name:agent.mcp_name(),version:manifest.version},{instructions:agent.mcp_instructions()});
for (const [name, {description,schema,read}] of Object.entries(commands)) {
  server.registerTool(agent.mcp_prefix() + name, {
    description,inputSchema:schema,
    annotations:{readOnlyHint:read,destructiveHint:agent.changes_session(name),openWorldHint:false},
  }, async (args, {signal}) => {
    try {
      const {result,image} = await deliver(name,args,{signal,mcp:true});
      const content = [{type:'text',text:JSON.stringify(result)},...(image ? [image] : [])];
      return {content};
    } catch (error) { return {isError:true,content:[{type:'text',text:error.message}]}; }
  });
}
await server.connect(new StdioServerTransport());
