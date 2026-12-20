# Astral remote agent

The optional Node.js worker connects Astral's Firebase project to a separately hosted Wisp transport and processes the small, allowlisted agent tasks used by the admin and settings UI.

## Current status

The browser still needs a Wisp-compatible WebSocket endpoint for Scramjet. The previous configuration used a tunnel hosted from a personal computer. That is intentionally not the long-term Astral setup: the replacement endpoint must run on an always-on host so visitors can use Astral while the PC is off.

Do not point the browser at localhost or a private LAN address. Do not put service-account keys, private tokens, or other secrets in the public website.

## Agent setup

1. Install Node.js 20 or newer.
2. In Firebase Console, open Project settings → Service accounts and generate a Firebase Admin SDK service-account key.
3. Save the downloaded JSON beside `agent.js` as `serviceAccount.json`.
4. Copy `.env.example` to `.env`.
5. Set `WISP_PUBLIC_ADDRESS` to the public host and port of the always-on Wisp server.
6. Run `npm install` and then `npm start`.

Keep `.env` and `serviceAccount.json` private. Never upload either to GitHub. If a key is exposed, revoke it and create a new one.

## Supported tasks

- `refresh_status`: returns basic Node host/runtime status.
- `sync_preferences`: validates the allowlisted startup and display preferences. It does not execute arbitrary system commands.
