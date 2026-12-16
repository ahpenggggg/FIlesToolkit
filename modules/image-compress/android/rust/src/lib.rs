//! FileToolkit Image compressor, called from Kotlin (expo.modules.filetoolkit.imagecompress.Optimizer).
//!
//! Lossless unless a JPEG is to be downscaled: every pixel stays as it was.
//! - PNG: oxipng, keeping nothing out that changes how the image shows (interlacing, transparent colours, 16-bit
//!   precision, colour profiles). The result is decoded and compared with the original pixel by pixel at 16-bit
//!   precision, and every chunk that affects display must be there unchanged.
//! - JPEG (src/jpeg.rs): mozjpeg's jpegtran, copying the DCT coefficients and all markers, then reading the result
//!   back to check every coefficient is the same (src/jpegopt.c). Extra pictures stored after the main one (HDR gain
//!   maps, depth maps) are carried over. Pictures bigger than asked are downscaled and saved again at high quality.
//! - Stripping metadata keeps the date and everything that affects how the picture shows (orientation, colour
//!   profile, HDR), and drops the rest (location, camera, comments, editing history, thumbnails).
//!
//! Each reads the file at `input` and writes the result to `output`. Errors are thrown as java.io.IOException.

use std::ffi::c_int;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::time::Duration;

use jni::objects::{JClass, JString};
use jni::sys::{jboolean, jint, jlong, JNI_TRUE};
use jni::JNIEnv;
// Links mozjpeg (built by mozjpeg-sys) for src/jpegopt.c.
use mozjpeg_sys as _;

mod exif;
pub mod jpeg;

/// Runs [work] with the two paths; Ok is 0, an error or a panic throws an IOException (and returns -1).
fn run<T>(env: &mut JNIEnv, input: JString, output: JString, failed: T, work: impl FnOnce(PathBuf, PathBuf) -> Result<T, String>) -> T {
    let paths = (|| -> jni::errors::Result<(String, String)> { Ok((env.get_string(&input)?.into(), env.get_string(&output)?.into())) })();
    let (input, output) = match paths {
        Ok(p) => p,
        Err(_) => return failed, // a Java exception is already pending
    };
    let result = catch_unwind(AssertUnwindSafe(|| work(PathBuf::from(input), PathBuf::from(output))))
        .unwrap_or_else(|_| Err("The optimiser stopped on this file, or its result didn't match the original".into()));
    match result {
        Ok(v) => v,
        Err(message) => {
            let _ = env.throw_new("java/io/IOException", message);
            failed
        }
    }
}

/// oxipng at [level] (oxipng's presets, 0–6), multi-threaded, giving up after [timeoutSeconds] (0 = never);
/// [strip] drops metadata but the date.
#[no_mangle]
pub extern "system" fn Java_expo_modules_filetoolkit_imagecompress_Optimizer_nativePng(
    mut env: JNIEnv,
    _class: JClass,
    input: JString,
    output: JString,
    level: jint,
    timeout_seconds: jint,
    strip: jboolean,
) -> jint {
    run(&mut env, input, output, -1, |input, output| optimize_png(input, output, level, timeout_seconds, strip == JNI_TRUE).map(|_| 0))
}

/// See nativePng.
pub fn optimize_png(input: PathBuf, output: PathBuf, level: i32, timeout_seconds: i32, strip: bool) -> Result<(), String> {
    let mut data = std::fs::read(&input).map_err(|e| e.to_string())?;
    let mut original = chunks(&data)?;
    if strip {
        // The stripped file is the reference everything below is checked against.
        original = strip_png(original);
        data = write_png(&original);
    }
    let mut opts = oxipng::Options::from_preset(level.clamp(0, 6) as u8);
    // Keep every chunk: colour profile, gamma, dates, text, everything.
    opts.strip = oxipng::StripChunks::None;
    opts.fix_errors = false;
    // Nothing that changes what is shown or how it loads: interlacing stays as it is, the colour of transparent
    // pixels is kept, 16-bit stays 16-bit unless the low bytes carry nothing.
    opts.interlace = None;
    opts.optimize_alpha = false;
    opts.scale_16 = false;
    // Changing the colour type or bit depth makes oxipng drop chunks that no longer fit it (background colour,
    // significant bits, histogram; colour profiles when going to or from grey). With any of them present, keep the
    // colour type and bit depth.
    if original.iter().any(|c| TYPE_BOUND.contains(&c.name)) {
        opts.bit_depth_reduction = false;
        opts.color_type_reduction = false;
        opts.palette_reduction = false;
        opts.grayscale_reduction = false;
    }
    if timeout_seconds > 0 {
        opts.timeout = Some(Duration::from_secs(timeout_seconds as u64));
    }
    let result = oxipng::optimize_from_memory(&data, &opts).map_err(|e| e.to_string())?;
    let result = keep_profile(&original, &result)?;
    same_display(&original, &chunks(&result)?)?;
    same_pixels(&data, &result)?;
    std::fs::write(&output, result).map_err(|e| e.to_string())
}

