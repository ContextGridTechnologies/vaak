@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "CARGO_HOME=%CD%\target\cargo-home"
set "CARGO_TARGET_DIR=%CD%\target\build"
if /i "%~1"=="qa" set "CARGO_TARGET_DIR=%CD%\target\qa"
set "TEMP=%CARGO_TARGET_DIR%\tmp"
set "TMP=%TEMP%"
if not exist "%TEMP%" mkdir "%TEMP%" || exit /b 1
if /i "%~1"=="fetch" (
  cargo fetch --locked --target x86_64-pc-windows-msvc
  exit /b
)
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cargo fmt --check || exit /b 1
cargo clippy --locked --offline --all-targets -- -D warnings || exit /b 1
cargo test --locked --offline || exit /b 1
cargo build --locked --offline || exit /b 1
cl.exe /nologo /std:c++17 /EHsc /O2 /W4 /Fo"%CARGO_TARGET_DIR%\debug\self_loopback.obj" /Fe"%CARGO_TARGET_DIR%\debug\self_loopback.exe" fixtures\self_loopback.cpp /link ole32.lib mmdevapi.lib || exit /b 1
python -B -m unittest -v test_evidence test_prompts test_challenge || exit /b 1
