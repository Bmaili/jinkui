/**
 * 搜索（规格 5.5）：按空格分词，每个词都要在标题、用户名、网址、关联 app 包名、所在目录名、备注、标签、
 * 自定义字段名里出现（不区分大小写）。
 *
 * 支持内置的离线中英文常见服务/品牌同义词（例如搜 google 也能找到标题叫“谷歌账号1”或邮箱为 gmail 的条目；
 * 搜 招行 也能找到 cmbchina.com），不联网、零依赖。
 * 短英文同义词（≤3 位，如 mi / hp / jd）做非字母边界匹配，避免把 admin 误命中成小米、php 误命中成惠普。
 */
import { folderOf, type Folders } from './folders'
import type { Item } from './item'

/** 常见中英文品牌/服务同义词组（全小写）。避免放入单字母或过于宽泛的通用词 */
const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  // 国际科技与常用服务
  ['google', '谷歌', 'gmail'],
  ['youtube', '油管', 'ytb'],
  ['microsoft', '微软', 'outlook', 'hotmail', 'onedrive'],
  ['office', 'office365', 'm365', '微软办公'],
  ['apple', '苹果', 'icloud', 'appleid'],
  ['amazon', '亚马逊'],
  ['aws', '亚马逊云'],
  ['openai', 'chatgpt', 'gpt'],
  ['claude', 'anthropic'],
  ['twitter', '推特'],
  ['telegram', '电报', '纸飞机', 'tg'],
  ['facebook', '脸书', 'fb'],
  ['instagram', 'ins'],
  ['linkedin', '领英'],
  ['discord', 'dc'],
  ['spotify', '声田'],
  ['netflix', '奈飞', '网飞'],
  ['steam', '蒸汽'],
  ['playstation', 'psn', '索尼', 'sony'],
  ['nintendo', '任天堂', 'switch', 'ns'],
  ['xbox', '微软游戏'],
  ['blizzard', '暴雪', 'battlenet', '战网'],
  ['ubisoft', '育碧', 'uplay'],
  ['paypal', '贝宝'],
  ['cloudflare', 'cf'],
  ['jetbrains', 'jb'],
  ['oracle', '甲骨文'],
  ['nvidia', '英伟达'],
  ['intel', '英特尔'],
  ['samsung', '三星'],
  ['lenovo', '联想'],
  ['dell', '戴尔'],
  ['hp', '惠普'],
  ['asus', '华硕'],
  ['synology', '群晖'],

  // 国内互联网、应用与硬件
  ['wechat', 'weixin', '微信', 'wx'],
  ['qq', '腾讯', 'tencent', 'tim'],
  ['alipay', '支付宝', 'zfb'],
  ['taobao', '淘宝', 'tb'],
  ['tmall', '天猫'],
  ['alibaba', '阿里', '阿里巴巴', '1688'],
  ['aliyun', '阿里云'],
  ['jd', 'jingdong', '京东'],
  ['pinduoduo', 'pdd', '拼多多'],
  ['baidu', '百度'],
  ['netease', '网易', '163'],
  ['bilibili', 'b站', '哔哩哔哩', 'bili'],
  ['douyin', '抖音', 'tiktok'],
  ['bytedance', '字节', '字节跳动'],
  ['feishu', 'lark', '飞书'],
  ['xiaohongshu', 'xhs', '小红书'],
  ['zhihu', '知乎'],
  ['weibo', '微博', 'sina', '新浪'],
  ['douban', '豆瓣'],
  ['meituan', '美团'],
  ['eleme', '饿了么'],
  ['didi', '滴滴'],
  ['ctrip', '携程'],
  ['fliggy', '飞猪'],
  ['qunar', '去哪儿'],
  ['12306', '铁路', '火车票'],
  ['huawei', '华为'],
  ['honor', '荣耀'],
  ['xiaomi', '小米', 'mi', 'miui', '红米', 'redmi'],
  ['oppo', '一加', 'oneplus', '欢太'],
  ['vivo', 'iqoo'],
  ['dingtalk', '钉钉'],
  ['wecom', '企业微信', '企微'],
  ['wps', '金山', 'kingsoft'],
  ['youdao', '有道'],
  ['quark', '夸克'],
  ['xunlei', '迅雷'],
  ['iqiyi', '爱奇艺'],
  ['youku', '优酷'],
  ['mgtv', '芒果', '芒果tv'],
  ['kuaishou', '快手', 'ks'],
  ['xianyu', '闲鱼'],
  ['dewu', '得物'],
  ['gaode', 'amap', '高德'],
  ['cainiao', '菜鸟'],
  ['sf', '顺丰'],
  ['mihoyo', '米哈游', 'hoyoverse', '原神', 'genshin'],
  ['deepseek', '深度求索'],
  ['doubao', '豆包'],
  ['kimi', '月之暗面', 'moonshot'],
  ['qwen', '通义', '千问'],
  ['gitee', '码云'],
  ['chsi', '学信网'],
  ['12123', '交管', '交管12123'],

  // 运营商
  ['cmcc', '中国移动', '移动', '10086'],
  ['unicom', '中国联通', '联通', '10010'],
  ['telecom', '中国电信', '电信', '10000'],

  // 常见国内银行
  ['icbc', '工行', '工商银行', '中国工商银行'],
  ['ccb', '建行', '建设银行', '中国建设银行'],
  ['abc', '农行', '农业银行', '中国农业银行'],
  ['boc', '中行', '中国银行'],
  ['cmb', 'cmbchina', '招行', '招商银行'],
  ['bocom', 'bankcomm', '交行', '交通银行'],
  ['psbc', '邮储', '邮政银行', '邮政储蓄银行'],
  ['spdb', '浦发', '浦发银行'],
  ['citic', '中信', '中信银行'],
  ['cmbc', '民生', '民生银行'],
  ['cib', '兴业', '兴业银行'],
  ['ceb', '光大', '光大银行'],
  ['pingan', '平安', '平安银行'],
  ['cgb', '广发', '广发银行'],
  ['hxb', '华夏', '华夏银行'],
  ['unionpay', '银联', '云闪付'],
]

