'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { APPROVAL_TIMEOUT_MS } from '@/lib/mcp/desktopMcpServer';
import type { ApprovalRequest } from '@/lib/mcp/approval';

/**
 * The only way an agent call that sends something out or removes the user's
 * work gets a yes. `ask` is handed to the MCP api; it resolves true after a
 * real click on Allow and false for everything else. Nothing the model sends
 * reaches this state, and a call that arrives while one is open is refused
 * rather than queued behind it.
 */
export function useAgentApproval() {
  const [pending, setPending] = useState<ApprovalRequest | null>(null);
  const resolver = useRef<((allowed: boolean) => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settle = useCallback((allowed: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const resolve = resolver.current;
    resolver.current = null;
    setPending(null);
    resolve?.(allowed);
  }, []);

  const ask = useCallback((request: ApprovalRequest) => new Promise<boolean>((resolve) => {
    if (resolver.current) {
      resolve(false);
      return;
    }
    resolver.current = resolve;
    setPending(request);
    timer.current = setTimeout(() => settle(false), APPROVAL_TIMEOUT_MS);
  }), [settle]);

  useEffect(() => () => settle(false), [settle]);

  return { pending, ask, settle };
}

export function AgentApprovalDialog({ pending, settle }: { pending: ApprovalRequest | null; settle: (allowed: boolean) => void }) {
  const details = pending?.details;
  const destructive = pending?.kind === 'destructive';
  return (
    <AlertDialog open={!!pending} onOpenChange={(open) => { if (!open) settle(false); }}>
      <AlertDialogContent data-testid="agent-approval-dialog" className="max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{details?.title ?? ''}</AlertDialogTitle>
          <AlertDialogDescription>{details ? `${details.effect}. Nothing happens unless you allow it` : ''}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto rounded-md border bg-muted/40 p-3 text-sm" data-testid="agent-approval-details">
          {details?.rows.map((row, index) => (
            <div key={`${row.label}-${index}`}>
              <div className="text-xs font-medium text-muted-foreground">{row.label}</div>
              <div className="whitespace-pre-wrap break-words">{row.value}</div>
            </div>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => settle(false)}>Deny</AlertDialogCancel>
          <AlertDialogAction
            className={destructive ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : undefined}
            onClick={(event) => {
              // A click the page itself made is not the user's.
              settle(event.isTrusted);
            }}
          >
            Allow
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
