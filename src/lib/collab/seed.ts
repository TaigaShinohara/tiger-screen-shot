// When an empty room may be filled with this device's canvas.
//
// Seeding on a timer alone is the bug: on a slow line a peer's document has not
// arrived after a couple of seconds, so the late client seeds an older snapshot,
// and two clients that each create the same board id produce two Y.Maps for one
// key. Yjs keeps one of them whole and the other's elements are gone. So the
// decision looks at who is there, not only at the clock.

/** How long to wait for a peer that is connected but has not sent its document. */
export const SEED_MAX_WAIT_MS = 45_000;
/** Before this, nothing is decided: peers need a moment to answer. */
export const SEED_GRACE_MS = 2_500;

export interface SeedState {
  /** The shared document holds no boards yet. */
  docEmpty: boolean;
  /** Other browsers seen in the room (awareness or open connections). */
  peerCount: number;
  /** Every connected peer has finished sending its document. */
  peersSynced: boolean;
  /** The signalling server is reachable, so "nobody is here" can be believed. */
  signalingUp: boolean;
  elapsedMs: number;
}

export type SeedDecision = 'seed' | 'wait' | 'skip';

export function decideSeed(state: SeedState): SeedDecision {
  if (!state.docEmpty) return 'skip';
  if (state.elapsedMs < SEED_GRACE_MS) return 'wait';
  if (state.peerCount > 0 && !state.peersSynced) {
    // Never seed over a peer that is there and will not send. The first local
    // edit still writes the canvas, which is what the person asked for.
    return state.elapsedMs >= SEED_MAX_WAIT_MS ? 'skip' : 'wait';
  }
  if (!state.signalingUp) return state.elapsedMs >= SEED_MAX_WAIT_MS ? 'skip' : 'wait';
  return 'seed';
}
