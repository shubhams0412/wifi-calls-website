import { redirect } from 'next/navigation';

/** Dial is the default tab, as in the iOS app. The query string is kept, so Razorpay's return
    (/app?result=success | cancel) still reaches the web app's payment check. */
export default async function AppIndex({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const x of [v ?? []].flat()) q.append(k, x);
  const qs = q.toString();
  redirect('/app/dial' + (qs ? `?${qs}` : ''));
}
