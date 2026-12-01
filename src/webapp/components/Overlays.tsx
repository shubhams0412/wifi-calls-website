'use client';

/* Everything that floats above the app: toasts, the sheet stack, confirm/prompt dialogs,
   the in-call screen, the mid-session paywall and the Buy Number cover. */
import { useEffect, useRef, useState } from 'react';
import CallScreen from '../calls/CallScreen';
import AppCallScreen from '../calls/AppCallScreen';
import { useCall } from '../rtc';
import { usePhoneCall } from '../phone';
import { PaywallModal } from '../flows/Paywall';
import { BuyNumberSheet } from '../messages/BuyNumber';
import { cx } from '../format';
import { closeBuyNumber, closePayResult, closeSheet, useDialog, usePayResult, useUI } from '../ui';
import { Icon } from '../icons';
import { checkPayment, closePendingPanel, money, usePay, webPlan } from '../payments';
import { Spinner } from './ui';

function Toasts() {
  const toasts = useUI((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => <div className="toast" key={t.id}>{t.text}</div>)}
    </div>
  );
}

function Sheets() {
  const sheets = useUI((s) => s.sheets);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && useUI.getState().sheets.length && !useDialog.getState().dialog) closeSheet(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      {sheets.map((s) => (
        <div className="overlay" key={s.id} onMouseDown={(e) => { if (e.target === e.currentTarget && s.dismissible !== false) closeSheet(); }}>
          <div className={cx('sheet', s.wide && 'wide')} role="dialog" aria-modal="true">{s.node}</div>
        </div>
      ))}
    </>
  );
}

