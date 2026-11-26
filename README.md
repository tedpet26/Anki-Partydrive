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

# Running

```
cd OverdriveServer
dotnet run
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
