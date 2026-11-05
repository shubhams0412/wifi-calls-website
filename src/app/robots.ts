import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  // The web app is an interactive tool, not content: keep it out of search results.
  return { rules: [{ userAgent: '*', disallow: '/' }] };
}
