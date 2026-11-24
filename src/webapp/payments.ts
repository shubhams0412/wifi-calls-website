'use client';

/* Web purchases: Lite / Pro subscriptions and coin packs, paid in Razorpay Checkout.
   The backend creates the payment through the payment middleware (it never sees card details);
   Razorpay checkout.js takes the payment in the page; the middleware's webhook tells the backend;
   we poll the status until the plan or coins show up. See backend docs/web-payments.md. */
import { create } from 'zustand';
import { wc } from './api';
import { getData } from './store';
import { loadCredit } from './sync';
import { alertDialog, confirmDialog, promptDialog, toast } from './ui';

export type WebTier = 'lite' | 'pro' | 'coins';
export interface WebPlan {
  slug: string; name: string; tier: WebTier; type: 'recurring' | 'one_time'; interval: 'week' | 'month' | 'year' | null;
  price: number; currency: string; coins: number | null; free_us_ca_minutes: number | null; is_available: boolean;
}
export interface WebSubscription {
  plan_slug: string | null; plan_name: string | null; tier: 'lite' | 'pro' | null; price: number | null; currency: string | null;
  purchase_date: string | null; expires_date: string | null; cancellation_date: string | null; is_auto_renew: boolean; is_active: boolean;
}
interface Checkout {
  token: string; type: 'recurring' | 'one_time'; key: string; url: string; name: string; description: string;
  subscription_id?: string | null; order_id?: string | null; prefill?: { email?: string; contact?: string };
}
interface PayState { loaded: boolean; available: boolean; plans: WebPlan[]; subscription: WebSubscription | null; busy: string | null; confirming: boolean }

export const usePay = create<PayState>()(() => ({ loaded: false, available: false, plans: [], subscription: null, busy: null, confirming: false }));

/** Rollout switch: web checkout is offered only when NEXT_PUBLIC_WEB_PAYMENTS=1 (otherwise the App Store). */
export const WEB_PAYMENTS = process.env.NEXT_PUBLIC_WEB_PAYMENTS === '1';

const PENDING_TOKEN = 'wc-pay-token'; // a checkout that left the page (hosted Razorpay link)
const PENDING_PLAN = 'wc-pay-plan';   // a plan chosen before sign-in (first-launch flow)
const POLL_MS = 3000;
const POLL_FOR_MS = 120_000;

const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k) ?? localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string, persist = false) => { try { (persist ? localStorage : sessionStorage).setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); localStorage.removeItem(k); } catch { /* private mode */ } },
};

export async function loadPayPlans() {
  const r = await wc<{ available: boolean; plans: WebPlan[]; subscription: WebSubscription | null }>('payPlans');
  if (r.ok && r.data) usePay.setState({ loaded: true, available: !!r.data.available, plans: r.data.plans ?? [], subscription: r.data.subscription ?? null });
  else usePay.setState({ loaded: true });
  return r;
}

export const webPlan = (slug: string) => usePay.getState().plans.find((p) => p.slug === slug && p.is_available) ?? null;
export const planSlug = (tier: 'lite' | 'pro', period: string) => `${tier}-${period}`; // period: weekly | monthly | yearly

const PER: Record<string, string> = { week: 'week', month: 'month', year: 'year' };
export const money = (p: Pick<WebPlan, 'price' | 'currency'>) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: p.currency || 'USD' }).format(p.price);
export const priceLabel = (p: WebPlan) => money(p) + (p.interval ? `/${PER[p.interval]}` : '');

/** Starts a purchase and resolves true once the backend confirms it (plan active / coins added). */
export async function buyWebPlan(slug: string): Promise<boolean> {
  if (usePay.getState().busy) return false;
  if (!getData().user.id) {
    // Not signed in yet (first-launch flow): remember the plan and offer it again after sign-in.
    store.set(PENDING_PLAN, slug, true);
    return false;
  }
  usePay.setState({ busy: slug });
  try {
    const checkout = await startCheckout(slug);
    if (!checkout) return false;
    const outcome = await openCheckout(checkout);
    if (outcome === 'left') return false; // went to Razorpay's hosted page; resumed when it returns
    if (outcome === 'dismissed') { toast('Payment cancelled.'); return false; }
    if (outcome !== 'paid') { await alertDialog('Payment didn’t go through', outcome || 'Your card wasn’t charged. Please try again or use another payment method.'); return false; }
    return await confirmPayment(checkout.token, checkout.type);
  } finally {
    usePay.setState({ busy: null });
  }
}

async function startCheckout(slug: string): Promise<Checkout | null> {
  let email: string | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await wc<{ checkout?: Checkout; requires_email?: boolean; requires_subscription?: boolean; has_active_subscription?: boolean }>(
      'payStart', email ? { plan: slug, email } : { plan: slug });
    if (r.ok && r.data?.checkout) return r.data.checkout;
    if (r.data?.requires_email) {
      const v = await promptDialog({ title: attempt ? r.message : 'Your email for the receipt', placeholder: 'you@example.com', value: email, ok: 'Continue' });
      if (v === null) return null;
      email = v.trim();
      continue;
    }
    await alertDialog(r.data?.has_active_subscription ? 'You already have a plan' : r.data?.requires_subscription ? 'Subscribe first' : 'Couldn’t start the payment',
      r.message || 'Please try again.');
    return null;
  }
  return null;
}

