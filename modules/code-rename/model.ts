import { extensionOf, naturalCompare } from '../file-rename/grouping.ts';

/** FC2 in any spelling: "FC2-PPV-4949997", "fc2ppv_4949997", "FC2 4949997". Always written FC2-PPV-<number>. */
const FC2 = /(?<![a-z0-9])fc2[\s_-]*(?:ppv[\s_-]*)?(\d{5,8})(?!\d)/i;
/** Words that sit before a number but are no code: cameras (IMG_1234, DSC_0001…), video tags, episodes and parts. */
const NOISE = new Set(
  [
    // cameras and phones
    'IMG VID DSC DSCN DSCF PXL MVIMG GOPR GX DJI SAM WP PANO MOV CAM PIC REC SCN MAH HPIM SCREENSHOT SCREENRECORDER VIDEO PHOTO',
    // video and audio tags
    'HEVC AVC AAC AC DTS DDP DD MP FPS HD FHD UHD HDR SDR BIT KBPS MBPS WEB WEBRIP BD BDRIP BLURAY DVDRIP HDTV TS TC XVID DIVX MKV MP4 AVI WMV FLV TV HI LO 2K 4K 8K',
    // numbering words
    'CD PART PT DISC DISK EP EPISODE VOL VOLUME SEASON CHAPTER CH NO NUM SCENE CLIP TRACK TAKE COPY NEW TOP BEST YEAR DAY WEEK',
  ]
    .join(' ')
    .split(' '),
);
/** Studios whose codes are worth more than a lookalike word: "HEYZO-1234", "KIN8-3456". */
const KNOWN = new Set('HEYZO HEYDOUGA KIN8 SIRO LUXU GANA MIUM MAAN ARA NTK SCUTE T28 S2M H4610 H0930 C0930 GACHI HUNTB STARS SSIS SSNI IPX MIDV ABP ABW PRED JUL MEYD'.split(' '));
/** Studios that number by date, "010121-001": written in front, as CARIBBEANCOM-010121-001. */
const DATED = [
  { re: /carib(?:bean)?(?:com)?(?:pr)?/i, name: 'CARIBBEANCOM' },
  { re: /1\s?pon(?:do)?/i, name: '1PONDO' },
  { re: /10\s?mu(?:sume)?/i, name: '10MUSUME' },
  { re: /paco(?:pacomama)?/i, name: 'PACOPACOMAMA' },
  { re: /muramura/i, name: 'MURAMURA' },
];

/** Right after a site's name: ".com", ".net" … */
const DOMAIN = /^\.(?:com|net|org|tv|xyz|cc|me|io|co|info|top|vip|club|site|online|link|xxx)\b/i;

/** A part of a split video, right after the code: "ABC-123 cd2", "ABC-123-part2", "ABC-123_pt2". */
const PART = /^[\s_-]*(?:cd|part|pt|disc)[\s_-]?(\d{1,2})(?!\d)/i;

/** A code found in a name, with how likely it is to be the real one. */
export interface Candidate {
  /** In capitals, as the file will be named: ABC-123, FC2-PPV-1234567, ABC-123-CD2. */
  code: string;
  /** The letters part ("ABC", "300MIUM"), so a folder full of one studio can favour it. */
  prefix: string;
  score: number;
}

/**
 * Every code a file name (without its extension) might carry, best first: "[TANP-035] [ENGLISH SUBTITLE] …" gives
 * TANP-035, "FC2-PPV-4949997 Half price…" gives FC2-PPV-4949997. Not limited to 3–4 letters: anything shaped like
 * letters (maybe with digits in them) then a number counts, "HEYZO-1234", "300MIUM-123", "KIN8-3456", "DVDMS-123".
 * A part number is kept ("ABC-123 cd2" gives ABC-123-CD2).
 */
