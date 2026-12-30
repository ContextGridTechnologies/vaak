# TinyASR in Vaak

Rust library sources, Cargo.toml, README and Apache-2.0 LICENSE from
[dkaraush/tinyasr at c2e03f2](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84).
The only source change removes a trailing blank line from `src/lid/gemm.rs`. Only the library is vendored. This avoids fetching upstream model weights during builds.
The registry release 0.1.0 has a different API and license.

Model files are separate opt-in downloads from
[TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR/tree/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models).
See src-tauri/src/device/tiny_catalog.rs for verified sizes, SHA-256 digests and languages.
