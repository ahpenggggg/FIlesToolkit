import { extensionOf, naturalCompare } from '../file-rename/grouping.ts';

/** FC2 in any spelling: "FC2-PPV-4949997", "fc2ppv_4949997", "FC2 4949997". Always written FC2-PPV-<number>. */
const FC2 = /(?<![a-z0-9])fc2[\s_-]*(?:ppv[\s_-]*)?(\d{5,8})(?!\d)/i;
/** "ABC-123", "abcd_0123", "300MIUM-123": letters (maybe after 2–3 digits), a dash or underscore, 2–5 digits. */
const DASHED = /(?<![a-z0-9])((?:\d{2,3})?[a-z]{2,6})[-_](\d{2,5})(?!\d)/i;
/** No separator, as in content ids: "ssis00123", "ABC123". */
const PLAIN = /(?<![a-z0-9])((?:\d{2,3})?[a-z]{2,6})(\d{3,5})(?!\d)/i;
/** Camera and phone names that look like codes but aren't: IMG_1234, DSC_0001, PXL_20240101… */
const CAMERA = new Set(['IMG', 'VID', 'DSC', 'DSCN', 'DSCF', 'PXL', 'MVIMG', 'GOPR', 'GX', 'DJI', 'SAM', 'WP', 'PANO', 'MOV', 'CAM', 'PIC', 'REC', 'SCN', 'MAH', 'HPIM']);

/** A part of a split video, right after the code: "ABC-123 cd2", "ABC-123-part2", "ABC-123_pt2". */
const PART = /^[\s_-]*(?:cd|part|pt|disc)[\s_-]?(\d{1,2})(?!\d)/i;

/**
 * The release code in a file name (without its extension), in capitals: "[TANP-035] [ENGLISH SUBTITLE] …" gives
 * TANP-035, "FC2-PPV-4949997 Half price…" gives FC2-PPV-4949997. A part number is kept ("ABC-123 cd2" gives
 * ABC-123-CD2). Null when there's none.
 */
export function codeOf(stem: string): string | null {
  const fc2 = FC2.exec(stem);
  if (fc2) return `FC2-PPV-${fc2[1]}${partAfter(stem, fc2.index + fc2[0].length)}`;
  const dashed = DASHED.exec(stem);
  if (dashed && CAMERA.has(dashed[1].toUpperCase())) return null;
  if (dashed) return `${dashed[1].toUpperCase()}-${dashed[2]}${partAfter(stem, dashed.index + dashed[0].length)}`;
  const plain = PLAIN.exec(stem);
  if (plain && !CAMERA.has(plain[1].toUpperCase())) {
    // Content ids pad the number with zeros: ssis00123 is SSIS-123.
    let digits = plain[2];
    while (digits.length > 3 && digits.startsWith('0')) digits = digits.slice(1);
    return `${plain[1].toUpperCase()}-${digits}${partAfter(stem, plain.index + plain[0].length)}`;
  }
  return null;
}

function partAfter(stem: string, end: number): string {
  const part = PART.exec(stem.slice(end));
  return part ? `-CD${Number(part[1])}` : '';
}

export interface CodeFile {
  uri: string;
  name: string;
  code: string | null;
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
  const files: CodeFile[] = [];
  for (const child of children) {
    allNames.add(child.name.toLowerCase());
    if (child.isDirectory || child.name.startsWith('.')) continue;
    const ext = extensionOf(child.name);
    files.push({ uri: child.uri, name: child.name, code: codeOf(child.name.slice(0, child.name.length - ext.length)) });
  }
  files.sort((a, b) => naturalCompare(a.name, b.name));
  return { rootName, allNames, files };
}

/**
 * Each file's new name: its code and its extension. When two files share a code, or the name is taken, the later
 * one gets " (2)", " (3)" …; a file that already has its name keeps it. Null = left as it is (no code, or left out).
 */
export function targetsFor(scan: CodeScan, excluded: Set<string>): Map<string, string | null> {
  const targets = new Map<string, string | null>();
  const included = scan.files.filter((f) => f.code != null && !excluded.has(f.uri));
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
