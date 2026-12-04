export function scanUtf16Markers(input: string): Uint32Array {
  const offsets: number[] = [];
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    const unit = input.charCodeAt(i);
    hash ^= unit;
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7)) >>> 0;
    if (unit > 0x7f) {
      offsets.push(i);
    }
  }
  const result = new Uint32Array(offsets.length + 1);
  result[0] = hash;
  for (let j = 0; j < offsets.length; j += 1) {
    result[j + 1] = offsets[j];
  }
  return result;
}

export function extractAsciiSlices(input: string, step: number): string[] {
  const out: string[] = [];
  for (let pos = 0; pos < input.length; pos += step) {
    const end = Math.min(input.length, pos + step);
    let mask = 0;
    for (let k = pos; k < end; k += 1) {
      mask |= input.charCodeAt(k);
    }
    if ((mask & 0xff80) === 0) {
      out.push(input.slice(pos, end));
    }
  }
  return out;
}

export function computeFrameDigest(bytes: Uint8Array): number {
  let acc = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    acc = ((acc << 5) ^ bytes[i]) >>> 0;
  }
  return acc;
}
