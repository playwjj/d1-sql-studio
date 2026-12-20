<template>
  <div class="query-view" :class="{ dragging: isDragging }">
    <div class="query-toolbar">
      <NSpace align="center">
        <NButton type="primary" :loading="loading" @click="executeQuery">
          <template #icon><Play :size="14" /></template>
          Run (Ctrl+Enter)
        </NButton>
        <NButton secondary @click="formatSQL">
          <template #icon><AlignLeft :size="14" /></template>
          Format
        </NButton>
        <NButton secondary @click="showHistory = true">
          <template #icon><History :size="14" /></template>
          History
        </NButton>
        <NButton secondary @click="showShortcuts = true">
          <template #icon><Keyboard :size="14" /></template>
        </NButton>
        <NText v-if="execTime" depth="3" style="font-size: 12px">
          {{ execTime }}
        </NText>
      </NSpace>
      <NSpace v-if="currentResult && currentResult.results.length > 0">
        <NDropdown :options="exportOptions" @select="handleExport">
          <NButton size="small" secondary>
            <template #icon><Download :size="13" /></template>
            Export
          </NButton>
        </NDropdown>
      </NSpace>
    </div>

    <div class="editor-wrapper" :style="{ height: editorHeight + 'px' }">
      <SqlEditor
        ref="editorRef"
        v-model="sql"
        :tables="tablesStore.tableList.map(t => t.name)"
        @execute="executeQuery"
      />
    </div>

    <div class="drag-handle" @mousedown.prevent="startDrag">
      <div class="drag-handle-grip" />
    </div>

    <div class="results-wrapper">
      <NAlert v-if="queryError" type="error" :title="queryError" style="margin: 12px 16px" />
      <ResultsTable v-else-if="results.length === 1" :result="results[0]" :max-height="resultsMaxHeight" />
      <!-- A script: one tab per statement -->
      <NTabs
        v-else-if="results.length > 1"
        v-model:value="activeResult"
        type="line"
        size="small"
        :tabs-padding="16"
        class="result-tabs"
      >
        <NTabPane
          v-for="(r, i) in results"
          :key="i"
          :name="i"
          :tab="tabLabel(r, i)"
          display-directive="if"
        >
          <NText depth="3" class="statement-sql" :title="r.sql">{{ r.sql }}</NText>
          <ResultsTable :result="r" :max-height="tabsMaxHeight" />
        </NTabPane>
      </NTabs>
      <NEmpty
        v-else
        description="Run a query to see results"
        style="margin: 40px auto"
      >
        <template #icon><Code2 :size="40" /></template>
      </NEmpty>
    </div>

    <QueryHistory
      v-model:show="showHistory"
      @use="loadFromHistory"
    />
    <KeyboardShortcuts v-model:show="showShortcuts" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import {
  NSpace, NButton, NText, NAlert, NEmpty, NDropdown, NTabs, NTabPane,
  type DropdownOption,
} from 'naive-ui';
import { Play, AlignLeft, History, Keyboard, Download, Code2 } from '@lucide/vue';
import { format as formatSQLQuery } from 'sql-formatter';
import { useAuthStore } from '@/stores/auth';
import { useTablesStore } from '@/stores/tables';
import { useNotificationStore } from '@/stores/notification';
import { QueryHistoryManager } from '@/lib/queryHistory';
import { useExport } from '@/composables/useExport';
import type { QueryResult } from '@/types';
import SqlEditor from '@/components/query-editor/SqlEditor.vue';
import ResultsTable from '@/components/query-editor/ResultsTable.vue';
import QueryHistory from '@/components/query-editor/QueryHistory.vue';
import KeyboardShortcuts from '@/components/query-editor/KeyboardShortcuts.vue';

const authStore = useAuthStore();
const tablesStore = useTablesStore();
const notif = useNotificationStore();
const { handleExportCSV, handleExportJSON, handleCopySQLInserts } = useExport();

// --- drag-to-resize state ---
const EDITOR_HEIGHT_KEY = 'd1studio:editorHeight';
const editorHeight = ref(Math.max(80, Number(localStorage.getItem(EDITOR_HEIGHT_KEY)) || 300));
const isDragging = ref(false);
let dragStartY = 0;
let dragStartHeight = 0;

const resultsMaxHeight = computed(() => `calc(100vh - ${editorHeight.value + 101}px)`);
// Batch results also show a tab bar and the statement text above the table
const tabsMaxHeight = computed(() => `calc(100vh - ${editorHeight.value + 101 + 72}px)`);

function startDrag(e: MouseEvent) {
  isDragging.value = true;
  dragStartY = e.clientY;
  dragStartHeight = editorHeight.value;
  document.addEventListener('mousemove', onDrag);
  document.addEventListener('mouseup', stopDrag);
}

function onDrag(e: MouseEvent) {
  const delta = e.clientY - dragStartY;
  editorHeight.value = Math.max(80, Math.min(dragStartHeight + delta, window.innerHeight - 160));
}

function stopDrag() {
  isDragging.value = false;
  localStorage.setItem(EDITOR_HEIGHT_KEY, String(editorHeight.value));
  document.removeEventListener('mousemove', onDrag);
  document.removeEventListener('mouseup', stopDrag);
}

