# FlameLearning Firebase Agent

This Node.js worker watches Firestore's `agentRequests` collection and updates each supported request document.

## Setup

1. Install Node.js 20 or newer.
2. In Firebase Console, open Project settings → Service accounts and generate a Firebase Admin SDK service-account key.
3. Save the downloaded JSON beside `agent.js` as `serviceAccount.json`.
4. Copy `.env.example` to `.env`.
5. Run:

```bash
npm install
npm start
```

Keep `.env` and `serviceAccount.json` private. Never upload either to GitHub or share the service-account key. If a key is exposed, revoke it in Firebase Console and create a new one.

## Supported Firestore request types

- `refresh_status`: returns basic Node host/runtime status.
- `sync_preferences`: validates the allowlisted `startup`, `smoothLoading`, and `compactTabs` settings. It does not execute system commands or change machine settings.

The agent marks requests `processing`, then `completed` with a `result`, or `error` with an error message. Unsupported task types are rejected.

The website's Firebase web config is public client configuration, not an Admin credential. The worker authenticates using the separate service-account JSON file.

Note: the current website source defines the Firestore queue helpers, but does not yet call them from a user-facing task action. This worker can listen now; the matching website action still needs to enqueue one of the supported task types.