const ASCII_WORD = /^[a-z0-9]+$/
const SHORT_ALPHA = /^[a-z]{1,3}$/
const SHORT_DIGIT = /^[0-9]{1,3}$/
const shortRegexCache = new Map<string, RegExp>()

function shortRegex(alias: string, cls: string): RegExp {
  let re = shortRegexCache.get(alias)
  if (!re) {
    re = new RegExp(`(?:^|[^${cls}])${alias}(?:$|[^${cls}])`)
    shortRegexCache.set(alias, re)
  }
  return re
}

function matchAlias(text: string, alias: string): boolean {
  if (SHORT_ALPHA.test(alias)) return shortRegex(alias, 'a-z').test(text)
  if (SHORT_DIGIT.test(alias)) return shortRegex(alias, '0-9').test(text)
  return text.includes(alias)
}

/** 展开单个搜索词的同义词（不含原词本身）。短词只认精确词，较长词允许前缀触发 */
export function expandSearchWord(raw: string): string[] {
  const w = raw.trim().toLowerCase()
  if (!w) return []
  const ascii = ASCII_WORD.test(w)
  const allowPrefix = ascii ? w.length >= 3 : w.length >= 2
  const out = new Set<string>()
  for (const group of SYNONYM_GROUPS) {
    const hit = group.some((t) => t === w || (allowPrefix && t.startsWith(w)))
    if (!hit) continue
    for (const t of group) if (t !== w) out.add(t)
  }
  return [...out]
}

interface ParsedWord {
  literal: string
  aliases: string[]
}

const hay = (it: Item, folders?: Folders) => {
  const dir = folderOf(folders, it.folder)?.name ?? ''
  const apps = Array.isArray(it.apps) ? (it.apps as string[]) : []
  return [it.title, it.username ?? '', ...(it.urls ?? []), ...apps, dir, it.notes ?? '', ...(it.tags ?? []), ...(it.fields ?? []).map((f) => f.name)]
    .join('\n')
    .toLowerCase()
}

/**
 * 命中等级（0 表示不命中）：
 * 4 = 所有词都直接字面命中标题
 * 3 = 所有词都命中标题（含同义词）
 * 2 = 所有词都直接字面命中条目信息
 * 1 = 通过同义词命中条目信息
 */
function matchRank(it: Item, words: readonly ParsedWord[], folders?: Folders): number {
  const h = hay(it, folders)
  let literalAll = true
  for (const w of words) {
    if (h.includes(w.literal)) continue
    if (w.aliases.some((a) => matchAlias(h, a))) {
      literalAll = false
      continue
    }
    return 0
  }
  const t = it.title.toLowerCase()
  if (words.every((w) => t.includes(w.literal))) return 4
  if (words.every((w) => t.includes(w.literal) || w.aliases.some((a) => matchAlias(t, a)))) return 3
  return literalAll ? 2 : 1
}

export function searchItems(items: Item[], q: string, folders?: Folders): Item[] {
  const words = q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((literal): ParsedWord => ({ literal, aliases: expandSearchWord(literal) }))
  if (!words.length) return sortItems(items)
  const ranked = new Map<string, number>()
  const hits: Item[] = []
  for (const it of items) {
    const r = matchRank(it, words, folders)
    if (r > 0) {
      ranked.set(it.id, r)
      hits.push(it)
    }
  }
  return sortItems(hits).sort((a, b) => (ranked.get(b.id) ?? 0) - (ranked.get(a.id) ?? 0))
}

/** 列表的排序方式（1.0.7 起每个目录各自选，只存在本机） */
export type SortMode = 'name' | 'used' | 'modified' | 'created'
export const SORT_MODES: { mode: SortMode; label: string; hint: string }[] = [
  { mode: 'name', label: '名称', hint: '按标题，中文按拼音' },
  { mode: 'used', label: '最近使用', hint: '最近打开过、自动填充过的在前' },
  { mode: 'modified', label: '最近修改', hint: '最近改过的在前（包括别的设备上改的）' },
  { mode: 'created', label: '添加时间', hint: '最新添加的在前' },
]
export const isSortMode = (m: unknown): m is SortMode => SORT_MODES.some((x) => x.mode === m)

/**
 * 收藏总在最前，其余按排序方式；时间相同（或从没用过）的按标题。
 * used：条目ID → 最近使用的时间（本机记录）
 */
export function sortItems(items: Item[], mode: SortMode = 'name', used: Record<string, number> = {}): Item[] {
  const key = (it: Item): number =>
    mode === 'used' ? used[it.id] ?? 0 : mode === 'modified' ? it.rev?.t ?? 0 : mode === 'created' ? it.created ?? 0 : 0
  return [...items].sort(
    (a, b) => Number(!!b.favorite) - Number(!!a.favorite) || key(b) - key(a) || a.title.localeCompare(b.title, 'zh-CN'),
  )
}

/** 列表里头像显示的字：标题第一个字（英文大写） */
export function initialOf(title: string): string {
  const c = [...title.trim()][0] ?? '?'
  return c.toUpperCase()
}
