export const WAV_HEADER_SIZE = 44;
export const WAV_DATA_LIMIT = 0xffffffff - 36;
export const WAV_PART_LIMIT = 64 * 1024 * 1024;
const text = new TextDecoder();

export function pcmWave(frames, samples, rate = 48_000) {
  const header = new Uint8Array(WAV_HEADER_SIZE);
  const encode = new TextEncoder();
  for (const [tag, position] of [['RIFF', 0], ['WAVEfmt ', 8], ['data', 36]]) header.set(encode.encode(tag), position);
  const view = new DataView(header.buffer);
  view.setUint32(4, 36 + samples * 2, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, samples * 2, true);
  return new Blob([header, ...frames], { type: 'audio/wav' });
}

function matches(view, offset, value) {
  return text.decode(new Uint8Array(view.buffer, offset, value.length)) === value;
}

export class WaveExport {
  #header;
  #frames = [];
  #bytes = 0;
  #disk;

  constructor(disk) { this.#disk = disk; }

  get size() { return this.#bytes; }
  get onDisk() { return Boolean(this.#disk); }

  dispose() { return this.#disk?.dispose(); }

  async add(wav) {
    const header = await wav.slice(0, WAV_HEADER_SIZE).arrayBuffer();
    const view = new DataView(header);
    if (header.byteLength !== WAV_HEADER_SIZE || !matches(view, 0, 'RIFF') ||
        !matches(view, 8, 'WAVEfmt ') || view.getUint32(16, true) !== 16 ||
        view.getUint16(20, true) !== 1 || !matches(view, 36, 'data')) {
      throw new Error('Ses parçası geçerli PCM WAV biçiminde değil.');
    }
    const size = view.getUint32(40, true);
    if (size !== wav.size - WAV_HEADER_SIZE || this.#bytes + size > WAV_DATA_LIMIT) {
      throw new Error('Bu ses dosyası WAV boyut sınırını aşıyor veya eksik.');
    }
    if (this.#header && !new Uint8Array(header, 20, 16).every(
      (byte, index) => byte === new DataView(this.#header).getUint8(20 + index),
    )) {
      throw new Error('Ses parçalarının biçimleri birleştirilemiyor.');
    }
    this.#header ??= header;
    const frames = wav.slice(WAV_HEADER_SIZE);
    if (this.#disk) await this.#disk.write(frames, WAV_HEADER_SIZE + this.#bytes);
    else this.#frames.push(frames);
    this.#bytes += size;
  }

  finish() {
    if (!this.#header) throw new Error('Bu PDF’de seslendirilecek metin bulunamadı.');
    const view = new DataView(this.#header);
    view.setUint32(4, 36 + this.#bytes, true);
    view.setUint32(40, this.#bytes, true);
    if (this.#disk) return this.#disk.finish(this.#header);
    return new Blob([this.#header, ...this.#frames], { type: 'audio/wav' });
  }
}

export async function openDiskWave() {
  let directory;
  let filename;
  try {
    const root = await navigator.storage.getDirectory();
    directory = await root.getDirectoryHandle('wav-exports', { create: true });
    for await (const [name, file] of directory.entries()) {
      if (file.kind === 'file' && Date.now() - (await file.getFile()).lastModified > 86_400_000) {
        await directory.removeEntry(name).catch(() => {});
      }
    }
    filename = `${crypto.randomUUID()}.wav`;
    const file = await directory.getFileHandle(filename, { create: true });
    const writer = await file.createWritable();
    let closed = false;
    return new WaveExport({
      write: (data, position) => writer.write({ type: 'write', data, position }),
      async finish(header) {
        await writer.write({ type: 'write', data: header, position: 0 });
        await writer.close();
        closed = true;
        return file.getFile();
      },
      async dispose() {
        if (!closed) await writer.abort().catch(() => {});
        await directory.removeEntry(filename).catch(() => {});
      },
    });
  } catch {
    if (filename) await directory?.removeEntry(filename).catch(() => {});
    return new WaveExport();
  }
}
