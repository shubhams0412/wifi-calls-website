# Wi-Fi Calling & Texting — Web App

Next.js (App Router, TypeScript) web app: the iPhone app's screens in the browser, under `/app`
(`/` redirects there). Sign-in with Firebase phone auth; calls, texts, voicemail, chat and groups
through the Wi-Fi Calls backend (Symfony mobile API), QuickBlox, Twilio and Vonage.

The **marketing website** is a separate project on branch `website`. The web app links to its
Privacy and Terms pages through `NEXT_PUBLIC_SITE_URL`.

## Run locally

Requires Node.js 20+. Copy the variables into `.env.local` (names in `.env.example`).

```bash
npm install
npm run dev          # http://localhost:3000/app
```

Other scripts: `npm run build`, `npm start`, `npm run typecheck`.

## Deploy (Vercel)

1. Import the repository in Vercel and pick branch `webapp` (framework: Next.js).
2. Set the environment variables:

| Variable | Purpose |
| --- | --- |
| `WC_API_URL`, `WC_ENCRYPTION_KEY`, `WC_ENCRYPTION_IV`, `WC_JWT_SECRET`, `WC_APP_HEADER_NAME`, `WC_APP_HEADER_VALUE` | Backend API. Server-only. The key and IV must match the backend's (staging uses the iPhone app's) |
| `WC_QB_APP_ID`, `WC_QB_AUTH_KEY`, `WC_QB_AUTH_SECRET`, `WC_QB_ACCOUNT_KEY`, `WC_QB_API_ENDPOINT` | QuickBlox chat and app-to-app calls. Server-only |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `…_APP_ID`, `…_AUTH_DOMAIN`, `…_PROJECT_ID` | Firebase Web app (phone sign-in) |
| `NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY` | App Check, reCAPTCHA Enterprise (Fraud Defense) site key for this domain |
| `NEXT_PUBLIC_SITE_URL` | The website's address, for the Privacy / Terms / home links |
| `NEXT_PUBLIC_WEB_PAYMENTS` | Web checkout with Razorpay (Lite / Pro / coins) is on by default (backend `docs/web-payments.md` must be set up). `0`: buttons point to the iPhone app instead. Backend `PAYMENT_RETURN_URL` = `https://<this domain>/app`; Razorpay returns to `/app/success` or `/app/failure` (common for every purchase place) |

Never set `NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN` on Vercel: it's for local development only.

3. Deploy.

## How it talks to the backend

The browser never calls the backend directly. It calls `/api/wc/<action>`
(`src/app/api/wc/[action]/route.ts`), which encrypts the body and the `authToken` header
(AES-256-CBC, as the iPhone app does), keeps the user's `authKey` in an httpOnly cookie and
forwards to `…/api/v1/wsqr_*`. QuickBlox sessions are signed on the server too
(`src/server/wc/quickblox.ts`); the browser only receives a session token.

## Project layout

```
src/
  app/
    app/               routes: /app/dial, /app/calls/…, /app/messages/…, /app/contacts/…, /app/settings/…
    api/wc/            backend proxy (one route, many actions)
  server/wc/           backend client (encryption, JWT) and QuickBlox sign-in. Server-only
  webapp/
    api.ts, sync.ts    browser → /api/wc, and mapping backend data into the store
    store.ts, data.ts  app data store (zustand, persisted to localStorage) and types
    chat.ts            QuickBlox chat and groups
    rtc.ts             app-to-app voice / video / group calls (QuickBlox WebRTC)
    phone.ts           calls to phone numbers (Twilio or Vonage, chosen by the backend)
    firebase.ts        phone sign-in and App Check
    site.ts            links to the separate website
    components/, flows/, calls/, messages/, contacts/, settings/   screens
  styles/              wa-*.css (scoped under .wa-root)
```
