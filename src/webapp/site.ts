/* The marketing website is a separate project and deployment (branch `website`). The web app links to a
   few of its pages (Privacy, Terms, home). Set NEXT_PUBLIC_SITE_URL on Vercel to the website's address. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://wifi-calls-web.vercel.app').replace(/\/$/, '');

/** Absolute URL of a website page, e.g. site('/privacy'). */
export const site = (path = '/') => SITE_URL + (path.startsWith('/') ? path : '/' + path);
