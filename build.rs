fn main() {
    println!("cargo:rerun-if-changed=assets/appmusicamp.res");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let root = std::env::var("CARGO_MANIFEST_DIR").expect("Cargo provides the project path");
        println!("cargo:rustc-link-arg-bins={root}/assets/appmusicamp.res");
    }
}
