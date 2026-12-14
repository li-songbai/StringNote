fn main() {
    tauri_build::build();
    if std::env::var("TARGET").is_ok_and(|target| target.ends_with("-windows-gnu")) {
        // The desktop executable uses the rlib, so do not auto-export its Rust
        // dependency symbols from the cdylib also produced by Cargo.
        println!("cargo:rustc-cdylib-link-arg=-Wl,--exclude-all-symbols");
    }
}
