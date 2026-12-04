import { describe, expect, it } from 'vitest'
import { DEFAULT_GEN, estimateBits, generatePassword, randomInt, strengthLabel } from '../src/core/generator'
import { exportCsv, importCsv, parseCsv, toCsv } from '../src/core/csv'
import { expandSearchWord, initialOf, searchItems, sortItems } from '../src/core/search'
import type { Item } from '../src/core/item'
import { createFolder, createItem, deleteFolder, emptyVault, liveItems, type VaultState } from '../src/core/vault'

describe('密码生成器', () => {
  it('长度、字符种类都满足，每种至少一个', () => {
    for (let i = 0; i < 200; i++) {
      const p = generatePassword({ ...DEFAULT_GEN, length: 12 })
      expect(p).toHaveLength(12)
      expect(p).toMatch(/[a-z]/)
      expect(p).toMatch(/[A-Z]/)
      expect(p).toMatch(/\d/)
      expect(p).toMatch(/[^a-zA-Z\d]/)
      expect(p).not.toMatch(/[0Oo1lI|]/)
    }
    expect(generatePassword({ ...DEFAULT_GEN, upper: false, symbols: false, length: 30 })).toMatch(/^[a-z2-9]{30}$/)
    expect(() => generatePassword({ ...DEFAULT_GEN, lower: false, upper: false, digits: false, symbols: false })).toThrow()
  })

  it('随机下标分布均匀（粗查）', () => {
    const counts = new Array(7).fill(0)
    for (let i = 0; i < 70000; i++) counts[randomInt(7)]++
    for (const c of counts) expect(Math.abs(c - 10000)).toBeLessThan(600)
  })

  it('强度估算', () => {
    expect(strengthLabel(estimateBits('123456')).level).toBe(0)
    expect(strengthLabel(estimateBits(generatePassword())).level).toBe(3)
  })
})

