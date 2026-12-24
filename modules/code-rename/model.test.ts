import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildScan, candidatesOf, cleanCode, codeOf, targetsFor } from './model.ts';

test('finds the code in real download names', () => {
  const cases: [string, string][] = [
    ['[TANP-035] [ENGLISH SUBTITLE] Lesbian Anal FUCK - ROSHY.TV', 'TANP-035'],
    ['DDK-214 [Uncensored Leaked] Game Doll Kana Yura - JAVDOCK', 'DDK-214'],
    ['FC2-PPV-4949997 Half price until August 15th [Meat To', 'FC2-PPV-4949997'],
    ['GKOK-005 – Chiyo Nanaka - Nerdy Girl Unleashed', 'GKOK-005'],
    ['MIAE-332 — 122 Shots Of 380Ml Swallowed By Aya Miyazaki — 123AV', 'MIAE-332'],
    ['PFES-103-Uncensored-Leaked — Saki Sasaki — 123AV', 'PFES-103'],
    ['RMER-058 Urinal Girl Toba Iku - MissAV Watch HD JAV O', 'RMER-058'],
    ['TCHR-033 watch online', 'TCHR-033'],
  ];
  for (const [stem, code] of cases) assert.equal(codeOf(stem), code, stem);
});

test('other spellings', () => {
  assert.equal(codeOf('abp-123'), 'ABP-123');
  assert.equal(codeOf('ABP_123 something'), 'ABP-123');
  assert.equal(codeOf('ssis00123'), 'SSIS-123');
  assert.equal(codeOf('ABC123'), 'ABC-123');
  assert.equal(codeOf('300MIUM-1234 title'), '300MIUM-1234');
  assert.equal(codeOf('fc2ppv_1234567'), 'FC2-PPV-1234567');
  assert.equal(codeOf('FC2 1234567'), 'FC2-PPV-1234567');
  assert.equal(codeOf('www.site.com@ABF-077'), 'ABF-077');
});

test('keeps the part of a split video', () => {
  assert.equal(codeOf('ABC-123 cd2 title'), 'ABC-123-CD2');
  assert.equal(codeOf('ABC-123-part1'), 'ABC-123-CD1');
  assert.equal(codeOf('FC2-PPV-1234567_pt2'), 'FC2-PPV-1234567-CD2');
});

test('no code, no rename', () => {
  assert.equal(codeOf('Holiday video'), null);
  assert.equal(codeOf('VID_20240101_123456'), null);
  assert.equal(codeOf('x264 1080p'), null);
  assert.equal(codeOf('IMG_1234'), null);
  assert.equal(codeOf('DSC_0001'), null);
  assert.equal(codeOf('VID-0042'), null);
  assert.equal(codeOf('PXL_20240101_123456789'), null);
});

test('codes of any length, not only 3–4 letters', () => {
  assert.equal(codeOf('HEYZO-1234 title'), 'HEYZO-1234');
  assert.equal(codeOf('DVDMS-123 something'), 'DVDMS-123');
  assert.equal(codeOf('KIN8-3456 sample'), 'KIN8-3456');
  assert.equal(codeOf('T28-567'), 'T28-567');
  assert.equal(codeOf('259LUXU-1234 [HD]'), '259LUXU-1234');
  assert.equal(codeOf('KAWAII-123'), 'KAWAII-123');
  assert.equal(codeOf('SUPERJAV-0042'), 'SUPERJAV-0042');
  assert.equal(codeOf('HEYZO1234'), 'HEYZO-1234');
  assert.equal(codeOf('Caribbeancom 010121-001 title'), 'CARIBBEANCOM-010121-001');
  assert.equal(codeOf('1pondo_010121_001'), '1PONDO-010121_001');
  assert.equal(codeOf('010121-001'), '010121-001');
});

test('suggests every code it sees, best first', () => {
  const codes = candidatesOf('[SITE] MIDV-123 and ABC-456 1080p x264').map((c) => c.code);
  assert.deepEqual(codes, ['MIDV-123', 'ABC-456']);
  assert.equal(codeOf('Summer-2024 STARS-123'), 'STARS-123');
  assert.equal(codeOf('Episode-12 ABCD-345'), 'ABCD-345');
});

test('tags and words are no code', () => {
  assert.equal(codeOf('Movie 2024 1080p HEVC-10bit'), null);
  assert.equal(codeOf('Show S01E02 720p'), null);
  assert.equal(codeOf('clip 4K-60'), null);
  assert.equal(codeOf('Screenshot_20240101-123456'), null);
  assert.equal(codeOf('Part-12'), null);
});

