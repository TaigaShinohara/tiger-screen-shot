/// <reference path="../pb-data/types.d.ts" />

/**
 * Turns on PocketBase's own rate limiter and gives the sign-in routes a rule of
 * their own.
 *
 * `POST /api/openscreengen/auth/google` and `/github` take no token, and each
 * call makes the box fetch from the identity provider. Without a limit, one
 * address can use that to burn the provider's quota for every user, or to keep
 * the JS VM busy. The limiter is PocketBase's, applied before the route runs.
 *
 * The rules are merged by label into whatever the dashboard already holds, so
 * a limit somebody set by hand survives, and this file is safe to run again.
 *
 * ## The safety pattern
 *
 * A migration that throws takes the backend off the air in a restart loop (the
 * sibling migrations spell that out). This one touches settings only, inside
 * a try/catch: the worst a failure costs is that the limiter stays as it was,
 * and the error is in the log.
 */
migrate(
  (app) => {
    try {
      const settings = app.settings();
      const wanted = [
        // Sign in with Google or GitHub: ten attempts a minute per address.
        { label: '/api/openscreengen/auth/', audience: '', maxRequests: 10, duration: 60 },
        // PocketBase's own password and OAuth2 sign-in, superuser included.
        { label: '*:auth', audience: '', maxRequests: 10, duration: 60 },
        // Creating anything: PocketBase's default, kept explicit.
        { label: '*:create', audience: '', maxRequests: 20, duration: 5 },
        // Everything else under /api/: PocketBase's default, kept explicit.
        { label: '/api/', audience: '', maxRequests: 300, duration: 10 },
      ];

      const rules = (settings.rateLimits.rules || []).slice();
      for (const rule of wanted) {
        const i = rules.findIndex((r) => r.label === rule.label);
        if (i === -1) rules.push(rule);
        // A rule that is already there is the operator's. Only tighten one that
        // allows more than this file asks for.
        else if (rules[i].maxRequests / Math.max(rules[i].duration, 1) > rule.maxRequests / rule.duration) rules[i] = rule;
      }
      settings.rateLimits.rules = rules;
      settings.rateLimits.enabled = true;
      app.save(settings);
    } catch (err) {
      console.warn('openscreengen: could not turn on rate limits -', err);
    }
  },
  () => {
    // Left on when rolled back: switching a limiter off is never the safe side.
  }
);
