fn main() {
    tauri_build::build();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        // NDK r27 otherwise emits 4 KiB ELF segments for this cdylib.
        println!("cargo:rustc-cdylib-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-cdylib-link-arg=-Wl,-z,common-page-size=16384");
    }
    if std::env::var("TARGET").is_ok_and(|target| target.ends_with("-windows-gnu")) {
        // The desktop executable uses the rlib, so do not auto-export its Rust
        // dependency symbols from the cdylib also produced by Cargo.
        println!("cargo:rustc-cdylib-link-arg=-Wl,--exclude-all-symbols");
    }
}
