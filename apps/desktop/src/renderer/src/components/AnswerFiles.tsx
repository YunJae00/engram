import { File, FileArchive, FileCode, FileImage, FileSpreadsheet, FileText, FolderOpen, Presentation, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n.js'
import { fileInfo, useNewer } from '../lib/docTabs.js'
import { motionMs } from '../lib/motion.js'
import type { AnswerFile } from '../markdown.js'

const KINDS: [RegExp, LucideIcon][] = [
  [/\.(xlsx|xls|csv|tsv)$/i, FileSpreadsheet],
  [/\.(pptx|ppt)$/i, Presentation],
  [/\.(png|jpe?g|gif|webp|svg)$/i, FileImage],
  [/\.(py|js|ts|sh|ps1|html)$/i, FileCode],
  [/\.zip$/i, FileArchive],
  [/\.(docx|doc|pdf|md|txt|json|hwpx?)$/i, FileText],
]
const sizeLabel = (bytes: number) => bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

function AnswerFileCard({ file }: { file: AnswerFile }) {
  const [size, setSize] = useState<number>()
  const [url, setUrl] = useState('')
  useEffect(() => {
    let active = true, objectUrl = ''
    void fileInfo(file.id).then(info => {
      if (!active) return
      setSize(info.size)
      if (info.thumb) setUrl(objectUrl = URL.createObjectURL(new Blob([new Uint8Array(info.thumb.data)], { type: info.thumb.mime })))
    }).catch(() => undefined)
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [file.id])
  const Icon = KINDS.find(([pattern]) => pattern.test(file.name))?.[1] ?? File
  const kind = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toUpperCase()
  const reveal = t(navigator.platform.startsWith('Win') ? 'file.revealWin' : 'file.reveal')
  const newer = useNewer(file.id)
  const changed = t('file.changed')
  return <div className="answer-file-item">
    <div className="answer-file-box">
      <button type="button" className={`chat-file-card answer-file${url ? ' media' : ''}`} title={file.name} data-testid="answer-file" data-file={file.id}
        onClick={() => window.dispatchEvent(new CustomEvent('engram:open-artifact', { detail: file.id }))}>
        {url && <img src={url} alt={file.name} data-testid="answer-file-thumb" />}
        <span className="chat-file-label"><Icon size={19} strokeWidth={1.8} aria-hidden /><span><strong>{file.name}</strong>{(kind || size !== undefined) && <small data-testid="answer-file-size">{[kind, size === undefined ? undefined : sizeLabel(size)].filter(Boolean).join(' · ')}</small>}</span></span>
      </button>
      <button type="button" className="chat-file-action answer-file-reveal" data-testid="answer-file-reveal" aria-label={`${reveal}: ${file.name}`} title={reveal}
        onClick={() => void window.engram.artifactReveal(file.id)}><FolderOpen size={13} aria-hidden /></button>
    </div>
    {newer && <button type="button" className="answer-file-newer" data-testid="answer-file-newer" aria-label={`${changed}: ${file.name}`}
      onClick={() => {
        const card = [...document.querySelectorAll<HTMLElement>('[data-testid="answer-file"]')].filter(one => one.dataset.file === newer).at(-1)
        card?.scrollIntoView({ block: 'center', behavior: motionMs('--motion') ? 'smooth' : 'auto' })
        card?.focus({ preventScroll: true })
      }}>{changed}</button>}
  </div>
}

export function AnswerFiles({ files }: { files: AnswerFile[] }) {
  return <div className="chat-file-list answer-files">{files.map(file => <AnswerFileCard key={file.id} file={file} />)}</div>
}
