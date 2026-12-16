/**
 * Private previewはopaque originでlocalStorageが使えないことがあるため、
 * 失敗しても例外を投げずに無視する安全なラッパー。
 */
export function safeStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeStorageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ストレージ不可の環境では永続化だけ諦める
  }
}
