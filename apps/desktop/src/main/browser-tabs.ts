import { randomUUID } from 'node:crypto'
import type { Page, Request } from 'playwright-core'
import type { BrowserTabDto } from '../shared/types.js'
import { lanePage, lanePages, showLanePage, watchAgentPages } from './agent-browser.js'
import { broadcast } from './engine-health.js'
import { refreshNativeLayout } from './native-layout.js'
import { requestFrame } from './stalled-scripts.js'

const ids = new WeakMap<Page, string>()
const titles = new WeakMap<Page, { url: string; title: string }>()
const loading = new WeakSet<Page>()
function idOf(page: Page): string {
  let id = ids.get(page)
  if (!id) { id = randomUUID(); ids.set(page, id) }
  return id
}
export function laneTabs(lane: string): BrowserTabDto[] {
  return lanePages(lane).map(page => ({ id: idOf(page), url: page.url(), title: titles.get(page)?.url === page.url() ? titles.get(page)?.title : undefined, active: page === lanePage(lane), loading: loading.has(page) }))
}

export function selectTab(lane: string, id: string): void {
  const page = lanePages(lane).find(one => ids.get(one) === id)
  if (page) showLanePage(lane, page)
}

export function registerBrowserTabs(): void {
  const watched = new WeakSet<Page>()
  const changed = (lane: string) => broadcast({ type: 'agent:tabs', lane, tabs: laneTabs(lane) })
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
      const ownNavigation = (request: Request) => request.isNavigationRequest() && requestFrame(request) === page.mainFrame()
      const settled = () => { if (loading.delete(page)) changed(lane); void title() }
      page.on('request', request => { if (ownNavigation(request) && !loading.has(page)) { loading.add(page); changed(lane) } })
      page.on('requestfailed', request => { if (ownNavigation(request)) settled() })
      page.on('download', settled)
      page.on('load', settled)
      page.on('domcontentloaded', () => { void title() })
      void title()
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) changed(lane) })
      page.on('close', () => { changed(lane); void refreshNativeLayout() })
    }
    changed(lane)
    void refreshNativeLayout()
  })
}
