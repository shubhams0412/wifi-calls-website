'use client';

/* Web purchases: Lite / Pro subscriptions and coin packs, paid with Razorpay through the WiFi
   backend's payment APIs (backend branch feat/razorpay-web-payments, docs/razorpay-web-payments.md).

   Rules this file keeps:
   - Prices and plans come from the backend; the browser never sends an amount.
   - Every purchase is an "attempt" with an idempotency key, saved BEFORE checkout is created, and
     its local paymentId saved BEFORE leaving the page. A retry reuses the same key, so a double
     click, timeout or reload can't create a second payment.
   - Nothing is unlocked from a redirect, return parameters or a popup callback: only
     wsqr_paymentStatus saying SUCCEEDED + FULFILLED counts.
   - Attempts are stored per signed-in account. Hosted checkout URLs are kept in memory only. */
import { create } from 'zustand';
import { wc } from './api';
import { getData } from './store';
import { loadCredit } from './sync';
import { alertDialog, confirmDialog, showPayResult, toast } from './ui';

export type PaymentType = 'RECURRING' | 'ONE_TIME';
export interface WebPlan {
  plan: string; title: string; paymentType: PaymentType; tier: 'lite' | 'pro' | null; interval: 'week' | 'month' | 'year' | null;
  amountMinor: number; currency: string; credits: number; freeUsCaMinutes: number;
}
/** The backend's view of one purchase (status, manage and cancel all return it). */
export interface PayView {
  paymentId: string; plan: string; paymentType: PaymentType; status: string; fulfillmentStatus: string | null;
  amountMinor: number; currency: string; subscriptionId: string | null; subscriptionStatus: string | null;
  periodStart: string | null; periodEnd: string | null; cancelAtPeriodEnd: boolean; fulfilledAt: string | null; reviewRequired: boolean;
  actions?: { canCancel: boolean }; alreadyCancelled?: boolean;
}
type Checkout =
  | { type: 'redirect'; url: string }
  | { type: 'razorpay_popup'; options: { key: string; subscription_id?: string | null; order_id?: string | null }; url?: string };

/** One intended purchase. `paymentId` is the backend's local UUID (never a Razorpay id). */
export interface Attempt { key: string; plan: string; type: PaymentType; paymentId?: string; at: number }

interface PayState {
  loaded: boolean; available: boolean; plans: WebPlan[];
  busy: boolean;                // creating a checkout
  attempt: Attempt | null;      // this account's unresolved purchase, if any
  view: PayView | null;         // its last known backend status
  checkoutUrl: string | null;   // hosted checkout link of the attempt (memory only)
  showPending: boolean;         // the pending-payment panel is open
  checking: boolean; checkedAt: number;
  sub: PayView | null;          // the latest current web subscription (Manage details)
  subs: PayView[];              // every current paid web subscription (e.g. a Lite and a Pro)
  cancelling: string | null;    // paymentId whose Cancel auto-renew is in progress
}

export const usePay = create<PayState>()(() => ({
  loaded: false, available: false, plans: [], busy: false, attempt: null, view: null, checkoutUrl: null,
  showPending: false, checking: false, checkedAt: 0, sub: null, subs: [], cancelling: null,
}));

/** Web checkout (Razorpay) is on by default; NEXT_PUBLIC_WEB_PAYMENTS=0 sends buyers to the App Store instead. */
export const WEB_PAYMENTS = process.env.NEXT_PUBLIC_WEB_PAYMENTS !== '0';

const PENDING_PLAN = 'wc-pay-plan';   // a plan chosen before sign-in (first-launch flow)
const RETURN_TO = 'wc-pay-return';    // the screen a same-tab checkout started from
const RETURNED = 'wc-pay-returned';   // set by /app/success and /app/failure
const STATUS_EVERY_MS = 10_000;       // the backend checks the gateway at most every 10 s per payment
const ATTEMPT_TTL_MS = 7 * 24 * 3600_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k) ?? localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string, persist = false) => { try { (persist ? localStorage : sessionStorage).setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); localStorage.removeItem(k); } catch { /* private mode */ } },
};

/* ---------- per-account storage ---------- */

const uid = () => getData().user.id || '';
const attemptKey = () => `wc-pay-attempt:${uid()}`;
const subKey = () => `wc-pay-sub:${uid()}`;
const subsKey = () => `wc-pay-subs:${uid()}`;

/** Every recurring paymentId created in this browser for this account (newest first), so Manage
    finds the subscription even if this tab never saw its confirmation. */
