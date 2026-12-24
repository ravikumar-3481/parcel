# Parcel

**Files, across the room.** Parcel is a tiny local file-sharing server for your laptop and phone. Start it on the laptop, open the address on both devices, and anything you drop on one screen lands on the other — straight over the Wi-Fi you already share. No cloud, no accounts, no cables.

## Quick start

You need [Node.js](https://nodejs.org/) 20 or newer on the laptop.

```powershell
cd D:\projects\parcel
npm install
npm start
```

The terminal prints two addresses (and a QR code you can scan with your phone camera):

```
  On this laptop   http://localhost:3000
  On your phone    http://192.168.1.24:3000
```

1. Open the **laptop address** in your laptop browser.
2. Put your phone on the **same Wi-Fi** and scan the QR code in the terminal — or with the code in the page's "Bring in another device" card — or type the **phone address** into the phone browser.
3. Drop files on either screen. They show up on both devices right away.

Keep the terminal window open while sharing. Press `Ctrl+C` to stop — files stay saved in the `data/` folder for next time.

## What you get

- **Two-way transfers** — upload from the laptop, the phone, or both at once; every open device sees the change instantly.
- **Live room list** — see which devices are connected and rename yours so the others know who sent what.
- **Photo & file previews** — tap an image, video, audio clip, PDF, or text/markdown/CSV/JSON file to preview it in place; everything else downloads in one click.
- **Upload queue** — progress for each file, cancel mid-transfer, and retry if the Wi-Fi hiccups.
- **Search and filters** — find files by name or narrow the shelf to Images, Docs, Media, or Other.
- **Drag and drop anywhere** — drop files on the page (desktop) or tap the drop zone (phone).
- **Duplicate names are kept** — sending `report.pdf` again saves it as `report (2).pdf`; nothing gets overwritten.
- **Survives restarts** — the file list and files are stored under `data/` and restored on the next launch.
- **No internet needed** — fonts, icons and scripts are all served by the laptop itself.

## If your phone can't connect

- Make sure both devices are on the **same Wi-Fi** (not one on Wi-Fi and one on mobile data, and not a "Guest" network that isolates devices).
- On Windows, allow **Node.js** on **Private networks** when the firewall prompt appears. If you missed the prompt, check **Windows Security → Firewall & network protection → Allow an app through firewall**, or run once in PowerShell as administrator:

  ```powershell
  netsh advfirewall firewall add rule name="Parcel (Node.js)" dir=in action=allow protocol=TCP localport=3000 profile=private
  ```

- If the laptop has several network adapters (VPN, VirtualBox, WSL, Hyper-V), Parcel tries to pick the physical Wi-Fi/Ethernet address automatically. If it guesses wrong, set `HOST_IP` to the right address (see below).
- Corporate and public Wi-Fi networks often block device-to-device traffic. A phone hotspot works well as a fallback: connect the laptop to the hotspot and restart Parcel.

## Configuration

All settings are optional environment variables.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on. If it's busy, Parcel tries the next one and prints the address it settled on. |
| `MAX_FILE_SIZE_MB` | `5120` | Largest single file (in MB) the server accepts. |
| `HOST_IP` | auto-detected | The laptop's LAN address to show in the phone URL and QR code. |
| `PUBLIC_URL` | — | Full URL to show instead of the LAN address (for example when using a tunnel or custom hostname). |
| `PARCEL_DATA_DIR` | `./data` | Where uploads and `files.json` are stored. |
| `HOST` | `0.0.0.0` | Network interface to bind. Use `127.0.0.1` to keep Parcel on the laptop only. |

PowerShell example:

```powershell
$env:PORT = 8080; $env:MAX_FILE_SIZE_MB = 1024; npm start
```

To reset the shelf completely, stop Parcel and delete the `data/` folder.

## A note on privacy

Parcel is built for the Wi-Fi in your home or a hotspot you trust. It has no login: **anyone on the same network who knows the address can open Parcel, download files, upload files, and remove files** while it is running. Don't run it on public or shared Wi-Fi, and stop it (`Ctrl+C`) when you're done. Traffic is plain HTTP on your local network; files never leave that network.

## Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Start Parcel on port 3000 (or the next free port). |
| `npm run dev` | Start with `node --watch`, restarting when `server.js` changes. |
| `npm test` | Run the server test suite with Node's built-in test runner. |

## Project layout

```
parcel/
├─ server.js              Express + WebSocket server, LAN detection, QR, CLI banner
├─ public/
│  ├─ index.html          Single-page app shell
│  ├─ js/app.js           Client state, uploads, previews, dialogs, real-time sync
│  ├─ js/utils.js         Formatting + DOM helpers, device identity
│  ├─ css/                base · components · overlays · responsive
│  ├─ fonts.css, fonts/   Geist & Geist Mono (local, offline)
│  ├─ vendor/phosphor/    Phosphor icon fonts (local, offline)
│  ├─ icons/              Favicon + home-screen icons
│  └─ manifest.webmanifest
├─ test/server.test.js    API, upload, preview, persistence and WebSocket tests
└─ data/                  Created on first run: uploaded files + files.json (git-ignored)
```

## How it works

- `POST /api/files` accepts one file per request (multipart field `file`) plus the sender's device id, name and kind. Files are stored under `data/files/<uuid>`; names and metadata go to `data/files.json`.
- `GET /api/files/:id/download` sends the file as an attachment. `GET /api/files/:id/raw` serves only safe preview types (images, video, audio, PDF, plain text formats) inline, with a strict CSP; everything else returns `415`.
- `DELETE /api/files/:id` removes the file and notifies every device.
- `GET /api/info` returns the join URL, QR code, file-size limit and free disk space.
- A WebSocket at `/ws` powers presence (`hello`, `rename`, `presence`) and live updates (`file:added`, `file:removed`), with a heartbeat every 30 seconds and automatic reconnect in the browser.
