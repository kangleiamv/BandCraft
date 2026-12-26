import { useEffect } from 'react';

const DEFAULT_TITLE = 'BandCraft - Make Music Online';

/**
 * Keeps the browser tab title in sync with the current page.
 * Pass a falsy title to fall back to the default BandCraft title.
 */
export default function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} | BandCraft` : DEFAULT_TITLE;
    return () => { document.title = DEFAULT_TITLE; };
  }, [title]);
}
