/**
 * Tiny, safe markdown subset for lesson text: `## heading` sections, paragraphs, **bold**, *italic*,
 * `code`. Produces data, not HTML, so nothing from content files is ever injected as markup.
 */

/** Splits a lesson file into `## heading` sections; the heading text is the step's `textRef`. */
export function parseSections(md: string): Record<string, string> {
  const out: Record<string, string> = {};
  let key: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (key !== null) out[key] = buf.join('\n').trim();
  };
  for (const line of md.split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      key = m[1]!;
      buf = [];
    } else if (key !== null) {
      buf.push(line);
    }
  }
  flush();
  return out;
}

export type Inline = { kind: 'text' | 'strong' | 'em' | 'code'; text: string };

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[2] !== undefined) out.push({ kind: 'strong', text: m[2] });
    else if (m[3] !== undefined) out.push({ kind: 'em', text: m[3] });
    else out.push({ kind: 'code', text: m[4]! });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** Paragraphs (blank-line separated), each a list of inline runs. Line breaks inside a paragraph become spaces. */
export function parseParagraphs(section: string): Inline[][] {
  return section
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .map(parseInline);
}