/// oxipng recompresses a colour profile under the name "icc": the original iCCP chunk (its name too) goes back in
/// when the profile in it is the same.
fn keep_profile(original: &[Chunk], result: &[u8]) -> Result<Vec<u8>, String> {
    let Some(want) = original.iter().find(|c| &c.name == b"iCCP") else { return Ok(result.to_vec()) };
    let mut list = chunks(result)?;
    for c in list.iter_mut() {
        if &c.name == b"iCCP" && c.data != want.data && same_profile(want, c) {
            c.data = want.data.clone();
        }
    }
    Ok(write_png(&list))
}

fn write_png(list: &[Chunk]) -> Vec<u8> {
    let mut out = vec![137, 80, 78, 71, 13, 10, 26, 10];
    for c in list {
        out.extend_from_slice(&(c.data.len() as u32).to_be_bytes());
        let mut crc = crc32fast::Hasher::new();
        crc.update(&c.name);
        crc.update(&c.data);
        out.extend_from_slice(&c.name);
        out.extend_from_slice(&c.data);
        out.extend_from_slice(&crc.finalize().to_be_bytes());
    }
    out
}

/// Without text (but the creation date), XMP and EXIF (but orientation and dates). Every chunk that affects how
/// the image shows stays; so does tIME, the last-modified date.
fn strip_png(list: Vec<Chunk>) -> Vec<Chunk> {
    list.into_iter()
        .filter_map(|mut c| match &c.name {
            b"tEXt" | b"zTXt" | b"iTXt" => {
                let key = c.data.split(|&b| b == 0).next().unwrap_or_default();
                let date = key.eq_ignore_ascii_case(b"Creation Time") || key.starts_with(b"date:");
                date.then_some(c)
            }
            b"eXIf" => {
                c.data = exif::minimal(&c.data, false)?;
                Some(c)
            }
            _ => Some(c),
        })
        .collect()
}

/// Every pixel of every frame decodes to exactly the same colour, at 16-bit precision (an 8-bit value v counts as
/// v × 257, the same fraction of full scale) and including fully transparent pixels.
fn same_pixels(original: &[u8], result: &[u8]) -> Result<(), String> {
    let (a, b) = (decode(original)?, decode(result)?);
    if a.len() != b.len() || a.iter().zip(&b).any(|(x, y)| x != y) {
        return Err("The result didn't decode to exactly the same pixels, so it wasn't kept".into());
    }
    Ok(())
}

/// Each frame as RGBA, 16 bits a channel.
fn decode(png: &[u8]) -> Result<Vec<(u32, u32, Vec<u16>)>, String> {
    use image::codecs::png::PngDecoder;
    use image::{AnimationDecoder, DynamicImage};
    let fail = |e: image::ImageError| format!("Couldn't check the result ({e}), so it wasn't kept");
    let decoder = PngDecoder::new(std::io::Cursor::new(png)).map_err(fail)?;
    if decoder.is_apng().map_err(fail)? {
        // Animated: frames come as 8-bit RGBA (oxipng changes nothing about an APNG's colour type or depth).
        let frames = decoder.apng().map_err(fail)?.into_frames().collect_frames().map_err(fail)?;
        Ok(frames
            .into_iter()
            .map(|f| {
                let (left, top) = (f.left(), f.top());
                let buffer = f.into_buffer();
                let (w, h) = buffer.dimensions();
                (left * 65536 + top, w * 65536 + h, buffer.into_raw().into_iter().map(|v| v as u16 * 257).collect())
            })
            .collect())
    } else {
        let image = DynamicImage::from_decoder(decoder).map_err(fail)?.into_rgba16();
        let (w, h) = image.dimensions();
        Ok(vec![(w, h, image.into_raw())])
    }
}

/// Chunks that only hold for the image's colour type and bit depth, or that colour-manage it.
const TYPE_BOUND: [[u8; 4]; 7] = [*b"bKGD", *b"sBIT", *b"hIST", *b"sRGB", *b"iCCP", *b"cICP", *b"mDCv"];

