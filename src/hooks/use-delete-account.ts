import { onlineManager } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { useAuth } from "@/src/hooks/use-auth";
import { deleteAccount, type DeleteAccountFailure } from "@/src/lib/delete-account";
import { forgetAccount } from "@/src/lib/forget-account";
import { clearPhotoQueue, holdPhotoQueue, releasePhotoQueue } from "@/src/lib/photo-queue";
import { createSingleFlight } from "@/src/lib/single-flight";
import { supabase } from "@/src/utils/supabase";

/**
 * «Eliminar mi cuenta»: asks the server (src/lib/delete-account.ts), and once it
 * says «deleted» takes the client out of this phone. `onDeleted` runs in
 * between, while the screen that asked is still there.
 */
export function useDeleteAccount() {
  const { user, signOut } = useAuth();
  const userId = user?.id;
  const [deleting, setDeleting] = useState(false);
  // `deleting` only changes after a render, so two quick taps would both ask.
  const [once] = useState(createSingleFlight);

  const remove = useCallback(
    async (password: string, onDeleted: () => void): Promise<DeleteAccountFailure | null> => {
      let failure: DeleteAccountFailure | null = null;
      await once(async () => {
        if (!onlineManager.isOnline()) {
          failure = "offline";
          return;
        }
        setDeleting(true);
        const result = await deleteAccount(
          (signal) => supabase.functions.invoke("delete-account", { body: { password }, signal }),
          { ready: holdPhotoQueue() },
        );
        if (result === "deleted") await clearPhotoQueue();
        releasePhotoQueue();
        setDeleting(false);
        if (result !== "deleted") {
          failure = result;
          return;
        }
        onDeleted();
        // The account is gone whatever happens from here on. A sign-out that
        // finds no connection leaves the session: the auth provider closes it
        // the next time the app opens (closeIfDeleted).
        await signOut().catch(() => {});
        if (userId != null) await forgetAccount(userId).catch(() => {});
      });
      return failure;
    },
    [once, signOut, userId],
  );

  return { remove, deleting };
}