describe('CSV', () => {
  it('解析引号、逗号、换行、BOM', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","line1\nline2 ""q"""\n\n')).toEqual([['a', 'b'], ['x, y', 'line1\nline2 "q"']])
    expect(parseCsv(toCsv([['a"b', ' c', 'd\ne']]))).toEqual([['a"b', ' c', 'd\ne']])
  })

  it('导入 Chrome 导出的文件', () => {
    const r = importCsv('name,url,username,password,note\ngithub.com,https://github.com/login,me,p@ss, x \n,https://www.example.com/,u2,pw2,\n,,,,\n')
    expect(r.skipped).toBe(0) // 全空的行在解析时就去掉了
    expect(r.items).toEqual([
      { type: 'login', title: 'github.com', username: 'me', password: 'p@ss', urls: ['https://github.com/login'], notes: ' x ' },
      { type: 'login', title: 'example.com', username: 'u2', password: 'pw2', urls: ['https://www.example.com/'] },
    ])
  })

  it('导入 Bitwarden 导出的文件（含收藏、文件夹、安全笔记、TOTP）', () => {
    const csv = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n'
      + '工作,1,login,邮箱,,,0,https://mail.x.com,me@x.com,secret,otpauth://totp/x?secret=ABC\n'
      + ',,note,银行卡备忘,"卡号尾号 1234",,0,,,,\n'
    const r = importCsv(csv)
    expect(r.items[0]).toEqual({ type: 'login', title: '邮箱', username: 'me@x.com', password: 'secret', urls: ['https://mail.x.com'], totp: 'otpauth://totp/x?secret=ABC', folderName: '工作', favorite: true })
    expect(r.items[1]).toEqual({ type: 'note', title: '银行卡备忘', notes: '卡号尾号 1234' })
  })

  it('导入 KeePassXC 和中文表头；认不出表头时报错', () => {
    expect(importCsv('"Group","Title","Username","Password","URL","Notes"\n"Root","QQ","123","pw","",""\n"Root/银行","招行","u","p","",""\n').items)
      .toEqual([{ type: 'login', title: 'QQ', username: '123', password: 'pw' }, { type: 'login', title: '招行', username: 'u', password: 'p', folderName: 'Root/银行' }])
    expect(importCsv('标题,用户名,密码,网址,备注\n淘宝,tb,mm,taobao.com,\n').items[0]).toMatchObject({ title: '淘宝', urls: ['taobao.com'] })
    expect(importCsv('a,b\n1,2\n').error).toMatch(/认不出/)
  })

  it('导出再导入，信息不丢', () => {
    const items = [
      { type: 'login', title: 'A', username: 'u', password: 'p,"x"', urls: ['https://a.com', 'https://b.com'], notes: 'n', totp: 'T', fields: [{ name: 'PIN', value: '0000' }], tags: ['t'] },
    ]
    const csv = exportCsv([{ ...items[0], folder: 'f1' }], (id) => (id === 'f1' ? '工作' : undefined))
    const back = importCsv(csv).items[0]
    expect(back.password).toBe('p,"x"')
    expect(back.urls).toEqual(['https://a.com'])
    expect(back.notes).toBe('n\n\n网址: https://b.com\nTOTP: T\nPIN: 0000\n目录: 工作\n标签: t')
  })
})

describe('搜索', () => {
  let s: VaultState = emptyVault()
  const add = (c: Parameters<typeof createItem>[1]) => (s = createItem(s, c, { device: 'A' }).state)
  add({ type: 'login', title: '招商银行', username: 'me', urls: ['https://cmbchina.com'] })
  add({ type: 'login', title: 'GitHub', username: 'octo', favorite: true })
  add({ type: 'note', title: 'Wi-Fi', notes: '家里 github 备用' })

  it('多个词都要命中；标题命中的排前；收藏在前', () => {
    const all = liveItems(s)
    expect(searchItems(all, '').map((i) => i.title)[0]).toBe('GitHub')
    expect(searchItems(all, 'github').map((i) => i.title)).toEqual(['GitHub', 'Wi-Fi'])
    expect(searchItems(all, 'cmb me').map((i) => i.title)).toEqual(['招商银行'])
    expect(searchItems(all, 'xyz')).toEqual([])
    expect(initialOf(' github')).toBe('G')
    expect(initialOf('招商')).toBe('招')
  })

  it('中英文常见品牌同义词搜索（含前缀），并按直接命中 > 同义词命中排序', () => {
    let v = emptyVault()
    const put = (c: Parameters<typeof createItem>[1]) => (v = createItem(v, c, { device: 'A' }).state)
    put({ type: 'login', title: 'Google 主号', username: 'main' })
    put({ type: 'login', title: '谷歌账号1', username: 'acc1' })
    put({ type: 'login', title: '谷歌账号2', username: 'acc2' })
    put({ type: 'login', title: '备用邮箱', username: 'bob@gmail.com' })
    put({ type: 'login', title: '小号', username: 'u', apps: ['com.google.android.gm'] })
    put({ type: 'login', title: '微软账户', username: 'ms' })

    const all = liveItems(v)
    // 搜 google：标题字面命中(Google 主号) > 标题同义词(谷歌账号1/2) > 其他字段字面命中(包名含 google) > 其他字段同义词(gmail)
    expect(searchItems(all, 'google').map((i) => i.title)).toEqual(['Google 主号', '谷歌账号1', '谷歌账号2', '小号', '备用邮箱'])
    // 前缀搜 goog 也能带出中文谷歌账号
    expect(searchItems(all, 'goog').map((i) => i.title)).toEqual(['Google 主号', '谷歌账号1', '谷歌账号2', '小号', '备用邮箱'])
    // 搜 谷歌 同样能找到英文 Google、gmail 和关联包名（后两条均通过同义词命中非标题字段，按拼音排序）
    expect(searchItems(all, '谷歌').map((i) => i.title)).toEqual(['谷歌账号1', '谷歌账号2', 'Google 主号', '备用邮箱', '小号'])
    // 组合词精准过滤
    expect(searchItems(all, 'google 2').map((i) => i.title)).toEqual(['谷歌账号2'])
    // 太短的前缀不误展开
    expect(expandSearchWord('g')).toEqual([])
    expect(expandSearchWord('go')).toEqual([])
  })

  it('支持按目录名与 app 包名搜索，已删除目录不命中', () => {
    let v = emptyVault()
    const f1 = createFolder(v, '银行卡', { device: 'A' })
    v = f1.state
    const f2 = createFolder(v, '废弃目录', { device: 'A' })
    v = f2.state
    v = createItem(v, { type: 'login', title: '工资卡', folder: f1.id }, { device: 'A' }).state
    v = createItem(v, { type: 'login', title: '老账号', folder: f2.id }, { device: 'A' }).state
    v = createItem(v, { type: 'login', title: '购物', apps: ['com.taobao.taobao'] }, { device: 'A' }).state
    v = deleteFolder(v, f2.id, { device: 'A' })

    const all = liveItems(v)
    expect(searchItems(all, '银行卡', v.folders).map((i) => i.title)).toEqual(['工资卡'])
    expect(searchItems(all, '废弃目录', v.folders)).toEqual([])
    expect(searchItems(all, 'taobao', v.folders).map((i) => i.title)).toEqual(['购物'])
    expect(searchItems(all, '淘宝', v.folders).map((i) => i.title)).toEqual(['购物'])
  })

  it('短缩写同义词按边界匹配，防止误命中无关条目', () => {
    let v = emptyVault()
    const put = (c: Parameters<typeof createItem>[1]) => (v = createItem(v, c, { device: 'A' }).state)
    put({ type: 'login', title: '路由器后台', username: 'admin' })
    put({ type: 'login', title: 'PHP 社区', urls: ['https://php.net'] })
    put({ type: 'login', title: '普通网站', username: '13816300000' })
    put({ type: 'login', title: 'Mi 官网', urls: ['https://mi.com'] })
    put({ type: 'login', title: 'HP 打印机', urls: ['https://hp.com'] })
    put({ type: 'login', title: '老邮箱', username: 'alice@163.com' })

    const all = liveItems(v)
    expect(searchItems(all, '小米').map((i) => i.title)).toEqual(['Mi 官网'])
    expect(searchItems(all, '惠普').map((i) => i.title)).toEqual(['HP 打印机'])
    expect(searchItems(all, '网易').map((i) => i.title)).toEqual(['老邮箱'])
  })
})

describe('列表排序方式（1.0.7）', () => {
  const it0 = (id: string, title: string, t: number, created: number, favorite = false) =>
    ({ id, type: 'login', title, created, rev: { t, c: 0, d: 'A' }, ...(favorite ? { favorite: true } : {}) }) as Item
  const items = [it0('a', '甲', 300, 10), it0('b', '乙', 100, 30), it0('c', '丙', 200, 20), it0('d', '丁', 50, 5, true)]
  const ids = (xs: Item[]) => xs.map((x) => x.id)

  it('收藏总在最前；名称、最近修改、添加时间、最近使用', () => {
    expect(ids(sortItems(items))).toEqual(['d', 'c', 'a', 'b']) // 丙 甲 乙（拼音）
    expect(ids(sortItems(items, 'modified'))).toEqual(['d', 'a', 'c', 'b'])
    expect(ids(sortItems(items, 'created'))).toEqual(['d', 'b', 'c', 'a'])
    // 没用过的排在用过的后面，按名称
    expect(ids(sortItems(items, 'used', { b: 5, a: 9 }))).toEqual(['d', 'a', 'b', 'c'])
  })
})
