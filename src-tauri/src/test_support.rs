use std::{
    fs::{File, Permissions},
    io::{self, Write},
    os::unix::fs::PermissionsExt,
    path::Path,
};

/// Publish a mock CLI only after every writable descriptor has been closed.
pub(crate) fn write_executable(path: &Path, contents: impl AsRef<[u8]>) -> io::Result<()> {
    let mut writer = File::create(path)?;
    writer.write_all(contents.as_ref())?;
    writer.set_permissions(Permissions::from_mode(0o700))?;

    // A concurrent fork can inherit this writable descriptor. Closing our own
    // copy is insufficient: Linux can still reject exec with ETXTBSY until the
    // child reaches exec and closes its inherited CLOEXEC descriptors.
    // See https://github.com/rust-lang/rust/issues/114554.
    writer.lock()?;
    // Do not unlock explicitly. The lock belongs to the shared open file
    // description, so unlocking would also remove the inherited copies' lock.
    drop(writer);

    // A separately opened reader waits until the last inherited writer closes.
    // Any fork after this point can inherit only our read-only descriptor.
    let reader = File::open(path)?;
    reader.lock_shared()?;
    drop(reader);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{process::Command, sync::Barrier, thread};

    use super::write_executable;

    #[test]
    fn mock_executables_start_while_another_thread_spawns_processes() {
        let directory = tempfile::tempdir().unwrap();
        let start = Barrier::new(2);
        thread::scope(|scope| {
            let spawner = scope.spawn(|| {
                start.wait();
                for iteration in 0..64 {
                    let status = Command::new("/bin/sh")
                        .args(["-c", "exit 0"])
                        .status()
                        .unwrap_or_else(|error| {
                            panic!("shell spawn {iteration} failed: {error:?}")
                        });
                    assert!(status.success());
                }
            });
            start.wait();
            for iteration in 0..32 {
                let executable = directory.path().join(format!("mock-cli-{iteration}"));
                write_executable(&executable, "#!/bin/sh\nprintf 'fixture-ready\\n'\n").unwrap();
                let output = Command::new(&executable)
                    .output()
                    .unwrap_or_else(|error| panic!("mock CLI spawn {iteration} failed: {error:?}"));
                assert!(output.status.success());
                assert_eq!(output.stdout, b"fixture-ready\n");
            }
            spawner.join().unwrap();
        });
    }
}
