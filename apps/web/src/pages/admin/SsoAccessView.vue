<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { confirm, message, prompt } from '@/composables/feedback';
import type { NormalizedError } from '@/api/http';
import { ssoAccessApi, type SsoAccessRow } from '@/api/admin';
import PageHeader from '@/components/PageHeader.vue';
import StatusTag from '@/components/StatusTag.vue';
import EmptyState from '@/components/EmptyState.vue';
import AppPagination from '@/components/AppPagination.vue';
import type { TableColumnsType } from 'ant-design-vue';
import {
  roleLabels,
  roleOptions,
  statusLabels,
  statusOptions,
  toUpsertPayload,
  validateAccessFields,
  validateAccessForm,
} from './sso-access-form';

function errMsg(e: unknown): string {
  return (e as NormalizedError).friendlyMessage ?? '操作失败';
}

function fmtTime(value: string | null): string {
  return value ? new Date(value).toLocaleString('zh-CN') : '—';
}

const columns: TableColumnsType = [
  { title: 'person_id（脱敏）', dataIndex: 'personIdMasked', key: 'personIdMasked', width: 170 },
  { title: '站点角色', key: 'role', width: 90 },
  { title: '名单状态', key: 'status', width: 90 },
  { title: '备注', dataIndex: 'note', key: 'note', width: 140 },
  { title: '本地账号', key: 'localUser', width: 150 },
  { title: '账号状态', key: 'localStatus', width: 90 },
  { title: '更新时间', key: 'updatedAt', width: 160 },
  { title: '操作', key: 'action', width: 130, fixed: 'right' },
];

