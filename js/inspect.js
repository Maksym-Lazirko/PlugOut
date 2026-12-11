/* PlugOut — binary inspector
   Reads PE, Mach-O, ELF, LV2 TTL, Info.plist and zip bundles, then names the
   plug-in format from real exported symbols instead of trusting the suffix. */
(function () {
  'use strict';

  const F = window.PlugOutFormats;

  const PE_MACHINE = {
    0x014c: { arch: 'x86', bits: 32 },
    0x8664: { arch: 'x86-64', bits: 64 },
    0x01c0: { arch: 'ARM', bits: 32 },
    0x01c4: { arch: 'ARMv7', bits: 32 },
    0xaa64: { arch: 'ARM64', bits: 64 },
    0x0200: { arch: 'Itanium', bits: 64 },
    0x0ebc: { arch: 'EFI byte code', bits: 32 }
  };

  const MACHO_CPU = {
    7: 'x86',
    0x01000007: 'x86-64',
    12: 'ARM',
    0x0100000c: 'ARM64',
    18: 'PowerPC',
    0x01000012: 'PowerPC 64'
  };

  const ELF_MACHINE = {
    3: 'x86',
    62: 'x86-64',
    40: 'ARM',
    183: 'ARM64',
    20: 'PowerPC',
    21: 'PowerPC 64',
    243: 'RISC-V'
  };

  const SYMBOL_RULES = [
    [/^VSTPluginMain$/i, 'vst24', 6],
    [/^clap_entry$/i, 'clap', 6],
    [/^lv2_descriptor$/i, 'lv2', 6],
    [/^lv2ui_descriptor$/i, 'lv2', 3],
    [/^ladspa_descriptor$/i, 'ladspa', 6],
    [/^dssi_descriptor$/i, 'dssi', 6],
    [/^GetPluginFactory$/i, 'vst3', 4],
    [/^InitDll$/i, 'vst3', 2],
    [/^ExitDll$/i, 'vst3', 2],
    [/^AUFactory$/i, 'au', 6],
    [/^AAX_Init$/i, 'aax', 6],
    [/^DllGetClassObject$/i, 'dx', 2],
    [/^DllRegisterServer$/i, 'dx', 1],
    [/^VstP$/i, 'vst24', 2],
    [/^Jukebox/i, 're', 4]
  ];

  const EXT_RULES = {
    '.vst3': ['vst3', 4],
    '.component': ['au', 4],
    '.clap': ['clap', 4],
    '.ttl': ['lv2', 4],
    '.lv2': ['lv2', 4],
    '.aaxplugin': ['aax', 4],
    '.appex': ['auv3', 4],
    '.u64': ['re', 4],
    '.vst': ['vst24', 4],
    '.dpm': ['rtas', 1],
    '.dpm.rsr': ['rtas', 2],
    '.dylib': ['vst24', 1],
    '.dll': ['vst24', 1],
    '.so': ['lv2', 1]
  };

  const FORMAT_NAMES = {
    vst24: 'VST 1.x / 2.4',
    vst3: 'VST 3',
    au: 'Audio Unit (AU v2)',
    auv3: 'Audio Unit v3',
    clap: 'CLAP',
    lv2: 'LV2',
    aax: 'AAX (Native)',
    dx: 'DirectX (DX)',
    dxi: 'DXi',
    mas: 'MAS (MOTU)',
    rtas: 'RTAS / TDM',
    ladspa: 'LADSPA',
    rewire: 'ReWire',
    dssi: 'DSSI',
    ara: 'ARA',
    re: 'Rack Extension (RE)',
    source: 'Open Source'
  };

  /* ---------------------------------------------------------------- utils */

  function str(bytes, off, max) {
    if (!Number.isFinite(off) || off < 0 || off >= bytes.length) return '';
    let end = off;
    const limit = Math.min(bytes.length, off + (max || 256));
    while (end < limit && bytes[end] !== 0) end++;
    let out = '';
    for (let i = off; i < end; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  function hex(n, pad) {
    return '0x' + n.toString(16).toUpperCase().padStart(pad || 2, '0');
  }

  function versionString(v) {
    return ((v >>> 16) & 0xffff) + '.' + ((v >>> 8) & 0xff) + '.' + (v & 0xff);
  }

  function dec32(bytes, off) {
    if (off < 0) return 0;
    return ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
  }

  function readAsciiRuns(bytes, limit, maxBytes) {
    const out = [];
    const stop = Math.min(bytes.length, maxBytes || 4 * 1024 * 1024);
    let start = -1;
    let count = 0;
    for (let i = 0; i < stop; i++) {
      const c = bytes[i];
      const printable = c >= 32 && c <= 126;
      if (printable) {
        if (start < 0) start = i;
      } else {
        if (start >= 0 && i - start >= 5) {
          out.push(str(bytes, start, Math.min(160, i - start)));
          if (++count >= limit) break;
        }
        start = -1;
      }
    }
    return out;
  }

  /* -------------------------------------------------------------- sha-256 */

  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256(bytes) {
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const len = bytes.length;
    const bitHi = Math.floor(len / 536870912);
    const bitLo = (len << 3) >>> 0;
    const total = (((len + 9) >> 6) + 1) << 6;
    const padded = new Uint8Array(total);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(total - 8, bitHi);
    view.setUint32(total - 4, bitLo);

    const w = new Uint32Array(64);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
        const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & bb) ^ (a & c) ^ (bb & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + bb) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return Array.from(H).map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  /* ------------------------------------------------------------ PE parser */

  function parsePE(bytes, view, report) {
    if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
    const peOff = view.getUint32(0x3c, true);
    if (peOff <= 0 || peOff + 24 > bytes.length) return false;
    if (view.getUint32(peOff, true) !== 0x00004550) return false;

    const machine = view.getUint16(peOff + 4, true);
    const sections = view.getUint16(peOff + 6, true);
    const stamp = view.getUint32(peOff + 8, true);
    const optSize = view.getUint16(peOff + 20, true);
    const opt = peOff + 24;
    const magic = view.getUint16(opt, true);
    const info = PE_MACHINE[machine] || { arch: 'unknown (0x' + machine.toString(16) + ')', bits: 0 };
    const bits = magic === 0x20b ? 64 : 32;
    const subsystem = view.getUint16(opt + 68, true);

    report.container = (magic === 0x20b ? 'PE32+ ' : 'PE32 ') + 'Windows executable';
    report.arch = [info.arch];
    report.bits = bits;
    report.os = subsystem === 2 || subsystem === 9 ? 'Windows (GUI)' : 'Windows';
    report.built = stamp ? new Date(stamp * 1000).toISOString().slice(0, 10) : null;
    report.notes.push('Portable Executable header, ' + sections + ' sections' + (report.built ? ', stamped ' + report.built : '') + '.');

    const dd = opt + (bits === 64 ? 112 : 96);
    const secTable = opt + optSize;
    const secs = [];
    for (let i = 0; i < sections && i < 96; i++) {
      const o = secTable + i * 40;
      if (o + 40 > bytes.length) break;
      secs.push({
        name: str(bytes, o, 8).replace(/\0+$/, ''),
        vsize: view.getUint32(o + 8, true),
        va: view.getUint32(o + 12, true),
        rawSize: view.getUint32(o + 16, true),
        rawPtr: view.getUint32(o + 20, true)
      });
    }

    function rva2off(rva) {
      for (const s of secs) {
        if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return s.rawPtr + (rva - s.va);
      }
      return rva < bytes.length ? rva : -1;
    }

    const expRva = view.getUint32(dd, true);
    const expSize = view.getUint32(dd + 4, true);
    if (expRva && expSize && rva2off(expRva) > 0) {
      try {
        const dir = rva2off(expRva);
        const nameRva = view.getUint32(dir + 12, true);
        const funcCount = view.getUint32(dir + 20, true);
        const nameCount = view.getUint32(dir + 24, true);
        const namesRva = view.getUint32(dir + 32, true);
        const moduleName = nameRva ? str(bytes, rva2off(nameRva), 128) : '';
        if (moduleName) report.notes.push('Internal module name: ' + moduleName + '.');
        const namesOff = rva2off(namesRva);
        const seen = new Set();
        for (let i = 0; i < nameCount && i < 400; i++) {
          const p = rva2off(view.getUint32(namesOff + i * 4, true));
          const symbol = str(bytes, p, 200);
          if (symbol && !seen.has(symbol)) { seen.add(symbol); report.symbols.push(symbol); }
        }
        report.notes.push('Export table: ' + funcCount + ' functions, ' + nameCount + ' named.');
      } catch (e) {
        report.notes.push('Export table could not be read: ' + e.message);
      }
    }
    return true;
  }

  /* ---------------------------------------------------------- Mach-O parser */

  function parseMachO(bytes, view, report) {
    if (bytes.length < 8) return false;
    const be = view.getUint32(0, false);
    const isBE32 = be === 0xfeedface;
    const isBE64 = be === 0xfeedfacf;
    const isLE32 = be === 0xcefaedfe;
    const isLE64 = be === 0xcffaedfe;
    const fat = be === 0xcafebabe || be === 0xcafebabf;

    if (fat) {
      const fat64 = be === 0xcafebabf;
      const entrySize = fat64 ? 32 : 20;
      const n = view.getUint32(4, false);
      const archs = [];
      let firstOffset = 0;
      let firstSize = 0;
      for (let i = 0; i < Math.min(n, 8); i++) {
        const o = 8 + i * entrySize;
        if (o + entrySize > bytes.length) break;
        const cpu = view.getUint32(o, false);
        archs.push(MACHO_CPU[cpu] || ('cpu 0x' + cpu.toString(16)));
        if (i === 0) {
          firstOffset = fat64 ? Number(view.getBigUint64(o + 8, false)) : view.getUint32(o + 8, false);
          firstSize = fat64 ? Number(view.getBigUint64(o + 16, false)) : view.getUint32(o + 12, false);
        }
      }
      report.container = 'Mach-O universal binary (macOS)';
      report.os = 'macOS';
      report.arch = archs.length ? archs : ['universal'];
      report.bits = 64;
      report.notes.push('Universal binary with ' + n + ' architecture slices.');
      if (firstOffset > 0 && firstOffset < bytes.length) {
        const length = Math.min(firstSize || (bytes.length - firstOffset), bytes.length - firstOffset);
        const slice = new Uint8Array(bytes.buffer, bytes.byteOffset + firstOffset, length);
        const sliceView = new DataView(slice.buffer, slice.byteOffset, length);
        const sliceReport = { container: '', arch: [], bits: 0, os: '', notes: [], symbols: [], strings: [], built: null };
        try {
          parseMachO(slice, sliceView, sliceReport);
          for (const symbol of sliceReport.symbols) {
            if (!report.symbols.includes(symbol)) report.symbols.push(symbol);
          }
          for (const note of sliceReport.notes) report.notes.push('slice: ' + note);
          if (sliceReport.bits) report.bits = sliceReport.bits;
        } catch (e) {
          report.notes.push('First slice could not be read: ' + e.message);
        }
      }
      return true;
    }

    if (!(isBE32 || isBE64 || isLE32 || isLE64)) return false;
    const le = isLE32 || isLE64;
    const wide = isBE64 || isLE64;
    const cputype = view.getUint32(4, le);
    const filetype = view.getUint32(12, le);
    const ncmds = view.getUint32(16, le);
    const base = 0;

    report.container = 'Mach-O ' + (wide ? '64-bit' : '32-bit') + ' ' +
      (filetype === 8 ? 'bundle' : filetype === 6 ? 'dynamic library' : filetype === 2 ? 'executable' : 'object');
    report.arch = [MACHO_CPU[cputype] || ('cpu 0x' + cputype.toString(16))];
    report.bits = wide ? 64 : 32;
    report.os = 'macOS';

    let off = (wide ? 32 : 28);
    let minos = null;
    let idName = null;
    let symtab = null;
    for (let i = 0; i < ncmds && i < 512; i++) {
      if (off + 8 > bytes.length) break;
      const cmd = view.getUint32(off, le);
      const size = view.getUint32(off + 4, le);
      if (size < 8 || off + size > bytes.length) break;
      if (cmd === 0x0d) { // LC_ID_DYLIB
        const so = view.getUint32(off + 8, le);
        idName = str(bytes, base + so, 240);
      } else if (cmd === 0x24) { // LC_VERSION_MIN_MACOSX
        minos = versionString(view.getUint32(off + 8, le));
      } else if (cmd === 0x32) { // LC_BUILD_VERSION
        minos = versionString(view.getUint32(off + 12, le));
      } else if (cmd === 0x02) { // LC_SYMTAB
        symtab = {
          symoff: view.getUint32(off + 8, le),
          nsyms: view.getUint32(off + 12, le),
          stroff: view.getUint32(off + 16, le),
          strsize: view.getUint32(off + 20, le)
        };
      }
      off += size;
    }
    if (idName) report.notes.push('Install name: ' + idName + '.');
    if (minos) report.notes.push('Minimum macOS ' + minos + '.');
    if (symtab && symtab.nsyms < 20000) {
      const entry = wide ? 16 : 12;
      let found = 0;
      const seen = new Set();
      for (let i = 0; i < symtab.nsyms && found < 400; i++) {
        const o = symtab.symoff + i * entry;
        if (o + entry > bytes.length) break;
        const nStrx = view.getUint32(o, le);
        const nType = bytes[o + 4];
        const nSect = bytes[o + 5];
        if ((nType & 0x0e) !== 0x0e || nSect === 0) continue;
        if ((nType & 0x01) === 0) continue; // N_EXT
        const p = symtab.stroff + nStrx;
        let name = str(bytes, p, 200);
        if (name.charAt(0) === '_') name = name.slice(1);
        if (name && !seen.has(name)) { seen.add(name); report.symbols.push(name); found++; }
      }
      if (found) report.notes.push('Symbol table: ' + found + ' exported names.');
    }
    return true;
  }

  /* ------------------------------------------------------------- ELF parser */

  function parseELF(bytes, view, report) {
    if (bytes.length < 0x40 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) return false;
    const cls = bytes[4];
    const data = bytes[5];
    const le = data !== 2;
    const wide = cls === 2;
    const etype = view.getUint16(16, le);
    const machine = view.getUint16(18, le);

    report.container = 'ELF ' + (wide ? '64-bit' : '32-bit') + ' ' +
      (etype === 3 ? 'shared object' : etype === 2 ? 'executable' : etype === 1 ? 'relocatable object' : 'file');
    report.arch = [ELF_MACHINE[machine] || ('machine ' + machine)];
    report.bits = wide ? 64 : 32;
    report.os = 'Linux';

    let shoff, shentsize, shnum, shstrndx;
    if (wide) {
      shoff = view.getUint32(0x28, le) + view.getUint32(0x2c, le) * 4294967296;
      shentsize = view.getUint16(0x3a, le);
      shnum = view.getUint16(0x3c, le);
      shstrndx = view.getUint16(0x3e, le);
    } else {
      shoff = view.getUint32(0x20, le);
      shentsize = view.getUint16(0x2e, le);
      shnum = view.getUint16(0x30, le);
      shstrndx = view.getUint16(0x32, le);
    }
    if (!shoff || shoff + 8 > bytes.length) return true;

    const secs = [];
    for (let i = 0; i < Math.min(shnum, 128); i++) {
      const o = shoff + i * shentsize;
      if (o + shentsize > bytes.length) break;
      const s = { nameOff: view.getUint32(o, le), type: view.getUint32(o + 4, le) };
      if (wide) {
        s.offset = view.getUint32(o + 0x18, le);
        s.size = view.getUint32(o + 0x20, le);
        s.link = view.getUint32(o + 0x28, le);
        s.entsize = view.getUint32(o + 0x38, le);
      } else {
        s.offset = view.getUint32(o + 0x10, le);
        s.size = view.getUint32(o + 0x14, le);
        s.link = view.getUint32(o + 0x18, le);
        s.entsize = view.getUint32(o + 0x24, le);
      }
      secs.push(s);
    }
    const strTab = secs[shstrndx];
    if (strTab) {
      for (const s of secs) s.name = str(bytes, strTab.offset + s.nameOff, 48);
    }
    const comment = secs.find((s) => s.name === '.comment');
    if (comment && comment.size > 0 && comment.offset + comment.size <= bytes.length) {
      const text = str(bytes, comment.offset, Math.min(comment.size, 160)).replace(/[^\x20-\x7e]+/g, ' ').trim();
      if (text) report.notes.push('Toolchain: ' + text + '.');
    }

    const dynsym = secs.find((s) => s.type === 11);
    if (dynsym) {
      const link = secs[dynsym.link];
      if (link) {
        const entry = wide ? 24 : 16;
        const count = Math.min(Math.floor(dynsym.size / entry), 4000);
        const seen = new Set();
        for (let i = 0; i < count && report.symbols.length < 400; i++) {
          const o = dynsym.offset + i * entry;
          if (o + entry > bytes.length) break;
          const stName = view.getUint32(o, le);
          const info = bytes[o + 4];
          const shndx = view.getUint16(o + 6, le);
          if (stName === 0 || shndx === 0) continue;
          if ((info >> 4) === 0) continue; // local
          const name = str(bytes, link.offset + stName, 200);
          if (name && !seen.has(name)) { seen.add(name); report.symbols.push(name); }
        }
        if (report.symbols.length) report.notes.push('Dynamic symbol table: ' + report.symbols.length + ' exported names.');
      }
    }
    return true;
  }

  /* -------------------------------------------------------------- plist/TTL */

  function parsePlist(text) {
    const out = { raw: text, bundleName: null, bundleId: null, version: null, components: [], binaryPlist: false };
    if (!text) return out;
    if (/^bplist00/.test(text)) { out.binaryPlist = true; return out; }
    const grab = (key) => {
      const m = text.match(new RegExp('<key>' + key + '</key>\\s*<string>([^<]*)</string>'));
      return m ? m[1] : null;
    };
    out.bundleName = grab('CFBundleName') || grab('CFBundleDisplayName');
    out.bundleId = grab('CFBundleIdentifier');
    out.version = grab('CFBundleShortVersionString') || grab('CFBundleVersion');
    const compMatch = text.match(/<key>AudioComponents<\/key>[\s\S]*?<\/array>/);
    if (compMatch) {
      const types = compMatch[0].match(/<key>type<\/key>\s*<string>([^<]*)<\/string>/g) || [];
      out.components = types.map((s) => (s.match(/<string>([^<]*)<\/string>/) || [])[1]).filter(Boolean);
    }
    return out;
  }

  function parseTtl(text) {
    const out = { name: null, uri: null, binary: null, ports: [], requires: [] };
    if (!text) return out;
    const nameMatch = text.match(/doap:name\s+"([^"]+)"/) || text.match(/rdfs:label\s+"([^"]+)"/) || text.match(/lv2:name\s+"([^"]+)"/);
    if (nameMatch) out.name = nameMatch[1];
    const uriMatch = text.match(/^\s*<([^>]+)>\s*a\s+lv2:(?:Plugin|Instrument)\b/m);
    if (uriMatch) out.uri = uriMatch[1];
    const binMatch = text.match(/lv2:binary\s*<([^>]+)>/);
    if (binMatch) out.binary = binMatch[1];
    const reqMatch = text.match(/lv2:requiredFeature\s*<([^>]+)>/g);
    if (reqMatch) out.requires = reqMatch.map((s) => (s.match(/<([^>]+)>/) || [])[1]).filter(Boolean);

    const blocks = text.match(/\[[\s\S]*?\]/g) || [];
    for (const block of blocks) {
      const isAudio = /lv2:(?:AudioPort|InputPort|OutputPort)/.test(block);
      const isControl = /lv2:ControlPort/.test(block);
      if (!isAudio && !isControl) continue;
      const idxMatch = block.match(/lv2:index\s+(\d+)/);
      const symMatch = block.match(/lv2:symbol\s+"([^"]+)"/) || block.match(/lv2:name\s+"([^"]+)"/);
      const portName = (block.match(/lv2:name\s+"([^"]+)"/) || [])[1] || (symMatch ? symMatch[1] : null);
      const min = parseFloat((block.match(/lv2:minimum\s+(-?[\d.eE+]+)/) || [])[1]);
      const max = parseFloat((block.match(/lv2:maximum\s+(-?[\d.eE+]+)/) || [])[1]);
      const def = parseFloat((block.match(/lv2:default\s+(-?[\d.eE+]+)/) || [])[1]);
      out.ports.push({
        index: idxMatch ? parseInt(idxMatch[1], 10) : out.ports.length,
        name: portName || ('port ' + out.ports.length),
        control: isControl,
        min: Number.isFinite(min) ? min : 0,
        max: Number.isFinite(max) ? max : 1,
        def: Number.isFinite(def) ? def : 0
      });
    }
    out.ports.sort((a, b) => a.index - b.index);
    return out;
  }

  /* ----------------------------------------------------------- zip reading */

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot inflate zip entries.');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(bytes) {
    let eocd = -1;
    const start = Math.max(0, bytes.length - 66000);
    for (let i = bytes.length - 22; i >= start; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a zip archive.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const count = view.getUint16(eocd + 10, true);
    let off = view.getUint32(eocd + 16, true);
    const map = new Map();
    let total = 0;
    for (let i = 0; i < count && i < 700; i++) {
      if (off + 46 > bytes.length) break;
      if (view.getUint32(off, true) !== 0x02014b50) break;
      const method = view.getUint16(off + 10, true);
      const compSize = view.getUint32(off + 20, true);
      const rawSize = view.getUint32(off + 24, true);
      const nameLen = view.getUint16(off + 28, true);
      const extraLen = view.getUint16(off + 30, true);
      const commentLen = view.getUint16(off + 32, true);
      const localOff = view.getUint32(off + 42, true);
      const name = new TextDecoder('utf-8').decode(bytes.subarray(off + 46, off + 46 + nameLen));
      off += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith('/')) continue;
      if (rawSize > 40 * 1024 * 1024 || total + rawSize > 64 * 1024 * 1024) continue;
      const lo = localOff;
      if (lo + 30 > bytes.length) continue;
      const lNameLen = view.getUint16(lo + 26, true);
      const lExtraLen = view.getUint16(lo + 28, true);
      const dataStart = lo + 30 + lNameLen + lExtraLen;
      if (dataStart + compSize > bytes.length) continue;
      const chunk = bytes.subarray(dataStart, dataStart + compSize);
      try {
        let data;
        if (method === 0) data = chunk;
        else if (method === 8) data = await inflateRaw(chunk);
        else continue;
        map.set(name, data);
        total += data.length;
      } catch (e) { /* skip unreadable entry */ }
    }
    return map;
  }

  function isZip(bytes) {
    return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5 || bytes[2] === 7);
  }

  /* ------------------------------------------------------------- detection */

  function sniff(bytes, report) {
    if (!bytes || bytes.length < 4) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let ok = false;
    try { ok = parsePE(bytes, view, report); } catch (e) { report.notes.push('PE parse error: ' + e.message); }
    if (ok) return;
    try { ok = parseMachO(bytes, view, report); } catch (e) { report.notes.push('Mach-O parse error: ' + e.message); }
    if (ok) return;
    try { ok = parseELF(bytes, view, report); } catch (e) { report.notes.push('ELF parse error: ' + e.message); }
    if (ok) return;
    if (isZip(bytes)) { report.container = 'Zip archive'; report.os = '—'; }
    else if (/^\s*@prefix|^\s*<[^>]+>\s*a\s+lv2:/m.test(new TextDecoder('utf-8').decode(bytes.subarray(0, 4000)))) {
      report.container = 'RDF / Turtle text';
      report.os = 'Any';
    } else {
      report.container = report.container || 'Unrecognised data';
    }
  }

  function scoreFormat(report) {
    const scores = new Map();
    const why = new Map();
    const add = (id, w, reason) => {
      if (!id) return;
      scores.set(id, (scores.get(id) || 0) + w);
      if (reason && !why.has(id)) why.set(id, reason);
    };

    for (const sym of report.symbols) {
      for (const [re, id, w] of SYMBOL_RULES) {
        if (re.test(sym)) add(id, w, 'exports ' + sym);
      }
    }

    if (report.ttl && report.ttl.name) add('lv2', 6, 'LV2 Turtle description');
    if (report.plist && report.plist.components.length) {
      add('au', 4, 'Info.plist AudioComponents: ' + report.plist.components.join(', '));
      if (report.plist.components.indexOf('augn') >= 0) add('auv3', 2, 'AUv3 component type augn');
    }

    const exts = report.exts || [];
    for (const e of exts) {
      const rule = EXT_RULES[e];
      if (rule) add(rule[0], rule[1], 'extension ' + e);
    }
    if (report.bundleExt === '.dpm') { add('mas', 2, '.dpm bundle'); add('rtas', 1, '.dpm bundle'); }
    if (report.bundleExt === '.dpm.rsr') add('rtas', 4, 'RTAS .dpm.rsr bundle');

    const blob = (report.strings || []).join('\n').toLowerCase();
    if (blob.indexOf('directmusic') >= 0 || /\bdxi\b/.test(blob)) add('dxi', 3, 'DirectMusic / DXi strings');
    if (blob.indexOf('rewire') >= 0) add('rewire', 3, 'ReWire strings');
    if (blob.indexOf('rtas') >= 0) add('rtas', 2, 'RTAS strings');
    if (blob.indexOf('aax') >= 0) add('aax', 3, 'AAX strings');
    if (blob.indexOf('clap') >= 0 && blob.indexOf('clap_entry') >= 0) add('clap', 3, 'CLAP strings');
    if (blob.indexOf('audio random access') >= 0 || /\bara\b/.test(blob)) add('ara', 2, 'ARA strings');

    if (report.container.indexOf('PE32') === 0 && report.symbols.indexOf('DllGetClassObject') >= 0) {
      add('dx', 3, 'COM in-process server');
    }
    if (report.bundleExt === '.u64') add('re', 4, '.u64 native library');
    if (report.bundleExt === '.appex') add('auv3', 4, '.appex bundle');

    let best = null;
    let bestScore = 0;
    for (const [id, score] of scores) {
      if (score > bestScore) { best = id; bestScore = score; }
    }
    const candidates = Array.from(scores.keys()).sort((a, b) => scores.get(b) - scores.get(a));
    let confidence = 'unsure';
    if (bestScore >= 6) confidence = 'certain';
    else if (bestScore >= 3) confidence = 'likely';
    return {
      formatId: best,
      score: bestScore,
      confidence: best ? confidence : 'none',
      reason: best ? (why.get(best) || 'format signature') : 'no known entry point found',
      candidates: candidates,
      scores: scores
    };
  }

  /* ------------------------------------------------------------ inspection */

  function baseReport(name, size) {
    return {
      name: name,
      size: size,
      sha256: null,
      formatId: null,
      confidence: 'none',
      reason: '',
      candidates: [],
      arch: [],
      bits: 0,
      os: '',
      container: '',
      built: null,
      symbols: [],
      strings: [],
      notes: [],
      exts: [],
      bundleExt: '',
      bundleFiles: [],
      plist: null,
      ttl: null,
      params: [],
      meta: {},
      inputKind: 'file',
      mainBinary: '',
      warnings: []
    };
  }

  function finish(report) {
    if (!report.sha256 && report.bytesRef) {
      const algo = report.bytesRef.length <= 8 * 1024 * 1024 ? 'SHA-256' : 'SHA-256 (first 8 MB)';
      report.sha256 = sha256(report.bytesRef.subarray(0, Math.min(report.bytesRef.length, 8 * 1024 * 1024)));
      report.hashAlgo = algo;
    }
    delete report.bytesRef;
    report.arch = report.arch.filter(Boolean);
    if (!report.os) report.os = 'Unknown';
    if (!report.container) report.container = 'Unrecognised data';
    const guess = scoreFormat(report);
    if (!guess.formatId) {
      const ext = report.bundleExt || report.exts[0] || '';
      const rule = EXT_RULES[ext];
      if (rule) {
        guess.formatId = rule[0];
        guess.confidence = 'unsure';
        guess.reason = 'extension ' + ext + ' only — entry point not found';
      }
    }
    report.formatId = guess.formatId;
    report.confidence = guess.confidence;
    report.reason = guess.reason;
    report.candidates = guess.candidates;
    report.scores = guess.scores;
    if (!report.formatId) {
      report.warnings.push('No known plug-in entry point was found. Choose the source format by hand.');
    } else if (report.confidence !== 'certain') {
      const others = (report.candidates || [])
        .filter((id) => id !== report.formatId)
        .slice(0, 2)
        .map((id) => FORMAT_NAMES[id] || id);
      report.warnings.push(
        'Format guess (' + report.confidence + '): ' + report.reason + '.' +
        (others.length ? ' Other candidates: ' + others.join(', ') + '.' : '')
      );
    }
    if (report.formatId) report.formatName = FORMAT_NAMES[report.formatId] || report.formatId;
    if (report.ttl && report.ttl.ports) {
      report.params = report.ttl.ports.filter((p) => p.control).map((p) => ({
        name: p.name,
        min: p.min,
        max: p.max,
        def: p.def,
        unit: ''
      }));
    }
    const nameMatch = report.strings.find((s) => /^[A-Z][A-Za-z0-9 ’'&+._-]{2,40}$/.test(s) && !/\.(dll|so|dylib|vst3|component)$/i.test(s) && /[a-z]/.test(s));
    let baseName = String(report.bundleName || report.name).replace(/\.zip$/i, '');
    if (report.bundleExt && baseName.toLowerCase().endsWith(report.bundleExt)) baseName = baseName.slice(0, -report.bundleExt.length);
    const fallbackName = F.stripExt(baseName);
    report.meta.pluginName = (report.ttl && report.ttl.name) || (report.plist && report.plist.bundleName) || fallbackName || nameMatch || 'Untitled Plug-in';
    report.meta.vendor = 'Unknown Vendor';
    report.meta.version = (report.plist && report.plist.version) || '1.0.0';
    return report;
  }

  function interestingStrings(list) {
    const seen = new Set();
    const out = [];
    const words = /(vst|clap|lv2|ladspa|dssi|audio|plugin|plug-in|synth|reverb|delay|compressor|filter|aax|rtas|mas|rewire|ara|directmusic|dxi|rack extension|component|bundle|version|vendor|effect)/i;
    for (const s of list) {
      const t = s.trim();
      if (t.length < 6 || t.length > 90) continue;
      if (/^(@prefix|<http|PREFIX|xmlns|@base|@import)/i.test(t)) continue;
      if (!words.test(t)) continue;
      if (/^[A-Za-z0-9+/=]{40,}$/.test(t)) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      if (out.length >= 40) break;
    }
    return out;
  }

  async function inspectEntries(entries, displayName) {
    const macMain = entries.filter((e) => /(^|\/)Contents\/MacOS\/[^/]+$/.test(e.path));
    const pool = macMain.length ? macMain : entries;
    const main = pool.reduce((a, b) => (b.data.length > a.data.length ? b : a), pool[0]);
    const report = baseReport(displayName, entries.reduce((n, e) => n + e.data.length, 0));
    report.inputKind = entries.length > 1 ? 'bundle' : 'file';
    report.bundleFiles = entries.map((e) => ({ path: e.path, size: e.data.length }));
    report.bundleName = displayName;

    const root = (entries[0].path || displayName).split('/')[0];
    report.bundleExt = /\.dpm\.rsr$/i.test(root || '') ? '.dpm.rsr' : (F.extname(root) || F.extname(displayName));

    const plistEntry = entries.find((e) => /(^|\/)Contents\/Info\.plist$/.test(e.path));
    if (plistEntry) {
      report.plist = parsePlist(new TextDecoder('utf-8').decode(plistEntry.data.subarray(0, 200000)));
      if (report.plist.binaryPlist) report.notes.push('Info.plist is a binary plist. Metadata comes from the binary and the folder name.');
    }

    const ttlEntries = entries.filter((e) => /\.ttl$/i.test(e.path)).sort((a, b) => b.data.length - a.data.length);
    for (const t of ttlEntries) {
      const text = new TextDecoder('utf-8').decode(t.data.subarray(0, 400000));
      if (/lv2:Plugin|lv2:Instrument/.test(text)) {
        report.ttl = parseTtl(text);
        report.ttl.file = t.path;
        break;
      }
    }

    report.exts = Array.from(new Set([report.bundleExt, F.extname(main.path)].filter(Boolean)));
    report.bytesRef = main.data;
    sniff(main.data, report);
    report.mainBinary = main.path;
    if (report.inputKind === 'bundle') {
      report.notes.push('Bundle contains ' + entries.length + ' files; main binary ' + main.path + '.');
      if (report.plist && report.plist.bundleId) report.notes.push('Bundle identifier: ' + report.plist.bundleId + '.');
    }

    if (!report.container || report.container === 'Unrecognised data') {
      const asText = new TextDecoder('utf-8').decode(main.data.subarray(0, 200000));
      if (/^\s*@prefix|lv2:Plugin/.test(asText)) report.container = 'RDF / Turtle text';
    }

    const rawStrings = readAsciiRuns(main.data, 900, 8 * 1024 * 1024);
    report.strings = interestingStrings(rawStrings);
    if (!report.symbols.length) {
      for (const s of report.strings) {
        for (const [re, id, w] of SYMBOL_RULES) {
          if (re.test(s)) { report.notes.push('Entry point text "' + s + '" found in the binary.'); break; }
        }
      }
    }
    finish(report);
    return report;
  }

  function inspectTextTTL(entries, name) {
    const text = new TextDecoder('utf-8').decode(entries[0].data);
    const report = baseReport(name, entries[0].data.length);
    report.inputKind = 'file';
    report.exts = ['.ttl'];
    report.bundleExt = '.ttl';
    report.container = 'LV2 Turtle description';
    report.os = 'Any';
    report.arch = ['portable'];
    report.ttl = parseTtl(text);
    report.ttl.file = name;
    report.bytesRef = entries[0].data;
    report.strings = interestingStrings(readAsciiRuns(entries[0].data, 120, 400000));
    report.notes.push('Read as an LV2 Turtle manifest.');
    const bin = report.ttl.binary;
    if (bin) report.notes.push('Described binary: ' + bin + '. Drop the .lv2 folder or its .zip to read the shared library.');
    finish(report);
    return report;
  }

  async function inspect(input) {
    // input: { entries: [{path, data}], name }
    const entries = input.entries.filter((e) => e.data && e.data.length);
    if (!entries.length) throw new Error('The selection is empty.');
    let list = entries;
    const single = entries.length === 1 ? entries[0] : null;
    if (single && isZip(single.data)) {
      let map;
      try { map = await unzip(single.data); } catch (e) { throw new Error(e.message || 'Could not open the archive.'); }
      if (!map.size) throw new Error('The archive has no readable entries.');
      list = Array.from(map.entries()).map(([path, data]) => ({ path: path, data: data }));
      const report = await inspectEntries(list, input.name || single.path);
      report._entries = list;
      report.inputKind = 'archive';
      report.notes.unshift('Opened zip archive with ' + map.size + ' entries.');
      return report;
    }
    if (single && (F.extname(single.path) === '.ttl' || /^\s*@prefix/.test(new TextDecoder('utf-8').decode(single.data.subarray(0, 300))))) {
      return inspectTextTTL(entries, input.name || single.path);
    }
    return inspectEntries(list, input.name || (single ? single.path : 'Bundle'));
  }

  /* ------------------------------------------------------------ text report */

  function bytesLabel(n) {
    if (n < 1024) return n + ' bytes';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function analysisText(report, extra) {
    const L = [];
    const push = (s) => L.push(s == null ? '' : String(s));
    const pair = (k, v) => push('  ' + (k + ' ').padEnd(18, '.') + ' ' + (v == null || v === '' ? '—' : v));

    push('PLUGOUT ANALYSIS');
    push('================');
    pair('Source', report.name);
    pair('Fingerprint', report.sha256 ? (report.hashAlgo || 'SHA-256') + ' ' + report.sha256 : '—');
    pair('Size', bytesLabel(report.size));
    pair('Container', report.container);
    pair('Machine', report.arch.join(', ') + (report.bits ? ' / ' + report.bits + '-bit' : ''));
    pair('Platform', report.os);
    pair('Built', report.built);
    pair('Detected', (report.formatName || 'Unknown format') + ' (' + report.confidence + ')');
    pair('Evidence', report.reason);
    if (report.inputKind === 'bundle' || report.inputKind === 'archive') pair('Bundle', report.inputKind + ', ' + report.bundleFiles.length + ' files');
    if (report.mainBinary) pair('Main binary', report.mainBinary);
    if (report.bundleExt) pair('Bundle suffix', report.bundleExt);
    push('');

    push('EXPORTED SYMBOLS  (' + report.symbols.length + ')');
    if (!report.symbols.length) push('  None readable.');
    else {
      report.symbols.slice(0, 80).forEach((s, i) => push('  ' + String(i + 1).padStart(2, ' ') + '. ' + s));
      if (report.symbols.length > 80) push('  ... ' + (report.symbols.length - 80) + ' more');
    }
    push('');

    const params = report.params || [];
    push('PARAMETERS  (' + params.length + ')');
    if (!params.length) push('  No parameter metadata in this container. The kit uses a neutral three-parameter map.');
    else {
      for (const p of params) {
        push('  ' + p.name.padEnd(26, ' ') + ' range ' + p.min + ' .. ' + p.max + ', default ' + p.def);
      }
    }
    push('');

    push('NOTABLE STRINGS  (' + report.strings.length + ')');
    if (!report.strings.length) push('  None.');
    else report.strings.slice(0, 26).forEach((s) => push('  “' + s + '”'));
    push('');

    push('NOTES');
    if (!report.notes.length) push('  —');
    else report.notes.forEach((n) => push('  - ' + n));
    if (report.warnings && report.warnings.length) {
      push('');
      push('WARNINGS');
      report.warnings.forEach((w) => push('  ! ' + w));
    }
    if (extra) { push(''); push(extra); }
    push('');
    push('Reported by PlugOut 1.0.3. Static reading only: PlugOut does not execute the plug-in.');
    return L.join('\n');
  }

  window.PlugOutInspect = {
    inspect: inspect,
    unzip: unzip,
    sha256: sha256,
    analysisText: analysisText,
    bytesLabel: bytesLabel,
    readAsciiRuns: readAsciiRuns,
    parseTtl: parseTtl,
    isZip: isZip
  };
})();
