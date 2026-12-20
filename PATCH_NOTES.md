# Astral Patch Notes

## December 19, 2026 — Playit.gg and account-sync notes

### Connection
- Astral's public domain is `theastral.store`.
- The deployment has moved from PortWarp to a Playit.gg HTTP tunnel.
- The local Wisp service is configured on `127.0.0.1:3000`, with TLS termination handled by Playit.gg.

### Cross-device Astral profile sync
- Signed-in Astral accounts already save bookmarks, open tabs, custom shortcuts, and preferences to the user's Firestore document at `users/{uid}`.
- Those Astral profile items are restored after signing into the same Astral account on another device.
- Guest sessions do not sync to an Astral account.

### Security and account boundaries
- Third-party website passwords, cookies, OAuth tokens, and login sessions are not copied into Astral's Firestore profile.
- A user must sign in to services such as Google/YouTube on each device using that service's own sign-in flow.
- Future cross-device sync work should focus on safe Astral-owned profile data (for example, bookmarks, shortcuts, preferences, and other non-secret browser workspace data).
