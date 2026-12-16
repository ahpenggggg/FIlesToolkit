//! FileToolkit Image compressor, called from Kotlin (expo.modules.filetoolkit.imagecompress.Optimizer).
//!
//! Both optimisers are lossless: every pixel and every piece of metadata stays as it was.
//! - PNG: oxipng, keeping every chunk (StripChunks::None). With the sanity-checks feature it decodes the result and
//!   the original and stops if any pixel differs.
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
        // oxipng's own check (sanity-checks) panics when the result doesn't decode to the same pixels.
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
    {
        let mut opts = oxipng::Options::from_preset(level.clamp(0, 6) as u8);
        // Keep every chunk: colour profile, dates, text, everything.
        opts.strip = oxipng::StripChunks::None;
        opts.fix_errors = false;
        if timeout_seconds > 0 {
            opts.timeout = Some(Duration::from_secs(timeout_seconds as u64));
        }
        oxipng::optimize(
            &oxipng::InFile::Path(input),
            &oxipng::OutFile::Path { path: Some(output), preserve_attrs: false },
            &opts,
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }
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
