// ESC/POS byte builder for 58 mm and 80 mm thermal printers.
// Printers only carry their own code pages, so text is reduced to plain ASCII: "₹" becomes "Rs.", accents are
// dropped and anything else that cannot print becomes "?". Font A: 48 columns on 80 mm paper, 32 on 58 mm.

const ESC = 0x1b;
const GS = 0x1d;

export type PaperWidth = 58 | 80;

export const columnsFor = (width: PaperWidth) => (width === 58 ? 32 : 48);

/** Plain printable ASCII: what every ESC/POS printer prints the same way. */
export function toAscii(text: string): string {
  return text
    .replace(/₹/g, "Rs.")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7e\n]/g, "?");
}

/**
 * Splits text into lines of at most `width` characters, breaking at spaces where possible. Leading spaces are an
 * indent: kept, and repeated on every wrapped line (sizes and add-ons under a dish).
 */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    const indent = para.match(/^ */)![0].slice(0, Math.max(0, width - 8));
    const room = width - indent.length;
    let line = "";
    const push = (l: string) => out.push(indent + l);
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= room) line += " " + word;
      else {
        push(line);
        line = word;
      }
      while (line.length > room) {
        push(line.slice(0, room));
        line = line.slice(room);
      }
    }
    push(line);
  }
  return out;
}

export class EscPos {
  private parts: Buffer[] = [];
  readonly cols: number;

  constructor(readonly width: PaperWidth = 80) {
    this.cols = columnsFor(width);
    this.raw(ESC, 0x40); // initialize
  }

  raw(...bytes: number[]) {
    this.parts.push(Buffer.from(bytes));
    return this;
  }

  private write(text: string) {
    this.parts.push(Buffer.from(toAscii(text), "latin1"));
    return this;
  }

  align(a: "left" | "center" | "right") {
    return this.raw(ESC, 0x61, a === "left" ? 0 : a === "center" ? 1 : 2);
  }

  bold(on: boolean) {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }

  /** Character size: 1 = normal, 2 = double width and height. */
  size(n: 1 | 2) {
    return this.raw(GS, 0x21, n === 2 ? 0x11 : 0x00);
  }

  /** Prints text, wrapped to the paper (half as many columns at double size). */
  text(text: string, opts: { bold?: boolean; big?: boolean; align?: "left" | "center" | "right" } = {}) {
    const cols = opts.big ? Math.floor(this.cols / 2) : this.cols;
    if (opts.align) this.align(opts.align);
    if (opts.bold) this.bold(true);
    if (opts.big) this.size(2);
    for (const l of wrap(toAscii(text), cols)) this.write(l + "\n");
    if (opts.big) this.size(1);
    if (opts.bold) this.bold(false);
    if (opts.align) this.align("left");
    return this;
  }

  /** Left text and right text on one line; the left side wraps if both don't fit. */
  pair(left: string, right: string, opts: { bold?: boolean; big?: boolean } = {}) {
    const cols = opts.big ? Math.floor(this.cols / 2) : this.cols;
    const r = toAscii(right);
    const lefts = wrap(toAscii(left), Math.max(1, cols - r.length - 1));
    if (opts.bold) this.bold(true);
    if (opts.big) this.size(2);
    lefts.forEach((l, i) => {
      const end = i === lefts.length - 1 ? r : "";
      this.write(l + " ".repeat(Math.max(1, cols - l.length - end.length)) + end + "\n");
    });
    if (opts.big) this.size(1);
    if (opts.bold) this.bold(false);
    return this;
  }

  /** A QR code (model 2), centred. Printers without QR support skip these commands. */
  qr(data: string, moduleSize = 6) {
    const bytes = Buffer.from(toAscii(data), "latin1");
    const len = bytes.length + 3;
    this.align("center");
    this.raw(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00); // model 2
    this.raw(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.max(1, Math.min(16, moduleSize))); // module size
    this.raw(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31); // error correction M
    this.raw(GS, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30);
    this.parts.push(bytes);
    this.raw(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30); // print
    this.raw(0x0a);
    return this.align("left");
  }

  rule(ch = "-") {
    return this.write(ch.repeat(this.cols) + "\n");
  }

  feed(lines = 1) {
    return this.raw(ESC, 0x64, Math.min(lines, 10));
  }

  /** Feeds past the tear bar and cuts (partial cut). Printers without a cutter just feed. */
  cut() {
    return this.feed(4).raw(GS, 0x56, 0x42, 0x00);
  }

  build(): Buffer {
    return Buffer.concat(this.parts);
  }
}
