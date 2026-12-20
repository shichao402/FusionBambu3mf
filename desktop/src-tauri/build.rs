fn main() {
    for rel in [
        "icons/icon.ico",
        "icons/icon.icns",
        "icons/icon.png",
        "icons/32x32.png",
        "icons/128x128.png",
        "icons/128x128@2x.png",
        "icons-dev/icon.ico",
        "icons-dev/icon.icns",
        "icons-dev/icon.png",
        "icons-dev/32x32.png",
        "icons-dev/128x128.png",
        "icons-dev/128x128@2x.png",
    ] {
        if std::path::Path::new(rel).exists() {
            println!("cargo:rerun-if-changed={rel}");
        }
    }
    tauri_build::build()
}
