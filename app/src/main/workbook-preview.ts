import { crc32, inflateRaw } from 'node:zlib'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import { fromRandomAccessReader, RandomAccessReader, type Entry, type ZipFile } from 'yauzl'
import { SaxesParser } from 'saxes'
import { t } from './locale.ts'

const rowLimit = 100
const columnLimit = 16
const cellLimit = 256
const partLimit = 2 * 1024 * 1024
const inflate = promisify(inflateRaw)
function invalid(): never { throw new Error('Unsupported workbook') }

// Read only the workbook index, internal relationships, shared strings and
// one sheet. No archive entry is written to disk or opened by URL.
async function parts(zip: ZipFile) {
  if (zip.entryCount > 512) invalid()
  const entries = new Map<string, Entry>()
  await new Promise<void>((resolve, reject) => {
    zip.once('error', reject)
    zip.once('end', resolve)
    zip.on('entry', (entry: Entry) => {
      if (entries.has(entry.fileName)) return reject(new Error('Duplicate entry'))
      entries.set(entry.fileName, entry)
      zip.readEntry()
    })
    zip.readEntry()
  })
  let remaining = 4 * 1024 * 1024
  return async (name: string, optional = false) => {
    const entry = entries.get(name)
    if (!entry && optional) return ''
    if (!entry || entry.isEncrypted() || entry.compressedSize > partLimit ||
        !entry.uncompressedSize || entry.uncompressedSize > Math.min(remaining, partLimit)) invalid()
    // Use zlib's hard output limit, independent of the archive's declared size.
    const packed = await new Promise<Buffer>((resolve, reject) => {
      const options = { decompress: entry.isCompressed() ? false : null, decrypt: null, start: null, end: null }
      zip.openReadStream(entry, options, (err, stream) => {
        if (err) return reject(err)
        const chunks: Buffer[] = []
        stream.on('error', reject)
        stream.on('data', chunk => chunks.push(chunk))
        stream.on('end', () => resolve(Buffer.concat(chunks)))
      })
    })
    const bytes = entry.isCompressed() ? await inflate(packed, { maxOutputLength: entry.uncompressedSize }) : packed
    if (bytes.length !== entry.uncompressedSize || crc32(bytes) !== entry.crc32) invalid()
    remaining -= bytes.length
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
}

type Attributes = Record<string, string>
function xml(source: string, open: (name: string, attrs: Attributes) => void,
  close?: (name: string) => void, text?: (name: string, value: string) => void) {
  const parser = new SaxesParser()
  const path: string[] = []
  let tags = 0
  parser.on('doctype', invalid)
  parser.on('opentag', tag => {
    if (++tags > 80000 || path.length > 32) invalid()
    const name = tag.name.split(':').at(-1)!
    path.push(name)
    open(name, tag.attributes)
  })
  parser.on('closetag', () => {
    const name = path.pop()!
    close?.(name)
  })
  const content = (value: string) => text?.(path.at(-1)!, value)
  parser.on('text', content)
  parser.on('cdata', content)
  parser.write(source).close()
}

function sharedStrings(source: string) {
  const strings: string[] = []
  let current = ''
  if (source) xml(source, name => {
    if (name === 'si') current = ''
  }, name => {
    if (name === 'si') strings.push(current)
  }, (name, value) => {
    if (name === 't') current = (current + value).slice(0, cellLimit + 1)
  })
  return strings
}

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// Keep explicit solid colors, e.g. yellow inputs and green recommendations.
// Only hex digits are copied. Choose contrasting text regardless of app theme.
function cellStyles(source: string) {
  const fills: string[] = []
  const styles: string[] = []
  let solid = false
  let inCells = false
  if (source) xml(source, (name, a) => {
    if (name === 'fill') fills.push('')
    if (name === 'patternFill') solid = a.patternType === 'solid'
    if (name === 'fgColor' && solid && /^(?:[\da-f]{2})?[\da-f]{6}$/i.test(a.rgb)) {
      const hex = a.rgb.slice(-6)
      const [r, g, b] = [0, 2, 4].map(i => ((parseInt(hex.slice(i, i + 2), 16) / 255 + 0.055) / 1.055) ** 2.4)
      const color = r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.18 ? '#111' : '#fff'
      fills[fills.length - 1] = ` style="background:#${hex};color:${color}"`
    }
    if (name === 'cellXfs') inCells = true
    if (name === 'xf' && inCells) styles.push(fills[Number(a.fillId)] ?? '')
  }, name => {
    if (name === 'patternFill') solid = false
    if (name === 'cellXfs') inCells = false
  })
  return styles
}

function table(sheet: string, strings: string[], styles: string[]) {
  const rows = new Map<number, Map<number, { value: string; style: string }>>()
  const hidden = new Set<number>()
  const spans = new Map<string, number>()
  const letters = 'ABCDEFGHIJKLMNOP'
  let width = 0
  let row = 0
  let col = -1
  let type = ''
  let style = ''
  let raw = ''
  let formula = false
  let inCell = false
  let clipped = false
  xml(sheet, (name, a) => {
    const hide = a.hidden === '1' || a.hidden === 'true'
    if (name === 'col' && (hide || Number(a.width) === 0)) {
      for (let i = 0; i < columnLimit; i++) if (i + 1 >= +a.min && i + 1 <= +a.max) hidden.add(i)
    } else if (name === 'row') {
      row = a.r ? Number(a.r) : row + 1
      if (!Number.isSafeInteger(row) || row < 1) invalid()
      if (!hide && Number(a.ht) !== 0) {
        if (row > rowLimit) clipped = true
        else rows.set(row, new Map())
      }
      col = -1
    } else if (name === 'c') {
      col = a.r ? (/^[A-P]\d+$/.test(a.r) ? letters.indexOf(a.r[0]) : columnLimit) : col + 1
      inCell = rows.has(row) && col < columnLimit && !hidden.has(col)
      if (col >= columnLimit) clipped = true
      type = a.t
      style = styles[Number(a.s)] ?? ''
      raw = ''
      formula = false
    } else if (name === 'f') formula = true
    else if (name === 'mergeCell') {
      const m = /^([A-P])(\d+):([A-P])\2$/.exec(a.ref)
      if (m) spans.set(m[1] + m[2], letters.indexOf(m[3]))
    }
  }, name => {
    if (name !== 'c' || !inCell) return
    inCell = false
    width = Math.max(width, col + 1)
    let value = raw
    if (type === 's' && raw) value = strings[Number(raw)] ?? ''
    if (type === 'b' && raw) value = raw === '1' ? 'TRUE' : 'FALSE'
    if (value.length > cellLimit) {
      value = value.slice(0, cellLimit) + '…'
      clipped = true
    }
    rows.get(row)!.set(col, { value: formula && !value ? '—' : escape(value), style })
  }, (name, value) => {
    if (inCell && (name === 'v' || (name === 't' && type === 'inlineStr'))) {
      raw = (raw + value).slice(0, cellLimit + 1)
    }
  })

  const columns = Array.from({ length: width }, (_, i) => i).filter(i => !hidden.has(i))
  const body: string[] = []
  for (const [number, cells] of rows) {
    const line = [`<th scope="row">${number}</th>`]
    for (let i = 0; i < columns.length; i++) {
      const index = columns[i]
      const end = spans.get(letters[index] + number) ?? index
      let span = 1
      while (columns[i + span] <= end) span++
      const cell = cells.get(index)
      line.push(`<td colspan="${span}"${cell?.style ?? ''}>${cell?.value ?? ''}</td>`)
      i += span - 1
    }
    body.push('<tr>' + line.join('') + '</tr>')
  }
  const head = columns.map(i => `<th scope="col">${letters[i]}</th>`).join('')
  return { clipped, html: columns.length
    ? `<table><thead><tr><th></th>${head}</tr></thead><tbody>${body.join('')}</tbody></table>`
    : t('No visible cells in this range.', '预览范围内没有可见单元格。') }
}

export async function workbookPreview(bytes: Buffer) {
  // Invalid archive offsets must result in a short read, never an out-of-range
  // Buffer.copy inside a ZIP callback.
  const reader = new class extends RandomAccessReader {
    read(...[dest, offset, length, start, done]: Parameters<RandomAccessReader['read']>) {
      queueMicrotask(() => {
        if (start < 0 || start + length > bytes.length) return done(new Error('Invalid ZIP offset'))
        bytes.copy(dest, offset, start, start + length)
        done(null)
      })
    }
    _readStreamForRange(start: number, end: number) {
      return Readable.from(start < 0 || end > bytes.length ? [] : [bytes.subarray(start, end)])
    }
  }()
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    fromRandomAccessReader(reader, bytes.length, { lazyEntries: true, strictFileNames: true, autoClose: false },
      (err, zip) => err ? reject(err) : resolve(zip))
  })
  try {
    const read = await parts(zip)
    const sheets = new Map<string, string>()
    xml(await read('xl/_rels/workbook.xml.rels'), (name, a) => {
      if (name !== 'Relationship' || !a.Type?.endsWith('/worksheet') || a.TargetMode === 'External') return
      const target = a.Target?.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target
      if (/^xl\/worksheets\/[\w.-]+\.xml$/.test(target)) sheets.set(a.Id, target)
    })
    let title = ''
    let target = ''
    xml(await read('xl/workbook.xml'), (name, a) => {
      if (name !== 'sheet' || target || (a.state && a.state !== 'visible')) return
      target = sheets.get(a['r:id']) ?? ''
      title = a.name
    })
    if (!target || !title) invalid()
    const strings = sharedStrings(await read('xl/sharedStrings.xml', true))
    const styles = cellStyles(await read('xl/styles.xml', true))
    const { clipped, html } = table(await read(target), strings, styles)
    const scope = t('Read-only · First visible sheet · Saved values only. A dash marks formulas without a saved result.',
      '只读 · 首张可见工作表 · 仅显示已保存的值。没有保存计算结果的公式用「—」表示。')
    const limit = clipped ? t(' Preview limited to A1:P100 and 256 characters per cell.', ' 最多显示 A1:P100，每格限 256 个字符。') : ''
    return Buffer.from(`<!doctype html><html lang="${t('en', 'zh-CN')}"><meta charset="utf-8"><style>
      :root{color-scheme:light dark;--line:light-dark(#e1e7e4,#3a413e);--panel:light-dark(#f4f7f6,#242b28)}
      body{margin:28px;font:14px/1.55 system-ui,sans-serif}h1{font-size:22px;margin:0}
      p{color:light-dark(#525f59,#c1cbc6);margin:5px 0 20px}
      table{border-spacing:0;width:100%;border:1px solid var(--line);border-radius:9px}
      th,td{padding:8px 14px;border-right:1px solid var(--line);border-bottom:1px solid var(--line)}
      th{background:var(--panel);font-size:12px;font-weight:500}thead th{position:sticky;top:0}
      td{min-width:140px;max-width:420px;overflow-wrap:anywhere;white-space:pre-wrap;font-variant-numeric:tabular-nums}
      tr:first-child td{font-weight:600}tbody tr:hover{background:var(--panel)}
    </style><h1>${escape(title)}</h1><p>${scope}${limit}</p>${html}</html>`)
  } finally {
    zip.close()
  }
}
