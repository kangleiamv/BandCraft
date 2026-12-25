import { useEffect } from 'react';

const DEFAULT_TITLE = 'BandLab - Make Music Online';

/**
 * Keeps the browser tab title in sync with the current page.
 * Pass a falsy title to fall back to the default BandLab title.
 */
export default function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} | BandLab` : DEFAULT_TITLE;
    return () => { document.title = DEFAULT_TITLE; };
  }, [title]);
}