export function candidatesOf(stem: string): Candidate[] {
  const found = new Map<string, Candidate>();
  const add = (code: string, prefix: string, score: number, at: number, end: number) => {
    const full = code + partAfter(stem, end);
    // Earlier in the name is likelier; inside [brackets] too.
    score -= (10 * at) / Math.max(stem.length, 1);
    if (at > 0 && '[('.includes(stem[at - 1])) score += 5;
    const had = found.get(full);
    if (!had || had.score < score) found.set(full, { code: full, prefix, score });
  };

  let taken: [number, number] | null = null;
  const fc2 = FC2.exec(stem);
  if (fc2) {
    add(`FC2-PPV-${fc2[1]}`, 'FC2', 100, fc2.index, fc2.index + fc2[0].length);
    taken = [fc2.index, fc2.index + fc2[0].length];
  }

  const tokyoHot = /tokyo[\s_-]*hot[\s_-]*([nk]\d{3,5})(?!\d)/i.exec(stem);
  if (tokyoHot) add(`TOKYO-HOT-${tokyoHot[1].toUpperCase()}`, 'TOKYO-HOT', 90, tokyoHot.index, tokyoHot.index + tokyoHot[0].length);

  const runs = [...stem.matchAll(/[a-z0-9]+/gi)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (taken && run.end > taken[0] && run.start < taken[1]) continue;
    // A site's address, "hhd800.com@SONE-123": not a code.
    if (DOMAIN.test(stem.slice(run.end))) continue;
    const next = runs[i + 1];
    const sep = next ? stem.slice(run.end, next.start) : null;
    const dashed = sep === '-' || sep === '_';
    const prefix = run.text.toUpperCase();
    const good = isPrefix(prefix);

    // "ABC-123", "abc_123", "HEYZO-1234", "KIN8-3456", "IPZZ-123ch" (subtitle mark dropped), "ABC 123" in capitals.
    const number = next && /^(\d{2,6})(?:c|ch|u|uc|k|r)?$/i.exec(next.text);
    if (good && number && (dashed || (sep === ' ' && /^[A-Z0-9]{2,8}$/.test(run.text)))) {
      const score = (sep === ' ' ? 30 : 50) + prefixScore(run.text, prefix) + numberScore(number[1]);
      add(`${prefix}-${number[1]}`, prefix, score, run.start, next.end);
      // Three parts for studios that number so: "HEYDOUGA 4017-123".
      const third = runs[i + 2];
      if (KNOWN.has(prefix) && third && /^\d{2,4}$/.test(third.text) && stem.slice(next.end, third.start) === '-') {
        add(`${prefix}-${number[1]}-${third.text}`, prefix, score + 10, run.start, third.end);
      }
    }
    // A letter in the number: "MKBD-S123".
    if (good && next && dashed && /^[a-z]{1,2}\d{2,6}$/i.test(next.text) && !isPrefix(next.text.replace(/\d+$/, '').toUpperCase())) {
      add(`${prefix}-${next.text.toUpperCase()}`, prefix, 40 + prefixScore(run.text, prefix), run.start, next.end);
    }
    // A tag between the two: "heyzo_hd_1234".
    const after = runs[i + 2];
    if (
      good &&
      next &&
      after &&
      dashed &&
      NOISE.has(next.text.toUpperCase()) &&
      /^\d{3,6}$/.test(after.text) &&
      /^[-_]$/.test(stem.slice(next.end, after.start))
    ) {
      add(`${prefix}-${after.text}`, prefix, 40 + prefixScore(run.text, prefix) + numberScore(after.text), run.start, after.end);
    }

    // No separator, as in content ids: "ssis00123", "ABC123", "HEYZO1234".
    const plain = /^(\d{0,3}[a-z][a-z0-9]*[a-z])(\d{3,8})$/i.exec(run.text);
    if (plain) {
      const plainPrefix = plain[1].toUpperCase();
      if (isPrefix(plainPrefix)) {
        // Content ids pad the number with zeros: ssis00123 is SSIS-123.
        let digits = plain[2];
        while (digits.length > 3 && digits.startsWith('0')) digits = digits.slice(1);
        if (digits.length <= 6)
          add(`${plainPrefix}-${digits}`, plainPrefix, 35 + prefixScore(plain[1], plainPrefix) + numberScore(digits), run.start, run.end);
      }
    }

    // Dated: "010121-001", "010121_001", named after the studio when the name says it.
    if (next && dashed && /^\d{6}$/.test(run.text) && /^\d{2,3}$/.test(next.text)) {
      const studio = DATED.find((d) => d.re.test(stem));
      const code = `${run.text}${sep}${next.text}`;
      add(studio ? `${studio.name}-${code}` : code, studio?.name ?? '', studio ? 70 : 40, run.start, next.end);
    }
  }
  return [...found.values()].sort((a, b) => b.score - a.score);
}

/**
 * A code typed by hand, made fit for a file name: capitals, no characters a file name can't hold ( / \ : * ? " < > | ),
 * spaces and underscores around the parts turned into dashes ("abc 123" gives ABC-123). Null when nothing is left.
 */
export function cleanCode(text: string): string | null {
  const code = text
    .toUpperCase()
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return code ? code.slice(0, 120) : null;
}

/** The best code in a file name, or null when there's none. */
export function codeOf(stem: string): string | null {
  return candidatesOf(stem)[0]?.code ?? null;
}

