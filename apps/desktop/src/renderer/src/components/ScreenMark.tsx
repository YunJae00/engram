import { Monitor } from 'lucide-react'
import { t } from '../i18n.js'

export const ScreenMark = () => <i className="screen-mark" data-testid="screen-mark" role="img" aria-label={t('presence.screen')} title={t('presence.screen')}><Monitor size={8} aria-hidden /></i>
