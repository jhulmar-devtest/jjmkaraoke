# Singalong Karaoke Queue

A local Wi-Fi karaoke queue with a host playback dashboard and a phone friendly guest request page. The browser on the laptop plays songs through YouTube's official IFrame Player API; guests only submit requests and watch queue updates.

## Architecture

- `src/`: React + Vite host and guest interfaces.
- `server/`: Express API and Socket.IO live state updates.
- `data/karaoke.sqlite`: persistent current song, playback state, and waiting queue.
- Guests use the public `/api/state`, `/api/search`, and `/api/queue` endpoints. Host mutations require a server checked bearer token, issued after PIN authentication.

## Requirements

Install Node.js 22.13 or later (the app uses Node built-in SQLite). A YouTube Data API v3 key is needed for search. Create the key in Google Cloud Console, enable **YouTube Data API v3**, and restrict it to this application/server where practical.

## Install and configure

```powershell
npm install
Copy-Item .env.example .env
notepad .env
```

Set these values in `.env`:

```env
YOUTUBE_API_KEY=your_youtube_data_api_v3_key
HOST_PIN=choose_a_private_pin
PORT=3001
```

Keep `.env` private. It is ignored by Git and the YouTube key is only read by the backend.

## Run in development

```powershell
npm run dev
```

Open the host dashboard at `http://localhost:5173/host`. The guest page is `http://localhost:5173/`. The host dashboard shows the phone URL and a QR code. Guests should be on the same Wi-Fi network and scan that QR code; the laptop must stay awake with the app open for playback.

To build the frontend, run `npm run build`. The API server can be started separately with `npm start` (port 3001); use the Vite dev server during development to serve the browser interfaces and proxy API/socket requests.

## Host controls and playback

Enter `HOST_PIN` on `/host`. The host can play/pause, skip, remove a waiting song, reorder the queue, or clear it. New guest requests do not interrupt the current song. When a track ends or the YouTube player reports an error, the server advances once to the next queued track. Queue requests and current song survive server restarts.

YouTube may prevent autoplay until the host interacts with the player. If that happens, press **Play** on the host dashboard. YouTube availability, age restrictions, embedding restrictions, and API quota remain controlled by YouTube and the API project.

## Windows local network access

The Vite server binds to `0.0.0.0`, so other devices can connect over Wi-Fi. Find the laptop's Wi-Fi IPv4 address with:

```powershell
ipconfig
```

If the Windows Firewall asks, allow Node.js on **Private networks**. If it does not ask and phones cannot connect, add inbound TCP rules for ports **5173** (Vite guest/host pages) and **3001** (API/socket backend), limited to Private networks. Do not expose these ports on Public networks. You can also run the app using a firewall-approved private network profile.

## Troubleshooting

- **Search is not configured:** set `YOUTUBE_API_KEY` in `.env` and restart the app.
- **Quota exceeded or search fails:** check that YouTube Data API v3 is enabled, the key is valid, and its quota has not been exhausted.
- **Phone cannot open the page:** confirm both devices use the same Wi-Fi, use the laptop's Wi-Fi IPv4 address, and allow ports 5173 and 3001 through Private network firewall rules.
- **Video does not play:** press Play once, check internet connectivity, and choose another result if YouTube says a video is unavailable or cannot be embedded.
- **Host controls reject the PIN:** confirm `HOST_PIN` in `.env` and restart the backend.
- **Queue data:** stored in `data/karaoke.sqlite`; back up this file to preserve the queue and current track.

## Optional: phone access with ngrok

Use ngrok if the phone cannot reach the laptop over Wi-Fi. It gives the locally hosted app a public HTTPS URL, so share the URL only with people you trust. Build and run the production server (`npm run build`, then `npm start`), then in a second PowerShell window run `ngrok http 3001`. Ngrok prints an HTTPS forwarding URL. Add that URL as `PUBLIC_GUEST_URL` in `.env`, restart `npm start` while leaving ngrok running, and open `/host` locally at `http://localhost:3001/host`. The host QR code will then use the ngrok URL. Guests can scan it from any network. Keep both the app and ngrok running for the duration of the karaoke session.

On first use, install the ngrok CLI from the [official download page](https://ngrok.com/download), sign in to ngrok, and configure the CLI using the auth token shown in your ngrok dashboard (`ngrok config add-authtoken YOUR_TOKEN`). Do not share the token. The public tunnel exposes this app to the internet; host controls still require the host PIN.
