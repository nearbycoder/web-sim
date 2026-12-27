# Web Sim Studio agent

Start Studio and open `http://localhost:4180`. Enable agent access in the
specific tab you want to share. Turning access off or closing that tab
disconnects it. Local processes running under your account can read and edit
that tab's project and control its preview while access is enabled.

## CLI

Run these commands from the repository root with Node 22.14 or newer.

```sh
node studio/agent/cli.mjs tabs
node studio/agent/cli.mjs files
node studio/agent/cli.mjs read ios/App.m
node studio/agent/cli.mjs write ios/App.m --expected "$SHA256" < edited.m
node studio/agent/cli.mjs run ios
node studio/agent/cli.mjs inspect
node studio/agent/cli.mjs tap "Save"
node studio/agent/cli.mjs tap 130 245.5
node studio/agent/cli.mjs type "Hello"
node studio/agent/cli.mjs screenshot --out preview.png
```

Use a path from `files` and set `SHA256` to the `sha256` returned by `read`.
Writes replace an existing file with up to 256 KiB of UTF-8 text. After a
conflict, read again and reconcile edits. Tap coordinates are device logical
points. Screenshots return JSON with PNG `base64` unless `--out` names a new
file. `status`, `events` and `restart` take no arguments.

With multiple enabled tabs, pass `--tab ID` from `tabs` to each command.
IDs expire on disconnect. Use `--port` and `--state-dir` for a custom server.

## MCP over stdio

Configure the client to launch `node` with the absolute path to
`studio/agent/mcp.mjs` as its argument. Both clients accept `STUDIO_PORT`
and `STUDIO_AGENT_DIR`. Defaults are port 4180 and the repository's
`.work/studio/agent-4180` directory. No token goes in the client config.

Tool names have the `studio_` prefix. Call `studio_tabs`, then use the
optional `tab` argument to select an ID. For example, call `studio_read`
with `{"path":"ios/App.m"}`, then `studio_write` with `path`, `text` and
`expected`. `studio_screenshot` returns an MCP image block. Allow up to
three minutes for `studio_run` with `platform` set to `ios` or `android`.
Other tab requests time out after 15 seconds. A timeout can leave an
already dispatched action running, so check status before retrying.

## Server integration

Call `agentBridge({port, stateDir})` once per loopback Studio server.
Forward Host-checked upgrades to `upgrade(req, socket, head)` and call
`close()` during shutdown. Keep the private state directory outside served
files. The bridge creates a mode-0600 `connection.json` containing the port,
process ID and a fresh 32-byte token. Only originless local WebSocket clients
with that bearer token can use `/studio/agent/cli`.

The opted-in page opens `/studio/agent/browser` from the exact Studio origin,
sends `{"type":"ready","name":"Project"}` once, and answers each
`{id, method, params}` with `{id, result}` or `{id, error}`. The page must
check file existence and the expected SHA-256 digest again when applying
a write. The bridge handles tab discovery and selection locally.

Run the isolated tests with `node --test studio/test/agent.test.mjs`.
