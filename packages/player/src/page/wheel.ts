/**
 * How far one wheel event turns a pot (0..1 scale): in proportion to the scroll, so a light trackpad flick
 * moves it a little and a mouse-wheel notch (about 100 pixels) 2 %, as before. Never more than 5 % per event. Scrolling
 * up turns it up.
 */
export function wheelStep(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  // deltaMode 1 counts lines, 2 pages; turn both into pixels as browsers usually do.
  const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 600 : e.deltaY;
  if (!Number.isFinite(px)) return 0;
  return Math.max(-0.05, Math.min(0.05, -px / 5000));
}
