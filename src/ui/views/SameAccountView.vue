<script setup lang="ts">
/**
 * 相同账号密码整理：识别用户名和密码一模一样、但适用网站或 app 包名有差异的条目，
 * 由用户确认后合并成一条（保留全部网址、app 包名、备注和自定义字段，其余移入最近删除）。
 */
import { computed, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import ItemAvatar from '../components/ItemAvatar.vue'
import { liveItems } from '../../core/vault'
import { folderOf } from '../../core/folders'
import { findSameAccountGroups, itemApps, itemSites, previewMergedTargets, type SameAccountGroup } from '../../core/sameAccount'
import { mergeSameAccount, toast, vault } from '../../store'
import { ask } from '../dialog'
import type { Item } from '../../core/item'

const router = useRouter()
const groups = computed(() => findSameAccountGroups(liveItems(vault.value), vault.value))

interface GroupChoice {
  keepId: string
  picked: string[]
}

const choices = reactive<Record<string, GroupChoice>>({})
const busyKey = ref('')

function choiceOf(g: SameAccountGroup): GroupChoice {
  const valid = new Set(g.items.map((i) => i.id))
  const cur = choices[g.key]
  if (cur && valid.has(cur.keepId)) {
    const picked = cur.picked.filter((id) => valid.has(id))
    if (picked.length) return { keepId: picked.includes(cur.keepId) ? cur.keepId : picked[0], picked }
  }
  return { keepId: g.suggestedKeepId, picked: g.items.map((i) => i.id) }
}

function setKeep(g: SameAccountGroup, id: string) {
  const c = choiceOf(g)
  const picked = c.picked.includes(id) ? c.picked : [...c.picked, id]
  choices[g.key] = { keepId: id, picked }
}

function togglePick(g: SameAccountGroup, id: string) {
  const c = choiceOf(g)
  const has = c.picked.includes(id)
  if (has && c.picked.length <= 1) return
  const picked = has ? c.picked.filter((x) => x !== id) : [...c.picked, id]
  const keepId = picked.includes(c.keepId) ? c.keepId : picked[0]
  choices[g.key] = { keepId, picked }
}

function folderName(it: Item): string {
  return folderOf(vault.value.folders, it.folder)?.name ?? ''
}

function targetsText(it: Item): { sites: string[]; apps: string[] } {
  return { sites: itemSites(it), apps: itemApps(it) }
}

function summaryOf(g: SameAccountGroup) {
  const c = choiceOf(g)
  const mergeIds = c.picked.filter((id) => id !== c.keepId)
  const keep = g.items.find((i) => i.id === c.keepId) ?? g.items[0]
  const preview = previewMergedTargets(g.items, c.keepId, mergeIds)
  return { keep, mergeIds, preview, count: c.picked.length }
}

async function merge(g: SameAccountGroup) {
  const { keep, mergeIds, preview } = summaryOf(g)
  if (!mergeIds.length || busyKey.value) return
  const others = g.items.filter((i) => mergeIds.includes(i.id)).map((i) => `“${i.title}”`).join('、')
  const parts: string[] = []
  if (preview.urls.length) parts.push(`${preview.urls.length} 个网址`)
  if (preview.apps.length) parts.push(`${preview.apps.length} 个 app`)
  const ok = await ask({
    title: `合并到“${keep.title}”？`,
    message: `合并后会保留${parts.join('和') || '全部信息'}（备注、自定义字段和收藏也会保留）。\n${others} 会移入“最近删除”，180 天内可以恢复。`,
    ok: '合并',
  })
  if (!ok) return
  busyKey.value = g.key
  try {
    await mergeSameAccount(keep.id, mergeIds)
    delete choices[g.key]
    toast(`已合并到“${keep.title}”`)
  } catch (e) {
    toast((e as Error).message)
  } finally {
    busyKey.value = ''
  }
}
</script>

<template>
  <div class="same-view">
    <header class="topbar">
      <button class="icon-btn" aria-label="返回" @click="router.back()"><Icon name="back" /></button>
      <h1>相同账号密码</h1>
    </header>

    <div class="page">
      <div class="note-box">
        <p>以下各组条目的用户名和密码完全相同，但适用的网站或 app 不同（例如同一账号体系的不同域名，或网页版和手机 app）。</p>
        <p class="muted small">确认是同一套账号再合并；如果只是在不同网站用了相同密码，请不要合并。</p>
      </div>

      <div v-if="!groups.length" class="empty">
        <p>没有发现账号密码相同但网站或 app 不同的条目。</p>
      </div>

      <section v-for="g in groups" :key="g.key" class="card">
        <div class="card-head">
          <span class="mono user">{{ g.username }}</span>
          <span class="faint small">{{ g.items.length }} 条</span>
        </div>

        <div class="group">
          <div v-for="it in g.items" :key="it.id" class="row item-row" :class="{ muted: !choiceOf(g).picked.includes(it.id) }">
            <button
              v-if="g.items.length > 2"
              type="button"
              class="chk"
              :class="{ on: choiceOf(g).picked.includes(it.id) }"
              :aria-pressed="choiceOf(g).picked.includes(it.id)"
              :aria-label="`勾选“${it.title}”参与合并`"
              @click="togglePick(g, it.id)"
            >
              <Icon v-if="choiceOf(g).picked.includes(it.id)" name="check" />
            </button>
            <ItemAvatar :item="it" :size="36" />
            <div class="grow meta">
              <div class="title-line">
                <span class="t">{{ it.title || '未命名' }}</span>
                <span v-if="folderName(it)" class="dir-tag">{{ folderName(it) }}</span>
              </div>
              <div class="targets">
                <span v-for="h in targetsText(it).sites" :key="'s-' + h" class="tag"><Icon name="globe" />{{ h }}</span>
                <span v-for="a in targetsText(it).apps" :key="'a-' + a" class="tag mono"><Icon name="device" />{{ a }}</span>
                <span v-if="!targetsText(it).sites.length && !targetsText(it).apps.length" class="faint small">未填网址或 app</span>
              </div>
            </div>
            <button
              type="button"
              class="keep-btn"
              :class="{ on: choiceOf(g).keepId === it.id }"
              :aria-pressed="choiceOf(g).keepId === it.id"
              @click="setKeep(g, it.id)"
            >
              {{ choiceOf(g).keepId === it.id ? '保留此条' : '设为主条' }}
            </button>
          </div>
        </div>

        <div class="card-foot">
          <p class="small muted preview">
            <template v-if="summaryOf(g).mergeIds.length">
              保留“{{ summaryOf(g).keep.title }}”，汇总
              <template v-if="summaryOf(g).preview.urls.length">{{ summaryOf(g).preview.urls.length }} 个网址</template>
              <template v-if="summaryOf(g).preview.urls.length && summaryOf(g).preview.apps.length">、</template>
              <template v-if="summaryOf(g).preview.apps.length">{{ summaryOf(g).preview.apps.length }} 个 app</template>
            </template>
            <template v-else>至少勾选 2 条才能合并</template>
          </p>
          <button
            type="button"
            class="solid-btn merge-btn"
            :disabled="!summaryOf(g).mergeIds.length || !!busyKey"
            @click="merge(g)"
          >
            合并这 {{ summaryOf(g).count }} 条
          </button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.card { margin: 18px 0 22px; }
.card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 0 6px; }
.user { font-size: 14px; font-weight: 700; color: var(--ink); overflow-wrap: anywhere; }
.item-row { gap: 10px; align-items: flex-start; padding: 12px; }
.item-row.muted { opacity: 0.52; }
.chk {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-top: 6px;
  padding: 0;
  border: 1.5px solid var(--faint);
  border-radius: 7px;
  background: transparent;
  color: var(--on-accent);
}
.chk.on { border-color: var(--accent); background: var(--accent); }
.chk svg { width: 15px; height: 15px; }
.meta { display: flex; flex-direction: column; gap: 4px; }
.title-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.t { font-weight: 700; font-size: 15px; }
.dir-tag { padding: 1px 7px; border-radius: 999px; background: var(--line); color: var(--muted); font-size: 12px; }
.targets { display: flex; flex-wrap: wrap; gap: 5px; }
.tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 2px 7px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--line) 70%, transparent);
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.tag svg { flex: none; width: 13px; height: 13px; }
.keep-btn {
  flex: none;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.keep-btn.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.card-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 4px; }
.preview { margin: 0; line-height: 1.5; }
.merge-btn { flex: none; min-height: 40px; padding: 0 18px; font-size: 14px; }
</style>
