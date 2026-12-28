# Local invoice review test

The normal semantic suite exercises the cron handler, PostgreSQL policies, retry path and server-rendered Waiting page. To include an offline browser, use Node 22, a local Chromium executable and two test tools installed outside the application.

```sh
npm ci --legacy-peer-deps --no-audit --no-fund
npm audit --omit=dev --audit-level=high
tools_dir=$(mktemp -d)
npm install --prefix "$tools_dir" playwright-core@1.66.1 esbuild@0.28.2
NODE_PATH="$tools_dir/node_modules" NANTI_LOCAL_CHROMIUM="$(command -v chromium)" \
  node --test tests/invoice-review.cjs
```

Confirm both Chromium diagnostics appear. An unset or empty executable path selects the non-browser suite.

The test bundles the Import and Waiting React routes with local store, navigation and app shell adapters. It uses an offline browser and a temporary PGlite database with a minimal waiting table, the repository's ownership policies and the invoice migration. Synthetic identities use the authenticated PostgreSQL role and a transaction-local user identifier. The worker uses a local HTTP adapter with explicit invocation and a fixed clock. No environment file, provider secrets, deployed database, login, network delivery or real scheduler is needed.

The injected invoice failure is intentional. The same tick must deliver one ordinary reminder to an in-memory sink. The next tick can prepare the invoice, and two retries must leave a single draft. After a database restart, the owner can read and mark the draft received. The second user cannot read or change the owner's row. This does not test hosted authentication, deployment cadence or device push.
