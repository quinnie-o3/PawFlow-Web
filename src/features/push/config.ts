export type FirebaseWebPushConfig = Readonly<{
  apiKey: string;
  projectId: string;
  messagingSenderId: string;
  appId: string;
  vapidKey: string;
}>;

export type PushEnvSource = Readonly<{
  NEXT_PUBLIC_ENABLE_PUSH?: string;
  NEXT_PUBLIC_FIREBASE_API_KEY?: string;
  NEXT_PUBLIC_FIREBASE_PROJECT_ID?: string;
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?: string;
  NEXT_PUBLIC_FIREBASE_APP_ID?: string;
  NEXT_PUBLIC_FIREBASE_VAPID_KEY?: string;
}>;

export type PushConfigState =
  | Readonly<{ status: "configured"; firebase: FirebaseWebPushConfig }>
  | Readonly<{ status: "disabled-by-kill-switch" }>
  | Readonly<{ status: "unconfigured"; missingOrInvalid: readonly string[] }>;

const PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SENDER_ID_PATTERN = /^\d{5,20}$/;
const API_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const APP_ID_PATTERN = /^1:\d{5,20}:web:[A-Za-z0-9_-]{8,64}$/;
const VAPID_KEY_PATTERN = /^[A-Za-z0-9_-]{60,180}={0,2}$/;

function readDefaultClientPushEnv(): PushEnvSource {
  // Static property reads allow Next.js to inline NEXT_PUBLIC_* at build time.
  return {
    NEXT_PUBLIC_ENABLE_PUSH: process.env.NEXT_PUBLIC_ENABLE_PUSH,
    NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID:
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID:
      process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    NEXT_PUBLIC_FIREBASE_VAPID_KEY: process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY,
  };
}

function normalizeEnvValue(raw: string | undefined): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function getPushConfig(
  env: PushEnvSource = readDefaultClientPushEnv(),
): PushConfigState {
  const enableFlag = normalizeEnvValue(env.NEXT_PUBLIC_ENABLE_PUSH).toLowerCase();
  if (enableFlag === "false") {
    return { status: "disabled-by-kill-switch" };
  }

  const apiKey = normalizeEnvValue(env.NEXT_PUBLIC_FIREBASE_API_KEY);
  const projectId = normalizeEnvValue(env.NEXT_PUBLIC_FIREBASE_PROJECT_ID);
  const messagingSenderId = normalizeEnvValue(
    env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  );
  const appId = normalizeEnvValue(env.NEXT_PUBLIC_FIREBASE_APP_ID);
  const vapidKey = normalizeEnvValue(env.NEXT_PUBLIC_FIREBASE_VAPID_KEY);

  const missingOrInvalid: string[] = [];
  if (!API_KEY_PATTERN.test(apiKey)) {
    missingOrInvalid.push("NEXT_PUBLIC_FIREBASE_API_KEY");
  }
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    missingOrInvalid.push("NEXT_PUBLIC_FIREBASE_PROJECT_ID");
  }
  if (!SENDER_ID_PATTERN.test(messagingSenderId)) {
    missingOrInvalid.push("NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID");
  }
  if (!APP_ID_PATTERN.test(appId)) {
    missingOrInvalid.push("NEXT_PUBLIC_FIREBASE_APP_ID");
  }
  if (!VAPID_KEY_PATTERN.test(vapidKey)) {
    missingOrInvalid.push("NEXT_PUBLIC_FIREBASE_VAPID_KEY");
  }

  if (missingOrInvalid.length > 0) {
    return { status: "unconfigured", missingOrInvalid };
  }

  return {
    status: "configured",
    firebase: {
      apiKey,
      projectId,
      messagingSenderId,
      appId,
      vapidKey,
    },
  };
}
