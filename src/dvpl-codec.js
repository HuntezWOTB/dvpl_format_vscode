"use strict";
// dvpl-codec.js — кодек формата DVPL (WoT Blitz) поверх lz4.js (LZ4-блок).
var lz4 = require("./lz4.js");
var crc32 = require("./crc32.js");

var DVPL_MAGIC = "DVPL";
var C_NONE = 0, C_LZ4 = 1, C_LZ4_HC = 2;

function asciiAt(buf, off) {
  return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
}

// Распаковка .dvpl -> { data: Uint8Array, ctype }. Кидает ошибку, если не DVPL.
function dvplUnpack(buf) {
  if (buf.length < 20) throw new Error("too short to be DVPL");
  if (asciiAt(buf, buf.length - 4) !== DVPL_MAGIC) throw new Error("bad DVPL magic");
  var f = buf.length - 20;
  var orig = (buf[f] | (buf[f + 1] << 8) | (buf[f + 2] << 16) | (buf[f + 3] << 24)) >>> 0;
  var csize = (buf[f + 4] | (buf[f + 5] << 8) | (buf[f + 6] << 16) | (buf[f + 7] << 24)) >>> 0;
  var crcv = (buf[f + 8] | (buf[f + 9] << 8) | (buf[f + 10] << 16) | (buf[f + 11] << 24)) >>> 0;
  var ctype = (buf[f + 12] | (buf[f + 13] << 8) | (buf[f + 14] << 16) | (buf[f + 15] << 24)) >>> 0;
  var block = buf.subarray(0, f);
  if (block.length !== csize) throw new Error("DVPL size mismatch");
  if (crc32(block) !== crcv) throw new Error("DVPL crc mismatch");
  if (ctype === C_NONE) {
    if (orig !== csize) throw new Error("DVPL uncompressed size mismatch");
    return { data: block, ctype: ctype };
  }
  if (ctype === C_LZ4 || ctype === C_LZ4_HC) {
    var dst = new Uint8Array(orig);
    lz4.decompressBlock(block, dst, 0, csize, 0);
    return { data: dst, ctype: ctype };
  }
  throw new Error("unknown DVPL compression type " + ctype);
}

function u32le(v) {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

// Упаковка -> .dvpl bytes (Uint8Array). ctype — исходный тип; при плохой сжатии станет NONE.
function dvplPack(data, ctype) {
  var comp, usedCtype;
  if (ctype === C_LZ4 || ctype === C_LZ4_HC) {
    var bound = lz4.compressBound(data.length);
    var buf = new Uint8Array(bound);
    var table = new Uint32Array(1 << 16);
    var size = lz4.compressBlock(data, buf, 0, data.length, table);
    if (size > 0 && size < data.length) {
      comp = buf.subarray(0, size);
      usedCtype = ctype === C_LZ4_HC ? C_LZ4_HC : C_LZ4;
    } else {
      comp = data;
      usedCtype = C_NONE;
    }
  } else {
    comp = data;
    usedCtype = C_NONE;
  }
  var out = new Uint8Array(comp.length + 20);
  out.set(comp, 0);
  var o = comp.length;
  var oh = u32le(data.length).concat(u32le(comp.length), u32le(crc32(comp)), u32le(usedCtype));
  for (var i = 0; i < 16; i++) out[o + i] = oh[i];
  out[o + 16] = 0x44; out[o + 17] = 0x56; out[o + 18] = 0x50; out[o + 19] = 0x4c;
  return out;
}

module.exports = { dvplUnpack, dvplPack, crc32 };