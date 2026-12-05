import { workBlocks } from '../lib/pendingStatus.js'
import { readsKorean } from '../lib/threadLang.js'
import { Answer } from './Answer.js'

export function BotWork({ busy, lines, lang }: { busy: boolean; lines: string[]; lang?: 'en' | 'ko' }) {
  const said = workBlocks(lines).filter(block => block.type === 'you' || (block.type === 'said' && (lang !== 'ko' || readsKorean(block.text))))
  if (!said.length) return null
  return <div className={busy ? 'bot-work' : 'bot-work done'} data-testid={busy ? 'bot-work' : 'bot-work-done'}>
    <ol className="bot-work-lines" data-testid="bots-work-lines">
      {said.map((block, index) => block.type === 'you'
        ? <li key={index} className="bot-work-line you"><span className="chat-user-text">{block.text}</span></li>
        : block.type === 'said' && <li key={index} className="bot-work-line said"><Answer text={block.text} compact /></li>)}
    </ol>
  </div>
}