onUnmounted(() => {
  document.removeEventListener('mousemove', onDrag);
  document.removeEventListener('mouseup', stopDrag);
});
// ---

const sql = ref('SELECT * FROM sqlite_master WHERE type = \'table\';');
const editorRef = ref<InstanceType<typeof SqlEditor> | null>(null);
/** One result per statement of the last run */
const results = ref<QueryResult[]>([]);
const activeResult = ref(0);
const currentResult = computed<QueryResult | null>(() => results.value[activeResult.value] ?? null);
const queryError = ref('');
const loading = ref(false);
const execTime = ref('');
const showHistory = ref(false);
const showShortcuts = ref(false);

const exportOptions: DropdownOption[] = [
  { label: 'Export as CSV', key: 'csv' },
  { label: 'Export as JSON', key: 'json' },
  { label: 'Copy as SQL INSERT', key: 'sql' },
];

/** Runs the selected text, or the whole editor, as one transaction. */
async function executeQuery() {
  const selected = editorRef.value?.getSelectedText().trim() ?? '';
  const query = selected || sql.value.trim();
  if (!query) return;
  loading.value = true;
  queryError.value = '';
  results.value = [];
  activeResult.value = 0;
  const start = Date.now();
  try {
    const res = await authStore.apiClient.executeBatch(query);
    const duration = `${Date.now() - start}ms`;
    execTime.value = duration;
    if (res.success && res.data) {
      results.value = res.data.map(r => ({ ...r, results: r.results ?? [] }));
      // Show the last statement that returned rows (usually the SELECT the script builds up to)
      const withRows = results.value.map((r, i) => (r.results.length > 0 ? i : -1)).filter(i => i >= 0);
      activeResult.value = withRows.length ? withRows[withRows.length - 1] : results.value.length - 1;

      const rows = currentResult.value?.results.length ?? 0;
      QueryHistoryManager.saveQuery(query, true, rows, duration);
      const count = results.value.length;
      notif.showToast({
        message: count === 1
          ? `Query executed · ${rows} row${rows !== 1 ? 's' : ''} · ${duration}`
          : `${count} statements executed in one transaction · ${duration}`,
        type: 'success',
      });
    } else {
      queryError.value = res.error ?? 'Query failed';
      QueryHistoryManager.saveQuery(query, false, undefined, duration, res.error);
      notif.showToast({ message: res.error ?? 'Query failed', type: 'error' });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Query failed';
    queryError.value = msg;
    QueryHistoryManager.saveQuery(query, false, undefined, undefined, msg);
    notif.showToast({ message: msg, type: 'error' });
  } finally {
    loading.value = false;
  }
}

/** Tab title: number, statement verb, and rows or changes */
function tabLabel(r: QueryResult, i: number): string {
  const verb = (r.sql ?? '').replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*/, '').split(/\s+/)[0]?.toUpperCase() || 'SQL';
  const detail = r.results.length > 0
    ? `${r.results.length} row${r.results.length !== 1 ? 's' : ''}`
    : `${r.meta?.changes ?? 0} change${r.meta?.changes !== 1 ? 's' : ''}`;
  return `${i + 1}. ${verb} · ${detail}`;
}

function formatSQL() {
  try {
    sql.value = formatSQLQuery(sql.value, { language: 'sql', tabWidth: 2, keywordCase: 'upper' });
  } catch {
    notif.showToast({ message: 'Could not format SQL', type: 'warning' });
  }
}

function loadFromHistory(query: string) {
  sql.value = query;
  showHistory.value = false;
}

/** Exports the result shown: the only one, or the active tab's */
async function handleExport(key: string) {
  const rows = currentResult.value?.results;
  if (!rows?.length) return;
  if (key === 'csv') handleExportCSV(rows, 'query_results.csv');
  else if (key === 'json') handleExportJSON(rows, 'query_results.json');
  else if (key === 'sql') await handleCopySQLInserts(rows, 'query_results');
}

onMounted(() => {
  tablesStore.loadTables(authStore.apiClient);
});
</script>

<style scoped>
.query-view {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background: #ffffff;
}

.query-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid #dde1eb;
  box-shadow: 0 2px 8px rgba(28, 31, 46, 0.05);
  flex-shrink: 0;
  position: relative;
  z-index: 1;
}

.editor-wrapper {
  flex-shrink: 0;
  overflow: hidden;
}

.drag-handle {
  height: 9px;
  flex-shrink: 0;
  cursor: ns-resize;
  background: transparent;
  border-top: 1px solid #dde1eb;
  border-bottom: 1px solid #dde1eb;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s;
}

.drag-handle:hover,
.dragging .drag-handle {
  background: #e8f5ee;
}

.drag-handle-grip {
  width: 32px;
  height: 3px;
  border-radius: 2px;
  background: #d0d0d0;
  transition: background 0.15s;
}

.drag-handle:hover .drag-handle-grip,
.dragging .drag-handle-grip {
  background: #18a058;
}

.results-wrapper {
  flex: 1;
  overflow: hidden;
  min-height: 0;
}

.result-tabs {
  height: 100%;
}

.statement-sql {
  display: block;
  padding: 6px 16px 0;
  font-family: monospace;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.query-view.dragging {
  user-select: none;
  cursor: ns-resize;
}
</style>
