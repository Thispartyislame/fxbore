/**
 * The glossary (brief §4.6): plain-language explanations of technical words, shown as a popover wherever the
 * word appears in lessons, block docs and error messages. The words live in content/glossary.json (content, not
 * code), so new terms need no code change.
 */
import data from '../../../../content/glossary.json';

export interface GlossaryTerm {
  id: string;
  term: string;
  match: string[];
  caseSensitive?: boolean;
  short: string;
  lesson?: string;
}

export const GLOSSARY: readonly GlossaryTerm[] = (data as { terms: GlossaryTerm[] }).terms;

export function termById(id: string): GlossaryTerm | undefined {
  return GLOSSARY.find((t) => t.id === id);
}

// Unicode-mode regexes refuse needless escapes such as \- and \/, so only true metacharacters are escaped.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every match word, longest first (so "sample rate" wins over "sample"), with the term it belongs to. */
const WORDS = GLOSSARY.flatMap((t) => t.match.map((w) => ({ w, t }))).sort((a, b) => b.w.length - a.w.length);
// Whole words only: not inside another word, and not right after a letter/digit (so "ms" in "items" never links).
const RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(${WORDS.map((x) => escape(x.w)).join('|')})(?![\\p{L}\\p{N}_])`,
  'giu',
);

export type Piece = string | { termId: string; text: string };

/**
 * Split `text` into plain strings and glossary words. Each term links once per text (its first occurrence), and
 * terms in `skip` (already linked nearby) not at all. Case-sensitive terms (dB, Hz, ms, LFO) only match as written.
 */
export function linkTerms(text: string, skip: ReadonlySet<string> = new Set()): Piece[] {
  const out: Piece[] = [];
  const used = new Set(skip);
  let last = 0;
  for (const m of text.matchAll(RE)) {
    const word = m[0];
    const hit = WORDS.find((x) =>
      x.t.caseSensitive ? x.w === word : x.w.toLowerCase() === word.toLowerCase(),
    );
    if (!hit || used.has(hit.t.id)) continue;
    used.add(hit.t.id);
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ termId: hit.t.id, text: word });
    last = m.index + word.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
