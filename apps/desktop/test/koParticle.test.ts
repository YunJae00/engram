import { describe, expect, it } from 'vitest'
import { tIn } from '../src/renderer/src/i18n'
import { ko } from '../src/renderer/src/i18n-ko'
import { withParticles } from '../src/renderer/src/lib/koParticle'
import { threadT, threadWords } from '../src/renderer/src/lib/threadLang'
import { KO } from '../src/renderer/src/lib/threadLangKo'

describe('Korean particles after a filled value', () => {
  it('picks 이 or 가 for the details pane memory title', () => {
    const title = (name: string) => tIn('ko', 'bots.memoryTitle', { name })
    expect(title('리서치')).toBe('리서치가 나에 대해 기억하는 것')
    expect(title('아침 날씨')).toBe('아침 날씨가 나에 대해 기억하는 것')
    expect(title('새 코멧')).toBe('새 코멧이 나에 대해 기억하는 것')
    expect(title('일정 비서')).toBe('일정 비서가 나에 대해 기억하는 것')
    expect(title('Openus')).toBe('Openus가 나에 대해 기억하는 것')
    expect(title('')).toBe('가 나에 대해 기억하는 것')
  })

  it('handles every particle pair, also after a closing quote', () => {
    expect(tIn('ko', 'card.press', { words: '보내기' })).toBe('“보내기”를 눌러도 될까요?')
    expect(tIn('ko', 'card.press', { words: '저장' })).toBe('“저장”을 눌러도 될까요?')
    expect(tIn('ko', 'card.press', { words: 'Send' })).toBe('“Send”를 눌러도 될까요?')
    expect(tIn('ko', 'routines.askRanToday', { name: '아침 날씨' }).startsWith('"아침 날씨"는 오늘')).toBe(true)
    expect(tIn('ko', 'routines.askRanToday', { name: '뉴스 요약본' }).startsWith('"뉴스 요약본"은 오늘')).toBe(true)
    expect(withParticles('{a}{a:과/와} {b}{b:과/와}', { a: '사과', b: '수박' })).toBe('사과와 수박과')
    expect(withParticles('{a}{a:을/를}', { a: '“리서치”' })).toBe('“리서치”를')
    expect(tIn('ko', 'sidebar.moveTo', { name: '서울' })).toBe('서울로 이동')
    expect(tIn('ko', 'sidebar.moveTo', { name: '집' })).toBe('집으로 이동')
    expect(tIn('ko', 'sidebar.moveTo', { name: '바다' })).toBe('바다로 이동')
    expect(tIn('ko', 'sidebar.moveTo', { name: '폴더 3' })).toBe('폴더 3으로 이동')
    expect(tIn('ko', 'sidebar.moveTo', { name: '폴더 1' })).toBe('폴더 1로 이동')
    expect(tIn('ko', 'sidebar.moveTo', { name: '폴더 2' })).toBe('폴더 2로 이동')
    expect(withParticles('{n}{n:이/가}', { n: 6 })).toBe('6이')
    expect(withParticles('{n}{n:이/가}', { n: 9 })).toBe('9가')
  })

  it('reads a Latin name the way it sounds in Korean', () => {
    const by = (name: string) => withParticles('{name}{name:이/가} 보냄', { name })
    expect(by('Openus')).toBe('Openus가 보냄')
    expect(by('Kate')).toBe('Kate가 보냄')
    expect(by('Robin')).toBe('Robin이 보냄')
    expect(by('Bookbot')).toBe('Bookbot이 보냄')
    expect(by('Frank')).toBe('Frank가 보냄')
    expect(by('Jack')).toBe('Jack이 보냄')
    expect(by('IBM')).toBe('IBM이 보냄')
    expect(by('GPT')).toBe('GPT가 보냄')
    expect(withParticles('{name}{name:으로/로}', { name: 'Excel' })).toBe('Excel로')
    expect(withParticles('{name}{name:은/는}', { name: 'HTML' })).toBe('HTML은')
    expect(withParticles('{name}{name:을/를}', { name: '“Light”' })).toBe('“Light”를')
    expect(withParticles('{name}{name:이/가}', { name: '★' })).toBe('★가')
  })

  it.each([
    ['끝이 모음인 이름', '하나', '하나가', '하나는', '하나를', '하나와', '하나로'],
    ['받침이 있는 이름', '도윤', '도윤이', '도윤은', '도윤을', '도윤과', '도윤으로'],
    ['ㄹ 받침 이름', '은솔', '은솔이', '은솔은', '은솔을', '은솔과', '은솔로'],
    ['라틴 글자 모음', 'Mina', 'Mina가', 'Mina는', 'Mina를', 'Mina와', 'Mina로'],
    ['라틴 글자 자음', 'Ben', 'Ben이', 'Ben은', 'Ben을', 'Ben과', 'Ben으로'],
    ['라틴 글자 l', 'Paul', 'Paul이', 'Paul은', 'Paul을', 'Paul과', 'Paul로'],
    ['숫자 2', '봇 2', '봇 2가', '봇 2는', '봇 2를', '봇 2와', '봇 2로'],
    ['숫자 3', '봇 3', '봇 3이', '봇 3은', '봇 3을', '봇 3과', '봇 3으로'],
    ['숫자 7', '봇 7', '봇 7이', '봇 7은', '봇 7을', '봇 7과', '봇 7로'],
    ['그림 글자로 끝나는 이름', '도윤🌿', '도윤🌿이', '도윤🌿은', '도윤🌿을', '도윤🌿과', '도윤🌿으로'],
    ['풀어 쓴 자모', '도윤'.normalize('NFD'), ...['이', '은', '을', '과', '으로'].map(one => '도윤'.normalize('NFD') + one)],
  ])('%s', (_kind, name, ...said) => {
    expect(['이/가', '은/는', '을/를', '과/와', '으로/로'].map(pair => withParticles(`{name}{name:${pair}}`, { name }))).toEqual(said)
  })

  it('no Korean line spells out both forms of a particle', () => {
    for (const [key, value] of [...Object.entries(ko), ...Object.entries(KO)]) expect(value, key).not.toMatch(/[가-힣]\([가-힣]\)|\([가-힣]\)[가-힣]/)
    expect(threadWords('ko').appGate('메신저', '저장')).toContain('“저장”을 진행')
    expect(threadWords('ko').appGate('메신저', '새로 고치기')).toContain('“새로 고치기”를 진행')
    expect(threadWords('ko').foregroundTaken('한글')).toContain('한글이 창을')
  })

  it('a thread line fills its particle the same way', () => {
    expect(threadT('ko')('request.from', { name: 'Openus' })).toBe('Openus가 맡긴 일')
    expect(threadT('ko')('request.from', { name: '숙소조사' })).toBe('숙소조사가 맡긴 일')
    expect(threadT('ko')('request.from', { name: '하람' })).toBe('하람이 맡긴 일')
  })

  it('leaves unknown placeholders and English untouched', () => {
    expect(withParticles('{missing}{missing:이/가} {name}', { name: '리서치' })).toBe('{missing}{missing:이/가} 리서치')
    expect(tIn('en', 'bots.memoryTitle', { name: '리서치' })).toBe('What 리서치 remembers about you')
    expect(tIn('en', 'sidebar.moveTo', { name: '집' })).not.toContain('으로')
  })
})
