import { PRIVACY_PANE } from './desktop-failure.js'
export { PRIVACY_PANE }

export const isPrivacyPane = (raw: string): boolean => (Object.values(PRIVACY_PANE) as string[]).includes(raw)

export function isAllowedExternalUrl(raw: string): boolean {
  return isPrivacyPane(raw) || (URL.canParse(raw) && ['http:', 'https:'].includes(new URL(raw).protocol))
}

export function allowNavigation(targetUrl: string, devServerUrl: string | undefined): boolean {
  let target: URL
  try {
    target = new URL(targetUrl)
  } catch {
    return false
  }
  if (devServerUrl) {
    try {
      return target.origin === new URL(devServerUrl).origin
    } catch {
      return false
    }
  }
  return target.protocol === 'file:'
}

export const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')
