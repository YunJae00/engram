import type { Reader } from './people-text.js'
export interface WebPage {
  requestedUrl?: string
  observation?: { page: string; document: number; revision: number }
  url: string
  title: string
  text: string
  links?: { text: string; url: string }[]
  controls?: string[]
  hidden?: string
  dialog?: string
  faults?: string[]
  downloads?: string[]
  wall?: 'login' | 'captcha'
  status?: number
}

export interface PageMove {
  ok: boolean
  refused?: string
  error?: string
  changed?: boolean
  theirs?: boolean
  later?: boolean
  committed?: boolean
  left?: true
}

export interface WebCourier {
  fetchPage(url: string, signal?: AbortSignal): Promise<WebPage>
  readOpen?(signal?: AbortSignal): Promise<WebPage>
  followRedirect?(url: string, signal?: AbortSignal): Promise<string | null>
  typeInto?(field: string, text: string, signal?: AbortSignal): Promise<{ ok: boolean }>
  clickOn?(target: string, signal?: AbortSignal): Promise<{ ok: boolean }>
  press?(target: string, signal?: AbortSignal): Promise<PageMove>
  typeText?(target: string, text: string, enter: boolean, signal?: AbortSignal, reader?: Reader): Promise<PageMove>
  choose?(target: string, option: string, signal?: AbortSignal): Promise<PageMove>
  scroll?(to: string, signal?: AbortSignal): Promise<PageMove>
  hover?(target: string, signal?: AbortSignal): Promise<PageMove>
  pressKey?(key: string, signal?: AbortSignal): Promise<PageMove>
  askBeforePress?(what: { words: string; url: string }): Promise<'approve' | 'always' | 'cancel'>
  pressPoint?(x: number, y: number, signal?: AbortSignal): Promise<PageMove>
  reveal?(word: string, signal?: AbortSignal): Promise<PageMove>
  look?(signal?: AbortSignal): Promise<{ data: string; mimeType: string } | null>
}
