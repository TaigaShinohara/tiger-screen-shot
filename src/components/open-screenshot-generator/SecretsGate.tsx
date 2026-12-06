"use client";
import { useEffect, useState, type ReactNode } from "react";
import { migrateRoomKeys } from "@/lib/collab/roomKeys";
import { toast } from "@/hooks/use-toast";
import { secretsReady, subscribeSecretErrors } from "@/lib/secretStore";
import { EditorChromeSkeleton } from "./EditorChromeSkeleton";

/** The longest the editor waits for the keychain. A permission prompt left open must not hold the app shut. */
const WAIT_MS = 10_000;

/**
 * Holds the editor back until the saved keys have been read from the system
 * keychain (src/lib/secretStore.ts). The stores that keep them answer
 * synchronously, so a screen that read them first would see no key at all.
 * On the web there is nothing to wait for, and it passes straight through.
 *
 * If the keychain is slow, the editor opens anyway after WAIT_MS; the stores
 * hear when the keys arrive and draw again.
 */
export function SecretsGate({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => alive && setOpen(true), WAIT_MS);
    void secretsReady().then(() => alive && setOpen(true));
    // Room keys an earlier version left in IndexedDB move to the keychain; a failure keeps them for the next start.
    void secretsReady().then(migrateRoomKeys).catch(() => undefined);
    // Told once per kind of trouble, so a keychain that refuses every save does not bury the editor in toasts.
    let told = 0;
    const stop = subscribeSecretErrors(() => {
      if (told++ > 0) return;
      toast({
        title: "Couldn't use the system keychain",
        description: "Saved keys may be forgotten when the app closes. Open the key dialog again to re-enter them.",
        variant: "destructive",
      });
    });
    return () => {
      alive = false;
      window.clearTimeout(timer);
      stop();
    };
  }, []);

  return open ? <>{children}</> : <EditorChromeSkeleton />;
}
