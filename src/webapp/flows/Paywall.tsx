'use client';

/* PaywallDetailed — the offer screen (Pro/Lite plans). Split into pieces so the first-launch flow can
   place the plan picker in its form column and the feature list in its brand panel, while the
   mid-session cover (PaywallModal) keeps the classic two-column layout. */
import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import { APP_NAME, cx } from '../format';
import { getData, useData } from '../store';
import { loadCredit } from '../sync';
import { alertDialog, closePaywall, toast } from '../ui';
import { buyWebPlan, cancelWebSubscription, fmtDate, planName, loadPayPlans, loadSubscription, openPendingPanel, planKey, priceLabel, usePay, WEB_PAYMENTS } from '../payments';
import { Spinner } from '../components/ui';

/** Subscriptions are sold by Apple only (the backend checks App Store receipts). */
export const APP_STORE_URL = 'https://apps.apple.com/app/id6781677176';
import { TopBar } from '../components/ui';
import { site } from '../site';

export type TierView = 'pro' | 'lite';
interface Plan { id: string; label: string; price: string; desc: string; badge?: [string, string] }

const PLANS: Record<TierView, Plan[]> = {
  pro: [
    { id: 'weekly', label: 'Pro - Weekly', price: '$6.99/week', desc: 'Billed weekly · cancel anytime', badge: ['MOST POPULAR', '#5B2C9F'] },
    { id: 'monthly', label: 'Pro - Monthly', price: '$19.99/month', desc: 'Billed monthly · cancel anytime', badge: ['SAVE', '#16A34A'] },
    { id: 'yearly', label: 'Pro - Yearly', price: '$89.99/year', desc: 'Billed yearly · cancel anytime', badge: ['BEST VALUE', '#F59E0B'] },
  ],
  lite: [
    { id: 'weekly', label: 'Lite - Weekly', price: '$3.99/week', desc: 'Billed weekly · cancel anytime' },
    { id: 'monthly', label: 'Lite - Monthly', price: '$9.99/month', desc: 'Billed monthly · cancel anytime' },
    { id: 'yearly', label: 'Lite - Yearly', price: '$49.99/year', desc: 'Billed yearly · cancel anytime', badge: ['BEST VALUE', '#F59E0B'] },
  ],
};
export const FEATURES: [string, boolean][] = [
  ['Chat and video calls', true], ['App-to-SMS messaging', true], ['Unlimited app-to-app calls', true], ['Broadcast messages', false],
  ['Call recording', false], ['Voicemail with custom greeting', false], ['Call forwarding', false], ['Group calls', false], ['Anonymous caller ID', false],
];

/** Renders both tier variants in the same grid cell and shows one, so switching Pro ↔ Lite
    never changes the block's height (no layout jump). */
export function Swap({ pro, children: [proNode, liteNode] }: { pro: boolean; children: [React.ReactNode, React.ReactNode] }) {
  return (
    <span className="swap">
      <span className={cx(pro && 'on')} aria-hidden={!pro}>{proNode}</span>
      <span className={cx(!pro && 'on')} aria-hidden={pro}>{liteNode}</span>
    </span>
  );
}

/** Shared selection state. With web payments on, "buying" opens Razorpay Checkout (or, before
    sign-in, remembers the plan and offers it again once signed in); otherwise it opens the App
    Store. `onBought` runs afterwards so the flow can continue. */
