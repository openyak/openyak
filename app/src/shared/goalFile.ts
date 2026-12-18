// The preview host serves one verified file; embedded scripts are opt-in only
// for self-contained HTML. Other text formats are always served as plain text.
const images = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif'],
])
const text = new Set([
  'txt', 'md', 'mdx', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'yaml',
  'yml', 'xml', 'svg', 'toml', 'ini', 'css', 'ts', 'tsx', 'js', 'jsx', 'mjs',
  'cjs', 'py', 'rs', 'java', 'c', 'h', 'cpp', 'go', 'sql', 'sh', 'swift',
])

export function goalPreviewType(relativePath: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(relativePath)?.[1].toLowerCase()
  if (!extension) return
  if (extension === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  if (extension === 'html' || extension === 'htm') return 'text/html; charset=utf-8'
  if (text.has(extension)) return 'text/plain; charset=utf-8'
  return images.get(extension)
}

export function canPreviewGoalFile(relativePath: string): boolean {
  return !!goalPreviewType(relativePath)
}