/// Chunks that may change: the image data itself (checked pixel by pixel by oxipng), the header and palette (the
/// colour type may change when nothing above stops it), and the end.
const RECODED: [[u8; 4]; 6] = [*b"IHDR", *b"IDAT", *b"PLTE", *b"tRNS", *b"fdAT", *b"IEND"];

struct Chunk {
    name: [u8; 4],
    data: Vec<u8>,
}

fn chunks(png: &[u8]) -> Result<Vec<Chunk>, String> {
    const SIGNATURE: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
    if png.len() < 8 || png[..8] != SIGNATURE {
        return Err("Not a PNG file".into());
    }
    let mut out = Vec::new();
    let mut at = 8;
    while at + 12 <= png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        let name: [u8; 4] = png[at + 4..at + 8].try_into().unwrap();
        let end = at + 12 + len;
        if end > png.len() {
            return Err("The PNG is truncated".into());
        }
        out.push(Chunk { name, data: png[at + 8..at + 8 + len].to_vec() });
        at = end;
        if &name == b"IEND" {
            break;
        }
    }
    Ok(out)
}

/// The size and interlacing must match, and every other chunk of the original (colour profile, gamma, pixel
/// aspect, background, animation timing, text…) must be in the result unchanged; a colour profile may be
/// compressed better but must hold the same profile.
fn same_display(original: &[Chunk], result: &[Chunk]) -> Result<(), String> {
    let header = |c: &[Chunk]| c.iter().find(|c| &c.name == b"IHDR").map(|c| c.data.clone());
    let (a, b) = (header(original), header(result));
    match (a, b) {
        // Width, height (bytes 0–8) and interlace method (byte 12).
        (Some(a), Some(b)) if a.len() == 13 && b.len() == 13 && a[..8] == b[..8] && a[12] == b[12] => {}
        _ => return Err("The result's size or interlacing differs, so it wasn't kept".into()),
    }
    let mut left: Vec<&Chunk> = result.iter().filter(|c| !RECODED.contains(&c.name)).collect();
    for want in original.iter().filter(|c| !RECODED.contains(&c.name)) {
        let found = left.iter().position(|got| got.name == want.name && (got.data == want.data || same_profile(want, got)));
        match found {
            Some(i) => {
                left.remove(i);
            }
            None => {
                let name = String::from_utf8_lossy(&want.name);
                return Err(format!("The result lost or changed its {name} chunk, so it wasn't kept"));
            }
        }
    }
    Ok(())
}

/// Two iCCP chunks holding the same profile once decompressed (whatever their names).
fn same_profile(a: &Chunk, b: &Chunk) -> bool {
    if &a.name != b"iCCP" || &b.name != b"iCCP" {
        return false;
    }
    let profile = |data: &[u8]| -> Option<Vec<u8>> {
        let nul = data.iter().position(|&x| x == 0)?;
        // The name, a NUL, the compression method (0), then the zlib stream.
        let stream = data.get(nul + 2..)?;
        miniz_oxide::inflate::decompress_to_vec_zlib(stream).ok()
    };
    matches!((profile(&a.data), profile(&b.data)), (Some(x), Some(y)) if x == y)
}

/// A JPEG, losslessly unless its long edge is over [maxEdge] (0: never), when it is downscaled to it and saved at
/// [quality]. [strip] drops metadata but the date; [keepHdr] keeps HDR gain maps. Returns 0, or the new size as
/// width << 32 | height when downscaled.
#[no_mangle]
pub extern "system" fn Java_expo_modules_filetoolkit_imagecompress_Optimizer_nativeJpeg(
    mut env: JNIEnv,
    _class: JClass,
    input: JString,
    output: JString,
    max_edge: jint,
    quality: jint,
    strip: jboolean,
    keep_hdr: jboolean,
) -> jlong {
    let o = jpeg::Options { max_edge: max_edge.max(0) as u32, quality: quality as c_int, strip_metadata: strip == JNI_TRUE, keep_hdr: keep_hdr == JNI_TRUE };
    run(&mut env, input, output, -1, |input, output| {
        optimize_jpeg(input, output, &o).map(|r| r.map_or(0, |(w, h)| ((w as jlong) << 32) | h as jlong))
    })
}

/// See nativeJpeg.
pub fn optimize_jpeg(input: PathBuf, output: PathBuf, o: &jpeg::Options) -> Result<Option<(u32, u32)>, String> {
    let data = std::fs::read(&input).map_err(|e| e.to_string())?;
    let r = jpeg::optimize(&data, o)?;
    std::fs::write(&output, r.bytes).map_err(|e| e.to_string())?;
    Ok(r.resized)
}
