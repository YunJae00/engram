export const DEFAULT_THEME = 'system'

export const themeQuery = (dark: boolean): { theme: 'light' | 'dark' } => ({ theme: dark ? 'dark' : 'light' })

export const firstTheme = (search: string): 'light' | 'dark' => new URLSearchParams(search).get('theme') === 'dark' ? 'dark' : 'light'
