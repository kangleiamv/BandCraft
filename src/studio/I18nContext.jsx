import React, { createContext, useContext, useMemo } from 'react';
import { normalizeLanguage, t, loadStoredLanguage } from './i18n.js';

const I18nContext = createContext({ lang: 'en', tr: (key, vars) => t('en', key, vars) });

export function I18nProvider({ lang, children }) {
  const code = normalizeLanguage(lang || loadStoredLanguage());
  const value = useMemo(() => ({
    lang: code,
    tr: (key, vars) => t(code, key, vars),
  }), [code]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
