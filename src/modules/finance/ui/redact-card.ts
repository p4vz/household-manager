/**
 * Finding what to cover on a card photo. Pure functions over OCR words so
 * they can be tested without a browser; the drawing happens in
 * card-redactor.tsx. Everything here runs on the member's device: the photo
 * and the words read from it never leave it before they are covered.
 *
 * Rules (Pavel, 2026-11-30): solid boxes over security codes, every card
 * digit except the last 4, loyalty and other account numbers, and last
 * names. First names stay.
 */

export type Box = { x0: number; y0: number; x1: number; y1: number };
export type OcrWord = { text: string; bbox: Box; line: number };

export type RedactNames = {
  /** Household surnames, compared without case or accents. */
  surnames: string[];
  /** First names and nicknames; the word after one of these (past a middle initial) is treated as a surname. */
  givenNames: string[];
};

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

const digitsOf = (s: string) => s.replace(/\D/g, "");

/** Grows a box a little so a box drawn from OCR covers the whole glyphs. */
export function pad(b: Box, px: number): Box {
  return { x0: b.x0 - px, y0: b.y0 - px, x1: b.x1 + px, y1: b.y1 + px };
}

/**
 * Boxes for one photo. A word with 3 or more digits is covered, unless it is
 * exactly the card's last 4. A longer run that ends in the last 4 (Amex
 * prints the last 5 together) keeps only those 4 visible. Without a known
 * last 4 every digit run is covered; the member can uncover nothing but can
 * always add boxes, so the default errs on covering.
 */
export function findRedactions(words: OcrWord[], last4: string | null, names: RedactNames): Box[] {
  const boxes: Box[] = [];
  const surnames = new Set(names.surnames.map(fold).filter(Boolean));
  const given = new Set(names.givenNames.map(fold).filter(Boolean));

  words.forEach((w, i) => {
    const digits = digitsOf(w.text);
    if (digits.length >= 3) {
      if (last4 && digits === last4) return;
      if (last4 && digits.length > 4 && digits.endsWith(last4)) {
        // Cover the leading digits only, in proportion to the word's width.
        const keep = (4 / w.text.length) * (w.bbox.x1 - w.bbox.x0);
        boxes.push({ ...w.bbox, x1: w.bbox.x1 - keep });
        return;
      }
      boxes.push(w.bbox);
      return;
    }
    const word = fold(w.text);
    if (word.length < 2) return;
    if (surnames.has(word)) {
      boxes.push(w.bbox);
      return;
    }
    // "PAVEL A SURNAME" / "RAISA SURNAME": the next real word on the line after a first name.
    let j = i - 1;
    while (j >= 0 && words[j].line === w.line && fold(words[j].text).length === 1) j--;
    if (j >= 0 && words[j].line === w.line && given.has(fold(words[j].text))) boxes.push(w.bbox);
  });
  return boxes;
}
