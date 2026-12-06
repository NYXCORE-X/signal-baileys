# Setting up signal-cli

`@nyxcore/signal-baileys` talks to Signal through [signal-cli](https://github.com/AsamK/signal-cli), an open-source command-line client for Signal. The library starts it as a separate program and speaks to it over JSON-RPC. You do not need to learn signal-cli, but it must be installed where your bot runs.

signal-cli is licensed GPL-3.0. Because it runs as its own program, that license applies to signal-cli, not to your bot code.

## Option 1: let the library download it (Linux x86_64)

```js
import { installSignalCli } from '@nyxcore/signal-baileys'

const { path } = await installSignalCli({ dir: './data/bin' })
// then: makeSignalSocket({ engine: createSignalCliEngine({ binary: path }) })
```

This downloads the single-file Linux build from signal-cli's GitHub releases. No Java is needed. It works on most Linux servers and bot panels with a recent glibc. The NYXCORE Signal bot does this for you on first start.

## Option 2: install it yourself

- **Docker / VPS (recommended):** follow signal-cli's own install instructions. Either the single-file Linux build, or the standard build, which needs Java (JRE 25 or newer).
- **ARM servers, macOS, Windows:** use the standard build with Java.

Then tell the library where it is, either by putting it on your `PATH` as `signal-cli`, or:

```bash
export SIGNAL_CLI_PATH=/opt/signal-cli/bin/signal-cli
```

or in code: `createSignalCliEngine({ binary: '/opt/signal-cli/bin/signal-cli' })`.

## What it stores

signal-cli keeps its keys and session in `<your auth folder>/signal-cli/`. That folder is your Signal identity. Keep it on a persistent disk, keep it private, and never commit it. If you lose it you must link the device again.

## Checking your install

```js
import { signalCliVersion } from '@nyxcore/signal-baileys'
console.log(await signalCliVersion()) // e.g. "signal-cli 0.14.0"
```

## Notes

- Use a spare Signal account for bots. A linked device can read everything on that account.
- Memory: expect roughly 100 to 300 MB for signal-cli on top of your bot.
- Messages sent while the bot is offline are delivered by Signal when it reconnects.