export function useOffer(onBought: (tier: TierView, web: boolean) => void) {
  const d = useData();
  const pay = usePay();
  const [tier, setTier] = useState<TierView>('pro');
  const [plan, setPlan] = useState('weekly');
  const signedIn = !!d.user.id;
  useEffect(() => { if (WEB_PAYMENTS && signedIn && !usePay.getState().loaded) loadPayPlans(); }, [signedIn]);
  useEffect(() => { if (WEB_PAYMENTS && signedIn) loadSubscription(); }, [signedIn]);
  // Only the plans the backend offers can be bought (staging may have just the monthly ones).
  const offered = (t: TierView) => PLANS[t].filter((p) => pay.plans.some((w) => w.plan === planKey(t, p.id) && w.paymentType === 'RECURRING'));
  const webPlans = signedIn && pay.loaded ? offered(tier) : null; // null: not known yet, show the full list
  useEffect(() => {
    if (webPlans?.length && !webPlans.some((p) => p.id === plan)) setPlan(webPlans[0].id);
  }, [webPlans, plan]);
  const slug = planKey(tier, plan);
  const web = pay.plans.find((p) => p.plan === slug) ?? null;
  // Before sign-in we can't ask the backend, so the switch alone decides. While the plans load,
  // stay on the web path (disabled) rather than flashing the App Store fallback.
  const loading = WEB_PAYMENTS && signedIn && !pay.loaded;
  const webMode = WEB_PAYMENTS && (signedIn ? loading || (pay.available && !!webPlans?.length) : true);
  const purchase = async () => {
    if (loading) return;
    if (webMode) {
      if (!signedIn) { await buyWebPlan(slug); onBought(tier, true); return; } // remembered for after sign-in
      if (await buyWebPlan(slug)) onBought(tier, true);
      return;
    }
    window.open(APP_STORE_URL, '_blank', 'noopener');
    onBought(tier, false);
  };
  const busy = pay.busy || loading || (webMode && signedIn && !web);
  // A plan counts as owned when it's the current tier or a current web subscription exists for it;
  // Lite is also covered by Pro (same features, and the backend refuses Lite on top of Pro).
  const hasWeb = (t: TierView) => pay.subs.some((x) => x.plan.toLowerCase().startsWith(t + '_'));
  const has = (t: TierView) => d.tier === t || hasWeb(t);
  const includedInPro = tier === 'lite' && !has('lite') && has('pro');
  return { tier, setTier: (t: TierView) => { setTier(t); setPlan('weekly'); }, plan, setPlan, purchase, owned: has(tier) || includedInPro, includedInPro, has, current: d.tier,
    webMode, signedIn, busy, loading, plans: webMode && webPlans?.length ? webPlans : PLANS[tier],
    priceOf: (period: string) => pay.plans.find((p) => p.plan === planKey(tier, period)) ?? null,
    sub: pay.sub, pending: !!pay.attempt?.paymentId };
}
type Offer = ReturnType<typeof useOffer>;

export function TierToggle({ o }: { o: Offer }) {
  const cur = (t: TierView) => (o.has(t) ? ' • Current' : '');
  return (
    <div className="tier-toggle" data-tier={o.tier}>
      <span className="thumb" />
      <button data-t="pro" onClick={() => o.setTier('pro')}><Icon name="antenna" /> Pro{cur('pro')}</button>
      <button data-t="lite" onClick={() => o.setTier('lite')}><Icon name="radioDot" /> Lite{cur('lite')}</button>
    </div>
  );
}

export function PlanList({ o }: { o: Offer }) {
  return (
    <div className="plans">
      {o.plans.map((p) => {
        const on = o.plan === p.id;
        return (
          <button key={p.id} className={cx('plan', on && 'on')} onClick={() => o.setPlan(p.id)}>
            {p.badge && <span className="plan-badge" style={{ background: p.badge[1] }}>{p.badge[0]}</span>}
            <span className="radio">{on && <Icon name="check" />}</span>
            <span style={{ flex: 1, textAlign: 'left' }}><span className="pl">{p.label}</span><span className="pd">{p.desc}</span></span>
            <span className="pp">{(() => { const w = o.priceOf(p.id); return w ? priceLabel(w) : p.price; })()}</span>
          </button>
        );
      })}
    </div>
  );
}

export function FeatureList({ pro, className }: { pro: boolean; className?: string }) {
  return (
    <div className={className}>
      {FEATURES.map(([label, lite]) => {
        const ok = pro || lite;
        return <div key={label} className={cx('feat', !ok && 'off')}><i><Icon name={ok ? 'check' : 'x'} /></i><span>{label}</span></div>;
      })}
    </div>
  );
}

/** Re-reads the plan from the backend (e.g. after subscribing on the iPhone). */
async function restore() {
  if (!getData().user.id) return alertDialog('Sign in first', 'Sign in with the phone number you used in the iPhone app, and your plan comes with you.');
  if (WEB_PAYMENTS) { loadPayPlans(); loadSubscription(); }
  const r = await loadCredit();
  if (!r.ok) return alertDialog('Couldn’t check your plan', r.message || 'Please try again.');
  const tier = r.data && (r.data as { entitlements?: { pro?: boolean; lite?: boolean } }).entitlements;
  if (tier?.pro || tier?.lite) toast(`Your ${tier.pro ? 'Pro' : 'Lite'} plan is active.`);
  else alertDialog('No subscription found', 'Subscribe in the iPhone app with this phone number, then tap Restore again.');
}


/** Settings → Subscription → Manage: the active plan, its paid period, and Cancel auto-renew
    (only when the backend's Manage says canCancel). Details come from wsqr_manageSubscription,
    which needs the purchase's paymentId: known for web subscriptions bought in this browser. */
