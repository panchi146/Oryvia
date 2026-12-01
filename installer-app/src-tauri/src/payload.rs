use std::io::Cursor;

static PAYLOAD: &[u8] = include_bytes!("../payload.zip");

pub fn payload_present() -> bool {
    !PAYLOAD.is_empty()
}

/// Decode the same single-entry payload without opening destination files outside
/// the transaction (the transaction owns create_new, truncation and rollback).
pub fn copy_executable(dest: &std::path::Path, output: &mut dyn std::io::Write) -> Result<(), String> {
    crate::install_safety::validate_dir(dest)?;
    let mut archive = zip::ZipArchive::new(Cursor::new(PAYLOAD)).map_err(|e| e.to_string())?;
    if archive.len() != 1 { return Err("Payload must contain exactly the application executable".into()); }
    let mut entry = archive.by_index(0).map_err(|e| e.to_string())?;
    if entry.name() != "oryvia.exe" || entry.is_dir() || entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
        return Err("Unexpected payload entry".into());
    }
    std::io::copy(&mut entry, output).map(|_| ()).map_err(|e| e.to_string())
}
