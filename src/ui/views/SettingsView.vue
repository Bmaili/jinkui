<script setup lang="ts">
/** 设置：同步、安全、数据、本机、关于 */
import { computed, onActivated, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { autofill } from '../../platform/autofill'
import Icon from '../components/Icon.vue'
import Switch from '../components/Switch.vue'
import PatternSetup from '../components/PatternSetup.vue'
import {
  app, backendTitle, disableBio, disablePattern, enableBio, expectExternal, importItems, lock, refreshPattern, renameDevice, setSiteIcons, toast, vault, verifyPassphrase, wipeDevice,
} from '../../store'
import { prefs } from '../../prefs'
import { BIO_REASON } from '../../platform/vaultKey'
import { importCsv } from '../../core/csv'
import { liveItems, trashedItems } from '../../core/vault'
import { findSameAccountGroups } from '../../core/sameAccount'
import { exportBackupFile, exportCsvFile } from '../../exporter'
import { ask, promptText } from '../dialog'
import { timeAgo } from '../format'
import { showBadge } from '../../updateService'

const router = useRouter()
const fileInput = ref<HTMLInputElement | null>(null)
const busy = ref('')
const trashCount = computed(() => trashedItems(vault.value).length)
const sameCount = computed(() => findSameAccountGroups(liveItems(vault.value), vault.value).length)
const autofillSub = ref('')
async function refreshAutofill() {
  const s = await autofill.status()
  autofillSub.value = s.enabled ? '已开启' : s.supported ? '未开启：点这里看怎么设置' : '只在安卓 8 以上的手机上可用'
}
onMounted(refreshAutofill)
onActivated(() => {
  void refreshAutofill()
  void refreshPattern()
})

const LOCK_OPTS = [[0, '立即'], [30, '30 秒'], [60, '1 分钟'], [300, '5 分钟'], [900, '15 分钟'], [3600, '1 小时'], [14400, '4 小时']] as const
/** 1 小时起算“保持解锁”：首页一直显示提醒 */
const KEEP_UNLOCKED = 3600
const CLIP_OPTS = [[15, '15 秒'], [30, '30 秒'], [60, '1 分钟'], [120, '2 分钟'], [0, '不清空']] as const

const syncSub = computed(() => {
  if (!app.backend) return '未开启：密码只在这台手机上'
  const s = app.sync
  const status = s.running ? '正在同步' : s.errorKind ? '出错了' : s.pending ? '有修改未上传' : `上次同步 ${timeAgo(s.last)}`
  return `${backendTitle(app.backend)} · ${status}`
})

const bio = computed({
  get: () => !!prefs.bioData,
  set: (on: boolean) => void toggleBio(on),
})

async function toggleBio(on: boolean) {
  try {
    if (on) {
      await enableBio()
      toast('已开启指纹解锁')
    } else {
      await disableBio()
      toast('已关闭指纹解锁')
    }
  } catch (e) {
    if ((e as { code?: string }).code !== 'CANCELLED') toast((e as Error).message)
  }
}

const patternOpen = ref(false)
const patternSub = computed(() => {
  if (!app.pattern.available) return '只在手机、平板上可用'
  if (app.pattern.on) return app.pattern.due ? '该输一次主密码了：下次解锁请用主密码' : `已开启 · ${app.pattern.daysLeft} 天内要输一次主密码`
  if (!app.backend) return '要先开启同步：解锁时要从云端取一段密钥'
  return '没有指纹的平板用：画图案代替主密码，要联网'
})
const pattern = computed({
  get: () => app.pattern.on,
  set: (on: boolean) => void togglePattern(on),
})
async function togglePattern(on: boolean) {
  if (on) {
    if (!app.backend) return toast('图案解锁要先开启同步')
    patternOpen.value = true
    return
  }
  const ok = await ask({ title: '关闭图案解锁？', message: '本机的图案数据和云端的那段密钥都会删掉，以后要用主密码解锁。', ok: '关闭', danger: true })
  if (!ok) return
  await disablePattern()
  toast('已关闭图案解锁')
}

/** 点一下换到下一个选项 */
function next(opts: readonly (readonly [number, string])[], cur: number): number {
  const i = opts.findIndex((o) => o[0] === cur)
  return opts[(i + 1) % opts.length][0]
}
async function cycleLock() {
  let v = next(LOCK_OPTS, prefs.autoLockSec)
  // 第一次切到“保持解锁”的时长时说清楚风险；不同意就跳回“立即”
  if (v >= KEEP_UNLOCKED && prefs.autoLockSec < KEEP_UNLOCKED) {
    const ok = await ask({
      title: `离开 ${label(LOCK_OPTS, v)} 内都不用解锁？`,
      message: '适合没有指纹、又要频繁使用的平板。这段时间里拿到这台设备的人可以直接看到全部密码。\n系统把金匮从后台清掉后仍要重新解锁。首页会一直提醒你现在是保持解锁的状态。',
      ok: '保持解锁',
    })
    if (!ok) v = 0
  }
  prefs.autoLockSec = v
}
const cycleClip = () => (prefs.clipboardSec = next(CLIP_OPTS, prefs.clipboardSec))
const label = (opts: readonly (readonly [number, string])[], v: number) => opts.find((o) => o[0] === v)?.[1] ?? `${v} 秒`

async function toggleIcons(on: boolean) {
  if (on) {
    const ok = await ask({
      title: '显示网站图标？',
      message: '金匮会直接连接条目网址所在的网站（例如 github.com）去取它的图标，网站能看到这台设备在取图标。\n不经过任何第三方图标服务；内网地址不会去取。图标加密存在本机，不同步。',
      ok: '开启',
    })
    if (!ok) return
  }
  await setSiteIcons(on)
}

async function rename() {
  const n = await promptText({ title: '本机名称', message: '在其他设备的设备列表、历史版本里显示。', input: { value: prefs.deviceName } })
  if (n) await renameDevice(n)
}

function chooseCsv() {
  // 选文件会切到系统界面：这一次离开不上锁（回来后自动作废，见 store.expectExternal）
  expectExternal()
  fileInput.value?.click()
}

async function onCsv(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  ;(e.target as HTMLInputElement).value = ''
  if (!f) return
  const r = importCsv(await f.text())
  if (r.error) return toast(r.error)
  if (!r.items.length) return toast('文件里没有可以导入的条目')
  const ok = await ask({
    title: `导入 ${r.items.length} 条？`,
    message: '已经有的（标题、用户名、密码、网址都相同）会跳过。\n导入后请删掉手机里的这个 CSV 文件：它是明文的。',
    ok: '导入',
  })
  if (!ok) return
  const res = await importItems(r.items)
  toast(`导入了 ${res.added} 条${res.duplicates ? `，跳过 ${res.duplicates} 条重复的` : ''}`)
}

/** scrypt 会卡住界面一两秒：先让“正在…”画出来再开始 */
const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)))

