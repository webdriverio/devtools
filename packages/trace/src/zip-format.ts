// The zip layout, shared by the reader and the writer of trace archives.

export const SIG = {
  eocd: 0x06054b50,
  zip64Locator: 0x07064b50,
  zip64Eocd: 0x06064b50,
  central: 0x02014b50,
  local: 0x04034b50
} as const

export const EOCD_SIZE = 22
export const ZIP64_LOCATOR_SIZE = 20
export const ZIP64_EOCD_SIZE = 56
export const CENTRAL_HEADER_SIZE = 46
export const LOCAL_HEADER_SIZE = 30
export const ZIP64_EXTRA_ID = 0x0001
export const UTF8_NAME_FLAG = 0x800
export const METHOD_STORED = 0
export const METHOD_DEFLATE = 8
export const U16_MAX = 0xffff
export const U32_MAX = 0xffffffff
