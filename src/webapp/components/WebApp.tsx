'use client';

/* Root of the web app: waits for saved data, then shows the pre-login flows
   (splash → onboarding → paywall → auth → permissions) or the main shell. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Flows from '../flows/Flows';
import { hydrateApp, useApp } from '../store';
import { signOutLocal, startPolling, syncAll } from '../sync';
import { wc } from '../api';
import { loadPayPlans, resumePendingPayment, takeReturnPath, WEB_PAYMENTS } from '../payments';
import Overlays from './Overlays';
import Shell from './Shell';
import { Spinner } from './ui';

export default function WebApp({ children }: { children: ReactNode }) {
  const hydrated = useApp((s) => s.hydrated);
  const stage = useApp((s) => s.data.stage);

  useEffect(() => { hydrateApp(); }, []);

  // Back from Razorpay's hosted page: go straight to the screen the purchase started from,
  // showing the loader (not the landing page) until it's there.
  const router = useRouter();
  const pathname = usePathname();
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => {
    const path = takeReturnPath();
    if (path) { setReturnTo(path); router.replace(path); }
  }, [router]);
  const redirecting = !!returnTo && pathname !== returnTo.split('?')[0];

  // Count launches once per page load (drives the rating-screen interval).
  useEffect(() => {
    if (hydrated) useApp.getState().mutate((d) => { d.launches = (d.launches || 0) + 1; });
  }, [hydrated]);

  // Signed in from an earlier visit: confirm the session is still valid, then refresh everything.
  // The cached copy shows meanwhile; a revoked session goes back to sign-in.
  useEffect(() => {
    if (!hydrated || useApp.getState().data.stage !== 'main') return;
    wc('session', undefined, undefined, 'GET').then((r) => {
      if (r.code === 401) return signOutLocal();
      syncAll();
      startPolling();
    });
  }, [hydrated]);

  // Web payments: once on the main screens, finish a checkout that returned from Razorpay's hosted
  // page, or offer the plan picked before sign-in (first-launch flow).
  const resumed = useRef(false);
  useEffect(() => {
    if (!hydrated || stage !== 'main' || resumed.current || !WEB_PAYMENTS || redirecting) return;
    resumed.current = true;
    loadPayPlans().then(() => resumePendingPayment());
  }, [hydrated, stage, redirecting]);

  return (
    <div className="wa-root">
      {!hydrated || redirecting ? <div className="shell-boot"><Spinner /></div> : stage === 'main' ? <Shell>{children}</Shell> : <div className="flow-scroll"><Flows /></div>}
      {hydrated && <Overlays />}
    </div>
  );
}
