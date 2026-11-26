# Anki-Partydrive (fork: 2D web client)

Its Anki Overdrive, but open source.

This is a fork of [MasterAirscrachDev/Anki-Partydrive](https://github.com/MasterAirscrachDev/Anki-Partydrive)
in which the **Unity game client has been replaced by a lightweight 2D web client** —
a browser-based, original-app-style track map with garage, scanning, races
against AI and battle mode. No Unity, no build step for the client: the page
is served by the server itself.

Original project, protocol reverse engineering, server and docs: all credit to
**MasterAirscrachDev** and contributors (see *Credits* below and upstream).

# Architecture

- **Overdrive Server** (`OverdriveServer/`, C#/.NET 8): connects to the cars
  over BLE, tracks them on a scanned map, and exposes
  - an HTTP static server on **http://localhost:7117** (the web client), and
  - a WebSocket API on **ws://localhost:7118** (message vocabulary:
    `OverdriveServer/NetDefinitions.cs`).
- **2D web client** (`OverdriveServer/ControlPanel/index.html` +
  `game.js`/`game.css`, no dependencies): garage → track scan → race setup →
  race vs AI → results, with a live top-down track map and car dots, styled
  after the original Overdrive app.
- **Diagnostics panel** (`ControlPanel/panel.html`, the upstream ControlPanel):
  the original raw server console — kept for debugging.
- **PartydriveMobileRemote** (`PartydriveMobileRemote/`, Node): phone remote
  (unchanged upstream code).

The Unity client (Assets/, Packages/, ProjectSettings/, its generated
csproj/slnx) was removed in this fork; it is recoverable from git history or
from upstream if ever needed.

# Running — no terminal needed

Double-click **`Launch Partydrive.vbs`** (or run `Create Desktop Shortcut.bat`
once to get a "Partydrive" icon on your Desktop). It starts the server
hidden, waits until it's up, and opens **http://localhost:7117** in your
browser. Run it again while running and it just opens the page.

- **`Stop Partydrive.bat`** — stops your on-track cars gracefully (over the
  WebSocket, so they don't keep driving) and then quits the server.
- **`launch-server.bat`** — the visible variant of the launcher (shows build/
  error output) for debugging.
- `launch-server.ps1` / `stop-server.ps1` — the logic the above call.

Manual path (unchanged):

```
cd OverdriveServer
../.dotnet/dotnet.exe build OverdriveServer.csproj
../.dotnet/dotnet.exe bin/Debug/net8.0-windows10.0.22621.0/OverdriveServer.dll
```

Then open **http://localhost:7117** in a browser (Bluetooth must be on for the
server; use the `-autoconnect` / `-tracking` server flags as desired, but do
**not** use `-client` — that flag was designed for the Unity client lifecycle).

## Playing

1. **Garage** — wake cars (button on the underside; the LED blinks when
   awake), press *Connect* on each as it appears. Click a car's colored dot to
   cycle its team color (its engine LED follows). Free-drive with the −/+ speed
   buttons.
2. **Scan track** — enter the number of finish lines on your track (usually 1)
   and press *Scan track*. The car drives itself around and the server learns
   the layout; the map draws itself as partial scans are published. On success
   the cars are automatically lined up on the start line.
3. **Race setup** — pick laps (3/5/10), assign one car as *You* (the rest race
   as AI), optionally enable battle mode, press *START RACE*.
4. **Race** — countdown, then:

   | key | action |
   |---|---|
   | ↑ / ↓ (or W/S) | your speed ±150 mm/s |
   | ← / → (or A/D) | hop one lane (of the four raceable lanes) |
   | space | fire — slows the car ahead within range (battle mode) |
   | esc | end race |

   AI cars brake into learned curves and rubber-band to keep races close.
   Laps count at the start line; the results screen ranks finish times.

# Client feature notes

- Track geometry mirrors the server's own grid validation (one cell per piece,
  quarter-turns at curves), so any track the server validates renders as a
  closed loop; crisscross and jump ramps get map markers.
- Live map during scans, trust-aware car dots (delocalized cars show hollow),
  battery/charging pills, and per-car light control through the same WebSocket
  API the Unity client used.
- Known limitation: original Anki *Drive* mats (Oval/Bottleneck/Crossroads)
  are synthesized by the server as flat segment lists without shape data, so
  they render schematically. Modular Overdrive tracks (which this fork's
  author races on) render fully.

# Fork additions over the upstream public server

Ported from our (Rust) anki-drive-client, where each was discovered and
battle-tested against real cars:

- **The inbound WebSocket API actually works now.** The public server's
  `WebsocketManager` deserialized client messages case-sensitively
  (`EventType`) while broadcasting camelCase (`eventType`) — so *every*
  inbound command (connect, drive, lights, scan, lineup…) was silently
  dropped: the garage/panel UIs looked alive but the server never ran
  anything. Deserialization now uses the same case-insensitive options as
  the outbound path, and the whole API is verified live.
- **WebSocket transport replaced**: Fleck 1.2.0 failed at the frame layer on
  modern .NET (handshakes completed but no frames ever flowed, browser
  connections died with "forcibly closed"). The manager is now ASP.NET Core
  WebSockets on the already-referenced shared framework (same port 7118,
  same wire protocol), with per-connection send serialization the old code
  lacked.
- **Live battery readings (msg 27)** — upstream requested battery voltage but
  discarded the response; only firmware charge *flags* were known. The server
  now decodes millivolts (also from jump-boost messages), polls every
  connected car every 10 s, exposes `batteryMillivolts` through `car_data`,
  and the web client shows a live voltage pill per car
  (< 3.5 V red, ≥ 4.1 V green — the worn-pack thresholds from our fleet).
- **Windows connection keep-alive** — `UWPBluetoothProvider` now holds a
  `GattSession.MaintainConnection` for the life of each connection. Without
  it, Windows drops unpaired LE peripherals between GATT operations (the
  "object has been closed" / cancelled-write failures we debugged for days
  in the Rust client). Connects also retry 3× — first-attempt WinRT connects
  are flaky with freshly-woken cars.
- **Offset ×10⁴ normalisation** — some Overdrive-generation firmware reports
  offset-from-road-center floats scaled by 10 000 (observed 654330.0 for a
  true 65.433 mm; other cars send plain mm). Normalised once, in the message
  parsers, so tracking, lane commands and clients all see true millimetres
  (the web client's lane-hop targeting depends on this).

# Credits

The server uses:
- Windows: UWP Bluetooth / InTheHand.BluetoothLE
- Linux: BlueZ D-Bus API
- macOS: CoreBluetooth
- Fleck for the WebSocket server, Newtonsoft.Json / System.Text.Json for payloads.

The 2D web client is plain HTML/Canvas/JS (no frameworks).

# Support the original project

Airscrach has been reverse engineering Anki Overdrive for years, for free. If
this fork is useful to you, consider supporting upstream:
[Ko-fi](https://ko-fi.com/masterairscrachdev).

# Disclaimer

This project is not affiliated with Anki, or new Anki (Digital Dream Labs /
DDL) in any way. Use of the Anki Overdrive name is for internet searchability
and is not intended to imply any affiliation with Anki or DDL.

Note on the server source: upstream states the maintained server ships from a
closed-source branch; the public server in this fork is the public source
(which the 2D client is fully built against). Upstream's note about merging it
back still applies.
