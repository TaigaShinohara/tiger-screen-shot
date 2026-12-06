"use client";

// "This window can no longer save."
//
// Shown for good once the local database has been closed under this window
// (another window opened a newer version). Nothing here can reopen it, so the
// one way out is a reload, and the banner stays until then.

import { useSyncExternalStore } from 'react';
import { AlertTriangleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { isDatabaseClosed, subscribeDatabaseStatus } from '@/lib/databaseStatus';

export function DatabaseClosedBanner() {
  const closed = useSyncExternalStore(subscribeDatabaseStatus, isDatabaseClosed, () => false);
  if (!closed) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-3 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive"
    >
      <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p className="flex-1 leading-relaxed">
        Changes are not being saved. Another window updated the app&apos;s storage. Reload this window to keep working
      </p>
      <Button variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}
