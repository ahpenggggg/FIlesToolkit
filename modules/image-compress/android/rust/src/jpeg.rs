//! A JPEG file as a whole: the main picture, plus whatever follows it. Phones store more pictures after the main one
//! (an iPhone's or an Ultra HDR photo's HDR gain map, depth maps, previews), listed in the main picture's MPF index
//! (APP2 "MPF") by their offset and size. The main picture is optimised (src/jpegopt.c); the extra pictures are
//! carried over byte for byte and the index is corrected to where they now sit. Data after the main picture that the
//! index doesn't account for (a motion photo's video, say) leaves the file untouched.

use std::ffi::{c_char, c_double, c_int, c_uchar, c_ulong, CStr};

use crate::exif;

extern "C" {
    fn ft_jpeg_optimize(
        input: *const c_uchar,
        input_len: c_ulong,
        out: *mut *mut c_uchar,
        out_len: *mut c_ulong,
        message: *mut c_char,
        message_len: c_int,
    ) -> c_int;
    fn ft_jpeg_downscale(
        input: *const c_uchar,
        input_len: c_ulong,
        width: c_int,
        height: c_int,
        quality: c_int,
        min_psnr: c_double,
        out: *mut *mut c_uchar,
        out_len: *mut c_ulong,
        message: *mut c_char,
        message_len: c_int,
    ) -> c_int;
    fn ft_jpeg_info(input: *const c_uchar, input_len: c_ulong, width: *mut c_int, height: *mut c_int, scalable: *mut c_int) -> c_int;
    fn ft_jpeg_free(buffer: *mut c_uchar);
}

/// The re-encoded picture must decode within this many dB (PSNR, luma) of the resized one: a guard against a broken
/// encode. Quality 92 lands far above it.
const MIN_PSNR: f64 = 32.0;

#[derive(Clone, Copy)]
pub struct Options {
    /// Pictures whose long edge is over this are downscaled to it (0: never).
    pub max_edge: u32,
    /// The JPEG quality a downscaled picture is saved at.
    pub quality: i32,
    /// Keep only the date and what affects how the picture shows.
    pub strip_metadata: bool,
    /// Keep HDR gain maps (and what points to them).
    pub keep_hdr: bool,
}

/// The new file, and its new size when the picture was downscaled.
pub struct Optimized {
    pub bytes: Vec<u8>,
    pub resized: Option<(u32, u32)>,
}

pub fn optimize(data: &[u8], o: &Options) -> Result<Optimized, String> {
    let (segs, main_end) = walk(data)?;
    let mpf = match segs.iter().find(|s| s.is_app(2, b"MPF\0", data)) {
        Some(s) => Some(Mpf::parse(data, s).ok_or("Its index of extra pictures couldn't be read, so it was left alone")?),
        None => None,
    };
    let (extras, gone) = extras(data, main_end, mpf.as_ref())?;

    // Which extra pictures stay.
    let mut drop_hdr = !o.keep_hdr && extras.iter().any(|e| e.gain_map);
    if drop_hdr && extras.iter().any(|e| !e.gain_map) && mpf.as_ref().is_some_and(|m| !m.compactable) {
        drop_hdr = false; // the index links its pictures to each other: leave it as it is
    }
    let kept: Vec<&Extra> = extras.iter().filter(|e| !(drop_hdr && e.gain_map)).collect();
    let hdr_kept = kept.iter().any(|e| e.gain_map);
    // The index goes when every picture it listed went, now or before (a file cut short after its main picture,
    // as an older version of this app did: the index then points past the end).
    let keep_mpf = mpf.is_some() && !gone && !(drop_hdr && kept.is_empty());

    // The main picture, with metadata stripped or HDR markers dropped when asked.
    let mut main = data[..main_end].to_vec();
    if o.strip_metadata || drop_hdr || gone {
        main = filter(&main, &segs, o.strip_metadata, drop_hdr, hdr_kept, keep_mpf);
    }

    // Downscale or optimise losslessly.
    let (w, h, scalable) = info(&main)?;
    let long = w.max(h);
    let mut target = (o.max_edge > 0 && long > o.max_edge && scalable).then(|| {
        let scale = o.max_edge as f64 / long as f64;
        let side = |v: u32| ((v as f64 * scale).round() as u32).max(1);
        if w >= h { (o.max_edge, side(h)) } else { (side(w), o.max_edge) }
    });
    let mut new_main = match target {
        Some((tw, th)) => {
            let small = downscale(&main, tw, th, o.quality)?;
            // A photo already saved at low quality can come out bigger, or barely smaller, at the higher quality:
            // then it isn't worth a second round of loss, and it is only optimised losslessly.
            if small.len() as u64 * 10 <= main.len() as u64 * 9 {
                small
            } else {
                target = None;
                lossless(&main)?
            }
        }
        None => lossless(&main)?,
    };
    if let Some((tw, th)) = target {
        set_exif_size(&mut new_main, tw, th)?;
    }

    // The extra pictures follow, byte for byte, with whatever padding sat between them.
    let mut out = new_main;
    let main_len = out.len();
    let mut placed: Vec<(usize, usize)> = Vec::new(); // (index entry, new start)
    let mut cursor = main_end;
    for e in &extras {
        out.extend_from_slice(&data[cursor..e.start]);
        if kept.iter().any(|k| std::ptr::eq(*k, e)) {
            placed.push((e.entry, out.len()));
            out.extend_from_slice(&data[e.start..e.end]);
        }
        cursor = e.end;
    }
    out.extend_from_slice(&data[cursor..]);

    if let Some(mpf) = &mpf {
        if keep_mpf {
            let (new_segs, _) = walk(&out[..main_len])?;
            let seg = new_segs.iter().find(|s| s.is_app(2, b"MPF\0", &out)).ok_or("The index of extra pictures went missing")?;
            let mut new_mpf = Mpf::parse(&out, seg).ok_or("The index of extra pictures went missing")?;
            new_mpf.entries = mpf.entries.clone();
            let dropped: Vec<usize> = extras.iter().filter(|e| !placed.iter().any(|p| p.0 == e.entry)).map(|e| e.entry).collect();
            new_mpf.rewrite(&mut out, main_len, &placed, &dropped)?;
        }
    }
    check(&out, main_len, &kept, data, target)?;
    Ok(Optimized { bytes: out, resized: target })
}

