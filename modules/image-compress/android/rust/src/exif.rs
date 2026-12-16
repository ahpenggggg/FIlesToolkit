//! EXIF (TIFF) blocks: reading the few fields worth keeping, building a minimal block from them, and correcting the
//! stored pixel size in place after a downscale.

/// IFD0 fields kept when metadata is stripped: orientation (how the picture is turned) and the date.
const KEEP_IFD0: [u16; 2] = [0x0112, 0x0132];
/// Exif IFD fields kept: version, dates with their time zones and fractions of a second, colour space and pixel size.
const KEEP_EXIF: [u16; 11] = [0x9000, 0x9003, 0x9004, 0x9010, 0x9011, 0x9012, 0x9290, 0x9291, 0x9292, 0xA001, 0xA002];
const PIXEL_Y: u16 = 0xA003;
const EXIF_IFD: u16 = 0x8769;
const INTEROP_IFD: u16 = 0xA005;
const MAKER_NOTE: u16 = 0x927C;
const MAKE: u16 = 0x010F;

#[derive(Clone)]
struct Field {
    tag: u16,
    kind: u16,
    count: u32,
    value: Vec<u8>,
    /// Where the value (inline) or its offset sits in the block.
    at: usize,
}

struct Tiff<'a> {
    d: &'a [u8],
    le: bool,
}

impl<'a> Tiff<'a> {
    fn new(d: &'a [u8]) -> Option<Self> {
        let le = match d.get(..4)? {
            [b'I', b'I', 42, 0] => true,
            [b'M', b'M', 0, 42] => false,
            _ => return None,
        };
        Some(Tiff { d, le })
    }

