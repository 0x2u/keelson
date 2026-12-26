# Agents that connect out

By default, the agent calls the dashboard and keeps that one HTTPS connection open. The server opens no port, needs no certificate, and can be behind a router.

It does everything an agent the dashboard calls does. Only the direction changes.

| | A server | A computer |
|---|---|---|
| **For** | Running your services | Only building images, on a Mac or a laptop |
| **Runs as** | A systemd service | A command in a terminal |
| **When it is off** | An alarm | Normal |

The dashboard needs an [https address](../hosting.md#reaching-the-agents).

## Connecting a server with one command

Open *Servers, Add server*, press **Make the command** and run it on the server:

```bash
curl -fsSL https://<dashboard>/install | sudo sh -s -- --code <code> --name <name>
```

The code works once, for 30 minutes. The command:

1. checks that Docker is there, before it uses the code;
2. downloads the agent from your dashboard;
3. makes the server's own secrets and gives them to the dashboard, once;
4. starts the agent and waits until it stays up.

If anything fails before the end, nothing is left on the server.

**If the connection drops**, the agent tries again by itself. Your services and alerts go on. After three minutes it raises `dashboard.unreachable`.

**If you removed the server from the dashboard**, the agent stops for good. To connect it again, run `sudo keelson-agent uninstall`, then use a new code.

To update it or remove it, see [Servers](./servers.md#updating-an-agent).

## A computer that connects out: `keelson-agent connect`

Use a powerful computer to build images for small servers. It never hosts a site.

1. In *Servers, Add server, Advanced*, open **A computer that connects** and copy the command.
2. Run it on the computer. Docker must be running.
3. In a project's file, name that computer: `build: {on: <its name>}`. See [Building on another server](../build-on.md).

It works in the foreground until `Ctrl+C`. Next time, run `keelson-agent connect` alone: it remembers the dashboard.

| Option | Meaning |
|---|---|
| `--dir DIR` | Where its files are. `~/.keelson` by default. |
| `--name NAME` | Its name in the dashboard. The host name by default. |
| `--docker-socket PATH` | Where Docker is. Found by itself with Docker Desktop. |

It stops by itself if you remove it from the dashboard, or if another copy connects in its place.

### Good to know

- **Processor.** An Apple Silicon Mac builds for arm64, while most servers are amd64. The dashboard asks for the right one, and such a build is slower. Force it with `build.platform`.
- **Reaching the computer from a build.** On Docker Desktop, use `host.docker.internal`, not `127.0.0.1` or `network: host`. For example, an SSH tunnel opened on the Mac on port 5432 is `host.docker.internal:5432`.
- **Limits.** What it accepts to build is in `platform.build_limits` of its `server.yaml`.

### Start it at login

**On a Mac**, save this as `~/Library/LaunchAgents/dev.keelson.agent.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.keelson.agent</string>
  <key>ProgramArguments</key>
  <array><string>/usr/local/bin/keelson-agent</string><string>connect</string></array>
  <key>RunAtLoad</key><true/>
  <!-- restart after a crash only: a computer removed from the dashboard must stay stopped -->
  <key>KeepAlive</key><dict><key>Crashed</key><true/></dict>
  <key>StandardErrorPath</key><string>/Users/you/.keelson/agent.log</string>
</dict>
</plist>
```

Start it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.keelson.agent.plist`. Stop it with `launchctl bootout gui/$(id -u)/dev.keelson.agent`.

**On Linux**, save this as `~/.config/systemd/user/keelson-agent.service`:

```ini
[Unit]
Description=Keelson build machine
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=%h/bin/keelson-agent connect
# on-abnormal: a computer removed from the dashboard must stay stopped
Restart=on-abnormal
RestartSec=5

[Install]
WantedBy=default.target
```

Start it with `systemctl --user enable --now keelson-agent`. To start it without a login, run `loginctl enable-linger $USER`.

## Security

- The credential in `relay.json` proves which machine this is, and nothing else. The dashboard keeps only its hash.
- With that credential alone, somebody could answer in place of that machine, but not read or command another one.
- A [rotation](./servers.md#rotating-a-servers-credentials) replaces it, with the token and the deploy secret.
- Every request is signed or carries a token, exactly as over a direct connection.

## How it works

- The dashboard sends requests down the open connection, and the agent answers on it. The paths and answers are those of the [API](./api.md).
- The dashboard sends a sign of life every 15 seconds. After 45 seconds of silence, the agent connects again. It waits 1 second, then longer, 30 at most.
- 64 requests run at once at most.

| File | Holds |
|---|---|
| `relay.json` | The address of the dashboard and the credential of the machine |
| `token`, `deploy-secret` | The agent's own secrets |

They are in `/etc/keelson` on a server, in `~/.keelson` on a computer.

### A request body over the relay

A request fits in one line of 1 MiB. A bigger body, such as an image, is fetched by the agent with `GET /api/relay/request/<id>/body`, once. It is streamed and never held in memory. An agent too old for this gets a message that says to update it.
