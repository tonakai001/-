declare global {
  interface Window {
    __API_BASE__?: string;
  }
}

const rawBase = typeof window !== 'undefined' ? window.__API_BASE__ ?? '' : '';
const unresolved = rawBase.startsWith('__PORT_');
const isLocalHost =
  typeof window !== 'undefined' &&
  ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

if (unresolved && typeof window !== 'undefined' && !isLocalHost) {
  throw new Error('Backend proxy placeholder was not rewritten');
}

/**
 * ローカル開発では相対パス、ホスティング時は __PORT_3000__ が
 * プロキシ用パスに置換された値を API の基点として使う。
 */
export const API_BASE = unresolved ? '' : rawBase;