// ---------- 列表 ----------
const loading = ref(false);
const loadError = ref(false);
const items = ref<SsoAccessRow[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const query = ref('');
const operatingId = ref<string | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const data = await ssoAccessApi.list({
      query: query.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    });
    items.value = data.items;
    total.value = data.total;
    loadError.value = false;
  } catch (e) {
    loadError.value = true;
    message.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function onSearch(): void {
  page.value = 1;
  void load();
}

onMounted(() => void load());

// ---------- 新增 / 编辑 ----------
const editOpen = ref(false);
const editLoading = ref(false);
/** 编辑既有名单时 person_id 不可改；空串表示新增。 */
const editOriginalMasked = ref('');
const editPersonId = ref('');
const editForm = reactive({
  role: 'TEACHER',
  status: 'ACTIVE',
  note: '',
  reason: '',
});
const editError = ref('');

function openCreate(): void {
  editOriginalMasked.value = '';
  editPersonId.value = '';
  Object.assign(editForm, { role: 'TEACHER', status: 'ACTIVE', note: '', reason: '' });
  editError.value = '';
  editOpen.value = true;
}

function openEdit(row: SsoAccessRow): void {
  editOriginalMasked.value = row.personIdMasked;
  editPersonId.value = '';
  Object.assign(editForm, {
    role: row.role,
    status: row.status,
    note: row.note ?? '',
    reason: '',
  });
  editError.value = '';
  editOpen.value = true;
}

async function submitEdit(): Promise<void> {
  // 编辑模式 person_id 不可改，只校验角色/状态/原因；新增时额外校验 UUID 格式
  const error = editOriginalMasked.value
    ? validateAccessFields({ role: editForm.role as never, status: editForm.status as never, reason: editForm.reason })
    : validateAccessForm({
        personId: editPersonId.value,
        role: editForm.role as never,
        status: editForm.status as never,
        reason: editForm.reason,
      });
  if (error) {
    editError.value = error;
    return;
  }

  editLoading.value = true;
  try {
    let personId = editPersonId.value;
    if (editOriginalMasked.value) {
      // 列表只有脱敏值：先查详情拿全量 person_id 再提交
      const detail = await ssoAccessApi.detail(editOriginalMasked.value);
      personId = detail.personId;
    }
    await ssoAccessApi.upsert(
      toUpsertPayload({
        personId,
        role: editForm.role as never,
        status: editForm.status as never,
        note: editForm.note,
        reason: editForm.reason,
      }),
    );
    message.success('已保存');
    editOpen.value = false;
    void load();
  } catch (e) {
    editError.value = errMsg(e);
  } finally {
    editLoading.value = false;
  }
}

// ---------- 删除（二次确认 + 原因必填） ----------
async function removeAccess(row: SsoAccessRow): Promise<void> {
  let reason: string;
  try {
    reason = (
      await prompt({
        title: '撤销准入',
        message: `撤销后该 person_id 将无法进入任务平台，其本地账号会被禁用并踢出会话。请填写操作原因（必填）。`,
        placeholder: '请输入操作原因',
        validate: (v: string) => (v && v.trim() ? true : '操作原因不能为空'),
        danger: true,
        okText: '确认撤销',
      })
    ).trim();
  } catch {
    return;
  }
  operatingId.value = row.id;
  try {
    const detail = await ssoAccessApi.detail(row.personIdMasked);
    await ssoAccessApi.remove(detail.personId, reason);
    message.success('已撤销准入');
    void load();
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') message.error(errMsg(e));
  } finally {
    operatingId.value = null;
  }
}

/** 名单停用（保留行）：与删除分开，二次确认。 */
async function toggleStatus(row: SsoAccessRow): Promise<void> {
  const disabling = row.status === 'ACTIVE';
  let reason: string;
  try {
    reason = (
      await prompt({
        title: disabling ? '停用名单' : '启用名单',
        message: disabling
          ? '停用后该 person_id 下次登录将被拒绝（本地账号同时禁用）。请填写操作原因（必填）。'
          : '启用后该 person_id 下次登录将恢复准入（本地账号同时启用）。请填写操作原因（必填）。',
        placeholder: '请输入操作原因',
        validate: (v: string) => (v && v.trim() ? true : '操作原因不能为空'),
        danger: disabling,
        okText: disabling ? '确认停用' : '确认启用',
      })
    ).trim();
  } catch {
    return;
  }
  operatingId.value = row.id;
  try {
    const detail = await ssoAccessApi.detail(row.personIdMasked);
    await ssoAccessApi.upsert(
      toUpsertPayload({
        personId: detail.personId,
        role: row.role,
        status: disabling ? 'DISABLED' : 'ACTIVE',
        note: row.note ?? '',
        reason,
      }),
    );
    message.success(disabling ? '已停用' : '已启用');
    void load();
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') message.error(errMsg(e));
  } finally {
    operatingId.value = null;
  }
}
</script>

<template>
  <PageHeader
    title="统一认证准入名单"
    subtitle="站点本地 sso_access：Keycloak 只认证，能否进入站点与角色由本名单决定"
  />

  <a-card class="block">
    <a-alert type="info" show-icon class="mb12" message="person_id 来自统一身份认证（ID token 的 sub，UUID 格式）；不要按姓名、工号或手机号添加名单。" />
    <div class="toolbar">
      <a-input
        v-model:value="query"
        placeholder="person_id 或备注"
        allow-clear
        style="width: 260px"
        @keyup.enter="onSearch"
      />
      <a-button type="primary" @click="onSearch">查询</a-button>
      <div class="toolbar-spacer" />
      <a-button type="primary" @click="openCreate">新增名单</a-button>
    </div>

    <a-table
      :columns="columns"
      :data-source="items"
      :loading="loading"
      :pagination="false"
      row-key="id"
      :scroll="{ x: 1000 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'role'">
          {{ roleLabels[record.role as keyof typeof roleLabels] ?? record.role }}
        </template>
        <template v-else-if="column.key === 'status'">
          <StatusTag :status="record.status" />
        </template>
        <template v-else-if="column.key === 'note'">{{ record.note ?? '—' }}</template>
        <template v-else-if="column.key === 'localUser'">
          <template v-if="record.localUser">{{ record.localUser.name }}（{{ record.localUser.username }}）</template>
          <span v-else class="muted">未登录过</span>
        </template>
        <template v-else-if="column.key === 'localStatus'">
          <StatusTag v-if="record.localUser" :status="record.localUser.status" />
          <span v-else class="muted">—</span>
        </template>
        <template v-else-if="column.key === 'updatedAt'">{{ fmtTime(record.updatedAt) }}</template>
        <template v-else-if="column.key === 'action'">
          <a-button type="link" size="small" class="op-link" :disabled="operatingId !== null" @click="openEdit(record as SsoAccessRow)">编辑</a-button>
          <a-button
            type="link"
            size="small"
            class="op-link"
            :class="record.status === 'ACTIVE' ? 'op-warning' : 'op-success'"
            :loading="operatingId === record.id"
            :disabled="operatingId !== null"
            @click="toggleStatus(record as SsoAccessRow)"
          >
            {{ record.status === 'ACTIVE' ? '停用' : '启用' }}
          </a-button>
          <a-button
            type="link"
            size="small"
            class="op-link op-danger"
            :loading="operatingId === record.id"
            :disabled="operatingId !== null"
            @click="removeAccess(record as SsoAccessRow)"
          >
            撤销
          </a-button>
        </template>
      </template>
      <template #emptyText>
        <EmptyState v-if="loadError" error @retry="load" />
        <EmptyState v-else description="名单为空：所有统一认证登录都会被 403 拒绝" />
      </template>
    </a-table>

    <div class="pager">
      <AppPagination v-model:page="page" :page-size="pageSize" :total="total" @change="load" />
    </div>
  </a-card>

  <!-- 新增 / 编辑对话框 -->
  <a-modal
    v-model:open="editOpen"
    :title="editOriginalMasked ? `编辑名单 ${editOriginalMasked}` : '新增名单'"
    :width="520"
    :mask-closable="false"
    :keyboard="false"
  >
    <a-form :label-col="{ style: { width: '110px' } }">
      <a-form-item label="person_id" required>
        <a-input
          v-if="!editOriginalMasked"
          v-model:value="editPersonId"
          placeholder="统一身份认证 person_id（UUID）"
        />
        <span v-else class="muted">{{ editOriginalMasked }}（不可修改）</span>
      </a-form-item>
      <a-form-item label="站点角色" required>
        <a-select v-model:value="editForm.role" style="width: 100%" :options="roleOptions" />
      </a-form-item>
      <a-form-item label="名单状态" required>
        <a-select v-model:value="editForm.status" style="width: 100%" :options="statusOptions" />
      </a-form-item>
      <a-form-item label="备注">
        <a-input v-model:value="editForm.note" placeholder="选填，最多 255 字" :maxlength="255" />
      </a-form-item>
      <a-form-item label="操作原因" required>
        <a-input v-model:value="editForm.reason" placeholder="写入审计日志，必填" :maxlength="255" />
      </a-form-item>
    </a-form>
    <a-alert v-if="editError" type="error" show-icon :message="editError" />
    <template #footer>
      <a-button :disabled="editLoading" @click="editOpen = false">取消</a-button>
      <a-button type="primary" :loading="editLoading" @click="submitEdit">保存</a-button>
    </template>
  </a-modal>
</template>

<style scoped>
.block {
  border-radius: var(--sasu-radius-base);
  box-shadow: var(--sasu-shadow-card);
}
.mb12 {
  margin-bottom: 12px;
}
.toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
}
.toolbar-spacer {
  flex: 1;
}
.pager {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
}
.muted {
  color: var(--sasu-text-secondary);
  font-size: 13px;
}
.op-link {
  padding: 0;
}
.op-danger {
  color: var(--sasu-color-danger);
}
.op-success {
  color: var(--sasu-color-success);
}
.op-warning {
  color: var(--sasu-color-warning);
}
</style>
