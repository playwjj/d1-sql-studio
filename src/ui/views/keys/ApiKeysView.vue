<template>
  <div class="view-container">
    <div class="view-header">
      <div class="view-title">
        <Key :size="18" />
        <h2>API Keys</h2>
      </div>
      <NButton type="primary" @click="showCreateForm = !showCreateForm">
        <template #icon><Plus :size="14" /></template>
        New Key
      </NButton>
    </div>

    <!-- Create form -->
    <NCard v-if="showCreateForm" style="margin-bottom: 20px" :bordered="true">
      <template v-if="!newGeneratedKey">
        <NForm ref="createFormRef" :model="createForm" :rules="createRules">
          <NFormItem path="name" label="Key Name">
            <NInput v-model:value="createForm.name" placeholder="My API Key" :disabled="creating" />
          </NFormItem>
          <NFormItem path="description" label="Description (optional)">
            <NInput
              v-model:value="createForm.description"
              type="textarea"
              placeholder="Optional description"
              :disabled="creating"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </NFormItem>
          <NFormItem label="Permissions">
            <NRadioGroup v-model:value="createForm.role" :disabled="creating">
              <NSpace vertical :size="6">
                <NRadio v-for="opt in roleOptions" :key="opt.value" :value="opt.value">
                  <span class="role-label">{{ opt.label }}</span>
                  <NText depth="3" style="font-size: 12px; margin-left: 6px">{{ opt.hint }}</NText>
                </NRadio>
              </NSpace>
            </NRadioGroup>
          </NFormItem>
          <NFormItem v-if="createForm.role !== 'admin'" path="tables" label="Tables">
            <NSpace vertical style="width: 100%">
              <NCheckbox v-model:checked="createForm.allTables" :disabled="creating">
                All tables, including tables created later
              </NCheckbox>
              <NSelect
                v-if="!createForm.allTables"
                v-model:value="createForm.tables"
                :options="tableOptions"
                multiple
                filterable
                placeholder="Choose the tables this key can use"
                :disabled="creating"
              />
              <NText v-if="!createForm.allTables" depth="3" style="font-size: 12px">
                Keys limited to specific tables cannot run raw SQL; they use the table and join endpoints.
              </NText>
            </NSpace>
          </NFormItem>
          <NSpace>
            <NButton type="primary" :loading="creating" @click="handleCreate">Generate Key</NButton>
            <NButton @click="showCreateForm = false">Cancel</NButton>
          </NSpace>
        </NForm>
      </template>
      <template v-else>
        <NAlert type="success" title="API Key Generated!" style="margin-bottom: 12px">
          Copy and save this key — it won't be shown again.
        </NAlert>
        <NInputGroup style="margin-bottom: 12px">
          <NInput :value="newGeneratedKey" readonly />
          <NButton @click="copyNewKey">{{ copied ? 'Copied!' : 'Copy' }}</NButton>
        </NInputGroup>
        <NButton @click="dismissNewKey">Done</NButton>
      </template>
    </NCard>

    <NSpin :show="loading">
      <NAlert v-if="error" type="error" :title="error" style="margin-bottom: 12px" />
      <NDataTable
        class="keys-table"
        :columns="columns"
        :data="keys"
        :pagination="false"
        :bordered="true"
        :single-line="false"
        size="small"
      />
      <NEmpty v-if="!loading && keys.length === 0" description="No API keys yet" style="margin: 40px auto">
        <template #icon><Key :size="40" /></template>
      </NEmpty>
    </NSpin>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, h } from 'vue';
import {
  NDataTable, NButton, NCard, NForm, NFormItem, NInput, NInputGroup,
  NSpace, NSpin, NAlert, NEmpty, NTooltip, NText, NTag, NRadioGroup, NRadio, NCheckbox, NSelect,
  type DataTableColumns, type FormRules, type FormInst, type SelectOption,
} from 'naive-ui';
import { Key, Plus, Trash2 } from '@lucide/vue';
import { useAuthStore } from '@/stores/auth';
import { useNotificationStore } from '@/stores/notification';
import { useTablesStore } from '@/stores/tables';
import type { ApiKeyInfo, ApiKeyRole } from '@/types';

const authStore = useAuthStore();
const notif = useNotificationStore();
const tablesStore = useTablesStore();

const keys = ref<ApiKeyInfo[]>([]);
const loading = ref(false);
const error = ref('');
const showCreateForm = ref(false);
const creating = ref(false);
const newGeneratedKey = ref('');
const copied = ref(false);
const createFormRef = ref<FormInst | null>(null);
const emptyForm = () => ({ name: '', description: '', role: 'readonly' as ApiKeyRole, allTables: true, tables: [] as string[] });
const createForm = ref(emptyForm());

const roleOptions: Array<{ value: ApiKeyRole; label: string; hint: string }> = [
  { value: 'readonly',  label: 'Read only',    hint: 'Read rows' },
  { value: 'readwrite', label: 'Read & write', hint: 'Read, add, edit and delete rows' },
  { value: 'admin',     label: 'Admin',        hint: 'Everything, including schema changes and API keys' },
];

