import PayReturn from '@/webapp/flows/PayReturn';

/** Razorpay cancel_url (failed or cancelled payment): https://<domain>/app/failure */
export default function PaymentFailurePage() {
  return <PayReturn result="failure" />;
}
