# Frontend deployment and live verification

Issue: #53 (part of #5). This file is the record of the live checks. **Nothing below is a result until a row is filled in with a date and an outcome.** Mocked tests (`npm test`) show the screens follow the API contract; they do not establish live integration, so they are not listed here as evidence.

The file name was proposed in the pull request; rename it if the team agrees on another.

## How to reproduce

Instructions, commands and the step-by-step journey are in [`frontend/README.md`](../frontend/README.md#netlify-deployment) (sections "Netlify deployment" and "Live verification"). Summary:

1. Deploy the `frontend/` directory to Netlify with `VITE_API_BASE_URL` and `VITE_GOOGLE_CLIENT_ID`.
2. Ask Gateway & Infrastructure to allow the exact Netlify origin (`CORS_ALLOWED_ORIGINS` on the gateway, `IDENTITY_ALLOWED_ORIGINS` on Identity; the Oracle setup uses the `frontend_origin` variable), and add it to the Google OAuth client's authorized JavaScript origins.
3. Run `node scripts/verifyDeployment.mjs --site <site> --api <gateway>` from `frontend/` and paste its output below.
4. Run the manual journey with two Google accounts and fill in the tables.

Do not record tokens, cookies, email addresses, client secrets or screenshots that show them. Use "account A" (owner) and "account B" (member).

## Known state before the first run

Taken from `docs/oracle-deployment.md`: the Oracle gateway is reachable over HTTPS and answered an unauthenticated request with `401 AUTH_REQUIRED`. The frontend origin was not yet configured there, so browser sign-in from Netlify could not work until it is set. This is not a result of this verification.

## Run details

| Item | Value |
| --- | --- |
| Date and time (with time zone) | _not run yet_ |
| Frontend origin (Netlify) | _not run yet_ |
| Gateway URL | _not run yet_ |
| Git commit deployed | _not run yet_ |
| Performed by | _not run yet_ |
| Services running (Identity & Workspace, Task, Notification) | _not run yet_ |

## 1. Build and configuration

| Check | Result | Notes |
| --- | --- | --- |
| Production build passes in CI (typecheck, tests, build, build-output scan) | _not run yet_ | link the green run |
| `node scripts/checkDist.mjs dist --expect-api-url <gateway>` passes on the deployed build | _not run yet_ | |
| Netlify environment contains only `VITE_API_BASE_URL` and `VITE_GOOGLE_CLIENT_ID` | _not run yet_ | |

## 2. Automated deployed-site check

Paste the output of `node scripts/verifyDeployment.mjs ...` here.

```text
not run yet
```

## 3. Origin, sign-in, expiry and routes

| Check | Result | Notes |
| --- | --- | --- |
| Google sign-in works on the Netlify origin over HTTPS (no origin error) | _not run yet_ | |
| Reloading a deep link shows the app, asks for sign-in, then returns to that page | _not run yet_ | |
| Sign-out clears the session; Back does not show protected pages | _not run yet_ | |
| Expired or rejected session returns to sign-in without stale data | _not run yet_ | how expiry was produced |

## 4. Two-user journey

| Step | Result | Notes |
| --- | --- | --- |
| A creates a workspace and boards | _not run yet_ | |
| A invites B; B sees the invitation notification and accepts | _not run yet_ | |
| A creates a task, assigns B, moves it to another board | _not run yet_ | |
| A comments with an explicit mention of B | _not run yet_ | |
| B refreshes notifications, sees assignment and mention, marks one read, unread count updates | _not run yet_ | |

## 5. Restrictions and failure handling

| Check | Result | Notes |
| --- | --- | --- |
| Member B has no owner controls; owner-only actions are refused | _not run yet_ | |
| After removal, B sees "not available" for the workspace and task | _not run yet_ | |
| Deleted task, board and workspace show "not available" from stale links | _not run yet_ | |
| A stopped service gives a recoverable message and "Try again" works afterwards | _not run yet_ | which service, how stopped |
| A stale-version edit shows the conflict message and the latest data | _not run yet_ | |

## Defects found

| # | Description | Owner | Status |
| --- | --- | --- | --- |
| | _none recorded yet_ | | |

## Remaining limits

To be completed from the actual run. Known before running:

- Google sign-in and the two-user journey need real accounts, so they are manual and cannot run in CI.
- A `Content-Security-Policy` is not set; add it only after trying it against the real sign-in.
- The session token is kept in memory only, so a reload requires signing in again by design.
- Netlify deploy previews have their own origins and are not covered unless those origins are allowed by the gateway and Google.