// ---------- the main picture's structure ----------

struct Seg {
    marker: u8,
    start: usize,
    end: usize,
}

impl Seg {
    /// APPn whose data starts with [id].
    fn is_app(&self, n: u8, id: &[u8], d: &[u8]) -> bool {
        self.marker == 0xE0 + n && d[self.start + 4..self.end].starts_with(id)
    }

    fn body<'a>(&self, d: &'a [u8]) -> &'a [u8] {
        &d[self.start + 4..self.end]
    }
}

/// The marker segments of the main picture and where it ends (just after its EOI).
fn walk(d: &[u8]) -> Result<(Vec<Seg>, usize), String> {
    const DAMAGED: &str = "The file looks damaged or cut short, so it was left alone";
    if d.len() < 4 || d[..2] != [0xFF, 0xD8] {
        return Err("Not a JPEG file".into());
    }
    let mut segs = Vec::new();
    let mut at = 2;
    loop {
        if at + 1 >= d.len() || d[at] != 0xFF {
            return Err(DAMAGED.into());
        }
        while at + 1 < d.len() && d[at + 1] == 0xFF {
            at += 1; // fill bytes
        }
        let m = *d.get(at + 1).ok_or(DAMAGED)?;
        match m {
            0xD9 => return Ok((segs, at + 2)),
            0x01 | 0xD0..=0xD7 => {
                at += 2;
                continue;
            }
            _ => {}
        }
        if at + 4 > d.len() {
            return Err(DAMAGED.into());
        }
        let len = u16::from_be_bytes([d[at + 2], d[at + 3]]) as usize;
        let end = at + 2 + len;
        if len < 2 || end > d.len() {
            return Err(DAMAGED.into());
        }
        segs.push(Seg { marker: m, start: at, end });
        at = end;
        if m == 0xDA {
            // Entropy-coded data runs to the next marker that isn't a stuffed zero or a restart marker.
            loop {
                let p = at + d.get(at..).ok_or(DAMAGED)?.iter().position(|&b| b == 0xFF).ok_or(DAMAGED)?;
                let mut q = p + 1;
                while d.get(q) == Some(&0xFF) {
                    q += 1;
                }
                match d.get(q) {
                    None => return Err(DAMAGED.into()),
                    Some(0x00) | Some(0xD0..=0xD7) => at = q + 1,
                    Some(_) => {
                        at = q - 1;
                        break;
                    }
                }
            }
        }
    }
}

