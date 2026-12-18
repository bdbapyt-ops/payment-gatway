# Deploy the Dashboard to Render

The merchant dashboard is a Vite static site. The root `render.yaml` defines
the Render Blueprint service, build command, publish directory, required
build-time variables, and SPA fallback for React Router routes.

## Before deploying

1. Connect the repository containing the root `render.yaml` to a Git provider
   supported by Render. If it has no commits yet, push the dashboard deployment
   files first.
2. Deploy the backend separately as an HTTPS Render Web Service, or provide
   another production HTTPS API endpoint. The dashboard alone does not provide
   backend APIs.
3. In Render, create a Blueprint from the repository root and select
   `render.yaml`. Render will request the `sync: false` variables during
   service setup.

## Dashboard environment variables

Set these in the Render dashboard service. They are read at build time and
embedded in the public JavaScript bundle, so only use public client
configuration here:

| Variable                            | Value                                                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`                 | HTTPS origin of the deployed backend, for example `https://your-api.onrender.com` (no path or trailing slash). |
| `VITE_FIREBASE_API_KEY`             | Web app API key from the Firebase project.                                                                     |
| `VITE_FIREBASE_AUTH_DOMAIN`         | Web app auth domain from Firebase configuration.                                                               |
| `VITE_FIREBASE_PROJECT_ID`          | Firebase project ID.                                                                                           |
| `VITE_FIREBASE_STORAGE_BUCKET`      | Web app storage bucket value.                                                                                  |
| `VITE_FIREBASE_APP_ID`              | Web app ID.                                                                                                    |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Web app messaging sender ID.                                                                                   |

These Firebase values identify the web app; they are not Firebase Admin
credentials. Never add service-account keys, merchant API secrets, device
secrets, or webhook secrets to `VITE_*` variables.

## After the first deploy

1. Copy the dashboard's exact HTTPS origin, such as
   `https://payment-gateway-dashboard.onrender.com`.
2. Add its hostname (without `https://` or a path) to Firebase Authentication's
   authorized domains.
3. Set the backend's `DASHBOARD_ORIGIN` to that exact HTTPS origin. The
   backend permits only this configured origin in production; redeploy/restart
   the backend after changing it.
4. Confirm the dashboard's `VITE_API_BASE_URL` points to the deployed backend,
   not the dashboard URL. Changing a `VITE_*` variable requires a new dashboard
   build/deploy.
5. Configure the backend's `PUBLIC_BASE_URL` to its own public HTTPS origin
   for hosted checkout URLs.

## Manual Static Site settings

If creating a Static Site instead of using the Blueprint:

- Root Directory: `dashboard`
- Build Command: `npm ci && npm run build`
- Publish Directory: `dist`
- Rewrite rule: source `/*` to destination `/index.html`
- Add all `VITE_*` variables listed above.

Render deployment has not been run; the production backend URL and
Render/Firebase service configuration still need to be supplied.
