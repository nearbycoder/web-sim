# Choose a device from the CLI or MCP

Start Web Sim with `npm run dev`. Run the CLI from the checkout, or configure `node /absolute/path/to/web-sim/agent/mcp.mjs` as an MCP stdio server. Set the same `PORT` on both processes if you changed the default port of 4173. The agent uses a private Unix socket. Keep access restricted to trusted clients.

## Find compatible profiles

```sh
node agent/cli.mjs apps
node agent/cli.mjs devices --app thumb
node agent/cli.mjs devices fold --app thumb --os android
node agent/cli.mjs devices --os ios
```

Use a build ID returned by `apps`. Each build includes a `platforms` array containing the operating systems supported by its runtime. The separate `targets` field describes build artifacts. For example, a Kotlin/Wasm build can have a `compose` target and an `android` platform.

| Runtime | Supported device profiles |
| --- | --- |
| IPA or Swift | iOS phones, foldables and tablets |
| Compose | Android phones, foldables and tablets |
| Portable Unity web release | iOS and Android unless the publisher restricts the build |

The optional `--app`, `--os` and search filters intersect. An empty array means no profile matches every filter. The device list includes logical layout size, app render pixels and, on foldables, the unfolded dimensions. An eligible profile still depends on the guest APIs implemented by the runtime.

## Start a build

```sh
node agent/cli.mjs open thumb
node agent/cli.mjs sessions
node agent/cli.mjs wait --session "$SESSION" --app thumb
node agent/cli.mjs launch thumb pixel-tablet --session "$SESSION"
node agent/cli.mjs inspect --session "$SESSION"
```

Replace `thumb` with an installed build and set `SESSION` to the ID returned by `open` or `sessions`. Include the ID when multiple tabs are connected. `open` starts a fresh, disposable Chrome profile. Without a device, it picks a compatible default. `launch` uses the selected tab, preserves its current model when compatible and changes models when needed. An explicit incompatible app and model pair returns an error. Use `wait` after selecting an app to check that its framebuffer is ready.

## Add a development IPA

```sh
node agent/cli.mjs install /path/to/Example.ipa
node agent/cli.mjs install /path/to/Example.ipa --launch --session "$SESSION"
```

The first command imports the unencrypted ARM64 development build into the local server library. With one connected tab, it refreshes that tab's iOS catalog while leaving its foreground selection alone. With no connected tab, use `open` next. With several tabs, supply a session ID. The second command also selects the build and switches to an iOS profile when necessary. A failed tab update can leave the server library import in place. The error message indicates when this happened.

## MCP equivalents

| Tool | Example arguments |
| --- | --- |
| `sim_apps` | `{}` |
| `sim_devices` | `{"app":"thumb","os":"android","search":"fold"}` |
| `sim_open` | `{"app":"thumb","device":"pixel-fold","fold":"open"}` |
| `sim_launch` | `{"app":"thumb","session":"abc123"}` |
| `sim_install` | `{"path":"/path/to/Example.ipa","launch":true,"session":"abc123"}` |
| `sim_wait` | `{"session":"abc123","app":"thumb"}` |

Use the session ID and app ID from the actual responses. Paths for `sim_install` refer to files on the machine running the MCP process. The browser receives the installed app ID, never the local file path.

## Verification

```sh
node --test tests/agent-platforms.test.mjs tests/install.test.mjs
```

The first test exercises managed tab selection using a process that echoes its launch parameters over the control socket. With Clang and ld64.lld available, the installation test starts a separate loopback server, imports a locally compiled development IPA, and checks the CLI and MCP against isolated tab fixtures. The tests leave existing browser sessions untouched.
