# Astral

Astral is a browser workspace with an animated starfield, pointer-linked stars, shortcuts, tabs, Firebase sign-in, synced preferences, and an administrator control panel.

## Domain

The site domain is `theastral.store`. The repository's `CNAME` file points GitHub Pages at this domain.

## Browser transport

The browser screen remains available while transport is not configured; remote sites cannot load until the hosted Wisp endpoint is added.

The browser shell is static, but loading remote websites requires a separate Wisp-compatible WebSocket transport for Scramjet. That transport must run on an always-on hosted machine; it must not depend on a personal computer or a Portwarp tunnel.

Set the public `host:port` in `public/agent-config.js` only after the hosted Wisp service is deployed and tested. Until then, the browser UI loads, but remote website tabs will show a clear transport-not-configured error.

## Firebase

Firebase Authentication and Firestore continue using the existing project so existing accounts and data are preserved. Add `theastral.store` to Firebase Authentication's authorized domains and configure the domain with the site's hosting provider.

## Admin

The existing administrator account and Firestore-backed site controls are retained. The administrator can select the processing period before powering off the site. The site requires two clicks to confirm power-off; release is enabled after the selected period completes.

## Local agent

The optional Node agent handles the allowlisted status and preference-validation tasks. It is separate from the browser transport. Do not commit `.env` or Firebase service-account credentials.
