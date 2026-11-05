import { redirect } from 'next/navigation';

/** The web app lives under /app; the website is a separate deployment. */
export default function Home() {
  redirect('/app');
}
