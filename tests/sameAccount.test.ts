import { describe, expect, it } from 'vitest'
import { createFolder, createItem, emptyVault, liveItems, setItemIcon, trashedItems } from '../src/core/vault'
import { matchItems } from '../src/core/autofill'
import { findSameAccountGroups, mergeSameAccountItems, previewMergedTargets } from '../src/core/sameAccount'
import { iconOfItem } from '../src/core/itemIcons'
import { T0 } from './helpers'

const ctx = (n: number) => ({ device: 'dev1', now: T0 + n * 1000 })

describe('同账号密码差异条目识别', () => {
  it('识别账号密码相同但适用网站一级域名不同的条目', () => {
    let s = emptyVault()
    s = createItem(s, { type: 'login', title: '淘宝', username: 'alice', password: 'pw1', urls: ['https://www.taobao.com'] }, ctx(1)).state
    s = createItem(s, { type: 'login', title: '天猫', username: 'alice', password: 'pw1', urls: ['https://www.tmall.com'] }, ctx(2)).state
    s = createItem(s, { type: 'login', title: '1688', username: 'alice', password: 'pw1', urls: ['https://1688.com/login'] }, ctx(3)).state
    s = createItem(s, { type: 'login', title: 'GitHub', username: 'alice', password: 'pw2', urls: ['https://github.com'] }, ctx(4)).state

    const groups = findSameAccountGroups(liveItems(s), s)
    expect(groups).toHaveLength(1)
    expect(groups[0].username).toBe('alice')
    expect(groups[0].items.map((i) => i.title)).toEqual(['淘宝', '天猫', '1688'])
    expect(groups[0].hosts).toEqual(['1688.com', 'taobao.com', 'tmall.com'])
    expect(groups[0].apps).toEqual([])
  })

  it('识别账号密码相同但适用网站与软件包名有差异的条目', () => {
    let s = emptyVault()
    s = createItem(s, { type: 'login', title: '淘宝网页', username: 'alice', password: 'pw1', urls: ['https://taobao.com'] }, ctx(1)).state
    s = createItem(s, { type: 'login', title: '淘宝 App', username: 'alice', password: 'pw1', apps: ['com.taobao.taobao'] }, ctx(2)).state
    s = createItem(s, { type: 'login', title: '天猫 App', username: 'alice', password: 'pw1', apps: ['com.tmall.wireless'] }, ctx(3)).state

    const groups = findSameAccountGroups(liveItems(s), s)
    expect(groups).toHaveLength(1)
    expect(groups[0].hosts).toEqual(['taobao.com'])
    expect(groups[0].apps).toEqual(['com.taobao.taobao', 'com.tmall.wireless'])
  })

  it('忽略网站和包名完全一致的重复、空用户名/空密码、笔记和已删除条目', () => {
    let s = emptyVault()
    // 网站和包名完全一致（www. 归一化后相同）
    s = createItem(s, { type: 'login', title: 'A1', username: 'u1', password: 'p1', urls: ['https://www.a.com'] }, ctx(1)).state
    s = createItem(s, { type: 'login', title: 'A2', username: 'u1', password: 'p1', urls: ['https://a.com/login'] }, ctx(2)).state
    // 空用户名
    s = createItem(s, { type: 'login', title: 'NoUser1', password: 'p2', urls: ['https://b.com'] }, ctx(3)).state
    s = createItem(s, { type: 'login', title: 'NoUser2', password: 'p2', urls: ['https://c.com'] }, ctx(4)).state
    // 空密码
    s = createItem(s, { type: 'login', title: 'NoPass1', username: 'u3', urls: ['https://d.com'] }, ctx(5)).state
    s = createItem(s, { type: 'login', title: 'NoPass2', username: 'u3', urls: ['https://e.com'] }, ctx(6)).state
    // 笔记
    s = createItem(s, { type: 'note', title: 'Note1', username: 'u4', password: 'p4', urls: ['https://f.com'] }, ctx(7)).state
    s = createItem(s, { type: 'note', title: 'Note2', username: 'u4', password: 'p4', urls: ['https://g.com'] }, ctx(8)).state
    // 都无网站也无包名
    s = createItem(s, { type: 'login', title: 'Empty1', username: 'u5', password: 'p5' }, ctx(9)).state
    s = createItem(s, { type: 'login', title: 'Empty2', username: 'u5', password: 'p5' }, ctx(10)).state

    expect(findSameAccountGroups(liveItems(s), s)).toEqual([])
  })

  it('用户名首尾空白忽略，密码严格区分；推荐收藏和信息更全的作为主条目', () => {
    let s = emptyVault()
    const f = createFolder(s, '购物', ctx(1))
    s = f.state
    const r1 = createItem(s, { type: 'login', title: '天猫', username: ' alice ', password: 'pw1', urls: ['https://tmall.com'] }, ctx(2))
    s = r1.state
    const r2 = createItem(s, { type: 'login', title: '淘宝', username: 'alice', password: 'pw1', urls: ['https://taobao.com'], favorite: true, folder: f.id }, ctx(3))
    s = r2.state
    // 密码不同不算一组
    s = createItem(s, { type: 'login', title: '假淘宝', username: 'alice', password: 'pw1 ', urls: ['https://fake.com'] }, ctx(4)).state

    const groups = findSameAccountGroups(liveItems(s), s)
    expect(groups).toHaveLength(1)
    expect(groups[0].suggestedKeepId).toBe(r2.id)
    expect(groups[0].items.map((i) => i.id)).toEqual([r2.id, r1.id])
  })
})

