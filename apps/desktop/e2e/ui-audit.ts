/**
 * Layout and readability audit run inside the page (e2e/ui-sweep.spec.ts). It looks at what is on screen now
 * (inside an open modal dialog only, when one is open) and reports:
 *
 * - `overflow`: content wider (or taller) than its box where the box isn't meant to scroll: it spills out
 *   (overflow visible) or is cut off (overflow hidden/clip). The page itself scrolling sideways counts too.
 * - `ellipsis`: text cut short with "…" whose full text isn't available another way (a title or aria-label
 *   on it or an ancestor).
 * - `clipped-field`: a select or text box too narrow for the text it shows.
 * - `overlap`: two interactive controls whose visible boxes cross.
 * - `small-target`: an interactive control smaller than 24 x 24 px, unless a 24 px circle on its centre
 *   touches no other control (WCAG 2.5.8 spacing exception). Inline links in a sentence are exempt (also 2.5.8).
 *   A checkbox or radio counts with its label, since clicking the label works too.
 * - `small-text`: text rendered smaller than 12 px (canvas text is measured at the canvas zoom).
 * - `offscreen`: an element reaching outside the window where nothing can scroll (or pan) it into view.
 * - `contrast`: text below WCAG AA (4.5:1, or 3:1 for large text) against what is behind it. Disabled controls
 *   are exempt (WCAG 1.4.3 "inactive user interface components").
 * - `stretched`: an image or icon drawn at a different aspect ratio than its own.
 *
 * Every element is named by a short path (`data-testid` when it has one), so the allow-list in the spec can
 * match it.
 */

export type IssueKind =
  | 'overflow'
  | 'ellipsis'
  | 'clipped-field'
  | 'overlap'
  | 'small-target'
  | 'small-text'
  | 'offscreen'
  | 'contrast'
  | 'stretched';

export interface Issue {
  kind: IssueKind;
  /** Short element path, e.g. `[data-testid=play]` or `div.pedal-knobs > span.knob-label`. */
  el: string;
  /** The element's text (first 60 characters). */
  text: string;
  detail: string;
}

