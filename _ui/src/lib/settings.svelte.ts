// Loads and saves the admin settings; the tabs share one copy.

import { api, type AdminSettings } from './api'

export type Role = { name: string; description?: string; permissions: string[] }

class SettingsStore {
  current = $state<AdminSettings>()
  roles = $state<Role[]>([])
  error = $state('')
  loading = $state(false)

  async load() {
    this.loading = true
    try {
      const r = await api.settings()
      this.current = r.settings
      this.roles = r.roles
      this.error = ''
    } catch (e) {
      this.error = (e as Error).message
    } finally {
      this.loading = false
    }
  }

  async save(next: AdminSettings) {
    this.current = (await api.saveSettings(next)).settings
  }
}

export const settings = new SettingsStore()
