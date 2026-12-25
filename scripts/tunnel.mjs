// Starts a free Cloudflare Quick Tunnel, then the app with that address in its QR code.
import { spawn } from "node:child_process";
import "dotenv/config";

const port = process.env.PORT || "3001";
let server;
const tunnel = spawn("cloudflared", [
  "tunnel",
  "--url",
  `http://localhost:${port}`,
]);

tunnel.on("error", () => {
  console.error("cloudflared was not found. Install it first (see README.md).");
  process.exit(1);
});

let log = "";
function read(chunk) {
  if (server) return;
  log += chunk;
  const url = log.match(
    /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/,
  )?.[0];
  if (!url) return;
  server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    stdio: "inherit",
    env: { ...process.env, PUBLIC_GUEST_URL: `${url}/` },
  });
  server.on("exit", (code) => {
    tunnel.kill();
    process.exit(code ?? 0);
  });
}
tunnel.stdout.on("data", read);
tunnel.stderr.on("data", read);

tunnel.on("exit", () => {
  if (!server)
    console.error(log || "The tunnel stopped before giving an address.");
  else console.error("The tunnel stopped.");
  server?.kill();
  process.exit(1);
});