test('a prefix shared across the folder wins', () => {
  const scan = buildScan('d', [
    { uri: '/a', name: 'XYZW-111.mp4', isDirectory: false },
    { uri: '/b', name: 'GOOD-222.mp4', isDirectory: false },
    { uri: '/c', name: 'ABC-999 extra XYZW-333.mp4', isDirectory: false },
  ]);
  const c = scan.files.find((f) => f.uri === '/c')!;
  assert.equal(c.code, 'XYZW-333');
  assert.deepEqual(c.candidates, ['XYZW-333', 'ABC-999']);
});

test('a picked suggestion replaces the best guess', () => {
  const scan = buildScan('d', [{ uri: '/c', name: 'ABC-999 XYZ-333.mp4', isDirectory: false }]);
  assert.equal(targetsFor(scan, new Set()).get('/c'), 'ABC-999.mp4');
  assert.equal(targetsFor(scan, new Set(), new Map([['/c', 'XYZ-333']])).get('/c'), 'XYZ-333.mp4');
});

const child = (name: string, isDirectory = false) => ({ uri: `/d/${name}`, name, isDirectory });

test('same code twice: the second gets (2); a file already named keeps it', () => {
  const scan = buildScan('d', [
    child('MIFD-062 [Uncensored Leaked] F…ollege Girl In A - BestJavPorn.mp4'),
    child('MIFD-062 [Uncensored] Fresh Fa…a Band Makes Her Porn Xasiat.mp4'),
    child('TCHR-033.mp4'),
    child('TCHR-033 watch online.mp4'),
    child('notes.txt'),
    child('.hidden ABC-123.mp4'),
    child('ABC-999.mp4', true),
  ]);
  const t = targetsFor(scan, new Set());
  assert.equal(t.get('/d/MIFD-062 [Uncensored Leaked] F…ollege Girl In A - BestJavPorn.mp4'), 'MIFD-062.mp4');
  assert.equal(t.get('/d/MIFD-062 [Uncensored] Fresh Fa…a Band Makes Her Porn Xasiat.mp4'), 'MIFD-062 (2).mp4');
  assert.equal(t.get('/d/TCHR-033.mp4'), 'TCHR-033.mp4');
  assert.equal(t.get('/d/TCHR-033 watch online.mp4'), 'TCHR-033 (2).mp4');
  assert.equal(t.get('/d/notes.txt'), null);
  assert.equal(scan.files.some((f) => f.name.startsWith('.')), false);
});

test('names taken by folders or left-out files are avoided', () => {
  const scan = buildScan('d', [child('ABC-123.mp4', true), child('ABC-123 a.mp4'), child('XYZ-001 b.mp4'), child('XYZ-001.mp4')]);
  const t = targetsFor(scan, new Set(['/d/XYZ-001.mp4']));
  assert.equal(t.get('/d/ABC-123 a.mp4'), 'ABC-123 (2).mp4');
  assert.equal(t.get('/d/XYZ-001 b.mp4'), 'XYZ-001 (2).mp4');
  assert.equal(t.get('/d/XYZ-001.mp4'), null);
});

test('a lower-case name is fixed in place', () => {
  const scan = buildScan('d', [child('abc-123.mp4')]);
  assert.equal(targetsFor(scan, new Set()).get('/d/abc-123.mp4'), 'ABC-123.mp4');
});

test('codes with a twist', () => {
  assert.equal(codeOf('heyzo_hd_1234'), 'HEYZO-1234');
  assert.equal(codeOf('MKBD-S123 title'), 'MKBD-S123');
  assert.equal(codeOf('IPZZ-123ch'), 'IPZZ-123');
  assert.equal(codeOf('HEYDOUGA 4017-123'), 'HEYDOUGA-4017-123');
  assert.equal(codeOf('Tokyo-Hot n1234 title'), 'TOKYO-HOT-N1234');
  assert.deepEqual(candidatesOf('hhd800.com@SONE-123').map((c) => c.code), ['SONE-123']);
});

test('a code typed by hand', () => {
  assert.equal(cleanCode(' abc 123 '), 'ABC-123');
  assert.equal(cleanCode('mkbd_s123'), 'MKBD-S123');
  assert.equal(cleanCode('a/b:c*?'), 'ABC');
  assert.equal(cleanCode('  - '), null);
  assert.equal(cleanCode('...'), null);
});

test('a file with no code is renamed once one is typed', () => {
  const scan = buildScan('d', [{ uri: '/h', name: 'Holiday video.mp4', isDirectory: false }]);
  assert.equal(targetsFor(scan, new Set()).get('/h'), null);
  assert.equal(targetsFor(scan, new Set(), new Map([['/h', 'TRIP-001']])).get('/h'), 'TRIP-001.mp4');
});
