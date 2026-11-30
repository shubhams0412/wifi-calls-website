import PayReturn from '@/webapp/flows/PayReturn';

/** Razorpay success_url: https://<domain>/app/success */
export default function PaymentSuccessPage() {
  return <PayReturn result="success" />;
}
