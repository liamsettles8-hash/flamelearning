# Astral

Astral is a browser workspace with an animated starfield, pointer-linked stars, shortcuts, tabs, Firebase sign-in, synced preferences, and an administrator control panel.

## Domain

The site domain is `theastral.store`. The repository's `CNAME` file points GitHub Pages at this domain.

## Browser transport

The browser uses the configured Wisp WebSocket endpoint in `public/agent-config.js`. The current value restores the previous Portwarp tunnel address. The Wisp server and its tunnel must be running on the host PC for remote website tabs to load. If that tunnel address changes, update the `wispAddress` value.

## Firebase

Firebase Authentication and Firestore continue using the existing project so existing accounts and data are preserved. Add `theastral.store` to Firebase Authentication's authorized domains and configure the domain with the site's hosting provider.

## Admin

The existing administrator account and Firestore-backed site controls are retained. The administrator can select the processing period before powering off the site. The site requires two clicks to confirm power-off; release is enabled after the selected period completes.

## Local agent

The optional Node agent handles the allowlisted status and preference-validation tasks. It is separate from the browser transport. Do not commit `.env` or Firebase service-account credentials.
