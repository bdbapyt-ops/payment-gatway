import { afterEach, describe, expect, it } from "vitest";
import { deleteApp, getApps } from "firebase-admin/app";
import { createFirebaseServices } from "../src/config/firebase.js";

afterEach(async () => {
  const app = getApps().find(
    (candidate) => candidate.name === "payment-detection-backend",
  );
  if (app) await deleteApp(app);
});

describe("Firebase Admin configuration", () => {
  it("leaves Firebase unconfigured when no credentials or project are set", () => {
    expect(createFirebaseServices({})).toBeUndefined();
  });

  it("rejects an incomplete service-account credential pair", () => {
    expect(() =>
      createFirebaseServices({
        FIREBASE_PROJECT_ID: "test-project",
        FIREBASE_CLIENT_EMAIL: "service-account@example.test",
      }),
    ).toThrow(/requires both FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY/);
  });

  it("supports Application Default Credentials with a project ID", async () => {
    const services = createFirebaseServices({
      FIREBASE_PROJECT_ID: "test-project",
    });

    expect(services).toBeDefined();
    expect(services?.firestore).toBeDefined();
    expect(services?.auth).toBeDefined();
  });
});
