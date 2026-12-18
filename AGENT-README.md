# FlameLearning Firebase Agent

This Node.js worker publishes the shared Wisp endpoint to Firestore and watches the `agentRequests` collection for approved tasks.

## Setup

1. Install Node.js 20 or newer.
2. In Firebase Console, open Project settings → Service accounts and generate a Firebase Admin SDK service-account key.
3. Save the downloaded JSON beside `agent.js` as `serviceAccount.json`.
4. Copy `.env.example` to `.env`.
5. Confirm `WISP_PUBLIC_ADDRESS` is the public tunnel address in host:port format (no protocol or path) for the running Wisp tunnel. The current configured value is `lac7osha.free.tryportwarp.cc:18353`.
6. Run:

```bash
npm install
npm start
```

When the agent starts, it writes `publicConfig/wisp` in Firestore. The website reads that host:port value and constructs the secure Wisp WebSocket URL (`wss://host:port/wisp/`) at runtime, so all visitors use the same endpoint. The agent does not publish `localhost:3000`; that address is only local to the host PC.

## Firestore rules

Publish the repository's `firestore.rules` in Firebase Console → Firestore Database → Rules. The rules allow visitors to read only the shared Wisp config document; browser clients cannot create or edit it. The Firebase Admin SDK agent publishes it using the service-account credential.

## Security

Keep `.env` and `serviceAccount.json` private. Never upload either to GitHub or share the service-account key. If a key is exposed, revoke it in Firebase Console and create a new one.

## Supported Firestore request types

- `refresh_status`: returns basic Node host/runtime status.
- `sync_preferences`: validates the allowlisted `startup`, `smoothLoading`, and `compactTabs` settings. It does not execute system commands or change machine settings.

The agent marks requests `processing`, then `completed` with a `result`, or `error` with an error message.
