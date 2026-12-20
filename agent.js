import "dotenv/config";
import os from "node:os";
import crypto from "node:crypto";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "flameproxy-30d7f";
const COLLECTION = "agentRequests";
const AGENT_ID = process.env.AGENT_ID || `astral-${os.hostname()}`;
const WISP_PUBLIC_ADDRESS = process.env.WISP_PUBLIC_ADDRESS || "";

function validateWispAddress(value) {
  const address = String(value || "").trim();
  if (!/^[a-z0-9.-]+:\d+$/i.test(address)) {
    throw new Error("WISP_PUBLIC_ADDRESS must be host:port only (no protocol or path).");
  }
  return address;
}

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error("Missing GOOGLE_APPLICATION_CREDENTIALS. Set it to your Firebase service-account JSON file path.");
  process.exit(1);
}

initializeApp({
  credential: applicationDefault(),
  projectId: PROJECT_ID
});

const db = getFirestore();
const active = new Set();
const inFlight = new Set();
const wispUrl = WISP_PUBLIC_ADDRESS ? validateWispAddress(WISP_PUBLIC_ADDRESS) : "";

// Wisp is optional and is hosted separately. The local utility agent can still
// process status and preference tasks while browser transport is not configured.
if (wispUrl) {
  await db.doc("publicConfig/wisp").set({
    wispUrl,
    agentId: AGENT_ID,
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  console.log(`[agent] published shared Wisp address: ${wispUrl}`);
} else {
  console.log("[agent] Wisp is not configured; skipping transport publication.");
}
let stopping = false;

function validatePreferences(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("settings must be an object");
  }
  const allowed = ["startup", "smoothLoading", "compactTabs"];
  const clean = {};
  for (const key of allowed) {
    if (Object.hasOwn(input, key)) {
      const value = input[key];
      if (key === "startup" && !["home", "newtab"].includes(value)) {
        throw new Error("Invalid startup preference");
      }
      if (key !== "startup" && typeof value !== "boolean") {
        throw new Error(`Invalid value for ${key}`);
      }
      clean[key] = value;
    }
  }
  return clean;
}

async function runTask(task) {
  switch (task.type) {
    case "refresh_status":
      return {
        online: true,
        agentId: AGENT_ID,
        hostname: os.hostname(),
        platform: process.platform,
        architecture: process.arch,
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(os.uptime()),
        checkedAt: new Date().toISOString()
      };

    case "sync_preferences":
      return {
        accepted: true,
        settings: validatePreferences(task.settings),
        note: "Preferences validated. No system settings or commands were changed."
      };

    default:
      throw new Error(`Unsupported task type: ${String(task.type || "missing")}`);
  }
}

async function processRequest(ref, snapshot) {
  if (active.has(ref.id) || stopping) return;
  active.add(ref.id);

  try {
    const claimed = await db.runTransaction(async tx => {
      const fresh = await tx.get(ref);
      if (!fresh.exists || fresh.data().status !== "pending") return false;
      tx.update(ref, {
        status: "processing",
        agentId: AGENT_ID,
        startedAt: FieldValue.serverTimestamp()
      });
      return true;
    });
    if (!claimed) return;

    const task = snapshot.data();
    try {
      const result = await runTask(task);
      await ref.update({
        status: "completed",
        result,
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
      console.log(`[agent] completed ${ref.id} (${task.type})`);
    } catch (error) {
      await ref.update({
        status: "error",
        error: error instanceof Error ? error.message : "Task failed",
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
      console.warn(`[agent] task ${ref.id} failed:`, error);
    }
  } catch (error) {
    console.error(`[agent] could not process ${ref.id}:`, error);
  } finally {
    active.delete(ref.id);
  }
}

const unsubscribe = db.collection(COLLECTION)
  .where("status", "==", "pending")
  .onSnapshot(snapshot => {
    for (const change of snapshot.docChanges()) {
      if (change.type === "added" || change.type === "modified") {
        const work = processRequest(change.doc.ref, change.doc);
        inFlight.add(work);
        void work.finally(() => inFlight.delete(work));
      }
    }
  }, error => {
    console.error("[agent] Firestore listener failed:", error);
    process.exitCode = 1;
  });

console.log(`[agent] listening to ${PROJECT_ID}/${COLLECTION} as ${AGENT_ID}`);
console.log("[agent] allowed tasks: refresh_status, sync_preferences");

async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log("\n[agent] shutting down...");
  unsubscribe();
  await Promise.allSettled([...inFlight]);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
