export const SETTINGS_TABS = ['account', 'credits', 'buy', 'notifications', 'providers'] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

export type AppSearch = { settings?: SettingsTab }

export function validateAppSearch(search: Record<string, unknown>): AppSearch {
  const tab = search.settings
  return SETTINGS_TABS.includes(tab as SettingsTab) ? { settings: tab as SettingsTab } : {}
}