const roleTagType: Record<ApiKeyRole, 'success' | 'info' | 'default'> = { admin: 'success', readwrite: 'info', readonly: 'default' };
const roleLabel = (role: ApiKeyRole) => roleOptions.find(o => o.value === role)?.label ?? role;

const tableOptions = computed<SelectOption[]>(() => tablesStore.tableList.map(t => ({ label: t.name, value: t.name })));

const createRules: FormRules = {
  tables: [{
    trigger: 'change',
    validator: () => createForm.value.role === 'admin' || createForm.value.allTables || createForm.value.tables.length > 0,
    message: 'Choose at least one table, or allow all tables',
  }],
  name: [
    { required: true, message: 'Key name is required', trigger: 'blur' },
    { min: 3, max: 50, message: 'Name must be 3–50 characters', trigger: 'blur' },
    { pattern: /^[a-zA-Z0-9 \-_]+$/, message: 'Only letters, numbers, spaces, hyphens, underscores', trigger: 'blur' },
  ],
};

const columns: DataTableColumns<ApiKeyInfo> = [
  {
    title: 'Name',
    key: 'name',
    render: row => h('span', { class: 'key-name' }, row.name),
  },
  {
    title: 'Description',
    key: 'description',
    render: row => row.description
      ? h('span', { style: 'color: #4a5068' }, row.description)
      : h(NText, { depth: 3, style: 'font-style: italic; font-size: 13px' }, { default: () => 'No description' }),
  },
  {
    title: 'Role',
    key: 'role',
    width: 120,
    render: row => h(NTag, { size: 'small', bordered: false, type: roleTagType[row.role] }, { default: () => roleLabel(row.role) }),
  },
  {
    title: 'Tables',
    key: 'tables',
    render: row => row.role === 'admin' || row.tables === null
      ? h(NText, { depth: 3, style: 'font-size: 13px' }, { default: () => 'All tables' })
      : h('div', { class: 'table-tags' }, row.tables.map(t => h(NTag, { size: 'small', bordered: false }, { default: () => t }))),
  },
  {
    title: 'Created',
    key: 'createdAt',
    width: 130,
    render: row => row.createdAt
      ? new Date(row.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
      : '—',
  },
  {
    title: '',
    key: 'actions',
    width: 60,
    align: 'right',
    render: (row) =>
      h('div', { class: 'actions-cell' }, [
        h(NTooltip, { trigger: 'hover' }, {
          trigger: () => h(NButton, {
            size: 'small', type: 'error', ghost: true,
            onClick: () => handleDelete(row.name),
          }, { icon: () => h(Trash2, { size: 13 }) }),
          default: () => 'Delete key',
        }),
      ]),
  },
];

async function loadKeys() {
  loading.value = true;
  error.value = '';
  try {
    const res = await authStore.apiClient.listApiKeys();
    if (res.success && res.data) {
      keys.value = res.data;
    } else {
      error.value = res.error ?? 'Failed to load keys';
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load keys';
  } finally {
    loading.value = false;
  }
}

async function handleCreate() {
  try { await createFormRef.value?.validate(); } catch { return; }
  creating.value = true;
  try {
    const { name, description, role, allTables, tables } = createForm.value;
    const res = await authStore.apiClient.createApiKey(
      name, description, role, role === 'admin' || allTables ? null : tables,
    );
    if (res.success && res.data) {
      newGeneratedKey.value = res.data.key;
      createForm.value = emptyForm();
      await loadKeys();
    } else {
      notif.showToast({ message: res.error ?? 'Failed to create key', type: 'error' });
    }
  } catch {
    notif.showToast({ message: 'Failed to create key', type: 'error' });
  } finally {
    creating.value = false;
  }
}

async function copyNewKey() {
  await navigator.clipboard.writeText(newGeneratedKey.value);
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 2000);
}

function dismissNewKey() {
  newGeneratedKey.value = '';
  showCreateForm.value = false;
}

async function handleDelete(name: string) {
  const ok = await notif.showConfirm({
    title: `Delete "${name}"?`,
    content: 'This key will stop working immediately.',
    type: 'warning',
    positiveText: 'Delete',
  });
  if (!ok) return;
  try {
    const res = await authStore.apiClient.deleteApiKey(name);
    if (res.success !== false) {
      notif.showToast({ message: `Key "${name}" deleted`, type: 'success' });
      await loadKeys();
    } else {
      notif.showToast({ message: res.error ?? 'Delete failed', type: 'error' });
    }
  } catch {
    notif.showToast({ message: 'Delete failed', type: 'error' });
  }
}

onMounted(loadKeys);
</script>

<style scoped>
.view-container {
  padding: 24px;
}

.view-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 16px;
  margin-bottom: 20px;
  border-bottom: 1px solid #e8eaf2;
}

.view-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.view-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.role-label {
  font-weight: 500;
}

:deep(.table-tags) {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

:deep(.key-name) {
  font-weight: 500;
}

:deep(.actions-cell) {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

:deep(.keys-table .n-data-table-td) {
  padding-top: 8px;
  padding-bottom: 8px;
}
</style>