/* ---------- Razorpay Checkout ---------- */

interface RazorpayInstance { open(): void; on(event: string, cb: (e: { error?: { description?: string } }) => void): void }
type RazorpayCtor = new (options: Record<string, unknown>) => RazorpayInstance;

let scriptLoading: Promise<RazorpayCtor> | null = null;
function loadRazorpay(): Promise<RazorpayCtor> {
  const w = window as unknown as { Razorpay?: RazorpayCtor };
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  scriptLoading ??= new Promise<RazorpayCtor>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.async = true;
    s.onload = () => (w.Razorpay ? resolve(w.Razorpay) : reject(new Error('Razorpay unavailable')));
    s.onerror = () => { scriptLoading = null; reject(new Error('Razorpay unavailable')); };
    document.head.appendChild(s);
  });
  return scriptLoading;
}

/** 'paid' | 'dismissed' | 'left' (redirected to the hosted page) | a failure message. */
async function openCheckout(c: Checkout): Promise<string> {
  const id = c.type === 'recurring' ? c.subscription_id : c.order_id;
  if (id && c.key) {
    try {
      const Razorpay = await loadRazorpay();
      return await new Promise<string>((resolve) => {
        let done = false;
        const finish = (v: string) => { if (!done) { done = true; restoreScroll(); resolve(v); } };
        const rzp = new Razorpay({
          key: c.key,
          ...(c.type === 'recurring' ? { subscription_id: id } : { order_id: id }),
          name: c.name,
          description: c.description,
          prefill: c.prefill ?? {},
          theme: { color: '#5B2C9F' },
          handler: () => finish('paid'),
          modal: { ondismiss: () => finish('dismissed'), confirm_close: true },
        });
        rzp.on('payment.failed', (e) => finish(e?.error?.description || 'The payment failed.'));
        rzp.open();
      });
    } catch {
      // Script blocked or offline: fall through to the hosted page.
    }
  }
  store.set(PENDING_TOKEN, `${c.type}:${c.token}`);
  window.location.assign(c.url);
  return 'left';
}

/** Two checkouts (or a closed one) can leave the body unscrollable. */
function restoreScroll() {
  document.body.style.overflow = '';
  document.documentElement.style.overflow = '';
}

/* ---------- confirmation ---------- */

/** Polls the backend until the webhook has landed. */
async function confirmPayment(token: string, type: Checkout['type']): Promise<boolean> {
  usePay.setState({ confirming: true });
  toast('Confirming your payment…');
  try {
    const until = Date.now() + POLL_FOR_MS;
    while (Date.now() < until) {
      const r = await wc<{ is_active?: boolean }>('payStatus', { token });
      if (r.ok && r.data?.is_active) {
        await Promise.all([loadCredit(), loadPayPlans()]);
        toast(type === 'one_time' ? 'Coins added to your balance.' : 'You’re subscribed. Enjoy!');
        return true;
      }
      await new Promise((res) => setTimeout(res, POLL_MS));
    }
    await alertDialog('Still confirming your payment', 'Razorpay can take a few minutes to confirm. Your plan or coins will appear automatically. If they don’t within an hour, contact support; you won’t be charged twice.');
    setTimeout(() => { loadCredit(); loadPayPlans(); }, 60_000);
    return false;
  } finally {
    usePay.setState({ confirming: false });
  }
}

/** On app start: finish a checkout that went to Razorpay's hosted page, or offer a plan chosen before sign-in. */
export async function resumePendingPayment() {
  const pending = store.get(PENDING_TOKEN);
  if (pending) {
    store.del(PENDING_TOKEN);
    const [type, token] = pending.split(':') as [Checkout['type'], string];
    const cancelled = new URLSearchParams(window.location.search).get('result') === 'cancel';
    if (cancelled) toast('Payment cancelled.');
    else if (token) await confirmPayment(token, type);
    return;
  }
  const slug = store.get(PENDING_PLAN);
  if (slug && getData().user.id) {
    store.del(PENDING_PLAN);
    if (!usePay.getState().loaded) await loadPayPlans();
    const p = webPlan(slug);
    if (!p || getData().tier === p.tier || getData().tier === 'pro') return;
    if (await confirmDialog({ title: `Subscribe to ${p.name}?`, message: `${priceLabel(p)} · cancel anytime. You picked this plan before signing in.`, ok: 'Continue to payment', cancel: 'Not now' })) {
      await buyWebPlan(slug);
    }
  }
}

/** Stops auto-renewal of the web subscription; access continues until it ends. */
export async function cancelWebSubscription() {
  const sub = usePay.getState().subscription;
  const ends = sub?.expires_date ? new Date(sub.expires_date).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '';
  const ok = await confirmDialog({
    title: 'Cancel auto-renew?',
    message: `You keep ${sub?.tier === 'pro' ? 'Pro' : 'Lite'} until ${ends || 'the end of this period'}. After that it won’t renew and you won’t be charged again.`,
    ok: 'Cancel auto-renew', cancel: 'Keep it', danger: true,
  });
  if (!ok) return;
  const r = await wc('payCancel');
  if (!r.ok) return alertDialog('Couldn’t cancel', r.message || 'Please try again.');
  await loadPayPlans();
  toast(r.message || 'Auto-renew is off.');
}
