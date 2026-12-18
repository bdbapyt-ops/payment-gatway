import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
} from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import type { Firestore } from "firebase-admin/firestore";

export function createFirestore(
  environment: NodeJS.ProcessEnv,
): Firestore | undefined {
  const firebaseApp = createFirebaseApp(environment);
  return firebaseApp === undefined ? undefined : getFirestore(firebaseApp);
}

export function createFirebaseServices(
  environment: NodeJS.ProcessEnv,
): { readonly firestore: Firestore; readonly auth: Auth } | undefined {
  const firebaseApp = createFirebaseApp(environment);
  if (!firebaseApp) return undefined;
  return {
    firestore: getFirestore(firebaseApp),
    auth: getAuth(firebaseApp),
  };
}

function createFirebaseApp(environment: NodeJS.ProcessEnv) {
  const projectId = environment.FIREBASE_PROJECT_ID?.trim() ?? "";
  const clientEmail = environment.FIREBASE_CLIENT_EMAIL?.trim() ?? "";
  const privateKey = environment.FIREBASE_PRIVATE_KEY?.trim() ?? "";
  const hasClientEmail = clientEmail.length > 0;
  const hasPrivateKey = privateKey.length > 0;

  if (!projectId && !hasClientEmail && !hasPrivateKey) {
    return undefined;
  }
  if (hasClientEmail !== hasPrivateKey) {
    throw new Error(
      "Firebase Admin service-account configuration requires both FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY",
    );
  }
  if (!projectId) {
    throw new Error(
      "FIREBASE_PROJECT_ID is required when Firebase Admin credentials are configured",
    );
  }

  const credential =
    hasClientEmail && hasPrivateKey
      ? cert({
          projectId,
          clientEmail,
          privateKey: privateKey.replace(/\\n/g, "\n"),
        })
      : applicationDefault();

  return (
    getApps().find((app) => app.name === "payment-detection-backend") ??
    initializeApp(
      {
        credential,
        projectId,
      },
      "payment-detection-backend",
    )
  );
}
