/**
 * What a zip file has around the files in it: a header before each and the directory at the end (PKWARE's APPNOTE §4.3).
 * It is written from front to back, never held as a whole. Each file's size and checksum must be known before it is
 * written, so that its header can say them: programs that read a zip as it comes in need that.
 */
export class ZipFrame {
  private at = 0;
  private count = 0;
  private readonly directory: Uint8Array[] = [];
  private readonly when: number;

  constructor(when = new Date()) {
    this.when =
      ((when.getFullYear() - 1980) << 25) |
      ((when.getMonth() + 1) << 21) |
      (when.getDate() << 16) |
      (when.getHours() << 11) |
      (when.getMinutes() << 5) |
      (when.getSeconds() >> 1);
  }

  /**
   * What goes before the `size` bytes of a file. `crc` and `inflated` are those of its content; `inflated` is left out for
   * one that is stored as it is.
   */
  header(name: string, size: number, crc: number, inflated?: number): Uint8Array {
    const path = new TextEncoder().encode(name);
    const local = new Uint8Array(30 + path.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true); // needs version 2.0
    view.setUint16(8, inflated === undefined ? 0 : 8, true); // stored or deflated
    view.setUint32(10, this.when, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, size, true);
    view.setUint32(22, inflated ?? size, true);
    view.setUint16(26, path.length, true);
    local.set(path, 30);

    // The directory says the same again, and where the file is.
    const entry = new Uint8Array(46 + path.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(4, 20, true);
    entry.set(local.subarray(4, 30), 6);
    entryView.setUint32(42, this.at, true);
    entry.set(path, 46);
    this.directory.push(entry);

    this.at += local.length + size;
    this.count++;
    // More would need Zip64. Projects end at 2 GB (MAX_FILE_BYTES), and a wrong offset must never get into one.
    if (this.at > 0xffffffff || this.count > 0xffff) throw new RangeError('Too much for a zip file');
    return local;
  }

  /** What goes after the last file. */
  end(): Uint8Array {
    const size = this.directory.reduce((n, entry) => n + entry.length, 0);
    const out = new Uint8Array(size + 22);
    let to = 0;
    for (const entry of this.directory) {
      out.set(entry, to);
      to += entry.length;
    }
    const view = new DataView(out.buffer, size);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, this.count, true);
    view.setUint16(10, this.count, true);
    view.setUint32(12, size, true);
    view.setUint32(16, this.at, true);
    return out;
  }
}
