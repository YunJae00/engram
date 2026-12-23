import { t } from '../i18n.js'
import { DialogHeader } from './DialogHeader.js'

export function LoadingRows({ label }: { label: string }) {
  return (
    <div className="settings-skeleton" role="status" aria-label={label}>
      {Array.from({ length: 7 }, (_, index) => (
        <div key={index} className="settings-skeleton-row" aria-hidden="true">
          <span className="skeleton-line" style={{ width: `${28 + ((index * 17) % 30)}%` }} />
          <span className="skeleton-line short" />
        </div>
      ))}
    </div>
  )
}

export function SettingsLoading({ failed, onClose, onRetry }: { failed: boolean; onClose(): void; onRetry(): void }) {
  return (
    <>
      <DialogHeader closeLabel={t('settings.cancel')} onClose={onClose}>{t('settings.title')}</DialogHeader>
      {failed ? <div className="settings-load-error" role="alert"><p>{t('settings.loadFailed')}</p><button className="secondary" onClick={onRetry}>{t('settings.retry')}</button></div> : <LoadingRows label={t('settings.loading')} />}
    </>
  )
}
