/** Player names: BetsAPI's "Pawel Slosarczyk" against a stored "Slosarczyk P." (client-safe, no imports). */

const ACCENTS: Record<string, string> = { ł: "l", đ: "d", ø: "o", ß: "s", æ: "ae", œ: "oe" };
/** Lower case, no accents, letters and hyphens only, padded with spaces for whole-word matching. */
export function nameKey(name: string): string {
  const plain = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[łđøßæœ]/g, (c) => ACCENTS[c] ?? c);
  return ` ${plain.replace(/[^a-z-]+/g, " ").trim()} `;
}

/** "Slosarczyk P." -> { surname: " slosarczyk ", initial: "p" }; a full name ("Pawel Slosarczyk") keeps its last word as the surname. */
export function stored(name: string): { surname: string; initial: string | null } {
  const raw = name.trim();
  const short = /^(.*\S)\s+(\p{L})\.?(?:-?\p{L}\.)*$/u.exec(raw);
  if (short) return { surname: nameKey(short[1]), initial: nameKey(short[2]).trim() || null };
  const words = nameKey(raw).trim().split(" ").filter(Boolean);
  if (!words.length) return { surname: "  ", initial: null };
  return { surname: ` ${words[words.length - 1]} `, initial: words.length > 1 ? words[0][0] : null };
}

/** Is BetsAPI's "Pawel Slosarczyk" the stored "Slosarczyk P."? (The surname as a whole word; the initial when there is one.) */
export function samePlayer(storedName: string, betsApiName: string): boolean {
  const { surname, initial } = stored(storedName);
  const key = nameKey(betsApiName);
  if (!key.includes(surname)) return false;
  if (!initial) return true;
  const others = key.replace(surname, " ").trim().split(" ").filter(Boolean);
  return others.length === 0 || others.some((w) => w.startsWith(initial));
}

