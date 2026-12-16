// Compiles the JPEG optimiser (src/jpegopt.c) against the mozjpeg that mozjpeg-sys builds.
fn main() {
    let include = std::env::var_os("DEP_JPEG_INCLUDE").expect("mozjpeg-sys include path");
    let mut build = cc::Build::new();
    build.file("src/jpegopt.c").warnings(true).flag_if_supported("-O3");
    for dir in std::env::split_paths(&include) {
        build.include(dir);
    }
    build.compile("ftjpegopt");
    println!("cargo:rerun-if-changed=src/jpegopt.c");
}
