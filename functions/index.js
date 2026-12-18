const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const crypto = require("crypto");

initializeApp();
const db = getFirestore();
const POWER_ACCESS_CODE = defineSecret("POWER_ACCESS_CODE");

exports.verifyPowerAccessCode = onCall(
  {
    secrets: [POWER_ACCESS_CODE],
    maxInstances: 5,
    cors: ["https://www.windcharge.org", "https://windcharge.org"]
  },
  async (request) => {
    const supplied = String(request.data?.code || "");
    const expected = POWER_ACCESS_CODE.value();
    if (!expected || supplied.length > 64) {
      throw new HttpsError("failed-precondition", "Access verification is not configured.");
    }

    const ip = String(request.rawRequest?.ip || "unknown");
    const attemptId = crypto.createHash("sha256").update(ip).digest("hex");
    const attemptRef = db.collection("accessAttempts").doc(attemptId);
    const now = Date.now();

    const attempt = await db.runTransaction(async (tx) => {
      const snap = await tx.get(attemptRef);
      const data = snap.exists ? snap.data() : {};
      const blockedUntilMs = Number(data.blockedUntilMs || 0);
      if (blockedUntilMs > now) return { blocked: true };
      const windowStart = Number(data.windowStartedAtMs || 0);
      const count = windowStart && now - windowStart < 15 * 60 * 1000 ? Number(data.count || 0) : 0;
      const nextCount = count + 1;
      tx.set(attemptRef, {
        count: nextCount,
        windowStartedAtMs: count ? windowStart : now,
        blockedUntilMs: nextCount >= 8 ? now + 15 * 60 * 1000 : 0,
        updatedAt: Timestamp.now()
      });
      return { blocked: false, count: nextCount };
    });

    if (attempt.blocked) {
      throw new HttpsError("resource-exhausted", "Too many attempts. Try again later.");
    }

    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!valid) {
      throw new HttpsError("permission-denied", "Incorrect access code.");
    }

    const powerSnap = await db.collection("siteControl").doc("state").get();
    if (!powerSnap.exists || powerSnap.data()?.poweredOff !== true) {
      throw new HttpsError("failed-precondition", "Temporary access is available only during power-down.");
    }

    const unlockUntilMs = now + 60 * 60 * 1000;
    await db.collection("siteControl").doc("accessWindow").set({
      unlockUntilMs,
      updatedAt: Timestamp.now()
    });
    await attemptRef.delete();
    return { ok: true, unlockUntilMs };
  }
);
