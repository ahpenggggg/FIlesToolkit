import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildScan, codeOf, targetsFor } from './model.ts';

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