function knownSubs(): string[] {
  try { const v = JSON.parse(store.get(subsKey()) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && UUID.test(x)) : []; } catch { return []; }
}
function rememberSub(id: string) {
  if (!uid()) return;
  store.set(subsKey(), JSON.stringify([id, ...knownSubs().filter((x) => x !== id)].slice(0, 10)), true);
}
function forgetSub(id: string) {
  store.set(subsKey(), JSON.stringify(knownSubs().filter((x) => x !== id)), true);
  if (store.get(subKey()) === id) store.del(subKey());
}

function readAttempt(): Attempt | null {
  if (!uid()) return null;
  try {
    const a = JSON.parse(store.get(attemptKey()) ?? 'null') as Attempt | null;
    if (!a?.key || !a.plan) return null;
    // An attempt that never got a paymentId created nothing worth keeping after a day.
    if (Date.now() - a.at > (a.paymentId ? ATTEMPT_TTL_MS : 24 * 3600_000)) { store.del(attemptKey()); return null; }
    return a;
  } catch { return null; }
}
function saveAttempt(a: Attempt) {
  store.set(attemptKey(), JSON.stringify(a), true);
  usePay.setState({ attempt: a });
}
function clearAttempt() {
  stopWatching();
  store.del(attemptKey());
  usePay.setState({ attempt: null, view: null, checkoutUrl: null, showPending: false });
}
const newKey = () => `web-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

/* ---------- catalog ---------- */

export async function loadPayPlans() {
  usePay.setState({ attempt: readAttempt() });
  const r = await wc<{ plans?: WebPlan[] }>('payPlans', undefined, undefined, 'GET');
  const plans = r.ok ? (r.data?.plans ?? []) : [];
  // 503 = web checkout disabled on the backend: the App Store path is shown instead.
  usePay.setState({ loaded: true, available: plans.length > 0, plans });
  return r;
}

/** Plan key for a tier and a period ('weekly' | 'monthly' | 'yearly'), e.g. PRO_MONTHLY. */
export const planKey = (tier: 'lite' | 'pro', period: string) => `${tier}_${period}`.toUpperCase();
export const webPlan = (key: string) => usePay.getState().plans.find((p) => p.plan === key) ?? null;
export const money = (p: Pick<WebPlan, 'amountMinor' | 'currency'>) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: p.currency || 'USD' }).format(p.amountMinor / 100);
export const priceLabel = (p: WebPlan) => money(p) + (p.interval ? `/${p.interval}` : '');

/* ---------- purchase ---------- */

/**
 * Starts (or resumes) a purchase. Resolves true when a checkout is under way: the pending panel
 * or Razorpay now has the user's attention, so the caller can close its own sheet.
 */
export async function buyWebPlan(key: string): Promise<boolean> {
  if (usePay.getState().busy) return false;
  if (!uid()) {
    // Not signed in yet (first-launch flow): remember the plan and offer it again after sign-in.
    store.set(PENDING_PLAN, key, true);
    return false;
  }
  const plan = webPlan(key);
  if (!plan) { await alertDialog('Plan unavailable', 'This plan can’t be bought on the web right now. Please pick another one.'); return false; }

  let a = readAttempt();
  if (a?.paymentId) {
    // An earlier purchase in this browser: settle it first. Paid → its success popup and no second
    // checkout. Expired → dropped quietly, then a new checkout. Still open → its panel.
    const v = await checkPayment({ force: true, quiet: true });
    if (v && v.status === 'SUCCEEDED' && v.fulfillmentStatus === 'FULFILLED') return true;
    a = readAttempt();
    if (a?.paymentId) { openPendingPanel(); return true; }
  }
  // Same plan as an attempt that never got an answer: reuse its key, so it can't be bought twice.
  if (!a || a.plan !== key) { a = { key: newKey(), plan: key, type: plan.paymentType, at: Date.now() }; saveAttempt(a); }

  usePay.setState({ busy: true });
  try {
    const r = await wc<PayView & { checkout?: Checkout }>('payCheckout', { plan: key, idempotencyKey: a.key });
    if (r.ok && r.data?.paymentId && r.data.checkout) {
      a = { ...a, paymentId: r.data.paymentId };
      saveAttempt(a); // before leaving the page
      if (a.type === 'RECURRING') rememberSub(a.paymentId!);
      const c = r.data.checkout;
      usePay.setState({ view: r.data, checkoutUrl: c.type === 'redirect' ? c.url : null });
      await openCheckout(c, a);
      return true;
    }
    // 502 "outcome unknown" names the local payment id: keep it and follow its status.
    const ref = r.message.match(UUID)?.[0];
    if (ref) { saveAttempt({ ...a, paymentId: ref.toLowerCase() }); if (a.type === 'RECURRING') rememberSub(ref.toLowerCase()); usePay.setState({ view: null }); openPendingPanel(); return true; }
    // 409 / 422 / 503 mean nothing was created; any other failure keeps the key for a safe retry.
    if ([409, 422, 503].includes(r.code) && !/reconcil/i.test(r.message)) clearAttempt();
    await alertDialog(
      r.code === 409 ? 'You already have a plan or payment' : r.code === 503 || r.code === 422 ? 'Plan unavailable' : 'Couldn’t start the payment',
      // Timeout / no answer: the same attempt is retried, so it can't create a second payment.
      r.code === 504 || r.code === 0 ? 'Checkout didn’t respond in time. Please try again in a moment; you won’t be charged twice.' : r.message || 'Please try again.',
    );
    return false;
  } finally {
    usePay.setState({ busy: false });
  }
}

async function openCheckout(c: Checkout, a: Attempt) {
  if (c.type === 'redirect') {
    if (a.type === 'ONE_TIME') {
      // Payment Links come back to /app on their own; the saved attempt picks up from there.
      store.set(RETURN_TO, window.location.pathname + window.location.search);
      window.location.assign(c.url);
      return;
    }
    // Only when the backend has no public Razorpay key: the hosted subscription page opens in
    // this tab and doesn't come back by itself; the saved attempt is checked when the user returns.
    store.set(RETURN_TO, window.location.pathname + window.location.search);
    window.location.assign(c.url);
    return;
  }
  try {
    const Razorpay = await loadRazorpay();
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; restoreScroll(); watchPayment(); void checkPayment({ force: true }); resolve(); } };
      const rzp = new Razorpay({
        key: c.options.key,
        ...(c.options.subscription_id ? { subscription_id: c.options.subscription_id } : {}),
        ...(c.options.order_id ? { order_id: c.options.order_id } : {}),
        theme: { color: '#5B2C9F' },
        // Not proof of payment: the status check decides.
        handler: finish,
        modal: { ondismiss: finish, confirm_close: true },
      });
      rzp.on('payment.failed', (e) => toast(e?.error?.description || 'That payment attempt failed. You can try again in the checkout.'));
      rzp.open();
    });
  } catch {
    // checkout.js blocked (ad blocker / offline): use the hosted link when the backend sent one.
    if (c.url) { store.set(RETURN_TO, window.location.pathname + window.location.search); window.location.assign(c.url); return; }
    openPendingPanel();
    await alertDialog('Couldn’t open checkout', 'Razorpay didn’t load. Check your connection or ad blocker, then try again.');
  }
}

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
function restoreScroll() {
  document.body.style.overflow = '';
  document.documentElement.style.overflow = '';
}

/* ---------- background status checks (no panel) ---------- */

let pollTimer: ReturnType<typeof setInterval> | null = null;
const onBack = () => { if (document.visibilityState === 'visible') void checkPayment(); };
/** Checks the attempt every 10 s for 5 minutes while this tab is visible, and whenever the user
    comes back to it, until the backend resolves it (success / expired popups come from apply()). */
export function watchPayment() {
  if (typeof window === 'undefined') return;
  stopWatching();
  const since = Date.now();
  pollTimer = setInterval(() => {
    if (!readAttempt()?.paymentId) return stopWatching();
    if (Date.now() - since > 5 * 60_000) { if (pollTimer) clearInterval(pollTimer); pollTimer = null; return; }
    if (document.visibilityState === 'visible') void checkPayment();
  }, STATUS_EVERY_MS);
  window.addEventListener('focus', onBack);
  document.addEventListener('visibilitychange', onBack);
}
function stopWatching() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  if (typeof window === 'undefined') return;
  window.removeEventListener('focus', onBack);
  document.removeEventListener('visibilitychange', onBack);
}

/* ---------- status ---------- */

export const openPendingPanel = () => { if (readAttempt()?.paymentId) usePay.setState({ showPending: true }); };
export const closePendingPanel = () => usePay.setState({ showPending: false });

/** Asks the backend for the attempt's status, at most once every 10 seconds. */
export async function checkPayment({ force = false, quiet = false }: { force?: boolean; quiet?: boolean } = {}): Promise<PayView | null> {
  const a = readAttempt();
  if (!a?.paymentId) return null;
  const s = usePay.getState();
  if (s.checking || (!force && Date.now() - s.checkedAt < STATUS_EVERY_MS)) return s.view;
  usePay.setState({ checking: true });
  try {
    const r = await wc<PayView>('payStatus', { paymentId: a.paymentId }, undefined, 'GET');
    if (r.ok && r.data) { await apply(r.data, a, quiet); return r.data; }
    // Not this account's payment (or gone): never fall back to another purchase.
    if (r.code === 404 || r.code === 422) clearAttempt();
    return null;
  } finally {
    usePay.setState({ checking: false, checkedAt: Date.now() });
  }
}

/** quiet: an expired attempt is dropped without the "Payment not completed" popup (used right
    before starting a new checkout). */
async function apply(v: PayView, a: Attempt, quiet = false) {
  if (v.status === 'SUCCEEDED' && v.fulfillmentStatus === 'FULFILLED') {
    clearAttempt();
    if (v.paymentType === 'RECURRING') { store.set(subKey(), v.paymentId, true); rememberSub(v.paymentId); }
    await Promise.all([loadCredit(), loadSubscription()]);
    showPayResult(v.paymentType === 'ONE_TIME'
      ? { status: 'success', title: 'Payment successful', message: 'Your coins have been added to your balance.' }
      : { status: 'success', title: 'Payment successful', message: 'Your subscription is active. Every feature in your plan is unlocked - enjoy!' });
    return;
  }
  if (v.status === 'EXPIRED' || v.fulfillmentStatus === 'EXPIRED') {
    clearAttempt();
    if (!quiet) showPayResult({ status: 'failed', title: 'Payment not completed', message: 'This checkout expired before a payment was made. If any amount was debited, it will be refunded automatically.' });
    return;
  }
  usePay.setState({ view: v, attempt: a });
}

/** Called by /app/success and /app/failure: notes the return and gives the path to go back to. */
export function markPayReturn(): string {
  store.set(RETURNED, '1');
  const back = store.get(RETURN_TO);
  store.del(RETURN_TO);
  return back && back.startsWith('/app') && !/^\/app\/(success|failure)/.test(back) ? back : '/app/dial';
}

/** Removes Razorpay's return parameters (and the old ?result=) from the address bar, keeping the rest. */
function stripReturnParams(): boolean {
  const url = new URL(window.location.href);
  const keys = [...url.searchParams.keys()].filter((k) => k.startsWith('razorpay_') || k === 'result');
  if (!keys.length) return false;
  keys.forEach((k) => url.searchParams.delete(k));
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  return true;
}

/** On app start: follow up an unresolved purchase, or offer a plan chosen before sign-in. */
/**
 * Called as the app opens: when Razorpay's hosted page has just returned (its parameters are in
 * the address) and the purchase started on another screen, returns that screen so the app can
 * go straight there instead of showing the landing page first. The return is noted for
 * resumePendingPayment(), which then checks the payment there.
 */
export function takeReturnPath(): string | null {
  if (typeof window === 'undefined') return null;
  const keys = [...new URLSearchParams(window.location.search).keys()];
  if (!keys.some((k) => k.startsWith('razorpay_') || k === 'result')) return null;
  const back = store.get(RETURN_TO);
  store.del(RETURN_TO);
  store.set(RETURNED, '1');
  if (!back || !back.startsWith('/app') || /^\/app\/(success|failure)/.test(back) || back === window.location.pathname + window.location.search) return null;
  return back;
}

export async function resumePendingPayment() {
  // Return parameters only mean "check now"; they're never proof or an id.
  const returned = stripReturnParams() || store.get(RETURNED) === '1';
  store.del(RETURNED);
  store.del(RETURN_TO);
  void loadSubscription();

  const a = readAttempt();
  usePay.setState({ attempt: a });
  if (a?.paymentId) {
    await checkPayment({ force: true });
    // Still unresolved: keep checking quietly (the "payment is pending" chip opens the details).
    if (readAttempt()?.paymentId) watchPayment();
    return;
  }
  if (returned) {
    await alertDialog('Payment not found in this browser', 'We couldn’t match this return to a payment started here. If you paid, your plan or coins appear automatically once the payment is confirmed.');
    return;
  }
  const key = store.get(PENDING_PLAN);
  if (key && uid()) {
    store.del(PENDING_PLAN);
    if (!usePay.getState().loaded) await loadPayPlans();
    const p = webPlan(key);
    if (!p || (p.tier && (getData().tier === p.tier || getData().tier === 'pro'))) return;
    if (await confirmDialog({ title: `Subscribe to ${p.title}?`, message: `${priceLabel(p)} · cancel anytime. You picked this plan before signing in.`, ok: 'Continue to payment', cancel: 'Not now' })) {
      await buyWebPlan(key);
    }
  }
}

/* ---------- subscription management ---------- */

/** Loads Manage details of the paid web subscription bought in this browser (if any): checks the
    known recurring paymentIds, newest first, and keeps the first one the backend says was paid. */
export async function loadSubscription() {
  if (!uid()) { usePay.setState({ sub: null, subs: [] }); return; }
  // The backend knows the account's current paid web subscription, whichever browser bought it.
  const cur = await wc<PayView>('payCurrentSub', undefined, undefined, 'GET');
  console.info('[pay] current subscription', cur.ok ? `${cur.data?.paymentId} ${cur.data?.status}/${cur.data?.fulfillmentStatus} canCancel=${cur.data?.actions?.canCancel}` : `${cur.code} ${cur.message}`);
  if (cur.ok && cur.data?.paymentId) {
    const subs = (cur.data as PayView & { subscriptions?: PayView[] }).subscriptions ?? [cur.data];
    store.set(subKey(), cur.data.paymentId, true);
    subs.forEach((x) => rememberSub(x.paymentId));
    usePay.setState({ sub: cur.data, subs });
    return;
  }
  if (cur.code === 404 && /no active web subscription/i.test(cur.message)) { usePay.setState({ sub: null, subs: [] }); return; }
  // Older backend without that mode: fall back to the paymentIds saved in this browser.
  const saved = store.get(subKey());
  // Also the unresolved attempt: a subscription bought before its id was remembered.
  const a = readAttempt();
  const pending = a?.type === 'RECURRING' && a.paymentId ? [a.paymentId] : [];
  const ids = [...new Set([...(saved ? [saved] : []), ...knownSubs(), ...pending])];
  if (!ids.length) console.info('[pay] manage: no web subscription paymentId saved in this browser');
  for (const id of ids) {
    const r = await wc<PayView>('payManage', { paymentId: id });
    console.info('[pay] manage', id, r.ok ? `${r.data?.status}/${r.data?.fulfillmentStatus} sub=${r.data?.subscriptionStatus} canCancel=${r.data?.actions?.canCancel}` : `${r.code} ${r.message}`);
    if (r.ok && r.data) {
      const paid = r.data.status === 'SUCCEEDED' || r.data.fulfillmentStatus === 'FULFILLED' || !!r.data.fulfilledAt;
      const over = ['cancelled', 'completed', 'expired'].includes(r.data.subscriptionStatus ?? '') && !r.data.cancelAtPeriodEnd;
      if (paid && !over) { store.set(subKey(), id, true); usePay.setState({ sub: r.data, subs: [r.data] }); return; }
      if (r.data.status === 'EXPIRED' || over) forgetSub(id);
    } else if (r.code === 404 || r.code === 422) forgetSub(id);
  }
  usePay.setState({ sub: null, subs: [] });
}

/** Stops auto-renewal of the web subscription; access continues until the paid period ends. */
export async function cancelWebSubscription(paymentId?: string) {
  const { sub: latest, subs } = usePay.getState();
  const sub = (paymentId && subs.find((x) => x.paymentId === paymentId)) || latest;
  if (!sub?.actions?.canCancel) return;
  const ends = fmtDate(sub.periodEnd);
  const ok = await confirmDialog({
    title: `Cancel auto-renew for ${planName(sub.plan)}?`,
    message: `You keep your plan until ${ends || 'the end of this period'}. After that it won’t renew and you won’t be charged again.`,
    ok: 'Cancel auto-renew', cancel: 'Keep it', danger: true,
  });
  if (!ok || usePay.getState().cancelling) return;
  usePay.setState({ cancelling: sub.paymentId });
  let r;
  try {
    r = await wc<PayView>('payCancel', { paymentId: sub.paymentId, subscriptionId: sub.subscriptionId });
    await loadSubscription();
  } finally {
    usePay.setState({ cancelling: null });
  }
  if (r.ok && (r.data?.cancelAtPeriodEnd || r.data?.alreadyCancelled)) {
    toast(`Auto-renew is off.${ends ? ` Access until ${ends}.` : ''}`);
    return;
  }
  // A timeout is not a confirmed cancellation.
  await alertDialog(r.code === 502 ? 'Cancellation pending' : 'Couldn’t cancel',
    r.code === 502 ? 'We couldn’t confirm the cancellation yet. It will be checked again automatically; please look back in a few minutes.' : r.message || 'Please try again.');
}

/** PRO_MONTHLY → Pro · Monthly */
export const planName = (key: string) => key.split('_').map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(' · ');

export const fmtDate = (d: string | null | undefined) => {
  if (!d) return '';
  const t = Date.parse(d.includes('T') ? d : d.replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
};
