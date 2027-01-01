import zlib from 'node:zlib'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function makeCrcTable() {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c
  }
  return table
}

const CRC_TABLE = makeCrcTable()

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/**
 * 生成一张简单的测试用 PNG（白底、深色边框与几行文字占位线），不依赖任何第三方库。
 */
export function makeMinimalPng(width = 600, height = 420) {
  const bytesPerRow = width * 3 + 1
  const raw = Buffer.alloc(bytesPerRow * height)

  for (let y = 0; y < height; y++) {
    const rowStart = y * bytesPerRow
    raw[rowStart] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const offset = rowStart + 1 + x * 3
      let r = 250
      let g = 251
      let b = 253
      const border = x < 6 || y < 6 || x >= width - 6 || y >= height - 6
      if (border) {
        r = 51
        g = 65
        b = 85
      } else if (y > 70 && y < 78 && x > 50 && x < width - 50) {
        r = 37
        g = 99
        b = 235
      } else if (/(90|91|92|93|94)/.test(String(y)) && x > 50 && x < width - 80) {
        r = 100
        g = 116
        b = 139
      } else if (/(160|161|162|163|164)/.test(String(y)) && x > 50 && x < width - 140) {
        r = 100
        g = 116
        b = 139
      } else if (/(230|231|232|233|234)/.test(String(y)) && x > 50 && x < width - 110) {
        r = 100
        g = 116
        b = 139
      } else if (y > 300 && y < 310 && x > 50 && x < width - 50) {
        r = 226
        g = 232
        b = 240
      }
      raw[offset] = r
      raw[offset + 1] = g
      raw[offset + 2] = b
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: truecolor
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}
