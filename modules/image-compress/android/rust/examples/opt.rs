// Host check: cargo run --release --example opt -- png|jpeg IN OUT [level]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let r = match a[1].as_str() {
        "png" => ftimage::optimize_png(a[2].clone().into(), a[3].clone().into(), a.get(4).map_or(2, |l| l.parse().unwrap()), 0),
        _ => ftimage::optimize_jpeg(a[2].clone().into(), a[3].clone().into()),
    };
    if let Err(e) = r { eprintln!("error: {e}"); std::process::exit(1) }
}