describe('同账号密码条目安全合并', () => {
  it('合并网址、包名、收藏、目录、备注、自定义字段、TOTP 和自定义图标；被合并条目进最近删除', () => {
    let s = emptyVault()
    const f = createFolder(s, '购物', ctx(1))
    s = f.state
    const r1 = createItem(
      s,
      {
        type: 'login',
        title: '淘宝',
        username: 'alice',
        password: 'pw1',
        urls: ['https://www.taobao.com'],
        apps: ['com.taobao.taobao'],
        notes: '主账号',
        fields: [{ name: '密保', value: '123', secret: true }],
      },
      ctx(2),
    )
    s = r1.state
    const r2 = createItem(
      s,
      {
        type: 'login',
        title: '天猫',
        username: 'alice',
        password: 'pw1',
        urls: ['https://tmall.com', 'https://taobao.com/'],
        apps: ['com.tmall.wireless', 'com.taobao.taobao'],
        favorite: true,
        folder: f.id,
        totp: 'JBSWY3DPEHPK3PXP',
        notes: '天猫积分账号',
        fields: [
          { name: '密保', value: '123', secret: true },
          { name: '客服电话', value: '9510211' },
        ],
      },
      ctx(3),
    )
    s = r2.state
    const r3 = createItem(
      s,
      {
        type: 'login',
        title: '1688',
        username: 'alice',
        password: 'pw1',
        urls: ['https://login.1688.com/member'],
        totp: 'DIFFERENTTOTPKEY',
      },
      ctx(4),
    )
    s = r3.state
    const fakeIcon = 'data:image/png;base64,iVBORw0KGgo='
    s = setItemIcon(s, r2.id, fakeIcon, ctx(5))

    const preview = previewMergedTargets(liveItems(s), r1.id, [r2.id, r3.id])
    expect(preview.urls).toEqual(['https://www.taobao.com', 'https://tmall.com', 'https://login.1688.com/member'])
    expect(preview.apps).toEqual(['com.taobao.taobao', 'com.tmall.wireless'])

    const res = mergeSameAccountItems(s, r1.id, [r2.id, r3.id], ctx(6))
    expect(res.merged).toBe(2)

    const live = liveItems(res.state)
    expect(live).toHaveLength(1)
    const kept = live[0]
    expect(kept.id).toBe(r1.id)
    expect(kept.urls).toEqual(['https://www.taobao.com', 'https://tmall.com', 'https://login.1688.com/member'])
    expect(kept.apps).toEqual(['com.taobao.taobao', 'com.tmall.wireless'])
    expect(kept.favorite).toBe(true)
    expect(kept.folder).toBe(f.id)
    expect(kept.totp).toBe('JBSWY3DPEHPK3PXP')
    expect(kept.fields).toEqual([
      { name: '密保', value: '123', secret: true },
      { name: '客服电话', value: '9510211' },
    ])
    expect(kept.notes).toContain('主账号')
    expect(kept.notes).toContain('[合并自 天猫]\n天猫积分账号')
    expect(kept.notes).toContain('两步验证密钥（来自 1688）：DIFFERENTTOTPKEY')
    expect(kept.history).toHaveLength(1)
    expect(iconOfItem(res.state.icons, r1.id)).toBe(fakeIcon)

    // 被合并的 2 条进最近删除（未彻底删除，可恢复）
    const trash = trashedItems(res.state)
    expect(trash.map((i) => i.id).sort()).toEqual([r2.id, r3.id].sort())

    // 合并后的单条同时能匹配全部域名和 app 包名
    expect(matchItems(live, { webDomain: 'tmall.com' }).map((i) => i.id)).toEqual([r1.id])
    expect(matchItems(live, { webDomain: '1688.com' }).map((i) => i.id)).toEqual([r1.id])
    expect(matchItems(live, { packageName: 'com.tmall.wireless' }).map((i) => i.id)).toEqual([r1.id])
    expect(findSameAccountGroups(live, res.state)).toEqual([])
  })

  it('允许只合并组内勾选的部分条目，并拒绝合并账号密码不同的条目', () => {
    let s = emptyVault()
    const r1 = createItem(s, { type: 'login', title: '淘宝', username: 'alice', password: 'pw1', urls: ['https://taobao.com'] }, ctx(1))
    s = r1.state
    const r2 = createItem(s, { type: 'login', title: '天猫', username: 'alice', password: 'pw1', urls: ['https://tmall.com'] }, ctx(2))
    s = r2.state
    const r3 = createItem(s, { type: 'login', title: '某无关网站', username: 'alice', password: 'pw1', urls: ['https://other.example'] }, ctx(3))
    s = r3.state
    const r4 = createItem(s, { type: 'login', title: '不同密码', username: 'alice', password: 'pw2', urls: ['https://x.example'] }, ctx(4))
    s = r4.state

    expect(() => mergeSameAccountItems(s, r1.id, [r4.id], ctx(5))).toThrow(/用户名和密码完全相同/)

    const res = mergeSameAccountItems(s, r1.id, [r2.id], ctx(5))
    expect(res.merged).toBe(1)
    expect(liveItems(res.state).map((i) => i.title).sort()).toEqual(['不同密码', '某无关网站', '淘宝'])
    expect(res.state.items[r1.id].urls).toEqual(['https://taobao.com', 'https://tmall.com'])
    expect(res.state.items[r3.id].deleted).toBeUndefined()
  })
})
