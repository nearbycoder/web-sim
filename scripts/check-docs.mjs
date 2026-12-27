#!/usr/bin/env node
// Validate local documentation links and keep the agent reference in sync with
// the protocol command table. Exit 0 only when every check passes.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commands } from '../agent/protocol.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nativeChecker = resolve(root, 'dist/blood/docs-checker');
if (process.env.WEB_SIM_NO_NATIVE !== '1' && existsSync(nativeChecker)) {
  const delegated = spawnSync(nativeChecker, [], { cwd: root, stdio: 'inherit' });
  if (!delegated.error && typeof delegated.status === 'number') {
    process.exit(delegated.status);
  }
}
const docsDir = resolve(root, 'docs');
const docFiles = [
  'README.md',
  ...readdirSync(docsDir)
    .filter(name => name.endsWith('.md'))
    .sort()
    .map(name => 'docs/' + name),
];

function blankFences(text) {
  // Keep newlines so diagnostic line numbers stay accurate.
  return text.replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm, match =>
    match.replace(/[^\n]/g, ' '));
}

const INLINE_LINK = /!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE_LINK = /^[ \t]*\[[^\]]+\]:[ \t]*(?:<([^>]+)>|(\S+))/gm;

function localLinks(text) {
  const source = blankFences(text);
  const found = [];
  for (const pattern of [INLINE_LINK, REFERENCE_LINK]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const raw = (match[1] ?? match[2] ?? '').trim();
      if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
      const line = source.slice(0, match.index).split('\n').length;
      const target = raw.split('#')[0].split('?')[0];
      if (!target) continue;
      let decoded = target;
      try { decoded = decodeURIComponent(target); } catch { /* Keep the literal path. */ }
      found.push({ raw, target: decoded, line });
    }
  }
  return found;
}

const diagnostics = [];
let linkCount = 0;

for (const file of docFiles) {
  const absolute = resolve(root, file);
  if (!existsSync(absolute)) {
    diagnostics.push(`${file}: file is missing`);
    continue;
  }
  const text = readFileSync(absolute, 'utf8');
  for (const link of localLinks(text)) {
    linkCount++;
    const destination = resolve(dirname(absolute), link.target);
    if (!existsSync(destination)) {
      diagnostics.push(`${file}:${link.line} broken relative link "${link.raw}" -> ${relative(root, destination)}`);
    }
  }
}

const commandNames = Object.keys(commands);
const agentRefFile = 'docs/agent-reference.md';
const agentRefPath = resolve(root, agentRefFile);
if (!existsSync(agentRefPath)) {
  diagnostics.push(`${agentRefFile}: file is missing`);
} else {
  const reference = readFileSync(agentRefPath, 'utf8');
  for (const name of commandNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const section = new RegExp('^###[ \\t]+`' + escaped + '`(?=[ \\t]|$)', 'm');
    if (!section.test(reference)) {
      diagnostics.push(`${agentRefFile}: missing command section "### \`${name}\`" for agent/protocol.mjs command "${name}"`);
    }
  }
}

if (diagnostics.length) {
  console.error(`Documentation check failed with ${diagnostics.length} issue${diagnostics.length === 1 ? '' : 's'}:`);
  for (const issue of diagnostics) console.error('  - ' + issue);
  process.exitCode = 1;
} else {
  console.log(`Checked ${docFiles.length} Markdown files and ${linkCount} relative links.`);
  console.log(`Verified ${commandNames.length} agent/protocol.mjs commands in ${agentRefFile}.`);
}
