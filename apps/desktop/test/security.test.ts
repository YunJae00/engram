import { describe, expect, it } from 'vitest'
import { allowNavigation, isAllowedExternalUrl, RENDERER_CSP } from '../src/main/security.js'

describe('isAllowedExternalUrl (shell.openExternal gate)', () => {
  it('allows http and https pages on any host, so an answer link opens in the browser', () => {
    expect(isAllowedExternalUrl('https://github.com/new?name=x&visibility=private')).toBe(true)
    expect(isAllowedExternalUrl('https://finance.naver.com/marketindex/')).toBe(true)
    expect(isAllowedExternalUrl('http://weather.example.kr/seoul')).toBe(true)
  })

  it('refuses every other scheme', () => {
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedExternalUrl('data:text/html,<script>1</script>')).toBe(false)
    expect(isAllowedExternalUrl('mailto:someone@example.com')).toBe(false)
    expect(isAllowedExternalUrl('engram-artifact:abc')).toBe(false)
    expect(isAllowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_Camera')).toBe(false)
  })

  it('refuses what is not an address', () => {
    expect(isAllowedExternalUrl('not a url')).toBe(false)
    expect(isAllowedExternalUrl('')).toBe(false)
  })
})

describe('allowNavigation (will-navigate / will-redirect gate)', () => {
  it('production: only file: URLs (the bundled renderer) may be navigated to', () => {
    expect(allowNavigation('file:///C:/app/renderer/index.html', undefined)).toBe(true)
    expect(allowNavigation('file:///C:/app/renderer/index.html#quick', undefined)).toBe(true)
    expect(allowNavigation('https://evil.com', undefined)).toBe(false)
    expect(allowNavigation('http://localhost:5173', undefined)).toBe(false)
    expect(allowNavigation('data:text/html,x', undefined)).toBe(false)
    expect(allowNavigation('garbage', undefined)).toBe(false)
  })

  it('dev: only the dev server origin is allowed, everything else denied', () => {
    const dev = 'http://localhost:5173'
    expect(allowNavigation('http://localhost:5173/index.html', dev)).toBe(true)
    expect(allowNavigation('http://localhost:5173/#quick', dev)).toBe(true)
    expect(allowNavigation('http://localhost:9999', dev)).toBe(false)
    expect(allowNavigation('https://github.com', dev)).toBe(false)
    expect(allowNavigation('file:///C:/app/index.html', dev)).toBe(false)
  })
})

describe('RENDERER_CSP', () => {
  it('scopes scripts to self and forbids plugins / base / form hijacking', () => {
    expect(RENDERER_CSP).toContain("script-src 'self'")
    expect(RENDERER_CSP).toContain("default-src 'self'")
    expect(RENDERER_CSP).toContain("object-src 'none'")
    expect(RENDERER_CSP).toContain("base-uri 'none'")
    expect(RENDERER_CSP).toContain("form-action 'none'")
    expect(RENDERER_CSP).not.toContain('unsafe-eval')
    expect(RENDERER_CSP).not.toContain('http://')
    expect(RENDERER_CSP).not.toContain('https://')
  })
})

it('allows only the exact Accessibility settings link', () => {
  expect(isAllowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')).toBe(true)
  expect(isAllowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')).toBe(false)
  expect(isAllowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility&other=1')).toBe(false)
})