    fn u16(&self, at: usize) -> Option<u16> {
        let b: [u8; 2] = self.d.get(at..at + 2)?.try_into().ok()?;
        Some(if self.le { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    }

    fn u32(&self, at: usize) -> Option<u32> {
        let b: [u8; 4] = self.d.get(at..at + 4)?.try_into().ok()?;
        Some(if self.le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }

    fn first_ifd(&self) -> Option<usize> {
        self.u32(4).map(|o| o as usize)
    }

    fn ifd(&self, at: usize) -> Option<Vec<Field>> {
        let n = self.u16(at)? as usize;
        let mut out = Vec::with_capacity(n);
        for i in 0..n {
            let e = at + 2 + i * 12;
            let (tag, kind, count) = (self.u16(e)?, self.u16(e + 2)?, self.u32(e + 4)?);
            let size = (type_size(kind)? as u64).checked_mul(count as u64)?;
            if size > self.d.len() as u64 {
                return None;
            }
            let size = size as usize;
            let value = if size <= 4 {
                self.d.get(e + 8..e + 8 + size)?.to_vec()
            } else {
                let o = self.u32(e + 8)? as usize;
                self.d.get(o..o.checked_add(size)?)?.to_vec()
            };
            out.push(Field { tag, kind, count, value, at: e + 8 });
        }
        Some(out)
    }

    fn sub_ifd(&self, fields: &[Field], tag: u16) -> Option<Vec<Field>> {
        let f = fields.iter().find(|f| f.tag == tag && f.count == 1 && (f.kind == 4 || f.kind == 13))?;
        let o = self.u32(f.at)? as usize;
        self.ifd(o)
    }
}

fn type_size(kind: u16) -> Option<usize> {
    Some(match kind {
        1 | 2 | 6 | 7 => 1,
        3 | 8 => 2,
        4 | 9 | 11 | 13 => 4,
        5 | 10 | 12 => 8,
        _ => return None,
    })
}

/// The camera maker (IFD0 Make), trimmed.
pub fn make(tiff: &[u8]) -> Option<String> {
    let t = Tiff::new(tiff)?;
    let ifd0 = t.ifd(t.first_ifd()?)?;
    let f = ifd0.iter().find(|f| f.tag == MAKE && f.kind == 2)?;
    Some(String::from_utf8_lossy(&f.value).trim_end_matches('\0').trim().to_string())
}

/// A new EXIF block holding only the orientation, the dates (with time zone and sub-seconds), the colour space, the
/// pixel size and the interoperability index (how the colour space is to be read), in the original byte order.
/// With [keep_maker_note], the maker note too (Apple keeps the HDR headroom there; its maker note is self-contained,
/// so it may move). None when [tiff] isn't readable or nothing is left.
pub fn minimal(tiff: &[u8], keep_maker_note: bool) -> Option<Vec<u8>> {
    let t = Tiff::new(tiff)?;
    let ifd0 = t.ifd(t.first_ifd()?)?;
    let exif = t.sub_ifd(&ifd0, EXIF_IFD).unwrap_or_default();
    let interop = t.sub_ifd(&exif, INTEROP_IFD).unwrap_or_default();

    let pick = |fields: &[Field], tags: &[u16]| -> Vec<Field> {
        fields.iter().filter(|f| tags.contains(&f.tag)).cloned().collect()
    };
    let mut keep_exif: Vec<u16> = KEEP_EXIF.to_vec();
    keep_exif.push(PIXEL_Y);
    if keep_maker_note {
        keep_exif.push(MAKER_NOTE);
    }
    let ifd0_keep = pick(&ifd0, &KEEP_IFD0);
    let exif_keep = pick(&exif, &keep_exif);
    let interop_keep = pick(&interop, &[0x0001, 0x0002]);
    if ifd0_keep.is_empty() && exif_keep.is_empty() {
        return None;
    }

    let mut w = Writer { out: Vec::new(), le: t.le };
    w.out.extend_from_slice(if t.le { b"II\x2a\x00" } else { b"MM\x00\x2a" });
    w.put32(8);
    let pointer = |tag| Field { tag, kind: 4, count: 1, value: vec![0; 4], at: 0 };

    let mut root = ifd0_keep;
    if !exif_keep.is_empty() {
        root.push(pointer(EXIF_IFD));
    }
    let root_at = w.ifd(&mut root);
    if !exif_keep.is_empty() {
        let mut sub = exif_keep;
        if !interop_keep.is_empty() {
            sub.push(pointer(INTEROP_IFD));
        }
        let sub_at = w.ifd(&mut sub);
        w.patch_pointer(&root, root_at, EXIF_IFD, sub_at);
        if !interop_keep.is_empty() {
            let mut inter = interop_keep;
            let inter_at = w.ifd(&mut inter);
            w.patch_pointer(&sub, sub_at, INTEROP_IFD, inter_at);
        }
    }
    Some(w.out)
}

struct Writer {
    out: Vec<u8>,
    le: bool,
}

impl Writer {
    fn put16(&mut self, v: u16) {
        self.out.extend_from_slice(&if self.le { v.to_le_bytes() } else { v.to_be_bytes() });
    }

    fn put32(&mut self, v: u32) {
        self.out.extend_from_slice(&if self.le { v.to_le_bytes() } else { v.to_be_bytes() });
    }

    fn set32(&mut self, at: usize, v: u32) {
        let b = if self.le { v.to_le_bytes() } else { v.to_be_bytes() };
        self.out[at..at + 4].copy_from_slice(&b);
    }

    /// Writes an IFD (sorted by tag) followed by its out-of-line values; returns its offset. Each field's `at` is set
    /// to where its value or offset went.
    fn ifd(&mut self, fields: &mut [Field]) -> usize {
        fields.sort_by_key(|f| f.tag);
        if self.out.len() % 2 == 1 {
            self.out.push(0);
        }
        let start = self.out.len();
        self.put16(fields.len() as u16);
        let mut later = Vec::new();
        for f in fields.iter_mut() {
            self.put16(f.tag);
            self.put16(f.kind);
            self.put32(f.count);
            f.at = self.out.len();
            if f.value.len() <= 4 {
                let mut v = f.value.clone();
                v.resize(4, 0);
                self.out.extend_from_slice(&v);
            } else {
                later.push(f.at);
                self.put32(0);
            }
        }
        self.put32(0); // no next IFD (no thumbnail)
        let mut i = 0;
        for f in fields.iter() {
            if f.value.len() > 4 {
                if self.out.len() % 2 == 1 {
                    self.out.push(0);
                }
                let at = self.out.len() as u32;
                self.set32(later[i], at);
                self.out.extend_from_slice(&f.value);
                i += 1;
            }
        }
        start
    }

    fn patch_pointer(&mut self, fields: &[Field], _ifd_at: usize, tag: u16, target: usize) {
        if let Some(f) = fields.iter().find(|f| f.tag == tag) {
            self.set32(f.at, target as u32);
        }
    }
}

/// Sets the stored pixel size (Exif PixelXDimension/PixelYDimension, and IFD0 ImageWidth/ImageLength when present)
/// to [width]×[height], in place: the block keeps its length and layout.
pub fn set_size(tiff: &mut [u8], width: u32, height: u32) {
    let (le, fields) = {
        let Some(t) = Tiff::new(tiff) else { return };
        let Some(ifd0) = t.first_ifd().and_then(|o| t.ifd(o)) else { return };
        let exif = t.sub_ifd(&ifd0, EXIF_IFD).unwrap_or_default();
        let mut fields: Vec<(usize, u16, u32)> = Vec::new();
        for f in ifd0.iter().chain(exif.iter()) {
            let v = match f.tag {
                0x0100 | 0xA002 => width,
                0x0101 | 0xA003 => height,
                _ => continue,
            };
            if f.count == 1 {
                fields.push((f.at, f.kind, v));
            }
        }
        (t.le, fields)
    };
    for (at, kind, v) in fields {
        match kind {
            3 if v <= 0xFFFF => {
                let b = if le { (v as u16).to_le_bytes() } else { (v as u16).to_be_bytes() };
                tiff[at..at + 2].copy_from_slice(&b);
            }
            4 => {
                let b = if le { v.to_le_bytes() } else { v.to_be_bytes() };
                tiff[at..at + 4].copy_from_slice(&b);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(le: bool) -> Vec<u8> {
        // IFD0: Make "Apple", Orientation 6, DateTime, GPS-ish junk tag, Exif pointer. Exif: DateTimeOriginal,
        // PixelX 4032 (LONG), PixelY 3024 (SHORT), LensModel.
        let mut w = Writer { out: Vec::new(), le };
        w.out.extend_from_slice(if le { b"II\x2a\x00" } else { b"MM\x00\x2a" });
        w.put32(8);
        let s = |v: &str| v.as_bytes().iter().copied().chain([0]).collect::<Vec<u8>>();
        let n16 = |v: u16| if le { v.to_le_bytes().to_vec() } else { v.to_be_bytes().to_vec() };
        let n32 = |v: u32| if le { v.to_le_bytes().to_vec() } else { v.to_be_bytes().to_vec() };
        let f = |tag, kind, count, value: Vec<u8>| Field { tag, kind, count, value, at: 0 };
        let mut root = vec![
            f(MAKE, 2, 6, s("Apple")),
            f(0x0112, 3, 1, n16(6)),
            f(0x0132, 2, 20, s("2019:05:01 10:00:00")),
            f(0x8825, 4, 1, n32(0)),
            f(EXIF_IFD, 4, 1, n32(0)),
        ];
        let root_at = w.ifd(&mut root);
        let mut sub = vec![
            f(0x9003, 2, 20, s("2019:05:01 10:00:00")),
            f(0xA002, 4, 1, n32(4032)),
            f(0xA003, 3, 1, n16(3024)),
            f(0xA434, 2, 9, s("iPhone X")),
        ];
        let sub_at = w.ifd(&mut sub);
        w.patch_pointer(&root, root_at, EXIF_IFD, sub_at);
        w.out
    }

    #[test]
    fn keeps_only_orientation_dates_and_size() {
        for le in [true, false] {
            let m = minimal(&sample(le), false).unwrap();
            let t = Tiff::new(&m).unwrap();
            let ifd0 = t.ifd(t.first_ifd().unwrap()).unwrap();
            let tags: Vec<u16> = ifd0.iter().map(|f| f.tag).collect();
            assert_eq!(tags, vec![0x0112, 0x0132, EXIF_IFD]);
            let exif = t.sub_ifd(&ifd0, EXIF_IFD).unwrap();
            let tags: Vec<u16> = exif.iter().map(|f| f.tag).collect();
            assert_eq!(tags, vec![0x9003, 0xA002, 0xA003]);
            assert_eq!(&exif[0].value[..19], b"2019:05:01 10:00:00");
            assert_eq!(make(&sample(le)).as_deref(), Some("Apple"));
            assert_eq!(make(&m), None);
        }
    }

    #[test]
    fn sets_size_in_place() {
        for le in [true, false] {
            let mut d = sample(le);
            let len = d.len();
            set_size(&mut d, 2560, 1920);
            assert_eq!(d.len(), len);
            let t = Tiff::new(&d).unwrap();
            let ifd0 = t.ifd(t.first_ifd().unwrap()).unwrap();
            let exif = t.sub_ifd(&ifd0, EXIF_IFD).unwrap();
            let x = exif.iter().find(|f| f.tag == 0xA002).unwrap();
            let y = exif.iter().find(|f| f.tag == 0xA003).unwrap();
            assert_eq!(t.u32(x.at), Some(2560));
            assert_eq!(t.u16(y.at), Some(1920));
        }
    }
}
