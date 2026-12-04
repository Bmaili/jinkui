/**
 * 电脑端扩展的核心（extension/src/service.ts）：加入、解锁、后台被停掉后恢复、闲置上锁、登录后保存、和手机互相同步。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createKeys } from '../src/core/crypto'
import { MemoryRemote, RemoteError } from '../src/core/sync/remote'
import { initRemote, makeJoinCode } from '../src/core/sync/setup'
import { MASTER_EVERY_DAYS, PATTERN_MAX_FAILS, PatternUnlockError, unlockSharePath } from '../src/core/pattern'
import { findSameAccountGroups } from '../src/core/sameAccount'
import { VaultService, PENDING_TTL_MS, type Kv } from '../extension/src/service'
import { PASS, T0, TestDevice, WF } from './helpers'

class MemKv implements Kv {
  m = new Map<string, string>()
  async get(k: string) {
    return this.m.get(k) ?? null
  }
  async set(k: string, v: string) {
    this.m.set(k, v)
  }
  async remove(k: string) {
    this.m.delete(k)
  }
}

const BACKEND = { type: 'github', github: { owner: 'me', repo: 'jinkui-data', token: 'github_pat_test', branch: 'main', prefix: '' } }

let remote: MemoryRemote
let phone: TestDevice
let code: string
let local: MemKv
let session: MemKv
let clock: number

beforeEach(async () => {
  remote = new MemoryRemote()
  const keys = await createKeys(PASS, WF)
  await initRemote(remote, keys)
  phone = new TestDevice({ id: 'phone', name: '手机' }, keys)
  phone.add({ type: 'login', title: 'GitHub', username: 'me', password: 'gh-pass', urls: ['https://github.com/login'] })
  phone.add({ type: 'login', title: '淘宝', username: 'tb', password: 'tb-pass', urls: ['https://www.taobao.com'] })
  await phone.sync(remote)
  code = await makeJoinCode(BACKEND, PASS, WF)
  local = new MemKv()
  session = new MemKv()
  clock = T0 + 86_400_000
})

const make = () => new VaultService(local, session, { now: () => clock, remote: () => remote, workFactor: WF })

async function joined() {
  const s = make()
  await s.join(code, PASS, '办公室电脑')
  await s.syncNow()
  return s
}

describe('扩展：加入与解锁', () => {
  it('用加入码 + 主密码加入，拉到手机上的条目，并上传自己的设备文件', async () => {
    const s = await joined()
    expect(s.phase).toBe('unlocked')
    expect(s.items().map((i) => i.title).sort()).toEqual(['GitHub', '淘宝'])
    expect([...remote.files.keys()].filter((p) => p.startsWith('devices/'))).toHaveLength(2)
    expect(s.sync.devices.map((d) => d.name).sort()).toEqual(['办公室电脑', '手机'])
  })

  it('主密码不对：加入码解不开', async () => {
    await expect(make().join(code, 'wrong-password-123', '电脑')).rejects.toThrow(/主密码不对/)
  })

  it('本地只有密文：存储里找不到任何条目内容和保险库密钥', async () => {
    await joined()
    const all = [...local.m.values()].join('\n')
    expect(all).not.toContain('gh-pass')
    expect(all).not.toContain('AGE-SECRET-KEY')
  })

  it('后台被停掉后醒来：从内存里的会话恢复成解锁状态；关掉浏览器（会话清空）后要主密码', async () => {
    await joined()
    const again = make()
    await again.ready()
    expect(again.phase).toBe('unlocked')
    expect(again.items()).toHaveLength(2)

    session.m.clear() // 关掉了 Chrome
    const fresh = make()
    await fresh.ready()
    expect(fresh.phase).toBe('locked')
    await expect(fresh.unlock('wrong-password-123')).rejects.toThrow(/主密码不对/)
    await fresh.unlock(PASS)
    expect(fresh.items()).toHaveLength(2)
  })

  it('闲置超过设定时间上锁；用过一次就重新计时；设成 0 只在关掉浏览器时上锁', async () => {
    const s = await joined()
    clock += 3 * 3600_000
    await s.touch()
    clock += 3 * 3600_000
    expect(await s.checkIdle()).toBe(false)
    clock += 2 * 3600_000
    expect(await s.checkIdle()).toBe(true)
    expect(s.phase).toBe('locked')
    expect(await session.get('identity')).toBeNull()

    await s.unlock(PASS)
    await s.savePrefs({ idleMin: 0 })
    clock += 100 * 3600_000
    expect(await s.checkIdle()).toBe(false)
  })

  it('后台醒来时已经闲置太久：直接上锁', async () => {
    await joined()
    clock += 5 * 3600_000
    const again = make()
    await again.ready()
    expect(again.phase).toBe('locked')
  })

  it('抹掉本机数据：回到加入前，云端不动', async () => {
    const s = await joined()
    const files = remote.files.size
    await s.wipe()
    expect(s.phase).toBe('setup')
    expect([...local.m.keys()]).toEqual([])
    expect(remote.files.size).toBe(files)
  })
})

describe('扩展：登录后保存', () => {
  it('已经保存过一模一样的：不打扰', async () => {
    const s = await joined()
    expect(await s.capture(7, { url: 'https://github.com/session', username: 'me', password: 'gh-pass' })).toBe('saved-already')
    expect(await s.pendingFor(7)).toBeNull()
  })

  it('同一网站同一用户名、密码变了：默认更新那一条，旧密码进历史，同步到手机', async () => {
    const s = await joined()
    expect(await s.capture(7, { url: 'https://github.com/session', username: 'me', password: 'new-pass' })).toBe('pending')
    const p = await s.pendingFor(7)
    expect(p?.updateTitle).toBe('GitHub')
    const id = await s.savePending(7, 'update')
    await s.syncNow()
    expect(s.item(id)?.password).toBe('new-pass')
    expect(s.item(id)?.history?.[0].password).toBe('gh-pass')
    await phone.sync(remote)
    expect(phone.state.items[id].password).toBe('new-pass')
    expect(await s.pendingFor(7)).toBeNull()
  })

  it('新网站：新建一条，标题取主域名', async () => {
    const s = await joined()
    await s.capture(3, { url: 'https://login.example.com/x?y=1', username: 'alice', password: 'pw-1' })
    expect((await s.pendingFor(3))?.updateId).toBeUndefined()
    const id = await s.savePending(3, 'new')
    expect(s.item(id)).toMatchObject({ title: 'example.com', username: 'alice', password: 'pw-1', urls: ['https://login.example.com'] })
  })

  it('上锁时也记下来，解锁后再决定；只在内存里，10 分钟过期；不是网页的不记', async () => {
    const s = await joined()
    await s.lock()
    expect(await s.capture(5, { url: 'https://github.com/session', username: 'me', password: 'pw-2' })).toBe('pending')
    expect(await s.capture(5, { url: 'chrome://settings', username: 'x', password: 'y' })).toBe('ignored')
    await s.unlock(PASS)
    expect((await s.pendingFor(5))?.updateTitle).toBe('GitHub')
    expect([...local.m.values()].join('')).not.toContain('pw-2')
    clock += PENDING_TTL_MS + 1
    expect(await s.pendingFor(5)).toBeNull()
  })

  it('上锁时清掉待保存的登录', async () => {
    const s = await joined()
    await s.capture(5, { url: 'https://github.com/session', username: 'me', password: 'pw-2' })
    await s.lock()
    await s.unlock(PASS)
    expect(await s.pendingFor(5)).toBeNull()
  })
})

describe('扩展：推荐', () => {
  it('按当前网页的域名推荐；非网页不推荐', async () => {
    const s = await joined()
    expect(s.suggest('https://github.com/login').map((i) => i.title)).toEqual(['GitHub'])
    expect(s.suggest('https://buy.taobao.com/x').map((i) => i.title)).toEqual(['淘宝'])
    expect(s.suggest('chrome://extensions')).toEqual([])
  })
})

describe('扩展：图案解锁', () => {
  const L = [0, 3, 6, 7, 8]
  const WRONG = [0, 1, 2, 5, 8]
  const DAY = 86_400_000

  it('开启图案解锁、预取云端密钥、画错计数、画对解开，本地不存明文密钥', async () => {
    const s = await joined()
    await expect(s.enablePattern('wrong-pass', L)).rejects.toThrow(/主密码不对/)
    await s.enablePattern(PASS, L)

    expect(remote.files.has(unlockSharePath(s.prefs.deviceId))).toBe(true)
    expect(await s.patternInfo()).toEqual({ on: true, due: false, daysLeft: MASTER_EVERY_DAYS })
    // 本地存储里依然找不到明文密码和保险库私钥
    const dump = [...local.m.values()].join('\n')
    expect(dump).not.toContain('gh-pass')
    expect(dump).not.toContain('AGE-SECRET-KEY')

    // 上锁并模拟 service worker 重启
    await s.lock()
    const fresh = make()
    await fresh.ready()
    expect(fresh.phase).toBe('locked')
    expect(await fresh.preparePattern()).toEqual({ ok: true })

    // 画错 1 次
    const err = (await fresh.unlockWithPattern(WRONG).catch((e: unknown) => e)) as PatternUnlockError
    expect(err).toBeInstanceOf(PatternUnlockError)
    expect(err.reason).toBe('wrong')
    expect(err.remaining).toBe(PATTERN_MAX_FAILS - 1)

    // 画对解开
    await fresh.unlockWithPattern(L)
    expect(fresh.phase).toBe('unlocked')
    expect(fresh.items()).toHaveLength(2)
  })

  it('连续画错 5 次自动作废，只能用主密码', async () => {
    const s = await joined()
    await s.enablePattern(PASS, L)
    await s.lock()
    for (let i = 0; i < PATTERN_MAX_FAILS - 1; i++) {
      const e = (await s.unlockWithPattern(WRONG).catch((x: unknown) => x)) as PatternUnlockError
      expect(e.reason).toBe('wrong')
    }
    const last = (await s.unlockWithPattern(WRONG).catch((x: unknown) => x)) as PatternUnlockError
    expect(last.reason).toBe('locked-out')
    expect((await s.patternInfo()).on).toBe(false)
    await s.unlock(PASS)
    expect(s.phase).toBe('unlocked')
  })

  it('超过 30 天到期要求主密码；用主密码解锁后自动续期；断网不算画错', async () => {
    const s = await joined()
    await s.enablePattern(PASS, L)
    await s.lock()

    // 断网
    remote.failOn = () => new RemoteError('断网了')
    expect((await s.preparePattern())).toMatchObject({ ok: false, reason: 'offline' })
    remote.failOn = null

    // 超过 30 天
    clock += (MASTER_EVERY_DAYS + 1) * DAY
    expect(await s.patternInfo()).toEqual({ on: true, due: true, daysLeft: 0 })
    expect(await s.preparePattern()).toMatchObject({ ok: false, reason: 'expired' })

    // 主密码解锁续期
    await s.unlock(PASS)
    expect(await s.patternInfo()).toEqual({ on: true, due: false, daysLeft: MASTER_EVERY_DAYS })
    await s.lock()
    await s.unlockWithPattern(L)
    expect(s.phase).toBe('unlocked')
  })

  it('手机作废云端密钥后：锁屏直接作废，解锁态同步也检测到并关闭本机图案', async () => {
    const s = await joined()
    await s.enablePattern(PASS, L)
    const sharePath = unlockSharePath(s.prefs.deviceId)
    clock += 1000
    await remote.remove(sharePath)

    // 已解锁态同步检测到云端密钥没了
    await s.syncNow()
    expect((await s.patternInfo()).on).toBe(false)
    expect(s.consumePatternRevoked()).toBe(true)
    expect(s.consumePatternRevoked()).toBe(false)

    // 重新开启后上锁，再由另一台设备作废
    await s.enablePattern(PASS, L)
    await s.lock()
    await remote.remove(sharePath)
    expect(await s.preparePattern()).toMatchObject({ ok: false, reason: 'revoked' })
    expect((await s.patternInfo()).on).toBe(false)
  })

  it('关闭图案解锁会删掉云端密钥和本机数据；抹掉本机数据清空全部本地键', async () => {
    const s = await joined()
    await s.enablePattern(PASS, L)
    const sharePath = unlockSharePath(s.prefs.deviceId)
    await s.disablePattern()
    expect(remote.files.has(sharePath)).toBe(false)
    expect((await s.patternInfo()).on).toBe(false)

    await s.enablePattern(PASS, L)
    await s.wipe()
    expect([...local.m.keys()]).toEqual([])
  })
})

describe('扩展：识别并合并同账号密码差异条目', () => {
  it('合并同账号同密码但网址和包名不同的条目，并同步回手机', async () => {
    phone.add({ type: 'login', title: '天猫', username: 'tb', password: 'tb-pass', urls: ['https://www.tmall.com'], apps: ['com.tmall.wireless'] })
    await phone.sync(remote)

    const s = await joined()
    const groups = findSameAccountGroups(s.items(), s.vault)
    expect(groups).toHaveLength(1)
    expect(groups[0].hosts).toEqual(['taobao.com', 'tmall.com'])
    expect(groups[0].apps).toEqual(['com.tmall.wireless'])

    const keep = groups[0].items.find((i) => i.title === '淘宝')!
    const other = groups[0].items.find((i) => i.title === '天猫')!
    const merged = await s.mergeSameAccount(keep.id, [other.id])
    expect(merged).toBe(1)
    await s.syncNow()

    expect(findSameAccountGroups(s.items(), s.vault)).toEqual([])
    expect(s.suggest('https://tmall.com').map((i) => i.id)).toEqual([keep.id])
    expect(s.item(keep.id)?.apps).toEqual(['com.tmall.wireless'])

    await phone.sync(remote)
    expect(phone.state.items[keep.id].urls).toEqual(['https://www.taobao.com', 'https://www.tmall.com'])
    expect(phone.state.items[keep.id].apps).toEqual(['com.tmall.wireless'])
    expect(phone.state.items[other.id].deleted).toBe(true)
  })
})
