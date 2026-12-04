/**
 * 识别“账号与密码一模一样、但适用的网站或软件包名有差异”的条目，并提供安全合并。
 *
 * 典型场景：同一家公司不同一级域名（如 taobao.com / tmall.com、microsoft.com / live.com），
 * 或同一账号的网页版与手机 app 分别存成了多条。金匮的条目原生支持多个 urls 和多个 apps，
 * 合并成一条后，手机自动填充和电脑扩展都能跨域名/包名匹配，改密码也只需改一次。
 *
 * 安全原则：
 * - 绝不自动静默合并（用户也可能在两个无关网站复用了相同密码），只识别分组，由用户确认合并。
 * - 合并零丢数据：汇总去重后的 urls、apps、自定义字段，保留备注与 TOTP（冲突时写入备注），
 *   主条目更新（旧版进历史），被合并的其余条目移入“最近删除”（180 天内可恢复）。
 */
import { hostOf } from './autofill'
import { folderOf } from './folders'
import type { CustomField, Item, ItemContent } from './item'
import { iconOfItem, type ItemIcons } from './itemIcons'
import { deleteItem, setItemIcon, updateItem, type EditCtx, type VaultState } from './vault'

export interface SameAccountGroup {
  /** 分组稳定标识（来自按序排列的成员 ID） */
  key: string
  /** 相同的用户名（去首尾空白） */
  username: string
  /** 组内条目（按推荐保留顺序排列，第一条为默认主条目） */
  items: Item[]
  /** 默认推荐保留的主条目 ID */
  suggestedKeepId: string
  /** 组内涉及的全部不同网站（归一化主机名或原文） */
  hosts: string[]
  /** 组内涉及的全部不同软件包名 */
  apps: string[]
}

export interface MergeSummary {
  urls: string[]
  apps: string[]
}

/** 归一化网站标识：优先用去 www 的主机名，解析不出网址时退回小写原文 */
export function siteKeyOf(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  return hostOf(trimmed) || trimmed.toLowerCase()
}

/** 提取条目的网站标识列表（去重、排序） */
export function itemSites(it: Item): string[] {
  const set = new Set<string>()
  for (const u of it.urls ?? []) {
    const k = siteKeyOf(u)
    if (k) set.add(k)
  }
  return [...set].sort()
}

/** 提取条目的软件包名列表（去重、排序） */
export function itemApps(it: Item): string[] {
  if (!Array.isArray(it.apps)) return []
  const set = new Set<string>()
  for (const a of it.apps) {
    if (typeof a === 'string' && a.trim()) set.add(a.trim())
  }
  return [...set].sort()
}

const targetSignature = (it: Item) => JSON.stringify([itemSites(it), itemApps(it)])

/** 推荐保留主条目的排序分：收藏 > 有自定义图标 > 有有效目录 > 字段完整度 */
function keepScore(it: Item, vault?: Pick<VaultState, 'folders' | 'icons'>): number {
  let s = 0
  if (it.favorite) s += 1000
  if (vault?.icons && iconOfItem(vault.icons, it.id)) s += 200
  if (vault?.folders ? folderOf(vault.folders, it.folder) : it.folder) s += 100
  s += Math.min((it.urls?.length ?? 0) * 10, 50)
  s += Math.min(itemApps(it).length * 10, 50)
  if (it.totp) s += 30
  if (it.notes?.trim()) s += 20
  if (it.fields?.length) s += Math.min(it.fields.length * 5, 25)
  return s
}

/**
 * 扫描条目列表，找出“账号和密码完全一致，且适用网站或软件包名有差异”的分组。
 * 只检查未删除、非笔记、用户名和密码均非空的条目。
 */
export function findSameAccountGroups(
  items: readonly Item[],
  meta?: Pick<VaultState, 'folders' | 'icons'>,
): SameAccountGroup[] {
  const buckets = new Map<string, { username: string; items: Item[] }>()
  for (const it of items) {
    if (it.deleted || it.purged || it.type === 'note') continue
    const user = (it.username ?? '').trim()
    const pass = it.password ?? ''
    if (!user || !pass) continue
    const k = `${user}\0${pass}`
    let g = buckets.get(k)
    if (!g) {
      g = { username: user, items: [] }
      buckets.set(k, g)
    }
    g.items.push(it)
  }

  const out: SameAccountGroup[] = []
  for (const { username, items: list } of buckets.values()) {
    if (list.length < 2) continue
    const sigs = new Set(list.map(targetSignature))
    // 只有适用网站或软件包名存在差异的分组才纳入（排除网站和包名完全相同的纯重复/空目标）
    if (sigs.size < 2) continue

    const sorted = [...list].sort(
      (a, b) =>
        keepScore(b, meta) - keepScore(a, meta)
        || a.created - b.created
        || a.title.localeCompare(b.title, 'zh-CN')
        || a.id.localeCompare(b.id),
    )
    const hosts = [...new Set(sorted.flatMap(itemSites))].sort()
    const apps = [...new Set(sorted.flatMap(itemApps))].sort()
    out.push({
      key: [...sorted].map((i) => i.id).sort().join(','),
      username,
      items: sorted,
      suggestedKeepId: sorted[0].id,
      hosts,
      apps,
    })
  }

  return out.sort((a, b) => b.items.length - a.items.length || a.items[0].title.localeCompare(b.items[0].title, 'zh-CN'))
}

