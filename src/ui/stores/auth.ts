import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { ApiClient } from '@/lib/api';
import router from '@/router';
import type { KeyPermissions } from '@/types';

export const useAuthStore = defineStore('auth', () => {
  const apiKey = ref<string>(localStorage.getItem('d1_api_key') ?? '');
  const isAuthenticated = ref(false);
  const hasKeys = ref<boolean | null>(null);
  const hasCheckedKeysStatus = ref(false);
  /** Permissions of the signed-in key; null until loaded */
  const permissions = ref<KeyPermissions | null>(null);

  const apiClient = computed(() => new ApiClient(apiKey.value));

  // The server enforces every permission; these only decide what the UI offers.
  // Until permissions are loaded, assume the least.
  const isAdmin = computed(() => permissions.value?.role === 'admin');
  const canWrite = computed(() => permissions.value?.role === 'admin' || permissions.value?.role === 'readwrite');
  /** Raw SQL is unavailable to non-admin keys limited to specific tables */
  const canQuery = computed(() => !!permissions.value && (permissions.value.role === 'admin' || permissions.value.tables === null));

  async function checkKeysStatus() {
    try {
      const res = await fetch('/api/keys/status');
      const result = await res.json();
      if (result.success && result.data) {
        hasKeys.value = result.data.hasKeys;
      } else {
        hasKeys.value = true;
      }
    } catch {
      hasKeys.value = true;
    } finally {
      hasCheckedKeysStatus.value = true;
    }
  }

  let permissionsRequest: Promise<void> | null = null;

  /** Loads the signed-in key's permissions once; signs out if the key no longer works. */
  function ensurePermissions(): Promise<void> {
    if (permissions.value || !apiKey.value) return Promise.resolve();
    permissionsRequest ??= (async () => {
      try {
        const res = await apiClient.value.getCurrentKey();
        if (res.success && res.data) {
          permissions.value = res.data;
        } else if (res.error === 'Unauthorized') {
          logout();
        }
      } catch {
        // Network error: leave permissions unset, the UI stays least-privileged
      } finally {
        permissionsRequest = null;
      }
    })();
    return permissionsRequest;
  }

  async function login(key: string) {
    apiKey.value = key;
    isAuthenticated.value = true;
    permissions.value = null;
    localStorage.setItem('d1_api_key', key);
    await ensurePermissions();
  }

  function logout() {
    apiKey.value = '';
    isAuthenticated.value = false;
    permissions.value = null;
    localStorage.removeItem('d1_api_key');
    router.push({ name: 'login' });
  }

  // Auto-authenticate from saved key on store init
  if (apiKey.value) {
    isAuthenticated.value = true;
  }

  return {
    apiKey, isAuthenticated, hasKeys, hasCheckedKeysStatus, apiClient,
    permissions, isAdmin, canWrite, canQuery,
    checkKeysStatus, ensurePermissions, login, logout,
  };
});
