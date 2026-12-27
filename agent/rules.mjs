import makeAgent from '../runtime/wasm/agent.mjs'
import makeAgentRules from '../runtime/wasm/agent-rules-core.mjs'

const rules = makeAgentRules({})
const agent = makeAgent({})
for (const name of Object.keys(rules)) {
  if (typeof rules[name] === 'function') agent[name] = rules[name]
}

export { agent, rules }
export const agentRules = rules