function Dialog() {
  const dialog = useDialog((s) => s.dialog);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (dialog?.kind === 'prompt') { setValue(dialog.value ?? ''); setTimeout(() => inputRef.current?.focus(), 30); }
  }, [dialog]);
  if (!dialog) return null;
  const done = (ok: boolean) => {
    useDialog.setState({ dialog: null });
    if (dialog.kind === 'confirm') dialog.resolve(ok);
    else dialog.resolve(ok ? value.trim() : null);
  };
  return (
    <div className="overlay over" onMouseDown={(e) => { if (e.target === e.currentTarget) done(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape') done(false); }}>
      <div className="sheet dialog-wrap dialog-sheet" role="alertdialog" aria-modal="true">
        <div className="dialog" style={{ display: 'flex', flexDirection: 'column' }}>
          <h3>{dialog.title}</h3>
          {dialog.kind === 'confirm'
            ? (dialog.message ? <p>{dialog.message}</p> : <div style={{ height: 14 }} />)
            : <input ref={inputRef} className="input" style={{ margin: '14px 0' }} placeholder={dialog.placeholder} value={value}
                onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); }} />}
          <div className="acts">
            <button className="btn btn-outline" onClick={() => done(false)} autoFocus={dialog.kind === 'confirm'}>
              {dialog.kind === 'confirm' ? dialog.cancel ?? 'Cancel' : 'Cancel'}
            </button>
            <button className={cx('btn', dialog.kind === 'confirm' && dialog.danger ? 'btn-danger' : 'btn-primary')} onClick={() => done(true)}>
              {dialog.ok ?? (dialog.kind === 'confirm' ? 'OK' : 'Save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Razorpay outcome: success, failure, or still confirming. */
function PayResultDialog() {
  const r = usePayResult((s) => s.result);
  if (!r) return null;
  const ok = r.status === 'success', failed = r.status === 'failed';
  const color = ok ? 'var(--success, #16A34A)' : failed ? 'var(--danger, #DC2626)' : '#F59E0B';
  return (
    <div className="overlay over" onMouseDown={(e) => { if (e.target === e.currentTarget) closePayResult(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') closePayResult(); }}>
      <div className="sheet dialog-wrap dialog-sheet" role="alertdialog" aria-modal="true">
        <div className="dialog" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <span style={{ color, fontSize: 56, lineHeight: 1, margin: '4px 0 10px' }}>
            <Icon name={ok ? 'seal' : failed ? 'xCircle' : 'clock'} />
          </span>
          <h3>{r.title}</h3>
          <p>{r.message}</p>
          <div className="acts" style={{ width: '100%' }}>
            <button className="btn btn-primary" onClick={closePayResult} autoFocus>{ok ? 'Continue' : failed ? 'Try again' : 'OK'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

const POLL_EVERY_MS = 10_000, POLL_FOR_MS = 5 * 60_000;

/** An unresolved purchase: link to the hosted checkout (new tab), status checks, payment reference.
    Polls every 10 s for 5 minutes while open and visible, and on focus; then manual checks only. */
function PayPendingDialog() {
  const open = usePay((s) => s.showPending);
  const attempt = usePay((s) => s.attempt);
  const view = usePay((s) => s.view);
  const url = usePay((s) => s.checkoutUrl);
  const checking = usePay((s) => s.checking);
  const checkedAt = usePay((s) => s.checkedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const since = Date.now();
    const visible = () => document.visibilityState === 'visible';
    const poll = setInterval(() => { if (visible() && Date.now() - since < POLL_FOR_MS) void checkPayment(); }, POLL_EVERY_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const onBack = () => { if (visible()) void checkPayment(); };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => { clearInterval(poll); clearInterval(clock); window.removeEventListener('focus', onBack); document.removeEventListener('visibilitychange', onBack); };
  }, [open]);
  if (!open || !attempt?.paymentId) return null;
  const plan = webPlan(attempt.plan);
  const review = !view || view.reviewRequired || view.status === 'UNKNOWN';
  const wait = Math.max(0, Math.ceil((checkedAt + POLL_EVERY_MS - now) / 1000));
  const message = review
    ? 'Confirmation is taking longer than usual. We keep checking, and you won’t be charged twice for this purchase.'
    : url
      ? 'Complete the payment in the Razorpay tab. Keep this page open: it updates as soon as Razorpay confirms the payment.'
      : 'Waiting for Razorpay to confirm your payment. If you closed the checkout without paying, nothing was charged.';
  return (
    <div className="overlay over" onMouseDown={(e) => { if (e.target === e.currentTarget) closePendingPanel(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') closePendingPanel(); }}>
      <div className="sheet dialog-wrap dialog-sheet" role="dialog" aria-modal="true">
        <div className="dialog" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <span style={{ color: '#F59E0B', fontSize: 52, lineHeight: 1, margin: '4px 0 10px' }}><Icon name="clock" /></span>
          <h3>{review ? 'Confirming your payment' : 'Payment pending'}</h3>
          {plan && <div className="tiny muted" style={{ marginTop: 2 }}>{plan.title} · {money(plan)}</div>}
          <p>{message}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
            {url && (
              <a className="btn btn-primary block" href={url} target="_blank" rel="noopener noreferrer">Open checkout <Icon name="arrowUpRight" /></a>
            )}
            <button className={url ? 'btn btn-outline block' : 'btn btn-primary block'} disabled={checking || wait > 0} onClick={() => void checkPayment({ force: true })}>
              {checking ? <><Spinner /> Checking…</> : wait > 0 ? `Check payment status (${wait}s)` : 'Check payment status'}
            </button>
            <button className="btn btn-outline block" onClick={closePendingPanel}>Close</button>
          </div>
          <div className="tiny faint" style={{ marginTop: 12 }}>Payment reference: <span className="mono">{attempt.paymentId}</span></div>
        </div>
      </div>
    </div>
  );
}

function BuyNumberCover() {
  const open = useUI((s) => s.buyNumberOpen);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) closeBuyNumber(); }}>
      <div className="sheet wide" role="dialog" aria-modal="true"><BuyNumberSheet /></div>
    </div>
  );
}

export default function Overlays() {
  const call = usePhoneCall((s) => s.phase !== 'idle');
  const appCall = useCall((s) => s.phase !== 'idle');
  const paywall = useUI((s) => s.paywallOpen);
  return (
    <>
      {paywall && <PaywallModal />}
      <BuyNumberCover />
      <Sheets />
      {call && <CallScreen />}
      {appCall && <AppCallScreen />}
      <Dialog />
      <PayPendingDialog />
      <PayResultDialog />
      <Toasts />
    </>
  );
}
