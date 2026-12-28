/** Clears results left behind by tabs closed more than a day ago. */
export async function cleanDisk() {
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('converted');
    for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
      if (Date.now() - (await handle.getFile()).lastModified > 86_400_000) await dir.removeEntry(name);
    }
  } catch { /* nothing stored yet */ }
}
