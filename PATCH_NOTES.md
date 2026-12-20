## December 19, 2026 — Full JavaScript and Firestore call-site audit

### Firebase project and permissions
- Verified the Firebase project ID is `flameproxy-30d7f` in the browser config, `.env.example`, and Node agent. The Firebase Console project path must include the final `f`; the previously shared project path without it was incorrect.
- Audited the Firestore reads, listeners, queries, creates, merges, and admin writes in `public/app.js` against `firestore.rules`. The current document paths, ownership checks, query limits, field names, and server-timestamp checks match the active app call sites; no broad permission relaxation was needed.
- Updated the admin UI check to require the same verified-email state as the Firestore admin rule, preventing an unverified account from seeing admin controls it cannot use.

### Browser and profile reliability
- Isolated local Astral profile data when switching between different signed-in account UIDs so one account's local bookmarks, shortcuts, settings, or open tabs are not automatically copied into another account.
- Queued cloud sync when a tab's URL or loaded title changes, and when settings are reset.
- Added client-side bounds and allowlist normalization for profile bookmarks, preference values, profile identity fields, presence fields, and the saved power duration so malformed local storage values do not generate rule-rejected writes.
- Wired the custom-shortcut form to create, validate, render, and sync shortcuts within the existing 24-shortcut limit.
- Applied the selected startup-page preference after the initial cloud profile restore, so another device's saved setting is honored before the first navigation.
- Restricted browser navigation normalization to HTTP and HTTPS URLs; other schemes are treated as search text.

### Node agent
- Fixed graceful shutdown tracking so the agent waits for active task promises rather than waiting on task ID strings.

### Audit boundaries
- The active app service worker is the root `/sw.js`; `public/sw.js` is a duplicate legacy file and is not registered by the current app.
- `src/server.js` is a legacy server file not used by the root `npm start` script; the active root start script runs `agent.js`.
- Scramjet, controller, utility, Libcurl, and Epoxy build outputs are upstream/runtime bundles and were not rewritten as Astral application code.
- This was a source-level audit. A live browser run and Firebase Rules Simulator test are still required to verify deployed behavior.


# Astral Patch Notes

## December 19, 2026 — Firestore rules compatibility fix
- Kept timestamp checks explicit for each field so the rules use straightforward, statically named Firestore map accesses.
- Reworked the rules against every Firestore call in `public/app.js`, `public/firebase-init.js`, and the Node agent's Firestore usage.
- Fixed the power-state release-completion write: the app does not send a fresh `updatedAt` in that final merge, so the rule now validates it when supplied and validates `releasedAt` when supplied.
- Kept per-user profile ownership, bounded profile arrays, signed-in chat posting, public read-only site status/configuration, and verified-admin-only site controls.
- Matched the agent task settings schema (`home`/`newtab`, `smoothLoading`, `compactTabs`) and kept client task updates disabled because the Node agent uses Firebase Admin SDK.
- These rules are committed to GitHub but must still be published manually in the Firebase Console. The Rules Simulator should be used with the actual admin and user accounts before treating the rules as live-verified.


## December 19, 2026 — In-site patch notes popup
- Added a changelog dialog that loads the repository's `PATCH_NOTES.md` on each page load.
- The dialog can be closed with the close button, the “Got it” button, the backdrop, or Escape.
- Dismissal is intentionally session-only: no local-storage flag is written, so the patch notes prompt appears again after every reload or fresh visit.
- Added a readable, responsive Astral-styled layout and safe text rendering for headings, lists, and inline code.


## December 19, 2026 — Firestore rules alignment for account sync

### Cross-device Astral profile
- Confirmed the profile writer's exact fields: `email`, `name`, `bookmarks`, `tabs`, `customShortcuts`, `settings`, and server-generated `updatedAt`.
- Kept profile reads and writes restricted to the signed-in user's own `users/{uid}` document.
- Kept the existing profile list-size limits and preference allowlist so live sync can save and restore Astral workspace data without opening arbitrary user documents.
- Matched the app's empty-email fallback for auth providers that do not return an email, while still requiring a string and enforcing a maximum email length.
- Preserved the exclusion of third-party website passwords, cookies, OAuth credentials, and login sessions.