/** 用于网址去重的规范化键：同主机且都无实质路径（如 https://www.a.com 与 https://a.com/）视为同一个 */
function urlDedupKey(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`)
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    const port = u.port ? `:${u.port}` : ''
    const path = u.pathname.replace(/\/+$/, '')
    return `${host}${port}${path}${u.search}`
  } catch {
    return s.toLowerCase()
  }
}

function mergeUrls(list: readonly Item[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const it of list) {
    for (const raw of it.urls ?? []) {
      const s = raw.trim()
      if (!s) continue
      const k = urlDedupKey(s)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(s)
    }
  }
  return out
}

function mergeApps(list: readonly Item[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const it of list) {
    for (const a of itemApps(it)) {
      if (seen.has(a)) continue
      seen.add(a)
      out.push(a)
    }
  }
  return out
}

function mergeFields(list: readonly Item[]): CustomField[] {
  const out: CustomField[] = []
  const seen = new Set<string>()
  for (const it of list) {
    for (const f of Array.isArray(it.fields) ? it.fields : []) {
      const k = JSON.stringify([f.name, f.value, !!f.secret])
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ ...f })
    }
  }
  return out
}

/** 预览合并后的网址和包名集合（按主条目优先顺序） */
export function previewMergedTargets(items: readonly Item[], keepId: string, mergeIds: readonly string[]): MergeSummary {
  const byId = new Map(items.map((i) => [i.id, i]))
  const keep = byId.get(keepId)
  if (!keep) return { urls: [], apps: [] }
  const ordered = [keep, ...mergeIds.filter((id) => id !== keepId).map((id) => byId.get(id)).filter((i): i is Item => !!i)]
  return { urls: mergeUrls(ordered), apps: mergeApps(ordered) }
}

/**
 * 将多个同账号同密码条目合并到指定主条目中（纯函数）：
 * - 汇总去重后的 urls、apps、自定义字段
 * - 收藏、目录、图标、TOTP、备注均不丢失
 * - 被合并的其余条目移入“最近删除”（可恢复）
 */
export function mergeSameAccountItems(
  state: VaultState,
  keepId: string,
  mergeIds: readonly string[],
  ctx: EditCtx,
): { state: VaultState; merged: number } {
  const keep = state.items[keepId]
  if (!keep || keep.deleted || keep.purged) throw new Error('要保留的条目不存在')
  const keepUser = (keep.username ?? '').trim()
  const keepPass = keep.password ?? ''
  if (!keepUser || !keepPass) throw new Error('只有用户名和密码都不为空的条目才能合并')

  const others: Item[] = []
  const seenIds = new Set<string>([keepId])
  for (const id of mergeIds) {
    if (seenIds.has(id)) continue
    seenIds.add(id)
    const it = state.items[id]
    if (!it || it.deleted || it.purged) continue
    if (it.type === 'note' || (it.username ?? '').trim() !== keepUser || (it.password ?? '') !== keepPass) {
      throw new Error('只能合并用户名和密码完全相同的登录条目')
    }
    others.push(it)
  }
  if (!others.length) return { state, merged: 0 }

  const ordered = [keep, ...others]
  const urls = mergeUrls(ordered)
  const apps = mergeApps(ordered)
  const fields = mergeFields(ordered)
  const favorite = ordered.some((i) => i.favorite) ? true : undefined
  const folder =
    (folderOf(state.folders, keep.folder)?.id ?? (keep.folder && !state.folders ? keep.folder : undefined))
    ?? others.map((i) => folderOf(state.folders, i.folder)?.id ?? (i.folder && !state.folders ? i.folder : undefined)).find(Boolean)

  // TOTP：主条目没有时继承第一条有的；若其他条目有不同的 TOTP，附到备注防止丢失
  let totp = keep.totp?.trim() || undefined
  const extraNotes: string[] = []
  const baseNote = keep.notes?.trim() ?? ''
  const seenNotes = new Set<string>(baseNote ? [baseNote] : [])

  for (const it of others) {
    const t = it.totp?.trim()
    if (t) {
      if (!totp) totp = t
      else if (t !== totp) {
        const line = `两步验证密钥（来自 ${it.title}）：${t}`
        if (!seenNotes.has(line)) {
          seenNotes.add(line)
          extraNotes.push(line)
        }
      }
    }
    const n = it.notes?.trim()
    if (n && !seenNotes.has(n)) {
      seenNotes.add(n)
      extraNotes.push(`[合并自 ${it.title}]\n${n}`)
    }
  }
  const notes = [keep.notes?.trim() ? keep.notes : '', ...extraNotes].filter(Boolean).join('\n\n') || undefined

  const patch: Partial<ItemContent> = {
    urls: urls.length ? urls : undefined,
    apps: apps.length ? apps : undefined,
    fields: fields.length ? fields : undefined,
    favorite,
    folder,
    totp,
    notes,
  }

  let next = updateItem(state, keepId, patch, ctx)

  // 若主条目没有自定义图标，继承第一个有自定义图标的被合并条目
  const icons: ItemIcons | undefined = state.icons
  if (icons && !iconOfItem(icons, keepId)) {
    const inherited = others.map((i) => iconOfItem(icons, i.id)).find(Boolean)
    if (inherited) next = setItemIcon(next, keepId, inherited, ctx)
  }

  for (const it of others) {
    next = deleteItem(next, it.id, ctx)
  }
  return { state: next, merged: others.length }
}
