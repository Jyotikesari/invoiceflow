import PDFDocument from 'pdfkit';

const prefix = 'data:image/jpeg;base64,';
const maxLength = 180000;
const maxDimension = 4096;
const maxPixels = 4000000;

function invalid(field, status) {
  const message = status === 422
    ? 'Stored ' + field + ' is invalid or unsupported. PDF unavailable; replace or remove it from an editable draft.'
    : 'Invalid or oversized ' + field + ': use a valid JPEG image';
  return Object.assign(new Error(message), { status });
}

// Validate the complete bounded JPEG marker/segment envelope, not merely the
// base64 prefix or SOF dimensions. PDFKit embeds the compressed scan bytes; it
// does not perform full pixel decoding. This accepts normal 8-bit sequential
// and progressive JPEGs, including grayscale, RGB and CMYK artwork.
function dimensions(bytes) {
  const bad = () => { throw new Error('Invalid JPEG structure'); };
  if (bytes.length < 20 || bytes[0] !== 0xff || bytes[1] !== 0xd8) bad();
  let pos = 2, frame, scans = 0, entropy = false;
  const quantization = new Set(), huffman = new Set();
  while (pos < bytes.length) {
    let marker;
    if (entropy) {
      // Search the entropy-coded scan for an unstuffed marker. Restart
      // markers and stuffed 0xff bytes are not segment boundaries.
      let encoded = false;
      while (pos < bytes.length) {
        if (bytes[pos++] !== 0xff) { encoded = true; continue; }
        while (bytes[pos] === 0xff) pos++;
        marker = bytes[pos++];
        if (marker === 0x00) { encoded = true; continue; }
        if (marker >= 0xd0 && marker <= 0xd7) continue;
        break;
      }
      if (!encoded || marker === undefined) bad();
      entropy = false;
    } else {
      if (bytes[pos++] !== 0xff) bad();
      while (bytes[pos] === 0xff) pos++;
      marker = bytes[pos++];
    }
    if (marker === 0xd9) {
      if (!frame || !scans || pos !== bytes.length) bad();
      return frame;
    }
    // Only ordinary image, table, scan, restart-interval and metadata
    // segments are supported. Segment boundaries always advance.
    if (pos + 2 > bytes.length) bad();
    const length = bytes.readUInt16BE(pos);
    const start = pos + 2, end = pos + length;
    if (length < 2 || end > bytes.length) bad();
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (frame || length < 11 || bytes[start] !== 8) bad();
      const height = bytes.readUInt16BE(start + 1), width = bytes.readUInt16BE(start + 3);
      const channels = bytes[start + 5];
      if (![1, 3, 4].includes(channels) || length !== 8 + channels * 3 ||
          !width || !height || width > maxDimension || height > maxDimension || width * height > maxPixels) bad();
      const components = new Map();
      for (let offset = start + 6; offset < end; offset += 3) {
        const id = bytes[offset], sampling = bytes[offset + 1];
        if (components.has(id) || (sampling >> 4) < 1 || (sampling >> 4) > 4 ||
          (sampling & 15) < 1 || (sampling & 15) > 4 || bytes[offset + 2] > 3) bad();
        components.set(id, bytes[offset + 2]);
      }
      frame = { width, height, channels, components, progressive: marker === 0xc2 };
    } else if (marker === 0xdb) {
      let offset = start;
      while (offset < end) {
        const table = bytes[offset++];
        if ((table >> 4) > 1 || (table & 15) > 3) bad();
        const step = (table >> 4) === 1 ? 2 : 1;
        if (offset + 64 * step > end) bad();
        for (let i = 0; i < 64; i++, offset += step) {
          if (!(step === 1 ? bytes[offset] : bytes.readUInt16BE(offset))) bad();
        }
        quantization.add(table & 15);
      }
      if (length === 2) bad();
    } else if (marker === 0xc4) {
      let offset = start;
      while (offset < end) {
        const table = bytes[offset++];
        if ((table >> 4) > 1 || (table & 15) > 3 || offset + 16 > end) bad();
        let symbols = 0, available = 1;
        for (let i = 0; i < 16; i++) {
          const count = bytes[offset++];
          available = available * 2 - count;
          if (available < 0) bad();
          symbols += count;
        }
        if (!symbols || symbols > 256 || offset + symbols > end) bad();
        offset += symbols;
        huffman.add(table);
      }
      if (length === 2) bad();
    } else if (marker === 0xda) {
      if (!frame || !quantization.size || !huffman.size || length < 8) bad();
      const count = bytes[start];
      if (!count || count > frame.channels || length !== 6 + count * 2) bad();
      const spectralStart = bytes[end - 3], spectralEnd = bytes[end - 2];
      const high = bytes[end - 1] >> 4, low = bytes[end - 1] & 15;
      if (frame.progressive ? (spectralStart > spectralEnd || spectralEnd > 63 ||
          (spectralStart === 0 ? spectralEnd !== 0 : count !== 1) || high > 13 || low > 13 || (high && high !== low + 1))
        : (spectralStart !== 0 || spectralEnd !== 63 || high || low)) bad();
      const seen = new Set();
      for (let offset = start + 1; offset < start + 1 + count * 2; offset += 2) {
        const id = bytes[offset], tables = bytes[offset + 1];
        if (!frame.components.has(id) || seen.has(id) || (tables >> 4) > 3 || (tables & 15) > 3) bad();
        if (!quantization.has(frame.components.get(id)) ||
            (spectralStart === 0 && !high && !huffman.has(tables >> 4)) ||
            (spectralEnd > 0 && !huffman.has(0x10 | (tables & 15)))) bad();
        seen.add(id);
      }
      scans++;
      entropy = true;
    } else if (marker === 0xdd) {
      if (length !== 4) bad();
    } else if (!((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe)) bad();
    pos = end;
  }
  bad();
}

export function brandingBytes(value, field, status = 400) {
  if (value === undefined || value === '') return null;
  // Re-encoding rejects noncanonical padding and unused bits; no filesystem
  // paths, remote URLs, whitespace or alternate media formats are accepted.
  if (typeof value !== 'string' || value.length > maxLength || !value.startsWith(prefix)) throw invalid(field, status);
  const encoded = value.slice(prefix.length);
  if (!encoded || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalid(field, status);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw invalid(field, status);
  try {
    const frame = dimensions(bytes);
    const probe = new PDFDocument({ autoFirstPage: false });
    try {
      const image = probe.openImage(bytes);
      if (image.width !== frame.width || image.height !== frame.height || image.bits !== 8 || !image.colorSpace) {
        throw new Error('Unsupported JPEG dimensions');
      }
    } finally {
      probe.end();
      probe.resume();
    }
  } catch {
    throw invalid(field, status);
  }
  return bytes;
}
