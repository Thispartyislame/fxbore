/** File names and browser downloads for files the app saves (projects, exported programs). */

/** "My pedal!" -> "My-pedal" (letters, digits, - and _ only), never empty. */
export function safeBaseName(name: string): string {
  return (
    (name.trim() || 'pedal')
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'pedal'
  );
}

/**
 * Save text as a file via a download. Works in every browser and in the WebView2 (Windows) build.
 * UNVERIFIED in the macOS Tauri build: WKWebView may ignore `<a download>`; a native save dialog command is
 * requested from A4 (see docs/STATUS.md).
 */
export function downloadText(fileName: string, text: string, mime = 'text/plain'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
