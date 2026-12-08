import type { ElectronApplication, Page } from '@playwright/test'

export function listWindow(app: ElectronApplication, timeout?: number): Promise<Page>
export function roomWindow(app: ElectronApplication, room?: string, timeout?: number): Promise<Page>
