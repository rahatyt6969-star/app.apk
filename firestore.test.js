const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_123";
const BOB_UID = "bob_uid_456";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function validProfilePayload(uid, now) {
  return {
    userId: uid,
    displayName: "Rahat Student",
    email: "rahat@example.com",
    themeMode: "DARK",
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    dailyGoalCount: 5,
    currentStreak: 0,
    longestStreak: 0,
    lastCompletedDate: "",
    challengeStartDate: "2026-12-02",
    createdAt: now,
    updatedAt: now,
  };
}

function validTaskPayload(uid, now) {
  return {
    userId: uid,
    title: "Practice 30 mins English speaking",
    description: "Shadowing podcast + vocab flashcards",
    category: "ENGLISH_LEARNING",
    customCategoryName: "",
    priority: "HIGH",
    scheduledDate: "2026-12-02",
    scheduledTime: "08:30",
    endTime: "09:00",
    durationMinutes: 30,
    colorHex: "#3B82F6",
    iconKey: "LANGUAGE",
    selectedDays: ["MON", "WED", "FRI"],
    reminderEnabled: true,
    reminderMinutesBefore: 10,
    repeatRule: "SELECTED_WEEKDAYS",
    repeatDaysCount: 25,
    activityStatus: "UPCOMING",
    completed: false,
    completedDate: "",
    createdAt: now,
    updatedAt: now,
  };
}

test("Unauthenticated users are denied access to all collections", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  const now = new Date(Date.now() - 1000);
  await assertFails(unauth.collection("users").doc(ALICE_UID).get());
  await assertFails(unauth.collection("users").doc(ALICE_UID).set(validProfilePayload(ALICE_UID, now)));
  await assertFails(unauth.collection("users").doc(ALICE_UID).collection("tasks").get());
  await assertFails(unauth.collection("users").doc(ALICE_UID).collection("notes").get());
});

test("User profile: owner create, partial update, and ghost/cross-user denial", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).set(validProfilePayload(ALICE_UID, created))
  );

  // Partial update preserves createdAt
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).update({
      themeMode: "LIGHT",
      focusMinutes: 30,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Shadow/ghost field rejected
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Immutable createdAt mutation rejected
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Cross-user read/write rejected
  await assertFails(bob.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bob.collection("users").doc(ALICE_UID).update({
      displayName: "Hijacked",
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("Tasks: owner CRUD, category enum validation, @DocumentId id rejection, cross-user denial", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  // Valid create
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").set(
      validTaskPayload(ALICE_UID, created)
    )
  );

  // List subcollection succeeds for owner (including empty)
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("tasks").get()
  );

  // Partial update succeeds
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").update({
      completed: true,
      completedDate: "2026-12-02",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Invalid category rejected
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("tasks").doc("task_bad_cat").set({
      ...validTaskPayload(ALICE_UID, created),
      category: "UNKNOWN_CAT",
    })
  );

  // Explicit `id` field rejected (enforces @DocumentId parity)
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("tasks").doc("task_with_id").set({
      id: "task_with_id",
      ...validTaskPayload(ALICE_UID, created),
    })
  );

  // Future timestamp rejected
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("tasks").doc("task_future").set(
      validTaskPayload(ALICE_UID, new Date(Date.now() + 60000))
    )
  );

  // Cross-user read/list/delete rejected
  await assertFails(bob.collection("users").doc(ALICE_UID).collection("tasks").get());
  await assertFails(bob.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").delete());
  await assertSucceeds(alice.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").delete());
});

test("Daily notes, Study sessions, and 25-Day Challenge rules", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  // Daily Note
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("notes").doc("2026-12-02").set({
      userId: ALICE_UID,
      dateKey: "2026-12-02",
      title: "Strong Morning Study",
      content: "Completed AI automation workflow and 2 chess puzzles.",
      mood: "Focused",
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("notes").doc("2026-12-02").update({
      content: "Updated reflection",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Study Session
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("studySessions").doc("sess_1").set({
      userId: ALICE_UID,
      taskId: "",
      category: "AI_AUTOMATION",
      mode: "FOCUS",
      durationMinutes: 25,
      dateKey: "2026-12-02",
      createdAt: created,
    })
  );
  // Study sessions are immutable (no update)
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("studySessions").doc("sess_1").update({
      durationMinutes: 90,
    })
  );

  // Challenge Day 1..25
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("challengeDays").doc("day_1").set({
      userId: ALICE_UID,
      dayNumber: 1,
      dateKey: "2026-12-02",
      completed: true,
      englishDone: true,
      aiAutomationDone: true,
      chessOrMindDone: true,
      exerciseDone: false,
      socialMediaLimitDone: true,
      reflection: "Great day 1!",
      createdAt: created,
      updatedAt: created,
    })
  );
  // Day 26 rejected
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("challengeDays").doc("day_26").set({
      userId: ALICE_UID,
      dayNumber: 26,
      dateKey: "2026-12-02",
      completed: false,
      englishDone: false,
      aiAutomationDone: false,
      chessOrMindDone: false,
      exerciseDone: false,
      socialMediaLimitDone: false,
      reflection: "",
      createdAt: created,
      updatedAt: created,
    })
  );

  // Bob cannot read Alice's notes, sessions, or challenge days
  await assertFails(bob.collection("users").doc(ALICE_UID).collection("notes").get());
  await assertFails(bob.collection("users").doc(ALICE_UID).collection("studySessions").get());
  await assertFails(bob.collection("users").doc(ALICE_UID).collection("challengeDays").get());
});
