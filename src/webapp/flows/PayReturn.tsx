'use client';

/* Common landing pages for Razorpay's hosted checkout: /app/success and /app/failure.
   Every purchase place (paywall, Settings → Subscription, Wallet…) returns here; we remember the
   result, go back to the screen the purchase started from, and the result popup shows there. */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { markPayReturn } from '../payments';
import { Spinner } from '../components/ui';

export default function PayReturn({ result }: { result: 'success' | 'failure' }) {
  const router = useRouter();
  // The label isn't trusted either way: the backend status check decides what is shown.
  useEffect(() => { void result; router.replace(markPayReturn()); }, [result, router]);
  return <div className="shell-boot"><Spinner /></div>;
}
