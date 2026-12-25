// Extract dimensions without decoding compressed pixel data. These are an
// early resource guard; the image decoder still validates and rewrites output.
export function avatarDimensions(b: Uint8Array, ext: "jpg" | "png" | "webp"): [number, number] | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (ext === "png") {
    if (b.length < 33 || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
    return [view.getUint32(16), view.getUint32(20)];
  }
  if (ext === "webp") {
    if (b.length < 25 || view.getUint32(4, true) !== b.length - 8) return null;
    const tag = view.getUint32(12), size = view.getUint32(16, true);
    if (size > b.length - 20) return null;
    if (tag === 0x56503858 && size === 10) {
      return [1+b[24]+(b[25]<<8)+(b[26]<<16), 1+b[27]+(b[28]<<8)+(b[29]<<16)];
    }
    if (tag === 0x56503820 && size >= 10 && b[23]===0x9d && b[24]===1 && b[25]===0x2a)
      return [view.getUint16(26,true)&0x3fff,view.getUint16(28,true)&0x3fff];
    if (tag === 0x5650384c && size >= 5 && b[20] === 0x2f) {
      return [1 + (view.getUint32(21,true)&0x3fff), 1 + ((view.getUint32(21,true)>>>14)&0x3fff)];
    }
    return null;
  }
  // JPEG marker headers precede entropy-coded scan data. Reject malformed or
  // unsupported frame headers rather than entering the decoder without bounds.
  let i=2;
  while (i+3 < b.length) {
    if (b[i++]!==255) return null;
    while (i<b.length && b[i]===255) i++;
    if (i>=b.length) return null;
    const marker=b[i++];
    if (marker===0xda || marker===0xd9 || marker===0x00) return null;
    if (marker===0x01 || (marker>=0xd0 && marker<=0xd7)) continue;
    if (i+2>b.length) return null;
    const length=view.getUint16(i);
    if (length<2 || i+length>b.length) return null;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
      if(length<8) return null;
      return [view.getUint16(i+5),view.getUint16(i+3)];
    }
    i+=length;
  }
  return null;
}