/// The main picture rebuilt without the segments that go: with [strip], everything but the JFIF and Adobe headers,
/// the colour profile, the extra-picture index (when [keep_mpf]), the HDR descriptions (when [hdr_kept]) and a
/// minimal EXIF; with [drop_hdr], the HDR descriptions.
fn filter(d: &[u8], segs: &[Seg], strip: bool, drop_hdr: bool, hdr_kept: bool, keep_mpf: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(d.len());
    let mut cursor = 0;
    let mut exif_done = false;
    for s in segs {
        let app = (0xE0..=0xEF).contains(&s.marker);
        if !app && s.marker != 0xFE {
            continue;
        }
        let hdr = is_hdr_segment(s, d);
        let keep: Option<Vec<u8>> = if s.is_app(2, b"MPF\0", d) {
            keep_mpf.then(|| d[s.start..s.end].to_vec())
        } else if hdr {
            (!drop_hdr && (!strip || hdr_kept)).then(|| d[s.start..s.end].to_vec())
        } else if !strip {
            Some(d[s.start..s.end].to_vec())
        } else if s.is_app(0, b"JFIF\0", d) || s.is_app(2, b"ICC_PROFILE\0", d) || s.is_app(14, b"Adobe", d) {
            Some(d[s.start..s.end].to_vec())
        } else if s.is_app(1, b"Exif\0\0", d) && !exif_done {
            exif_done = true;
            let tiff = &s.body(d)[6..];
            let apple = exif::make(tiff).is_some_and(|m| m.eq_ignore_ascii_case("Apple"));
            exif::minimal(tiff, hdr_kept && apple).and_then(|t| {
                let len = 2 + 6 + t.len();
                (len <= 0xFFFF).then(|| {
                    let mut seg = vec![0xFF, 0xE1, (len >> 8) as u8, len as u8];
                    seg.extend_from_slice(b"Exif\0\0");
                    seg.extend_from_slice(&t);
                    seg
                })
            })
        } else {
            None
        };
        out.extend_from_slice(&d[cursor..s.start]);
        if let Some(bytes) = keep {
            out.extend_from_slice(&bytes);
        }
        cursor = s.end;
    }
    out.extend_from_slice(&d[cursor..]);
    out
}

/// Segments of the main picture that only describe HDR: Ultra HDR / Adobe gain map XMP and the ISO 21496-1 block.
fn is_hdr_segment(s: &Seg, d: &[u8]) -> bool {
    (s.is_app(1, b"http://ns.adobe.com/xap/1.0/\0", d) && contains(s.body(d), b"hdrgm"))
        || s.is_app(2, b"urn:iso:std:iso:ts:21496:-1\0", d)
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w.eq_ignore_ascii_case(needle))
}

/// Writes the new pixel size into the main picture's EXIF, in place.
fn set_exif_size(main: &mut [u8], w: u32, h: u32) -> Result<(), String> {
    let (segs, _) = walk(main)?;
    if let Some(s) = segs.iter().find(|s| s.is_app(1, b"Exif\0\0", main)) {
        let (a, b) = (s.start + 4 + 6, s.end);
        exif::set_size(&mut main[a..b], w, h);
    }
    Ok(())
}

// ---------- the extra pictures ----------

/// The MPF index: offsets of the extra pictures are counted from [base], the start of its TIFF header.
struct Mpf {
    base: usize,
    le: bool,
    /// Where the NumberOfImages value and the MP entry list (with its count field) sit in the file.
    count_at: Option<usize>,
    list_count_at: usize,
    list_at: usize,
    entries: Vec<MpEntry>,
    /// Entries can be removed: none refers to another and there's no per-image ID list.
    compactable: bool,
}

#[derive(Clone)]
struct MpEntry {
    attr: u32,
    size: u32,
    offset: u32,
    deps: [u16; 2],
}

