import { describe, expect, it } from 'vitest'
import {
  classifyWall,
  findChrome,
  installedBrowsers,
  setAgentBrowser,
  webTwin,
} from '../src/main/agent-browser.js'
import { fileURLToPath } from 'node:url'

describe('webTwin', () => {
  const here = fileURLToPath(import.meta.url)

  it('stays off when nothing is set or the mode is unknown', () => {
    expect(webTwin({})).toBeUndefined()
    expect(webTwin({ ENGRAM_WEB_TWIN: here })).toBeUndefined()
    expect(webTwin({ ENGRAM_WEB_TWIN: here, ENGRAM_WEB_TWIN_MODE: 'mirror' })).toBeUndefined()
  })

  it('replays only a file that exists', () => {
    expect(webTwin({ ENGRAM_WEB_TWIN: `${here}.absent.har`, ENGRAM_WEB_TWIN_MODE: 'replay' })).toBeUndefined()
    expect(webTwin({ ENGRAM_WEB_TWIN: here, ENGRAM_WEB_TWIN_MODE: 'replay' })).toEqual({ file: here, update: false })
  })

  it('records into a new file', () => {
    expect(webTwin({ ENGRAM_WEB_TWIN: `${here}.fresh.har`, ENGRAM_WEB_TWIN_MODE: 'record' })).toEqual({ file: `${here}.fresh.har`, update: true })
  })
})

describe('classifyWall', () => {
  it('reads a human check from title or text', () => {
    expect(classifyWall('https://a.com/x', 'Are you a robot?', '', false)).toBe('captcha')
    expect(classifyWall('https://a.com/x', 'Site', 'complete the CAPTCHA to continue', false)).toBe('captcha')
    expect(classifyWall('https://a.com/x', 'Just a moment', 'Cloudflare is checking your browser', false)).toBe('captcha')
    expect(classifyWall('https://rail.example/ticket', 'Tickets', '안내 메시지 자동화된 요청으로 감지되어 차단되었습니다. CODE : -8003', false)).toBe('captcha')
    expect(classifyWall('https://a.com/x', 'Site', 'Your automated requests were blocked', false)).toBe('captcha')
    expect(classifyWall('https://a.com/x', 'Macros', '자동화 도구 사용법 강의', false)).toBeNull()
  })

  it('reads a login wall from a password field, or from a page asking for a credential', () => {
    expect(classifyWall('https://a.com/page', 'Welcome', 'enter your credentials', true)).toBe('login')
    expect(classifyWall('https://a.com/login', 'Sign in', 'Username\nPassword', false)).toBe('login')
    expect(classifyWall('https://sso.corp.com/sign-in?next=/wiki', 'SSO', '인증번호를 입력하세요', false)).toBe('login')
  })

  it('reads a page with a sidebar sign-in box and a long body, as a portal or community post has, instead of calling it a wall', () => {
    const post = '오늘 아침 동네 빵집에 새로 나온 무화과 깜빠뉴를 사 봤어요. 겉은 바삭하고 속은 촉촉했어요. '.repeat(40)
    expect(classifyWall('https://cafe.example/board/123', '동네 빵집 후기', `로그인\n아이디\n비밀번호\n${post}`, true)).toBeNull()
    expect(classifyWall('https://cafe.example/board/123', '동네 빵집 후기', '로그인\n아이디\n비밀번호\n짧은 안내', true)).toBe('login')
  })

  it('carries on through an auth page that asks for nothing', () => {
    expect(classifyWall('https://a.com/login', 'Site', 'plain text', false)).toBe(null)
    expect(classifyWall('https://sso.corp.com/sso/redirect', 'Signing you in', 'Continue', false)).toBe(null)
  })

  it('lets an ordinary article through', () => {
    expect(classifyWall('https://a.com/blog/post', 'A post about signing paperwork', 'body text', false)).toBe(null)
  })

  it('captcha wins over a password field — the check comes first', () => {
    expect(classifyWall('https://a.com/login', 'Verify you are human', '', true)).toBe('captcha')
  })
})

describe('the browser is chosen, not assumed', () => {
  it('offers every installed browser under its own name', () => {
    const names = installedBrowsers().map((one) => one.name)
    for (const browser of installedBrowsers()) {
      expect(browser.path.length).toBeGreaterThan(0)
      expect(browser.name).not.toBe('')
    }
    expect(new Set(names).size).toBe(names.length)
  })

  it('uses the browser the person picked once one is set', async () => {
    const picked = installedBrowsers().at(-1)
    setAgentBrowser(picked?.path ?? null)
    try { expect(await findChrome()).toBe(picked?.path ?? null) } finally { setAgentBrowser(null) }
  })
})

describe('a human check in any of the words the big search pages use', () => {
  it('reads the last-step and real-person phrasings, in English and Korean', () => {
    expect(classifyWall('https://s.example/search?q=x', 'x - Search', 'One last step. Please solve this puzzle so we know you are a real person', false)).toBe('captcha')
    expect(classifyWall('https://s.example/search?q=x', 'x', 'Google의 시스템이 컴퓨터 네트워크에서 비정상적인 트래픽을 감지했습니다', false)).toBe('captcha')
    expect(classifyWall('https://s.example/search?q=x', 'x', '이 페이지는 로봇이 아니라 실제 사용자가 요청을 보내고 있는지를 확인하는 페이지입니다', false)).toBe('captcha')
  })
})
