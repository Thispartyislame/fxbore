import { useEffect, useState } from 'react';
import { useLesson } from '../lessons/index.ts';
import { useUi, type DockTab } from '../store/ui.ts';

/**
 * Resolves a lesson `highlight` target to an element:
 *  - `node:<id>` -> a block on the canvas, `edge:<id>` -> a wire, anything else -> `[data-tour="<target>"]`.
 */
export function findTarget(target: string): Element | null {
  if (target.startsWith('edge:')) {
    const id = CSS.escape(target.slice(5));
    return document.querySelector(`.react-flow__edge[data-id="${id}"], [data-testid="rf__edge-${id}"]`);
  }
  return document.querySelector(`[data-tour="${CSS.escape(target)}"]`);
}

/** Draws a pulsing ring around the highlighted element, opening its dock tab if it's hidden. */
export function HighlightOverlay() {
  const target = useLesson((s) => s.highlight);
  const setDockTab = useUi((s) => s.setDockTab);
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!target) {
      setRect(null);
      return;
    }
    const panel = findTarget(target)?.closest('[role="tabpanel"][hidden]');
    if (panel?.id.startsWith('panel-')) setDockTab(panel.id.slice(6) as DockTab);
    let raf = 0;
    const tick = () => {
      const el = findTarget(target);
      const r = el?.getBoundingClientRect() ?? null;
      setRect((old) =>
        old && r && old.x === r.x && old.y === r.y && old.width === r.width && old.height === r.height
          ? old
          : r && r.width > 0
            ? r
            : null,
      );
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [target, setDockTab]);

  if (!target || !rect) return null;
  const pad = 6;
  return (
    <div
      className="tour-ring"
      data-testid="tour-ring"
      data-target={target}
      aria-hidden="true"
      style={{
        left: rect.left - pad,
        top: rect.top - pad,
        width: rect.width + pad * 2,
        height: rect.height + pad * 2,
      }}
    />
  );
}
