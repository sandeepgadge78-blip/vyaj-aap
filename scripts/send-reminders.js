// GitHub Actions साठी अपग्रेडेड ऑटोमॅटिक वायदा रिमाइंडर स्क्रिप्ट (व्याज promiseList + स्वतंत्र उधारी • 10 AM / 4 PM / 6 PM IST) (scripts/send-reminders.js)
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

const APP_LINK = String(process.env.APP_URL || "https://hishob-4b548.web.app/").trim();
let serviceAccount = {};
try {
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
} catch (err) {
  console.error("FIREBASE_SERVICE_ACCOUNT JSON अवैध आहे:", err?.message || err);
  process.exit(1);
}
if (!serviceAccount.project_id) {
  console.error("FIREBASE_SERVICE_ACCOUNT Secret सापडले नाही.");
  process.exit(1);
}

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

// भारतीय प्रमाणवेळेनुसार (IST) तारीख काढा
function getIstDate(offsetDays = 0) {
  const istTime = new Date(Date.now() + 5.5 * 60 * 60 * 1000 + offsetDays * 86400000);
  const y = istTime.getUTCFullYear();
  const m = String(istTime.getUTCMonth() + 1).padStart(2, "0");
  const d = String(istTime.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function sendToTokensAndCleanup(userRef, tokens, { title, body, tag, delivery }) {
  if (!tokens.length) return [];
  const deadTokens = [];

  // FCM multicast एका वेळी कमाल 500 टोकन्स स्वीकारतो
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    try {
      const res = await getMessaging().sendEachForMulticast({
        tokens: batch,
        data: { title, body, tag },
        webpush: {
          headers: { Urgency: "high" },
          fcmOptions: { link: APP_LINK }
        },
        android: { priority: "high", notification: { title, body, sound: "default" } }
      });

      res.responses.forEach((r, idx) => {
        if (r.success && delivery) delivery.accepted++;
        const code = r.error?.code || "";
        if (!r.success && (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token")) {
          deadTokens.push(batch[idx]);
        }
      });
    } catch (err) {
      console.error(`FCM batch send warning (${userRef.id}):`, err?.message || err);
    }
  }

  if (deadTokens.length > 0) {
    for (let i = 0; i < deadTokens.length; i += 500) {
      await userRef.update({ fcmTokens: FieldValue.arrayRemove(...deadTokens.slice(i, i + 500)) }).catch(() => {});
    }
  }
  return tokens.filter((t) => !deadTokens.includes(t));
}

async function run() {
  const { computeBorrowerLedger, toPaise, paiseToRupees } = await import("../src/core/ledger-v16.js");
  const todayStr = getIstDate(0);
  const tomorrowStr = getIstDate(1);
  const curYm = todayStr.slice(0, 7);
  const istHour = new Date(Date.now() + 5.5 * 60 * 60 * 1000).getUTCHours();
  const slot = istHour < 13 ? "morning" : istHour < 17 ? "afternoon" : "evening";

  const usersSnap = await db.collection("users").get();

  for (const userDoc of usersSnap.docs) {
    try {
      const userData = userDoc.data() || {};
      let tokens = Array.isArray(userData.fcmTokens) ? Array.from(new Set(userData.fcmTokens.filter(Boolean))) : [];
      if (!tokens.length) continue;

      const reminderStateRef = userDoc.ref.collection("meta").doc("reminderState");
      const reminderStateSnap = await reminderStateRef.get().catch(() => null);
      const lastSentKey = String(reminderStateSnap?.data()?.lastSlotKey || "");
      const slotKey = `${todayStr}_${slot}`;
      // Read the current hearing date at delivery time. Keep names off the lock screen.
      const hearingKey = `${tomorrowStr}_${slot}`;
      if (reminderStateSnap?.data()?.hearingSlot !== hearingKey) {
        try {
          const hearings = await userDoc.ref.collection("courtCases").where("nextHearingDate", "==", tomorrowStr).get();
          const count = hearings.docs.filter(doc => {
            const row = doc.data();
            return !row.isDeleted && row.status !== "closed" && !String(row.stage || "").startsWith("निकाली");
          }).length;
          if (count) {
            const delivery = { accepted: 0 };
            tokens = await sendToTokensAndCleanup(userDoc.ref, tokens, {
              title: "उद्या कोर्टाची सुनावणी",
              body: `${tomorrowStr} • ${count} सुनावणी. तपशील अ‍ॅपमध्ये पहा.`,
              tag: "vyaj-hearing-" + hearingKey, delivery
            });
            if (delivery.accepted) await reminderStateRef.set({ hearingSlot: hearingKey, hearingAccepted: delivery.accepted }, { merge: true });
            else console.warn("Hearing reminder not accepted by FCM");
          }
        } catch (err) {
          console.error("Hearing reminder failed", err?.code || "unknown");
          process.exitCode = 1;
        }
      }
      if (lastSentKey === slotKey) continue;

      // १. व्याज खात्यांचे आजचे व थकीत आणि उद्याचे वायदे (नेमकी BigInt थकबाकी तपासून)
      const borrowersSnap = await userDoc.ref.collection("borrowers").get();
      const todayNames = [];
      const tomorrowNames = [];

      borrowersSnap.forEach((bDoc) => {
        const b = { ...bDoc.data(), id: bDoc.id };
        if (b.isDeleted || b.accountStatus === "closed") return;
        const ledger = computeBorrowerLedger(b, curYm);
        if (ledger.totalPayablePaise <= 0n) return;

        const doneDates = new Set(
          (Array.isArray(b.promiseList) ? b.promiseList : [])
            .filter((p) => p && p.status === "done")
            .map((p) => String(p.date || "").slice(0, 10))
        );
        const dates = Array.from(new Set(
          [b.promiseDate1, b.promiseDate2, b.promiseDate3]
            .filter((d) => d && !doneDates.has(String(d).slice(0, 10)))
            .concat(Array.isArray(b.promiseList) ? b.promiseList.filter((p) => p && p.status !== "done").map((p) => p.date) : [])
            .map((d) => String(d || "").slice(0, 10))
            .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        ));

        if (!dates.length) return;
        const hasToday = dates.includes(todayStr);
        const hasOverdue = dates.some((d) => d < todayStr);
        if (hasToday || hasOverdue) {
          todayNames.push(b.name || "ग्राहक");
        }
        if (dates.includes(tomorrowStr)) {
          tomorrowNames.push(b.name || "ग्राहक");
        }
      });

      if (todayNames.length > 0 && tokens.length > 0) {
        tokens = await sendToTokensAndCleanup(userDoc.ref, tokens, {
          title: `🔔 आजचे व्याज वायदे (${todayNames.length}) — व्याज हिशोब वही`,
          body: `आज वायदा: ${todayNames.slice(0, 4).join(", ")}${todayNames.length > 4 ? " व इतर" : ""}`,
          tag: `vyaj-due-${todayStr}`
        });
      }

      // २. १००% स्वतंत्र उधारी वायदे (वर्ग केलेले व पूर्ण जमा वगळून, BigInt पैशात गणना)
      const udhaariSnap = await userDoc.ref.collection("udhaari").get();
      const udTodayNames = [];

      udhaariSnap.forEach((uDoc) => {
        const u = uDoc.data() || {};
        if (u.isDeleted || u.status === "paid" || u.status === "converted" || u.convertedToBorrowerId) return;
        const remPaise = toPaise(u.amount || 0) - toPaise(u.paidAmount || 0);
        if (remPaise <= 0n) return;
        const pDate = String(u.promiseDate || "").slice(0, 10);
        if (pDate && pDate <= todayStr) {
          udTodayNames.push(`${u.name || "व्यक्ती"} (₹${paiseToRupees(remPaise).toLocaleString("en-IN")})`);
        }
      });

      if (udTodayNames.length > 0 && tokens.length > 0) {
        tokens = await sendToTokensAndCleanup(userDoc.ref, tokens, {
          title: `🤝 उधारी वायदा अलर्ट (${udTodayNames.length})`,
          body: `येणे बाकी: ${udTodayNames.slice(0, 3).join(", ")}${udTodayNames.length > 3 ? " व इतर" : ""}`,
          tag: `udhaari-due-${todayStr}`
        });
      }

      // ३. संध्याकाळी ६ वाजता उद्याच्या वायद्यांची झलक पाठवा (evening slot मध्ये एकदाच)
      const alreadyTomorrow = String(reminderStateSnap?.data()?.lastTomorrowDate || "") === tomorrowStr;
      if (slot === "evening" && !alreadyTomorrow && tomorrowNames.length > 0 && tokens.length > 0) {
        await sendToTokensAndCleanup(userDoc.ref, tokens, {
          title: `📅 उद्याचे व्याज वायदे (${tomorrowNames.length})`,
          body: `उद्या वायदा: ${tomorrowNames.slice(0, 4).join(", ")}${tomorrowNames.length > 4 ? " व इतर" : ""}`,
          tag: `vyaj-tomorrow-${tomorrowStr}`
        });
      }

      await reminderStateRef.set({
        lastSlotKey: slotKey,
        ...(slot === "evening" ? { lastTomorrowDate: tomorrowStr } : {}),
        updatedAt: new Date().toISOString()
      }, { merge: true }).catch(() => {});
    } catch (userErr) {
      console.error(`Reminder check failed for user ${userDoc.id}:`, userErr?.message || userErr);
    }
  }

  console.log("Reminder check completed for IST date:", todayStr, "slot:", slot);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