function ManageCard() {
  const tier = useData().tier;
  const subs = usePay((s) => s.subs);
  const cancelling = usePay((s) => s.cancelling);
  // The backend sends only subscriptions whose paid period is still running (cancelled ones too, until it ends).
  const active = subs.filter((x) => x.status !== 'EXPIRED');
  if (tier === 'none' && !active.length) return null;
  return (
    <div className="card pad manage-card">
      <div className="feat-h"><Icon name="seal" /> Manage subscription{active.length > 1 ? 's' : ''}</div>
      {active.length ? active.map((sub) => {
        const until = fmtDate(sub.periodEnd);
        return (
          <div className="manage-row" key={sub.paymentId}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700 }}>{planName(sub.plan)} <span className="chip soft" style={{ fontSize: 11, padding: '2px 8px', marginLeft: 6 }}>Web</span></div>
              <div className="tiny muted">
                {sub.cancelAtPeriodEnd ? `Auto-renew is off${until ? ` · access until ${until}` : ''}` : until ? `Paid through ${until} · renews automatically` : 'Active · renews automatically'}
              </div>
            </div>
            {sub.actions?.canCancel && !sub.cancelAtPeriodEnd && (
              <button className="btn btn-outline" style={{ height: 40, padding: '0 16px' }} onClick={() => cancelWebSubscription(sub.paymentId)} disabled={!!cancelling}>
                {cancelling === sub.paymentId ? <><Spinner /> Cancelling…</> : 'Cancel auto-renew'}
              </button>
            )}
          </div>
        );
      }) : (
        <div className="manage-row">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700 }}>{tier === 'pro' ? 'Pro' : 'Lite'} plan active</div>
            <div className="tiny muted">Bought in the iPhone app. Manage or cancel it on your iPhone: Settings → your name → Subscriptions.</div>
          </div>
        </div>
      )}
    </div>
  );
}

export function BuyArea({ o }: { o: Offer }) {
  const pro = o.tier === 'pro';
  // Both states are always rendered in one grid cell (only the right one is visible/interactive),
  // so switching tiers never changes this block's height.
  return (
    <>
      <div className="buy-swap">
        <div className={cx('bs', o.owned && 'on')} aria-hidden={!o.owned} inert={!o.owned}>
          <div className="card pad row-lite" style={{ boxShadow: 'none', border: '1px solid var(--hairline)' }}>
            <span style={{ color: 'var(--success)', fontSize: 26 }}><Icon name="seal" /></span>
            <div>
              <div style={{ fontWeight: 700 }}>You&apos;re all set</div>
              <div className="tiny muted"><Swap pro={pro}>{['Subscribed to Pro - every feature unlocked.', o.includedInPro ? 'Included in your Pro plan - every Lite feature is unlocked.' : 'Subscribed to Lite - upgrade to Pro for the full lineup.']}</Swap></div>
            </div>
          </div>
          <button className="btn block" disabled style={{ background: 'var(--field)', color: 'var(--text-3)' }}>{o.includedInPro ? <>Included in Pro</> : <>You&apos;re on <Swap pro={pro}>{['Pro', 'Lite']}</Swap></>}</button>
        </div>
        <div className={cx('bs', !o.owned && 'on')} aria-hidden={o.owned} inert={o.owned}>
          {o.webMode ? (
            <>
              <button className="btn btn-primary block pulse fx-cta" onClick={o.purchase} disabled={o.busy}>
                {o.busy ? <><Spinner white /> {o.loading ? 'Loading plans…' : 'Opening checkout…'}</>
                  : o.signedIn ? <span>Subscribe to <Swap pro={pro}>{['Pro', 'Lite']}</Swap></span>
                  : <span>Continue with <Swap pro={pro}>{['Pro', 'Lite']}</Swap></span>}
                {!o.busy && <Icon name="arrowR" />}
              </button>
              {o.pending && (
                <button className="chip soft" style={{ alignSelf: 'center' }} onClick={openPendingPanel}><Icon name="clock" /> A payment is pending - check status</button>
              )}
              <p className="tiny faint center" style={{ margin: 0 }}>
                {o.signedIn ? 'Secure payment by Razorpay. Renews automatically; cancel anytime in Settings → Subscription.'
                  : 'Sign in with your phone number next, then pay securely with Razorpay. Cancel anytime.'}
              </p>
            </>
          ) : (
            <>
              <button className="btn btn-primary block pulse fx-cta" onClick={o.purchase}>
                <span>Get <Swap pro={pro}>{['Pro', 'Lite']}</Swap> in the iPhone app</span><Icon name="arrowUpRight" />
              </button>
              <p className="tiny faint center" style={{ margin: 0 }}>
                Subscriptions are handled by Apple. Subscribe in the iPhone app, then use the same phone number here - your plan works on the web too.
              </p>
            </>
          )}
        </div>
      </div>
      <div className="foot-chips">
        <a className="chip" href={site('/terms')} target="_blank" rel="noopener">Terms</a>
        <a className="chip" href={site('/privacy')} target="_blank" rel="noopener">Privacy</a>
        <button className="chip" onClick={restore}>Restore</button>
      </div>
    </>
  );
}

