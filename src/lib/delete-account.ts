import {
  FunctionsFetchError,
  FunctionsHttpError,
  isAuthApiError,
  isAuthSessionMissingError,
} from "@supabase/supabase-js";

// «Eliminar mi cuenta»: the one call to the delete-account Edge Function
// (supabase/functions/delete-account), and what its answers mean to the sheet.
// The function checks the password and deletes everything; asking again after
// a lost answer is safe, since a deleted account answers «deleted». Its
// dependency is an argument, so `npm test` runs it.

/** Longest the sheet waits. It normally takes a few seconds; an account with
    hundreds of photos takes longer. */
export const DELETE_TIMEOUT_MS = 60_000;

export type DeleteAccountFailure =
  | "wrong_password"
  | "too_many_attempts"
  /** No connection: it never got there, or its answer never came back. */
  | "offline"
  /** Not deleted, or no answer to say so. */
  | "failed";

export type DeleteInvoke = (signal: AbortSignal) => Promise<{ data: unknown; error: unknown }>;

async function failureOf(error: unknown): Promise<DeleteAccountFailure> {
  if (error instanceof FunctionsFetchError) return "offline";
  if (!(error instanceof FunctionsHttpError)) return "failed";
  const response = error.context as Response;
  if (response.status === 429) return "too_many_attempts";
  const body: { error?: unknown } | null = await response.json().catch(() => null);
  return body?.error === "wrong_password" ? "wrong_password" : "failed";
}

/** Asks for the account to be deleted, once `ready` is over (nothing of the
    client's still on its way to the server). Never rejects, and returns within
    `timeoutMs`, the wait included. */
export async function deleteAccount(
  invoke: DeleteInvoke,
  { ready, timeoutMs = DELETE_TIMEOUT_MS }: { ready?: Promise<void>; timeoutMs?: number } = {},
): Promise<"deleted" | DeleteAccountFailure> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"failed">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("failed");
    }, timeoutMs);
  });
  // A call that fails after the timeout (the abort itself) lands here and is
  // swallowed; the race has already been decided.
  const answered = (async () => {
    try {
      await ready;
      // The sheet has said it failed: it must not be deleted behind their back.
      if (controller.signal.aborted) return "failed";
      const { data, error } = await invoke(controller.signal);
      if (error) return await failureOf(error);
      return (data as { deleted?: unknown } | null)?.deleted === true ? "deleted" : "failed";
    } catch {
      return "failed";
    }
  })();
  try {
    return await Promise.race([answered, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

type SessionAuth = {
  getUser(): Promise<{ error: unknown }>;
  signOut(options: { scope: "local" }): Promise<{ error: unknown }>;
};

/**
 * For a session whose profile is missing, which every account has: the account
 * may have been deleted while this phone was signed in (from another one, by
 * hand, or from here with the answer lost). If Auth says so, closes the session
 * and forgets the account. True when there is no session left to go on with; one
 * that can't be closed (no connection) stays for the next time the app opens.
 */
export async function closeIfDeleted(auth: SessionAuth, forget: () => Promise<void>): Promise<boolean> {
  const { error } = await auth.getUser();
  if (isAuthSessionMissingError(error)) return true;
  if (!isAuthApiError(error) || error.code !== "user_not_found") return false;
  const { error: kept } = await auth.signOut({ scope: "local" });
  if (kept) return false;
  await forget().catch(() => {});
  return true;
}

/** A key of the phone's storage that must go with a deleted account: what a
    normal sign-out leaves for the next sign-in. The onboarding mark, the chosen
    training day and the exercise in progress say whose they are. The
    shopping-list ticks only say of which plan, so all of them go: on a shared
    phone another client may have to tick theirs again. */
export function isAccountKey(key: string, userId: string): boolean {
  return (
    key === `hokage-onboarded-${userId}` ||
    key === `day_override_v1:${userId}` ||
    key === `exercise_session_v1:${userId}` ||
    key.startsWith("hokage-shopping-")
  );
}
