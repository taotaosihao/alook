const LOCAL_HEADER_BYTES = 30
const CENTRAL_HEADER_BYTES = 46
const END_RECORD_BYTES = 22
const MAX_ZIP_ENTRIES = 0xffff
const UTF8_FLAG = 0x0800
const FIRST_DOS_DATE = 0x21
const encoder = new TextEncoder()

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let remainder = value
  for (let bit = 0; bit < 8; bit += 1) {
    remainder = (remainder >>> 1) ^ ((remainder & 1) ? 0xedb88320 : 0)
  }
  return remainder
})

function checksum(bytes: Uint8Array): number {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff]! ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

export function isDeviceFileName(name: string): boolean {
  const trimmed = name.trim()
  return trimmed !== "" && trimmed !== "." && trimmed !== ".."
    && !/[\/\\\p{Cc}]/u.test(name) && encoder.encode(name).length <= 255
}

type FolderEntry = { file: File; path: Uint8Array<ArrayBuffer> }

export type DeviceFileFolder = {
  name: string
  size: number
  centralOffset: number
  entries: FolderEntry[]
}

export function readDeviceFileFolder(files: readonly File[], maxBytes: number): DeviceFileFolder {
  const root = files[0]?.webkitRelativePath.split("/")[0]
  if (!root || !files[0]?.webkitRelativePath.includes("/")) {
    throw new Error("Choose a folder containing files, or choose a ZIP file instead.")
  }
  const name = `${root}.zip`
  if (!isDeviceFileName(name)) throw new Error("Choose a folder with a shorter, valid name.")
  if (files.length > MAX_ZIP_ENTRIES) throw new Error("This folder has too many files to send.")

  let centralOffset = 0
  let centralSize = END_RECORD_BYTES
  const entries: FolderEntry[] = []
  for (const file of files) {
    const segments = file.webkitRelativePath.split("/")
    if (segments.length < 2 || segments[0] !== root || segments.at(-1) !== file.name
      || segments.some((segment) => !isDeviceFileName(segment) || segment.includes(":"))) {
      throw new Error("This folder contains a file with an invalid name.")
    }
    const path = encoder.encode(file.webkitRelativePath)
    if (path.length > 0xffff) throw new Error("This folder contains a path that is too long.")
    centralOffset += LOCAL_HEADER_BYTES + path.length + file.size
    centralSize += CENTRAL_HEADER_BYTES + path.length
    if (centralOffset + centralSize > maxBytes) throw new Error("The folder ZIP exceeds the transfer limit.")
    entries.push({ file, path })
  }

  return { name, size: centralOffset + centralSize, centralOffset, entries }
}

export async function packDeviceFileFolder(folder: DeviceFileFolder, assertActive: () => void): Promise<ArrayBuffer> {
  const archive = new Uint8Array(folder.size)
  const header = new DataView(archive.buffer)
  let local = 0
  let central = folder.centralOffset
  for (const { file, path } of folder.entries) {
    assertActive()
    const bytes = new Uint8Array(await file.arrayBuffer())
    assertActive()
    if (bytes.length !== file.size) throw new Error("The selected file changed.")
    const crc = checksum(bytes)

    header.setUint32(local, 0x04034b50, true)
    header.setUint16(local + 4, 20, true)
    header.setUint16(local + 6, UTF8_FLAG, true)
    header.setUint16(local + 12, FIRST_DOS_DATE, true)
    header.setUint32(local + 14, crc, true)
    header.setUint32(local + 18, bytes.length, true)
    header.setUint32(local + 22, bytes.length, true)
    header.setUint16(local + 26, path.length, true)
    archive.set(path, local + LOCAL_HEADER_BYTES)
    archive.set(bytes, local + LOCAL_HEADER_BYTES + path.length)

    header.setUint32(central, 0x02014b50, true)
    header.setUint16(central + 4, 0x0314, true)
    header.setUint16(central + 6, 20, true)
    header.setUint16(central + 8, UTF8_FLAG, true)
    header.setUint16(central + 14, FIRST_DOS_DATE, true)
    header.setUint32(central + 16, crc, true)
    header.setUint32(central + 20, bytes.length, true)
    header.setUint32(central + 24, bytes.length, true)
    header.setUint16(central + 28, path.length, true)
    header.setUint32(central + 38, 0o100644 << 16, true)
    header.setUint32(central + 42, local, true)
    archive.set(path, central + CENTRAL_HEADER_BYTES)

    local += LOCAL_HEADER_BYTES + path.length + bytes.length
    central += CENTRAL_HEADER_BYTES + path.length
  }

  header.setUint32(central, 0x06054b50, true)
  header.setUint16(central + 8, folder.entries.length, true)
  header.setUint16(central + 10, folder.entries.length, true)
  header.setUint32(central + 12, central - folder.centralOffset, true)
  header.setUint32(central + 16, folder.centralOffset, true)
  return archive.buffer
}
