/* PlugOut — minimal zip writer (store or deflate-raw, UTF-8 names). */
(function () {
  'use strict';

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream !== 'function' || bytes.length < 96) return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const out = new Uint8Array(await new Response(stream).arrayBuffer());
      return out.length < bytes.length ? out : null;
    } catch (e) {
      return null;
    }
  }

  function dosStamp(d) {
    const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
    const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time: time, date: date };
  }

  function writeU16(view, off, v) { view.setUint16(off, v & 0xffff, true); }
  function writeU32(view, off, v) { view.setUint32(off, v >>> 0, true); }

  async function pack(files) {
    const enc = new TextEncoder();
    const stamp = dosStamp(new Date());
    const prepared = [];
    let offset = 0;

    for (const file of files) {
      const source = file.data != null ? file.data : (typeof file.text === 'string' ? file.text : '');
      const data = typeof source === 'string' ? enc.encode(source) : source;
      const nameBytes = enc.encode(String(file.path).replace(/\\/g, '/'));
      const crc = crc32(data);
      let body = data;
      let method = 0;
      const deflated = await deflateRaw(data);
      if (deflated) { body = deflated; method = 8; }
      const head = new Uint8Array(30 + nameBytes.length);
      const hv = new DataView(head.buffer);
      writeU32(hv, 0, 0x04034b50);
      writeU16(hv, 4, 20);
      writeU16(hv, 6, 0x0800);
      writeU16(hv, 8, method);
      writeU16(hv, 10, stamp.time);
      writeU16(hv, 12, stamp.date);
      writeU32(hv, 14, crc);
      writeU32(hv, 18, body.length);
      writeU32(hv, 22, data.length);
      writeU16(hv, 26, nameBytes.length);
      writeU16(hv, 28, 0);
      head.set(nameBytes, 30);
      prepared.push({ nameBytes: nameBytes, method: method, crc: crc, compressed: body, raw: data, offset: offset });
      offset += head.length + body.length;
      prepared[prepared.length - 1].head = head;
    }

    const centralSize = prepared.reduce((n, e) => n + 46 + e.nameBytes.length, 0);
    const out = new Uint8Array(offset + centralSize + 22);
    const ov = new DataView(out.buffer);
    let p = 0;

    for (const e of prepared) {
      out.set(e.head, p);
      p += e.head.length;
      out.set(e.compressed, p);
      p += e.compressed.length;
    }

    const centralStart = p;
    for (const e of prepared) {
      writeU32(ov, p, 0x02014b50);
      writeU16(ov, p + 4, 20);
      writeU16(ov, p + 6, 20);
      writeU16(ov, p + 8, 0x0800);
      writeU16(ov, p + 10, e.method);
      writeU16(ov, p + 12, stamp.time);
      writeU16(ov, p + 14, stamp.date);
      writeU32(ov, p + 16, e.crc);
      writeU32(ov, p + 20, e.compressed.length);
      writeU32(ov, p + 24, e.raw.length);
      writeU16(ov, p + 28, e.nameBytes.length);
      writeU16(ov, p + 30, 0);
      writeU16(ov, p + 32, 0);
      writeU16(ov, p + 34, 0);
      writeU16(ov, p + 36, 0);
      writeU32(ov, p + 38, 0);
      writeU32(ov, p + 42, e.offset);
      out.set(e.nameBytes, p + 46);
      p += 46 + e.nameBytes.length;
    }

    writeU32(ov, p, 0x06054b50);
    writeU16(ov, p + 4, 0);
    writeU16(ov, p + 6, 0);
    writeU16(ov, p + 8, prepared.length);
    writeU16(ov, p + 10, prepared.length);
    writeU32(ov, p + 12, centralSize);
    writeU32(ov, p + 16, centralStart);
    writeU16(ov, p + 20, 0);

    return out;
  }

  function downloadFile(bytes, filename, type) {
    const blob = new Blob([bytes], { type: type || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 4000);
  }

  function download(bytes, filename) {
    downloadFile(bytes, filename, 'application/zip');
  }

  window.PlugOutZip = { pack: pack, crc32: crc32, download: download, downloadFile: downloadFile };
})();