impl Mpf {
    fn parse(d: &[u8], seg: &Seg) -> Option<Mpf> {
        let base = seg.start + 8;
        let end = seg.end;
        let le = match d.get(base..base + 4)? {
            [b'I', b'I', 42, 0] => true,
            [b'M', b'M', 0, 42] => false,
            _ => return None,
        };
        let rd16 = |at: usize| -> Option<u16> {
            let b: [u8; 2] = d.get(at..at + 2).filter(|_| at + 2 <= end)?.try_into().ok()?;
            Some(if le { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
        };
        let rd32 = |at: usize| -> Option<u32> {
            let b: [u8; 4] = d.get(at..at + 4).filter(|_| at + 4 <= end)?.try_into().ok()?;
            Some(if le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
        };
        let ifd = base + rd32(base + 4)? as usize;
        let n = rd16(ifd)? as usize;
        let (mut count_at, mut list) = (None, None);
        let mut has_ids = false;
        for i in 0..n {
            let e = ifd + 2 + i * 12;
            match rd16(e)? {
                0xB001 => count_at = Some(e + 8),
                0xB002 => list = Some((e + 4, base + rd32(e + 8)? as usize, rd32(e + 4)? as usize)),
                0xB003 => has_ids = true,
                _ => {}
            }
        }
        let (list_count_at, list_at, bytes) = list?;
        if bytes % 16 != 0 || bytes == 0 {
            return None;
        }
        let mut entries = Vec::new();
        for i in 0..bytes / 16 {
            let e = list_at + i * 16;
            entries.push(MpEntry { attr: rd32(e)?, size: rd32(e + 4)?, offset: rd32(e + 8)?, deps: [rd16(e + 12)?, rd16(e + 14)?] });
        }
        let compactable = !has_ids && entries.iter().all(|e| e.deps == [0, 0]);
        Some(Mpf { base, le, count_at, list_count_at, list_at, entries, compactable })
    }

    fn put32(&self, d: &mut [u8], at: usize, v: u32) {
        d[at..at + 4].copy_from_slice(&if self.le { v.to_le_bytes() } else { v.to_be_bytes() });
    }

    fn put16(&self, d: &mut [u8], at: usize, v: u16) {
        d[at..at + 2].copy_from_slice(&if self.le { v.to_le_bytes() } else { v.to_be_bytes() });
    }

    /// Points the index at the main picture (now [main_len] bytes) and the extra pictures that stayed, each at its
    /// new start ([placed]: original entry number, new file position), dropping the entries in [dropped].
    fn rewrite(&self, d: &mut [u8], main_len: usize, placed: &[(usize, usize)], dropped: &[usize]) -> Result<(), String> {
        let mut list: Vec<MpEntry> = Vec::new();
        let mut first = self.entries[0].clone();
        first.size = main_len as u32;
        first.offset = 0;
        list.push(first);
        for (i, entry) in self.entries.iter().enumerate().skip(1) {
            if dropped.contains(&i) {
                continue;
            }
            let mut e = entry.clone();
            if let Some(&(_, start)) = placed.iter().find(|p| p.0 == i) {
                e.offset = u32::try_from(start - self.base).map_err(|_| "The file is too big")?;
            }
            list.push(e);
        }
        for (i, e) in list.iter().enumerate() {
            let at = self.list_at + i * 16;
            self.put32(d, at, e.attr);
            self.put32(d, at + 4, e.size);
            self.put32(d, at + 8, e.offset);
            self.put16(d, at + 12, e.deps[0]);
            self.put16(d, at + 14, e.deps[1]);
        }
        if list.len() != self.entries.len() {
            // Fewer entries: the list's length and the picture count shrink; the bytes after it are left unused.
            self.put32(d, self.list_count_at, (list.len() * 16) as u32);
            if let Some(at) = self.count_at {
                self.put32(d, at, list.len() as u32);
            }
            for at in self.list_at + list.len() * 16..self.list_at + self.entries.len() * 16 {
                d[at] = 0;
            }
        }
        Ok(())
    }
}

struct Extra {
    /// Its number in the MPF index.
    entry: usize,
    start: usize,
    end: usize,
    gain_map: bool,
}

/// The extra pictures after the main one, in file order. Everything after the main picture must be one of them or
/// padding (zero or 0xFF bytes); anything else (a motion photo's video, an unknown trailer) stops the file here.
/// Also whether the index lists pictures that are all gone: every one starts past the end of the file.
fn extras(d: &[u8], main_end: usize, mpf: Option<&Mpf>) -> Result<(Vec<Extra>, bool), String> {
    let mut out = Vec::new();
    let mut gone = 0;
    if let Some(m) = mpf {
        for (i, e) in m.entries.iter().enumerate().skip(1) {
            if e.size == 0 {
                continue;
            }
            let start = m.base + e.offset as usize;
            if e.offset != 0 && start >= d.len() {
                gone += 1;
                continue;
            }
            let end = start + e.size as usize;
            if e.offset == 0 || start < main_end || end > d.len() || d[start..start + 2] != [0xFF, 0xD8] {
                return Err("Its index of extra pictures points to the wrong place, so it was left alone".into());
            }
            let head = &d[start..end.min(start + 256 * 1024)];
            let gain_map = contains(head, b"hdrgainmap") || contains(head, b"hdrgm") || contains(head, b"urn:iso:std:iso:ts:21496");
            out.push(Extra { entry: i, start, end, gain_map });
        }
    }
    out.sort_by_key(|e| e.start);
    let mut cursor = main_end;
    for e in &out {
        if e.start < cursor {
            return Err("Its extra pictures overlap, so it was left alone".into());
        }
        padding(&d[cursor..e.start])?;
        cursor = e.end;
    }
    padding(&d[cursor..])?;
    if gone > 0 && !out.is_empty() {
        return Err("Its index of extra pictures points to the wrong place, so it was left alone".into());
    }
    Ok((out, gone > 0))
}

fn padding(gap: &[u8]) -> Result<(), String> {
    if gap.iter().all(|&b| b == 0 || b == 0xFF) {
        Ok(())
    } else {
        Err("Has more data after the picture (a motion photo or similar), so it was left alone".into())
    }
}

/// The new file must hold a complete main picture of [main_len] bytes (of the new size, when downscaled) and every
/// extra picture that stays, byte for byte, where its index entry says.
fn check(out: &[u8], main_len: usize, kept: &[&Extra], original: &[u8], target: Option<(u32, u32)>) -> Result<(), String> {
    const FAIL: &str = "The result's layout didn't check out, so it wasn't kept";
    let (segs, end) = walk(out).map_err(|_| FAIL)?;
    if end != main_len {
        return Err(FAIL.into());
    }
    if let Some((w, h)) = target {
        let (gw, gh, _) = info(&out[..main_len]).map_err(|_| FAIL)?;
        if (gw, gh) != (w, h) {
            return Err(FAIL.into());
        }
    }
    let mpf = segs.iter().find(|s| s.is_app(2, b"MPF\0", out));
    match mpf {
        None if kept.is_empty() => Ok(()),
        None => Err(FAIL.into()),
        Some(s) => {
            let m = Mpf::parse(out, s).ok_or(FAIL)?;
            let (found, gone) = extras(out, main_len, Some(&m)).map_err(|_| FAIL)?;
            let first_ok = m.entries[0].size as usize == main_len && m.entries[0].offset == 0;
            let same = !gone
                && found.len() == kept.len()
                && kept.iter().all(|k| found.iter().any(|f| out[f.start..f.end] == original[k.start..k.end]));
            if first_ok && same {
                Ok(())
            } else {
                Err(FAIL.into())
            }
        }
    }
}

// ---------- the C side ----------

fn info(main: &[u8]) -> Result<(u32, u32, bool), String> {
    let (mut w, mut h, mut s) = (0, 0, 0);
    let status = unsafe { ft_jpeg_info(main.as_ptr(), main.len() as c_ulong, &mut w, &mut h, &mut s) };
    if status != 0 {
        return Err("Not a readable JPEG".into());
    }
    Ok((w as u32, h as u32, s != 0))
}

fn take(status: c_int, out: *mut c_uchar, len: c_ulong, message: &[c_char]) -> Result<Vec<u8>, String> {
    if status == -2 {
        return Err("The result didn't match the original exactly, so it wasn't kept".into());
    }
    if status != 0 {
        let text = unsafe { CStr::from_ptr(message.as_ptr()) }.to_string_lossy().into_owned();
        return Err(if text.is_empty() { "Not a readable JPEG".into() } else { text });
    }
    let bytes = unsafe { std::slice::from_raw_parts(out, len as usize) }.to_vec();
    unsafe { ft_jpeg_free(out) };
    Ok(bytes)
}

fn lossless(main: &[u8]) -> Result<Vec<u8>, String> {
    let mut out: *mut c_uchar = std::ptr::null_mut();
    let mut len: c_ulong = 0;
    let mut message = [0 as c_char; 256];
    let status = unsafe {
        ft_jpeg_optimize(main.as_ptr(), main.len() as c_ulong, &mut out, &mut len, message.as_mut_ptr(), message.len() as c_int)
    };
    take(status, out, len, &message)
}

fn downscale(main: &[u8], w: u32, h: u32, quality: i32) -> Result<Vec<u8>, String> {
    let mut out: *mut c_uchar = std::ptr::null_mut();
    let mut len: c_ulong = 0;
    let mut message = [0 as c_char; 256];
    let status = unsafe {
        ft_jpeg_downscale(
            main.as_ptr(),
            main.len() as c_ulong,
            w as c_int,
            h as c_int,
            quality,
            MIN_PSNR,
            &mut out,
            &mut len,
            message.as_mut_ptr(),
            message.len() as c_int,
        )
    };
    if status == -3 {
        return Err("Only YCbCr and greyscale JPEGs can be downscaled".into());
    }
    take(status, out, len, &message)
}