async function askPass(title: string, message: string): Promise<string | null> {
  const p = await promptText({ title, message, ok: '继续', input: { password: true, placeholder: '主密码' } })
  if (!p) return null
  busy.value = '正在核对主密码…'
  await frame()
  try {
    if (await verifyPassphrase(p)) return p
    toast('主密码不对')
    return null
  } finally {
    busy.value = ''
  }
}

async function exportCsv() {
  const p = await askPass('导出明文 CSV', '导出的文件里密码是明文的，任何人拿到都能看到。只在要迁移到别的密码管理器时使用，用完立刻删除。请输入主密码确认。')
  if (!p) return
  const n = await exportCsvFile()
  toast(`已导出 ${n} 条`)
}

async function exportBackup() {
  const p = await askPass('导出加密备份', '备份文件用主密码加密（age 格式）。电脑上装 age 后运行 age -d 文件名 > vault.json，输入主密码即可解开。请输入主密码。')
  if (!p) return
  busy.value = '正在加密…'
  await frame()
  try {
    await exportBackupFile(p)
  } catch (e) {
    toast((e as Error).message)
  } finally {
    busy.value = ''
  }
}

async function wipe() {
  const warn = app.backend
    ? '本机的保险库和设置会被删除，云端的不受影响：之后可以用主密码重新加入。'
    : '你没有开启同步：本机就是唯一的一份，删除后无法恢复。'
  const t = await promptText({ title: '抹掉本机数据？', message: `${warn}\n请输入“抹掉”两个字确认。`, ok: '抹掉', danger: true, input: { placeholder: '抹掉' } })
  if (t?.trim() !== '抹掉') return
  await wipeDevice()
}
</script>

