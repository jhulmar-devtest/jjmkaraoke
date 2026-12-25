# Singalong Karaoke Queue

A karaoke queue you run on your own computer. The computer plays the songs; guests scan a QR code and add songs from their phones. Some command-line setup is needed.

## You need

- [Node.js](https://nodejs.org) 22.13 or later
- A YouTube Data API v3 key: create a project in Google Cloud Console, enable **YouTube Data API v3**, then create an API key
- Optional, for guests who are not on your Wi-Fi: `cloudflared`

## Set up (once)

```powershell
npm install
Copy-Item .env.example .env   # macOS/Linux: cp .env.example .env
notepad .env
```

Fill in `YOUTUBE_API_KEY` and your own `HOST_PIN` (at least 4 characters). Leave `PUBLIC_GUEST_URL` empty. Never commit `.env`.

## Party on the same Wi-Fi

```powershell
npm run party
```

Open `http://localhost:3001/host` on the computer and enter your PIN. Guests scan the QR code. The page is plain HTTP, so phones may label it "Not secure".

## Party over the internet (HTTPS)

Install once (Windows), then reopen the terminal:

```powershell
winget install --id Cloudflare.cloudflared
```

Then:

```powershell
npm run party:online
```

The QR code uses a new `https://...trycloudflare.com` address each time. Anyone with that link can see the queue and add songs, so use a long PIN and share it only with your guests. Quick Tunnels are free but have no uptime guarantee.

## Phone cannot open the page

- Use the same Wi-Fi (not a guest network) and turn off VPNs.
- On Windows, set the network to **Private**, then run as administrator:

```powershell
New-NetFirewallRule -DisplayName "Karaoke" -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow -Profile Private
```

- Delete any Windows Firewall rule that blocks Node.js.
- Some routers block devices from seeing each other. Use `npm run party:online` instead.

## Good to know

- YouTube allows 100 searches a day by default. Repeat searches are reused until the app restarts.
- If autoplay is blocked, press Play on the host screen.
- The queue is saved in `data/karaoke.sqlite`.
- For development, `npm run dev` serves pages on port 5173.
