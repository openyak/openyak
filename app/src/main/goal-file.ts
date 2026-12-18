import { t } from './locale.ts'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { goalPreviewType } from '../shared/goalFile.ts'
import { workbookPreview } from './workbook-preview.ts'
import type { TeamSnapshot } from '../shared/team.ts'

type Snapshot = Pick<TeamSnapshot, 'project_id' | 'goals'>
type FileRequest = {
  userData: string
  projectId: string
  goalId: string
  snapshot: Snapshot
}
type SavePath = (name: string) => Promise<{ canceled: boolean; filePath?: string }>

const unavailable = () => t('Check the workspace. OpenYak could not read this delivery.', '无法读取该目标的交付文件。请检查工作目录。')
const modified = () => t('This file has changed since delivery. Check the workspace first.', '文件与交付时的版本不一致。请先核对工作目录中的改动。')
const previewLimit = 16 * 1024 * 1024

function segment(part: string) {
  return !!part && part !== '.' && part !== '..' && !/[\\/:]/.test(part) && !part.includes('\0')
}

async function directory(parent: string, ...parts: string[]) {
  let dir = parent
  for (const part of parts) {
    if (!segment(part)) throw new Error(unavailable())
    dir = path.join(dir, part)
    if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir) throw new Error(unavailable())
  }
  return dir
}

// Bind the goal to its canonical Core-managed workspace. Do not treat a path
// obtained from the renderer (or even a stale snapshot) as a directory grant.
async function scope({ userData, projectId, goalId, snapshot }: FileRequest) {
  const goal = snapshot.goals.find(g => g.id === goalId)
  if (!goal?.workspace || snapshot.project_id !== projectId || !segment(projectId) || !segment(goalId))
    throw new Error(unavailable())
  const root = await realpath(userData)
  const dir = path.join(root, 'team-workspaces', projectId, goalId)
  if (path.toNamespacedPath(dir) !== path.toNamespacedPath(goal.workspace)) throw new Error(unavailable())
  return { root, goal }
}

export async function goalWorkspace(request: FileRequest) {
  const { root } = await scope(request)
  return directory(root, 'team-workspaces', request.projectId, request.goalId)
}

async function deliveryDirectory(root: string, request: FileRequest, hash?: string) {
  const { projectId, goalId } = request
  if (hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error(unavailable())
    try {
      return await directory(root, 'team-deliveries', projectId, goalId, hash)
    } catch (error) {
      // Imported projects have no frozen copy. Verify the registered hash in
      // their workspace instead. Never fall back for a redirected archive.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return directory(root, 'team-workspaces', projectId, goalId)
}

async function resolveDelivery(request: FileRequest, relative: unknown) {
  if (typeof relative !== 'string' || !relative.split('/').every(segment)) throw new Error(unavailable())
  const { root, goal } = await scope(request)
  const hash = goal.artifact_hashes?.[relative]
  if (goal.status !== 'delivered' || !goal.artifacts?.includes(relative) ||
      typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error(unavailable())
  const parts = relative.split('/')
  const name = parts.pop()!
  const dir = await deliveryDirectory(root, request, goal.delivery_hash)
  const parent = await directory(dir, ...parts)
  const file = path.join(parent, name)
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || await realpath(file) !== file) throw new Error(unavailable())
  return { root, file, name, info, hash }
}

type Delivery = Awaited<ReturnType<typeof resolveDelivery>>

// Verify the exact bytes we preview/export, including changes during the
// save dialog. Never hand a mutable file URL to Chromium or the renderer.
async function verify(source: Delivery, consume: (chunk: Buffer) => Promise<void>) {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await open(source.file, flags)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== source.info.ino ||
        stat.dev !== source.info.dev || stat.size !== source.info.size ||
        await realpath(source.file) !== source.file) throw new Error(modified())
    const digest = createHash('sha256')
    let bytes = 0
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytes += chunk.length
      if (bytes > stat.size) throw new Error(modified())
      digest.update(chunk)
      await consume(chunk)
    }
    if (bytes !== stat.size || digest.digest('hex') !== source.hash) throw new Error(modified())
  } finally {
    await handle.close()
  }
}

export async function loadGoalPreview(request: FileRequest, relative: unknown) {
  const source = await resolveDelivery(request, relative)
  const type = goalPreviewType(source.name)
  if (!type || source.info.size > previewLimit) throw new Error(t('Preview unavailable for this file. Export it to view it.', '此文件暂不支持预览，请导出后查看。'))
  const chunks: Buffer[] = []
  await verify(source, async chunk => { chunks.push(chunk) })
  const bytes = Buffer.concat(chunks)
  if (type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    try {
      return { type: 'text/html; charset=utf-8', name: source.name, bytes: await workbookPreview(bytes), scripts: false }
    } catch {
      throw new Error(t('Cannot preview this workbook. Export it to view the full file.', '无法预览此工作簿，请导出后查看完整文件。'))
    }
  }
  return { type, name: source.name, bytes, scripts: type === 'text/html; charset=utf-8' }
}

export async function exportGoalFile(request: FileRequest, relative: unknown, choose: SavePath) {
  const source = await resolveDelivery(request, relative)
  const picked = await choose(source.name)
  if (picked.canceled || !picked.filePath) return false

  // Use only a native save dialog destination. A cancelled export or failed
  // integrity check must never truncate the original file at the destination.
  const parent = await realpath(path.dirname(picked.filePath))
  const rel = path.relative(source.root, parent)
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
    throw new Error(t('Choose a location outside the OpenYak data folder.', '请导出到 OpenYak 数据目录以外的位置。'))
  const target = path.join(parent, path.basename(picked.filePath))
  const temp = path.join(parent, '.openyak-export-' + randomUUID())
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      await verify(source, chunk => handle.writeFile(chunk))
    } finally {
      await handle.close()
    }
    await rename(temp, target)
    return true
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}