### Existing Firestore features checked
- Power state: admin-only writes; supports the app's power-on, countdown, release-request, and release-completion fields.
- Temporary access: admin-only grants/revocations using `activeUntilMs`, actor UID, and server timestamp.
- Global chat: signed-in user creates messages; public reads remain capped at 40 queried messages; only admin can moderate.
- Announcements: public single-document read; admin-only publish/clear writes.
- Presence: users write only their own record; admin query capped at 100.
- Bans: only admin can create, update, list, or delete; affected user can read their own ban document.
- Agent requests: users can create only their own pending supported task; clients cannot alter agent results.
- Wisp configuration: public single-document read only.

### Security notes
- Admin writes still require the configured admin email **and** Firebase's verified-email claim. Do not weaken this to public writes to silence permission errors.
- These rules do not sync Google/YouTube sessions. Third-party login cookies and credentials remain outside Astral's database.
- Publish the rules in Firebase Console → Firestore Database → Rules; a GitHub commit alone does not change the live Firebase rules.

## December 19, 2026 — Public launch, Playit.gg, profile sync, and Firestore security

### Connection
- Astral's public domain is `theastral.store`.
- The deployment has moved from PortWarp to a Playit.gg HTTP tunnel.
- The local Wisp service is configured on `127.0.0.1:3000`, with TLS termination handled by Playit.gg.
- The Wisp client endpoint is configured through `public/agent-config.js`.

### Cross-device Astral profile sync
- Signed-in Astral accounts save bookmarks, open tabs, custom shortcuts, and preferences to their own Firestore document at `users/{uid}`.
- Those Astral profile items are restored after signing into the same Astral account on another device.
- Guest sessions do not sync to an Astral account.
- The profile document is limited to Astral workspace data; third-party website passwords, cookies, OAuth tokens, and login sessions are not uploaded or copied.

### Firestore security hardening
- Replaced the broad per-user read/write rule with field-level validation and size limits for Astral profile documents.
- Restricted profile reads and writes to the authenticated user's matching Firebase UID.
- Disabled collection listing for private user profiles.
- Added explicit ownership and field validation for presence and agent requests.
- Restricted site power, temporary access, announcements, bans, and chat moderation writes to the verified administrator.
- Limited public reads to the site state, temporary-access status, announcement, global chat, and Wisp configuration documents needed by the public site.
- Added a 40-message query limit for global chat and a 100-record limit for the admin presence query.
- All unmatched Firestore paths are denied by default.

### Security note
- Firebase encryption at rest and HTTPS protect stored data and transport, but are not end-to-end/zero-knowledge encryption. Firebase project administrators and authorized server-side code can still access data according to their permissions.
- Do not store third-party website credentials or session cookies in Astral's Firestore profile. Users should sign in to services such as Google/YouTube through those services on each device.
- Firestore rules in this repository must still be published in Firebase Console (Firestore Database → Rules) for the live database to enforce this update.

## December 19, 2026 — Live cross-device profile sync

### Account sync
- Google Sign-In remains available as an Astral authentication option; signing in with the same Google identity on another device opens the same Firebase UID-backed Astral profile.
- Added a live Firestore listener for the signed-in user's Astral profile so bookmarks, custom shortcuts, and preferences update when changed on another device.
- Tabs from the cloud profile are queued until the browser runtime is ready, then restored without duplicating tabs already open.
- New signed-in profiles are initialized in Firestore so later devices have a profile to restore.
- The listener is detached and pending sync writes are cancelled when the signed-in account changes or signs out.

### Authentication and third-party accounts
- Google Sign-In authenticates the user to Astral. It does not automatically create a YouTube login session or grant YouTube API access; Google controls YouTube's own sign-in and MFA prompts.
- Real MFA enforcement and recovery codes are not enabled by this code change. Firebase's built-in MFA requires upgrading the project to Firebase Authentication with Identity Platform and enabling a supported factor. Do not treat an email-verification flag or a client-side backup-code screen as MFA.
- Secure one-time backup-code issuance, hashed storage, single-use consumption, and recovery enforcement still require a trusted backend or a supported Identity Platform flow. The current static client and Spark setup cannot safely enforce that by itself.
- Third-party website passwords, cookies, OAuth access tokens, refresh tokens, and login sessions remain excluded from Astral cloud sync.


## December 19, 2026 — Admin email verification requirement removed

- Removed the `emailVerified` requirement from the Astral admin-panel visibility check; the configured admin email can open the panel without email verification.
- Removed the email-verification claim requirement from Firestore administrator authorization so admin actions remain consistent with the panel check.
- Administrator access is still restricted to the exact configured email address `axl122yt@gmail.com`.
- Security note: this is less protective than requiring a verified email. Keep the admin account password and sign-in provider secure; do not share sign-in codes or credentials.
