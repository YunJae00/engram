import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright-core'
import type { BrowserTabDto } from '../shared/types.js'
import { lanePage, lanePages, watchAgentPages } from './agent-browser.js'
import { broadcast } from './engine-health.js'
import { refreshNativeLayout } from './native-layout.js'

const ids = new WeakMap<Page, string>()
const titles = new WeakMap<Page, { url: string; title: string }>()
function idOf(page: Page): string {
  let id = ids.get(page)
  if (!id) { id = randomUUID(); ids.set(page, id) }
  return id
}
function snapshot(lane: string): BrowserTabDto[] {
  return lanePages(lane).map(page => ({ id: idOf(page), url: page.url(), title: titles.get(page)?.url === page.url() ? titles.get(page)?.title : undefined, active: page === lanePage(lane) }))
}

export function registerBrowserTabs(): void {
  const watched = new WeakSet<Page>()
  const changed = (lane: string) => broadcast({ type: 'agent:tabs', lane, tabs: snapshot(lane) })
  watchAgentPages((page, lane) => {
    if (!lane) return
    if (!watched.has(page)) {
      watched.add(page)
      const title = async () => {
        const url = page.url()
        try {
          const value = (await page.title()).trim().slice(0, 160)
          if (page.isClosed() || page.url() !== url) return
          titles.set(page, { url, title: value }); changed(lane)
        } catch {}
      }
      page.on('domcontentloaded', () => { void title() })
      void title()
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) changed(lane) })
      page.on('close', () => { changed(lane); void refreshNativeLayout() })
    }
    changed(lane)
    void refreshNativeLayout()
  })
}
