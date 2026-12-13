#[bridge::formatter]
fn custom(source: &str) -> String {
    source.to_owned()
}
