// Host check: cargo run --release --example opt -- png IN OUT [level] [strip]
//             cargo run --release --example opt -- jpeg IN OUT [maxEdge] [strip] [keepHdr]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let flag = |i: usize| a.get(i).is_some_and(|v| v == "1");
    let r = match a[1].as_str() {
        "png" => ftimage::optimize_png(a[2].clone().into(), a[3].clone().into(), a.get(4).map_or(2, |l| l.parse().unwrap()), 0, flag(5)).map(|_| None),
        _ => {
            let o = ftimage::jpeg::Options {
                max_edge: a.get(4).map_or(0, |v| v.parse().unwrap()),
                quality: 92,
                strip_metadata: flag(5),
                keep_hdr: a.get(6).is_none_or(|v| v == "1"),
            };
            ftimage::optimize_jpeg(a[2].clone().into(), a[3].clone().into(), &o)
        }
    };
    match r {
        Ok(Some((w, h))) => println!("resized {w}x{h}"),
        Ok(None) => println!("ok"),
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1)
        }
    }
}