<template>
  <div class="settings">
    <header class="topbar">
      <button class="icon-btn" aria-label="返回" @click="router.back()"><Icon name="back" /></button>
      <h1>设置</h1>
    </header>
    <div class="page">
      <p v-if="busy" class="note-box"><span class="spinner" /> {{ busy }}</p>

      <div class="group-title">同步</div>
      <div class="group">
        <button class="row" @click="router.push('/settings/sync')">
          <Icon :name="app.backend ? 'cloud' : 'cloud-off'" />
          <span class="grow">同步与设备<span class="sub">{{ syncSub }}</span></span>
          <Icon name="right" />
        </button>
      </div>

      <div class="group-title">自动填充</div>
      <div class="group">
        <button class="row" @click="router.push('/settings/autofill')">
          <Icon name="key" />
          <span class="grow">在其他 app 和网页里填密码<span class="sub">{{ autofillSub }}</span></span>
          <Icon name="right" />
        </button>
      </div>

      <div class="group-title">安全</div>
      <div class="group">
        <div class="row">
          <Icon name="fingerprint" />
          <span class="grow">指纹解锁<span class="sub">{{ app.bio.available ? '用系统安全芯片里的密钥解开保险库' : BIO_REASON[app.bio.reason] }}</span></span>
          <Switch v-model="bio" label="指纹解锁" :disabled="!app.bio.available && !prefs.bioData" />
        </div>
        <div class="row">
          <Icon name="pattern" />
          <span class="grow">图案解锁<span class="sub">{{ patternSub }}</span></span>
          <Switch v-model="pattern" label="图案解锁" :disabled="!app.pattern.available || (!app.backend && !app.pattern.on)" />
        </div>
        <button class="row" @click="cycleLock">
          <Icon name="clock" />
          <span class="grow">自动上锁<span class="sub">{{ prefs.autoLockSec >= KEEP_UNLOCKED ? '保持解锁：离开这么久以内回来不用解锁（点按切换）' : prefs.autoLockSec ? '离开 app 多久后上锁（点按切换）' : '回到桌面或切到别的 app 就上锁（点按切换）' }}</span></span>
          <span class="val">{{ label(LOCK_OPTS, prefs.autoLockSec) }}</span>
        </button>
        <div class="row">
          <Icon name="eye-off" />
          <span class="grow">防止截屏<span class="sub">{{ prefs.blockScreenshots ? '不能截屏、录屏，最近任务里也看不到内容' : '已关闭：可以截屏，最近任务里会显示金匮的画面' }}</span></span>
          <Switch v-model="prefs.blockScreenshots" label="防止截屏" />
        </div>
        <button class="row" @click="cycleClip">
          <Icon name="copy" />
          <span class="grow">清空剪贴板<span class="sub">复制密码后多久清空（点按切换）</span></span>
          <span class="val">{{ label(CLIP_OPTS, prefs.clipboardSec) }}</span>
        </button>
        <button class="row" @click="router.push('/settings/password')">
          <Icon name="key" />
          <span class="grow">修改主密码</span>
          <Icon name="right" />
        </button>
        <button class="row" @click="lock()">
          <Icon name="lock" />
          <span class="grow">立即上锁</span>
        </button>
      </div>

      <div class="group-title">显示</div>
      <div class="group">
        <div class="row">
          <Icon name="globe" />
          <span class="grow">显示网站图标<span class="sub">{{ prefs.siteIcons ? '直接向条目网址的网站取图标，缓存加密存在本机' : '关闭：显示标题的第一个字' }}</span></span>
          <Switch :model-value="prefs.siteIcons" label="显示网站图标" @update:model-value="toggleIcons" />
        </div>
        <div class="row">
          <Icon name="device" />
          <span class="grow">显示 app 图标<span class="sub">自动填充记住过 app 的条目，用这个 app 的图标；在本机读取，不联网</span></span>
          <Switch v-model="prefs.appIcons" label="显示 app 图标" />
        </div>
      </div>
      <p class="faint small hint">单个条目可以在详情页的“图标”里换成任意图片，会同步到其他设备。</p>

      <div class="group-title">数据</div>
      <div class="group">
        <button class="row" @click="router.push('/same-account')">
          <Icon name="link" />
          <span class="grow">相同账号密码<span class="sub">{{ sameCount ? `发现 ${sameCount} 组账号密码相同、网站或 app 不同的条目` : '没有需要合并的重复账号' }}</span></span>
          <span v-if="sameCount" class="val accent">{{ sameCount }}</span>
          <Icon name="right" />
        </button>
        <button class="row" @click="chooseCsv">
          <Icon name="upload" />
          <span class="grow">从 CSV 导入<span class="sub">Chrome、Edge、Bitwarden、KeePassXC 等导出的文件</span></span>
        </button>
        <button class="row" @click="exportBackup">
          <Icon name="shield" />
          <span class="grow">导出加密备份<span class="sub">用主密码加密的完整备份文件</span></span>
        </button>
        <button class="row" @click="exportCsv">
          <Icon name="download" />
          <span class="grow">导出明文 CSV<span class="sub">迁移到其他密码管理器时用</span></span>
        </button>
        <button class="row" @click="router.push('/trash')">
          <Icon name="trash" />
          <span class="grow">最近删除<span class="sub">{{ trashCount ? `${trashCount} 条，180 天内可以恢复` : '没有删除的条目' }}</span></span>
          <Icon name="right" />
        </button>
      </div>
      <PatternSetup :open="patternOpen" @close="patternOpen = false" />
      <input ref="fileInput" type="file" accept=".csv,text/csv,text/comma-separated-values,text/plain" hidden @change="onCsv" />

      <div class="group-title">本机</div>
      <div class="group">
        <button class="row" @click="rename">
          <Icon name="device" />
          <span class="grow">本机名称<span class="sub">{{ prefs.deviceName }}</span></span>
          <Icon name="pen" />
        </button>
        <button class="row" @click="wipe">
          <Icon name="close" class="danger" />
          <span class="grow danger">抹掉本机数据</span>
        </button>
      </div>

      <div class="group-title">关于</div>
      <div class="group">
        <button class="row" @click="router.push('/settings/about')">
          <Icon name="info" />
          <span class="grow">关于金匮<span v-if="showBadge" class="dot" aria-label="有新版本" /><span class="sub">版本、检查更新</span></span>
          <Icon name="right" />
        </button>
        <button class="row" @click="router.push('/settings/diagnostics')">
          <Icon name="list" />
          <span class="grow">诊断记录<span class="sub">遇到问题时复制下来反馈，不含任何账号密码</span></span>
          <Icon name="right" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hint { margin: -4px 8px 0; line-height: 1.6; }
.val { flex: none; color: var(--muted); font-size: 14px; }
.val.accent { color: var(--accent); font-weight: 700; }
.dot { display: inline-block; width: 8px; height: 8px; margin-left: 6px; border-radius: 50%; background: var(--danger); vertical-align: 2px; }
.row > svg.danger { color: var(--danger); }
</style>