/** Runs in the browser. Self-contained: no imports, no closures over Node values. */
export function auditPage(scopeSel: string | null): Issue[] {
  const issues: Issue[] = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const name = (el: Element): string => {
    const parts: string[] = [];
    let e: Element | null = el;
    for (let depth = 0; e && depth < 3; depth++, e = e.parentElement) {
      const tid = e.getAttribute('data-testid');
      if (tid) {
        parts.unshift(`[data-testid=${tid}]`);
        break;
      }
      const cls = Array.from(e.classList)
        .filter((c) => !c.startsWith('react-flow__') || depth === 0)
        .slice(0, 2)
        .join('.');
      parts.unshift(`${e.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`);
    }
    return parts.join(' > ');
  };
  const textOf = (el: Element) =>
    (el instanceof HTMLInputElement || el instanceof HTMLSelectElement
      ? el instanceof HTMLSelectElement
        ? (el.selectedOptions[0]?.textContent ?? '')
        : el.value
      : (el.textContent ?? '')
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  const add = (kind: IssueKind, el: Element, detail: string) =>
    issues.push({ kind, el: name(el), text: textOf(el), detail });

  // Scope: an open modal dialog hides (inerts) everything else.
  const modal = Array.from(document.querySelectorAll('dialog')).find((d) => d.open && d.matches(':modal'));
  const root: Element = modal ?? (scopeSel ? document.querySelector(scopeSel) : null) ?? document.body;

  const isShown = (el: Element) =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: false } as CheckVisibilityOptions) &&
    !el.closest('.sr-only');

  const all = Array.from(root.querySelectorAll('*')).filter(isShown);

  /** The part of `el` not cut off by an ancestor that clips (overflow other than visible), and the window. */
  const visibleRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    let l = r.left;
    let t = r.top;
    let rt = r.right;
    let b = r.bottom;
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const ar = a.getBoundingClientRect();
        if (cs.overflowX !== 'visible') {
          l = Math.max(l, ar.left);
          rt = Math.min(rt, ar.right);
        }
        if (cs.overflowY !== 'visible') {
          t = Math.max(t, ar.top);
          b = Math.min(b, ar.bottom);
        }
      }
    }
    l = Math.max(l, 0);
    t = Math.max(t, 0);
    rt = Math.min(rt, vw);
    b = Math.min(b, vh);
    return { left: l, top: t, right: rt, bottom: b, width: rt - l, height: b - t };
  };

  /** Canvas (React Flow) zoom for an element on the canvas, else 1. */
  const zoomOf = (el: Element) => {
    const vp = el.closest('.react-flow__viewport') as HTMLElement | null;
    if (!vp) return 1;
    return new DOMMatrixReadOnly(getComputedStyle(vp).transform).a;
  };
  const hasOwnText = (el: Element) =>
    Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim().length > 0);

  /** Is `el` inside a box that scrolls sideways (e.g. the code listing)? Then sticking out is fine. */
  const scrollsSideways = (el: Element) => {
    for (let a = el.parentElement; a; a = a.parentElement)
      if (/auto|scroll/.test(getComputedStyle(a).overflowX)) return true;
    return false;
  };

  // ---------- 1. Overflow: spills out or cut off ----------
  const docEl = document.documentElement;
  if (!scopeSel && docEl.scrollWidth > vw + 1)
    add('overflow', docEl, `the page scrolls sideways: ${docEl.scrollWidth}px wide in a ${vw}px window`);
  if (!scopeSel && docEl.scrollHeight > vh + 1)
    add('overflow', docEl, `the page scrolls down: ${docEl.scrollHeight}px tall in a ${vh}px window`);
  for (const el of all) {
    if (el instanceof SVGElement || el instanceof HTMLInputElement || el instanceof HTMLSelectElement)
      continue;
    // The canvas pans: what is outside its box is reached by dragging, not scrolling.
    if (
      // (the blocks on it are still checked)
      el.closest('.react-flow__minimap, .react-flow__panel svg, .react-flow__edges') ||
      el.matches(
        '.react-flow, .react-flow__renderer, .react-flow__viewport, .react-flow__pane, .react-flow__nodes, .react-flow__container',
      )
    )
      continue;
    const cs = getComputedStyle(el);
    const he = el as HTMLElement;
    const overX = he.scrollWidth > he.clientWidth + 1 && he.clientWidth > 0;
    const overY = he.scrollHeight > he.clientHeight + 1 && he.clientHeight > 0;
    const scrollsX = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
    const scrollsY = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
    if (cs.textOverflow === 'ellipsis' && overX) {
      // Cut short with "…": fine only when the full text is there another way.
      const full = textOf(el);
      let ok = false;
      for (let a: Element | null = el; a && !ok; a = a.parentElement) {
        const t = `${a.getAttribute('title') ?? ''} ${a.getAttribute('aria-label') ?? ''}`;
        if (full && t.replace(/\s+/g, ' ').includes(full.slice(0, 40))) ok = true;
      }
      if (!ok)
        add('ellipsis', el, `text cut short with "…" (${he.scrollWidth}px of text in ${he.clientWidth}px)`);
      continue;
    }
    if (overX && !scrollsX && cs.overflowX !== 'visible')
      add('overflow', el, `cut off sideways: ${he.scrollWidth}px of content in ${he.clientWidth}px`);
    if (overY && !scrollsY && cs.overflowY !== 'visible' && !cs.webkitLineClamp?.match(/^\d/))
      add('overflow', el, `cut off at the bottom: ${he.scrollHeight}px of content in ${he.clientHeight}px`);
    // Visible overflow: does a child stick out of this box (and isn't positioned on purpose)?
    if (
      cs.overflowX === 'visible' &&
      overX &&
      cs.display !== 'inline' &&
      he.clientWidth > 0 &&
      !scrollsSideways(el)
    ) {
      const r = el.getBoundingClientRect();
      const kids = Array.from(el.children).filter(
        (k) => isShown(k) && !['absolute', 'fixed'].includes(getComputedStyle(k).position),
      );
      const right = Math.max(...kids.map((k) => k.getBoundingClientRect().right), r.left);
      if (right > r.right + 2 && kids.length)
        add('overflow', el, `a child sticks out ${Math.round(right - r.right)}px to the right`);
    }
    // The same downwards: e.g. a label wrapping out of a fixed-height row onto the row below.
    if (cs.overflowY === 'visible' && overY && cs.display !== 'inline' && he.clientHeight > 0) {
      const r = el.getBoundingClientRect();
      const kids = Array.from(el.children).filter(
        (k) => isShown(k) && !['absolute', 'fixed'].includes(getComputedStyle(k).position),
      );
      const bottom = Math.max(...kids.map((k) => k.getBoundingClientRect().bottom), r.top);
      if (bottom > r.bottom + 2 && kids.length)
        add('overflow', el, `a child sticks out ${Math.round(bottom - r.bottom)}px at the bottom`);
    }
  }

  // ---------- 2. Selects and text boxes too narrow for their text ----------
  const ctx = document.createElement('canvas').getContext('2d')!;
  for (const el of all) {
    if (!(
      el instanceof HTMLSelectElement ||
      (el instanceof HTMLInputElement && /^(text|search|)$/.test(el.type))
    ))
      continue;
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const text = el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.text ?? '') : el.value;
    if (!text) continue;
    const need = ctx.measureText(text).width;
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    // A select's arrow takes about 20 px.
    const room = el.clientWidth - pad - (el instanceof HTMLSelectElement ? 20 : 0);
    if (need > room + 1)
      add('clipped-field', el, `"${text}" needs ${Math.round(need)}px, has ${Math.round(room)}px`);
  }

  // ---------- 3/4. Interactive controls: overlap and size ----------
  const interactiveSel =
    'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=tab], [role=slider], [role=menuitem], [role=checkbox], [role=radio], .react-flow__handle';
  const controls = all.filter((el) => el.matches(interactiveSel));
  /** The box a click lands on: a checkbox or radio includes its label. */
  const targetRect = (el: Element) => {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      const label = el.closest('label') ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);
      if (label) return visibleRect(label);
    }
    return visibleRect(el);
  };
  /**
   * Popovers, menus and floating panels sit on top of the page on purpose: a control they cover is hidden,
   * not crowded. Controls are only compared with others in the same layer.
   */
  const LAYERS =
    'dialog, [role=dialog], [role=menu], [role=tooltip], .toast-region, .react-flow__panel, .react-flow__minimap';
  const layerOf = (el: Element) => el.closest(LAYERS);
  const boxes = controls
    .map((el) => ({ el, r: targetRect(el), own: visibleRect(el), layer: layerOf(el) }))
    .filter((b) => b.own.width > 0.5 && b.own.height > 0.5);
  const related = (a: Element, b: Element) =>
    a.contains(b) ||
    b.contains(a) ||
    (a.closest('label') && a.closest('label') === b.closest('label')) ||
    layerOf(a) !== layerOf(b);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i]!;
      const B = boxes[j]!;
      if (related(A.el, B.el)) continue;
      const w = Math.min(A.own.right, B.own.right) - Math.max(A.own.left, B.own.left);
      const h = Math.min(A.own.bottom, B.own.bottom) - Math.max(A.own.top, B.own.top);
      if (w > 1 && h > 1)
        add(
          'overlap',
          A.el,
          `overlaps ${name(B.el)} ("${textOf(B.el)}") by ${Math.round(w)}x${Math.round(h)}px`,
        );
    }
  }
  /** The whole box (a control half scrolled out of view is judged by its full size), label included. */
  const fullTarget = (el: Element) => {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      const label = el.closest('label') ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);
      if (label) return label.getBoundingClientRect();
    }
    return el.getBoundingClientRect();
  };
  /** A word you can click inside a running sentence (a glossary word): WCAG 2.5.8's inline exception. */
  const inSentence = (el: Element) =>
    !!el.parentElement &&
    (hasOwnText(el.parentElement) ||
      (el.parentElement.matches('.term-wrap') &&
        !!el.parentElement.parentElement &&
        hasOwnText(el.parentElement.parentElement)));
  for (const A of boxes) {
    const r = fullTarget(A.el);
    if (r.width >= 23.5 && r.height >= 23.5) continue;
    if (inSentence(A.el)) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const clear = boxes.every((B) => {
      if (B === A || related(A.el, B.el)) return true;
      if (B.r.width <= 0 || B.r.height <= 0) return true;
      const dx = Math.max(B.r.left - cx, 0, cx - B.r.right);
      const dy = Math.max(B.r.top - cy, 0, cy - B.r.bottom);
      return dx * dx + dy * dy >= 12 * 12;
    });
    if (!clear)
      add(
        'small-target',
        A.el,
        `${Math.round(r.width)}x${Math.round(r.height)}px with a neighbour too close`,
      );
  }

  // ---------- 5. Small text ----------
  for (const el of all) {
    if (!hasOwnText(el) && !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) continue;
    if (el.closest('svg')) continue;
    const px = parseFloat(getComputedStyle(el).fontSize) * zoomOf(el);
    if (px < 11.95) add('small-text', el, `${px.toFixed(1)}px text`);
  }

  // ---------- 6. Outside the window with no way to scroll or pan to it ----------
  for (const el of all) {
    if (!(hasOwnText(el) || el.matches(interactiveSel))) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right <= vw + 1 && r.bottom <= vh + 1 && r.left >= -1 && r.top >= -1) continue;
    let reachable = false;
    for (let a = el.parentElement; a && !reachable; a = a.parentElement) {
      if (a.matches('.react-flow')) reachable = true; // the canvas pans
      const cs = getComputedStyle(a);
      if (
        (/auto|scroll/.test(cs.overflowY) && a.scrollHeight > a.clientHeight) ||
        (/auto|scroll/.test(cs.overflowX) && a.scrollWidth > a.clientWidth)
      )
        reachable = true;
      // Inside a box that clips without scrolling: it's hidden, and the overflow check reports that box.
      if (cs.overflowX === 'hidden' || cs.overflowX === 'clip') reachable = true;
    }
    if (!reachable)
      add(
        'offscreen',
        el,
        `at ${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)} in a ${vw}x${vh} window`,
      );
  }

  // ---------- 7. Contrast ----------
  const parse = (c: string): [number, number, number, number] | null => {
    let m = c.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const v = m[1]!
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [v[0]!, v[1]!, v[2]!, v[3] ?? 1];
    }
    m = c.match(/^color\(srgb ([^)]+)\)$/);
    if (m) {
      const v = m[1]!.split(/[ /]+/).filter(Boolean).map(Number);
      return [v[0]! * 255, v[1]! * 255, v[2]! * 255, v[3] ?? 1];
    }
    return null;
  };
  const over = (top: number[], under: number[]) => {
    const a = top[3]!;
    return [0, 1, 2].map((i) => top[i]! * a + under[i]! * (1 - a)).concat(1) as [
      number,
      number,
      number,
      number,
    ];
  };
  const lum = (c: number[]) => {
    const ch = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(c[0]!) + 0.7152 * ch(c[1]!) + 0.0722 * ch(c[2]!);
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  /** The solid colour behind `el`: its own and its ancestors' backgrounds, blended. null when an image is behind. */
  const backdrop = (el: Element): number[] | null => {
    const layers: number[][] = [];
    for (let a: Element | null = el; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.backgroundImage !== 'none') return null;
      const c = parse(cs.backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        if (c[3] >= 1) break;
      }
    }
    let base = parse(getComputedStyle(document.body).backgroundColor) ?? [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i]!, base);
    return base;
  };
  const opacityOf = (el: Element) => {
    let o = 1;
    for (let a: Element | null = el; a; a = a.parentElement) o *= Number(getComputedStyle(a).opacity);
    return o;
  };
  for (const el of all) {
    const isField = el instanceof HTMLInputElement || el instanceof HTMLSelectElement;
    if (!hasOwnText(el) && !(isField && textOf(el))) continue;
    if (el.closest('svg')) continue;
    if (el.closest(':disabled, [aria-disabled="true"]')) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    const bg = backdrop(el);
    if (!fg || !bg) continue;
    const op = opacityOf(el);
    const shown = over([fg[0], fg[1], fg[2], fg[3] * op], bg);
    const px = parseFloat(cs.fontSize) * zoomOf(el);
    const bold = Number(cs.fontWeight) >= 700;
    // Large text, and decorative glyphs hidden from screen readers (icons: WCAG 1.4.11, 3:1), need 3:1.
    const need =
      px >= 24 || (bold && px >= 18.66) || (el.closest('[aria-hidden="true"]') && textOf(el).length <= 2)
        ? 3
        : 4.5;
    const got = ratio(shown, bg);
    if (got < need - 0.01)
      add(
        'contrast',
        el,
        `${got.toFixed(2)}:1 (needs ${need}:1): ${cs.color}${op < 1 ? ` at opacity ${op.toFixed(2)}` : ''} on rgb(${bg.slice(0, 3).map(Math.round).join(', ')})`,
      );
  }

  // ---------- 8. Stretched images and icons ----------
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (el instanceof HTMLImageElement && el.naturalWidth && getComputedStyle(el).objectFit === 'fill') {
      const want = el.naturalWidth / el.naturalHeight;
      const got = r.width / r.height;
      if (Math.abs(got / want - 1) > 0.03)
        add('stretched', el, `drawn ${got.toFixed(2)}:1, image is ${want.toFixed(2)}:1`);
    }
    if (
      el instanceof SVGSVGElement &&
      el.getAttribute('preserveAspectRatio') === 'none' &&
      el.viewBox.baseVal
    ) {
      const vb = el.viewBox.baseVal;
      if (vb.width && vb.height) {
        const want = vb.width / vb.height;
        const got = r.width / r.height;
        if (Math.abs(got / want - 1) > 0.03)
          add('stretched', el, `drawn ${got.toFixed(2)}:1, drawing is ${want.toFixed(2)}:1`);
      }
    }
  }

  return issues;
}
