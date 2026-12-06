// Entry point: the MCP relay and the live-editing signalling server, in one
// process. The routes are in relay.js and collab.js; this file only reads the
// environment, starts listening and handles shutdown.

import { createCollab, collabConfigFromEnv } from './collab.js';
import { createRelay } from './relay.js';

const PORT = Number(process.env.PORT || 8722);

// Live editing's signalling endpoint. It shares this container and nothing
// else: no state, no route and no credential in common. See collab.js for why
// it is here rather than in a service of its own.
//
// Refuses to start without POCKETBASE_URL unless COLLAB_ALLOW_ANONYMOUS=1 says
// the box is a laptop: an unset variable must never turn auth off by accident.
const collab = createCollab(collabConfigFromEnv());
const { server, shutdown } = createRelay({ collab });

server.listen(PORT, () => {
  console.log(`[mcp-relay] listening on :${PORT}`);
});

let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (shuttingDown) return process.exit(0);
    shuttingDown = true;
    shutdown();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  });
}
