//! FileToolkit Image compressor, called from Kotlin (expo.modules.filetoolkit.imagecompress.Optimizer).
//!
//! Both optimisers are lossless: every pixel and every piece of metadata stays as it was.
//! - PNG: oxipng, keeping every chunk and nothing that changes how the image shows (interlacing, transparent
//!   colours, 16-bit precision, colour profiles). The result is decoded and compared with the original pixel by
//!   pixel at 16-bit precision, and every chunk that affects display must be there unchanged.
//! - JPEG: mozjpeg's jpegtran, copying the DCT coefficients and all markers, then reading the result back to check
//!   every coefficient is the same (src/jpegopt.c).
//!
//! Each reads the file at `input` and writes the result to `output`. Errors are thrown as java.io.IOException.

use std::ffi::{c_char, c_int, c_uchar, c_ulong, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::time::Duration;

use jni::objects::{JClass, JString};
use jni::sys::jint;
use jni::JNIEnv;
// Links mozjpeg (built by mozjpeg-sys) for src/jpegopt.c.
use mozjpeg_sys as _;

extern "C" {
    fn ft_jpeg_optimize(
        input: *const c_uchar,
        input_len: c_ulong,
        out: *mut *mut c_uchar,
        out_len: *mut c_ulong,
        message: *mut c_char,
        message_len: c_int,
    ) -> c_int;
    fn ft_jpeg_free(buffer: *mut c_uchar);
}

/// Runs [work] with the two paths; Ok is 0, an error or a panic throws an IOException (and returns -1).
fn run(env: &mut JNIEnv, input: JString, output: JString, work: impl FnOnce(PathBuf, PathBuf) -> Result<(), String>) -> jint {
    let paths = (|| -> jni::errors::Result<(String, String)> { Ok((env.get_string(&input)?.into(), env.get_string(&output)?.into())) })();
    let (input, output) = match paths {
        Ok(p) => p,
        Err(_) => return -1, // a Java exception is already pending
    };
    let result = catch_unwind(AssertUnwindSafe(|| work(PathBuf::from(input), PathBuf::from(output))))
        .unwrap_or_else(|_| Err("The optimiser stopped on this file, or its result didn't match the original".into()));
    match result {
        Ok(()) => 0,
        Err(message) => {
            let _ = env.throw_new("java/io/IOException", message);
            -1
        }
    }
}

/// oxipng at [level] (oxipng's presets, 0–6), multi-threaded, giving up after [timeoutSeconds] (0 = never).
#[no_mangle]
pub extern "system" fn Java_expo_modules_filetoolkit_imagecompress_Optimizer_nativePng(
    mut env: JNIEnv,
    _class: JClass,
    input: JString,
    output: JString,
    level: jint,
    timeout_seconds: jint,
) -> jint {
    run(&mut env, input, output, |input, output| optimize_png(input, output, level, timeout_seconds))
}

/// See nativePng.
pub fn optimize_png(input: PathBuf, output: PathBuf, level: i32, timeout_seconds: i32) -> Result<(), String> {
    let data = std::fs::read(&input).map_err(|e| e.to_string())?;
    let original = chunks(&data)?;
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
    let mut out = result[..8].to_vec();
    for c in chunks(result)? {
        let data = if &c.name == b"iCCP" && c.data != want.data && same_profile(want, &c) { &want.data } else { &c.data };
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let mut crc = crc32fast::Hasher::new();
        crc.update(&c.name);
        crc.update(data);
        out.extend_from_slice(&c.name);
        out.extend_from_slice(data);
        out.extend_from_slice(&crc.finalize().to_be_bytes());
    }
    Ok(out)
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

/// mozjpeg's lossless jpegtran: optimised Huffman tables, progressive scans, all markers kept.
#[no_mangle]
pub extern "system" fn Java_expo_modules_filetoolkit_imagecompress_Optimizer_nativeJpeg(
    mut env: JNIEnv,
    _class: JClass,
    input: JString,
    output: JString,
) -> jint {
    run(&mut env, input, output, optimize_jpeg)
}

/// See nativeJpeg.
pub fn optimize_jpeg(input: PathBuf, output: PathBuf) -> Result<(), String> {
    {
        let data = std::fs::read(&input).map_err(|e| e.to_string())?;
        let mut out: *mut c_uchar = std::ptr::null_mut();
        let mut out_len: c_ulong = 0;
        let mut message = [0 as c_char; 256];
        let status = unsafe {
            ft_jpeg_optimize(data.as_ptr(), data.len() as c_ulong, &mut out, &mut out_len, message.as_mut_ptr(), message.len() as c_int)
        };
        if status == -2 {
            return Err("The result didn't match the original exactly, so it wasn't kept".into());
        }
        if status != 0 {
            let text = unsafe { CStr::from_ptr(message.as_ptr()) }.to_string_lossy().into_owned();
            return Err(if text.is_empty() { "Not a readable JPEG".into() } else { text });
        }
        let bytes = unsafe { std::slice::from_raw_parts(out, out_len as usize) }.to_vec();
        unsafe { ft_jpeg_free(out) };
        std::fs::write(&output, bytes).map_err(|e| e.to_string())
    }
}