/** Letters (2–10, maybe after up to 3 digits, maybe with digits inside like KIN8) that aren't a camera or a tag. */
function isPrefix(prefix: string): boolean {
  if (prefix.length < 2 || prefix.length > 10) return false;
  if (!/^\d{0,3}[A-Z]/.test(prefix)) return false;
  if (NOISE.has(prefix) || NOISE.has(prefix.replace(/^\d+/, ''))) return false;
  if (/^\d+[PK]$/.test(prefix) || /^S\d+E$/.test(prefix) || /^[XH]$/.test(prefix.replace(/\d+$/, ''))) return false;
  return true;
}

function prefixScore(original: string, prefix: string): number {
  let score = 0;
  if (KNOWN.has(prefix) || KNOWN.has(prefix.replace(/^\d+/, ''))) score += 25;
  const letters = prefix.replace(/[^A-Z]/g, '').length;
  if (letters >= 2 && prefix.length <= 7) score += 5;
  if (prefix.length > 7) score -= 10;
  if (original === original.toUpperCase()) score += 5;
  // "Episode-12", "Summer-2024": an ordinary capitalised word is a weak guess.
  else if (/^[A-Z][a-z]{3,}$/.test(original)) score -= 15;
  return score;
}

function numberScore(digits: string): number {
  return digits.length >= 3 && digits.length <= 5 ? 10 : 0;
}

function partAfter(stem: string, end: number): string {
  const part = PART.exec(stem.slice(end));
  return part ? `-CD${Number(part[1])}` : '';
}

export interface CodeFile {
  uri: string;
  name: string;
  /** The best guess, or null when no code was found. */
  code: string | null;
  /** Every code found, best first (the first is `code`): up to 4, to choose from. */
  candidates: string[];
}

export interface CodeScan {
  rootName: string;
  /** Lower-cased names of everything in the folder, subfolders and hidden files included. */
  allNames: Set<string>;
  /** Files directly in the folder, hidden ones left out, in natural order. */
  files: CodeFile[];
}

export function buildScan(rootName: string, children: { uri: string; name: string; isDirectory: boolean }[]): CodeScan {
  const allNames = new Set<string>();
  const found: { uri: string; name: string; candidates: Candidate[] }[] = [];
  for (const child of children) {
    allNames.add(child.name.toLowerCase());
    if (child.isDirectory || child.name.startsWith('.')) continue;
    const ext = extensionOf(child.name);
    found.push({
      uri: child.uri,
      name: child.name,
      candidates: candidatesOf(child.name.slice(0, child.name.length - ext.length)),
    });
  }
  // A prefix that turns up in several files of the folder is likely the studio they all come from: favour it.
  const seen = new Map<string, number>();
  for (const f of found) for (const p of new Set(f.candidates.map((c) => c.prefix))) if (p) seen.set(p, (seen.get(p) ?? 0) + 1);
  const files: CodeFile[] = found.map((f) => {
    const ranked = f.candidates
      .map((c) => ({
        ...c,
        score: c.score + ((seen.get(c.prefix) ?? 0) >= 2 ? 15 : 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((c) => c.code);
    return {
      uri: f.uri,
      name: f.name,
      code: ranked[0] ?? null,
      candidates: ranked,
    };
  });
  files.sort((a, b) => naturalCompare(a.name, b.name));
  return { rootName, allNames, files };
}

/**
 * Each file's new name: its code and its extension. When two files share a code, or the name is taken, the later
 * one gets " (2)", " (3)" …; a file that already has its name keeps it. Null = left as it is (no code, or left out).
 * `chosen` holds the suggestions picked by hand in place of the best guess.
 */
export function targetsFor(scan: CodeScan, excluded: Set<string>, chosen?: Map<string, string>): Map<string, string | null> {
  const targets = new Map<string, string | null>();
  const included = scan.files
    .map((f) => (chosen?.has(f.uri) ? { ...f, code: chosen.get(f.uri)! } : f))
    .filter((f) => f.code != null && !excluded.has(f.uri));
  const moving = new Set(included.map((f) => f.name.toLowerCase()));
  const occupied = new Set([...scan.allNames].filter((n) => !moving.has(n)));
  const base = (f: CodeFile) => `${f.code}${extensionOf(f.name)}`;
  // Files already named after their code keep that name.
  const rest: CodeFile[] = [];
  for (const f of included) {
    const name = base(f);
    if (f.name.toLowerCase() === name.toLowerCase() && !occupied.has(name.toLowerCase())) {
      targets.set(f.uri, name);
      occupied.add(name.toLowerCase());
    } else {
      rest.push(f);
    }
  }
  for (const f of rest) {
    const ext = extensionOf(f.name);
    let name = base(f);
    for (let n = 2; occupied.has(name.toLowerCase()); n++) name = `${f.code} (${n})${ext}`;
    targets.set(f.uri, name);
    occupied.add(name.toLowerCase());
  }
  for (const f of scan.files) if (!targets.has(f.uri)) targets.set(f.uri, null);
  return targets;
}