/** Settings → Subscription: the same offer, shown inside the settings detail panel. */
export function SubscriptionView() {
  const o = useOffer((_t, web) => { if (!web) toast('Subscribe in the iPhone app, then tap Restore here.'); });
  const pro = o.tier === 'pro';
  return (
    <>
      <TopBar title="Subscription" rootBack back="settings" />
      <div className="scroll">
        <div className="content sub-view">
          <div className="sub-head">
            <span className="chip soft" style={{ letterSpacing: '.06em' }}><Icon name="sparkles" /> {APP_NAME} <Swap pro={pro}>{['Pro', 'Lite']}</Swap></span>
            <h2><Swap pro={pro}>{['Unlock everything with Pro', 'Start with the essentials']}</Swap></h2>
            <p className="muted"><Swap pro={pro}>{['Every feature, unlimited — calls, broadcasts, voicemail, recording and more.', 'The essentials to stay connected. Upgrade to Pro anytime.']}</Swap></p>
          </div>
          <ManageCard />
          <div className="sub-grid">
            <div className="sub-col">
              <TierToggle o={o} />
              <PlanList o={o} />
              <div className="buy-panel"><BuyArea o={o} /></div>
            </div>
            <div className="sub-col">
              <div className="card pad">
                <div className="feat-h"><Icon name="checklist" /> What&apos;s included</div>
                <FeatureList pro={pro} />
              </div>
              <div className="trust3">
                <div className="card"><Icon name="shieldCheck" /><span>{WEB_PAYMENTS ? 'Secure checkout' : 'Apple-secure'}</span></div>
                <div className="card"><Icon name="xCircle" /><span>Cancel anytime</span></div>
                <div className="card"><Icon name="heartBolt" /><span>1M+ users</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** Mid-session paywall: opens straight on the offer screen, with a close X. */
export function PaywallModal() {
  const o = useOffer((_t, web) => { closePaywall(); if (!web) toast('Subscribe in the iPhone app, then tap Restore in Settings → Subscription.'); });
  const pro = o.tier === 'pro';
  return (
    <div className="paywall-modal">
      <div className="flow pay detailed modal">
        <div className="orbs"><i /><i /></div>
        <div className="flow-card wide offer">
          <div className="offer-close">
            <button className="circle-btn" onClick={closePaywall} aria-label="Close"><Icon name="x" /></button>
          </div>
          <div className="offer-l">
            <span className="chip soft" style={{ alignSelf: 'center', letterSpacing: '.06em' }}><Icon name="sparkles" /> {APP_NAME} <Swap pro={pro}>{['Pro', 'Lite']}</Swap></span>
            <div className="pulse-hero sm"><i /><i /><div className="core"><Icon name={pro ? 'antenna' : 'radioDot'} /></div></div>
            <h1 className="center" style={{ fontSize: 26, margin: 0, fontWeight: 700 }}>
              <Swap pro={pro}>{['Unlock WiFi Calling & Texting Pro', 'Start with WiFi Calling & Texting Lite']}</Swap>
            </h1>
            <p className="sub center">
              <Swap pro={pro}>{['Every feature, unlimited - calls, broadcasts, voicemail, recording and more.', 'The essentials to stay connected. Upgrade to Pro anytime.']}</Swap>
            </p>
            <TierToggle o={o} />
            <PlanList o={o} />
          </div>
          <div className="offer-r">
            <div className="card pad">
              <div className="feat-h"><Icon name="checklist" /> What&apos;s included</div>
              <FeatureList pro={pro} />
            </div>
            <div className="trust3">
              <div className="card"><Icon name="shieldCheck" /><span>{WEB_PAYMENTS ? 'Secure checkout' : 'Apple-secure'}</span></div>
              <div className="card"><Icon name="xCircle" /><span>Cancel anytime</span></div>
              <div className="card"><Icon name="heartBolt" /><span>1M+ users</span></div>
            </div>
            <div className="buy-panel"><BuyArea o={o} /></div>
          </div>
        </div>
      </div>
    </div>
  );
}
