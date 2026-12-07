import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { vaultPaths } from 'core'

import { botNativeTools, mentionedOutputs, nativeDecision, nativeSummary, rememberWorkFolder, workFolderFor, type NativePolicy } from '../src/main/native-tools.js'
import { existsSync, readFileSync } from 'node:fs'
import { COMMAND_DELETE_RULE, sessionFlags, sessionRules } from 'core/src/prompt'

const HOME = ['documents', 'desktop', 'downloads'].map(name => join('C:/home', name))

let root: string, cwd: string, documents: string, cache: string, privateDir: string
const policy = (ask?: NativePolicy['ask']): NativePolicy => ({ cwd, roots: [cwd, join(cache, 'artifacts'), documents], cacheDir: cache, privateDir, commands: { allowed: false }, ...(ask ? { ask } : {}) })
beforeEach(async () => {
  await mkdir(resolve('tmp'), { recursive: true })
  root = await mkdtemp(resolve('tmp/native-tools-'))
  documents = join(root, 'documents'); cache = join(documents, 'vault', '.engram'); cwd = join(cache, 'work', 'bot-1'); privateDir = join(documents, 'vault', 'private')
  await Promise.all([cwd, privateDir, join(cache, 'artifacts'), join(cache, 'chat-attachments'), join(root, 'outside')].map(path => mkdir(path, { recursive: true })))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('native tool policy', () => {
  it('reads where the person already lets the bot look, and nowhere else', async () => {
    expect((await nativeDecision(policy(), 'Read', { file_path: join(documents, 'report.xlsx') })).behavior).toBe('allow')
    expect((await nativeDecision(policy(), 'Grep', { pattern: 'total' })).behavior).toBe('allow')
    expect((await nativeDecision(policy(), 'Read', { file_path: 'notes.txt' })).behavior).toBe('allow')
    expect((await nativeDecision(policy(), 'Read', { file_path: join(privateDir, 'secret.md') })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'Read', { file_path: join(documents, '..', 'other', 'x.txt') })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'Read', { file_path: join(root, 'outside', 'x.txt') })).message).toContain('attach')
  })

  it('reads what the person keeps in their workspace, but not Openus\'s store or another chat\'s task folder, and writes nothing there', async () => {
    const workspace = join(root, 'ws'), store = join(workspace, '.engram'), mine = join(workspace, 'tasks', 'bot-1')
    await Promise.all([join(workspace, 'fixtures'), store, mine, join(workspace, 'tasks', 'bot-2')].map(path => mkdir(path, { recursive: true })))
    const inside: NativePolicy = { cwd: mine, roots: [mine], workspace, cacheDir: store, privateDir, commands: { allowed: false }, named: 'fixtures/meeting-notes.md 오타 고쳐줘\nbots.json이랑 theirs.md, kept.md도 봐줘' }
    const decide = async (name: string, input: Record<string, unknown>) => (await nativeDecision(inside, name, input)).behavior
    expect(await decide('Read', { file_path: join(workspace, 'fixtures', 'meeting-notes.md') })).toBe('allow')
    expect(await decide('Glob', { pattern: '*.pdf', path: join(workspace, 'fixtures') })).toBe('allow')
    expect(await decide('Read', { file_path: join(mine, 'draft.md') })).toBe('allow')
    expect(await decide('Read', { file_path: join(store, 'bots.json') })).toBe('deny')
    expect(await decide('Read', { file_path: join(workspace, 'tasks', 'bot-2', 'theirs.md') })).toBe('deny')
    expect(await decide('Grep', { pattern: 'x', path: workspace })).toBe('deny')
    expect(await decide('Grep', { pattern: 'x', path: join(workspace, 'tasks') })).toBe('deny')
    expect(await decide('Write', { file_path: join(workspace, 'fixtures', 'new.md'), content: 'x' })).toBe('deny')
    await Promise.all([join(workspace, 'fixtures', 'meeting-notes.md'), join(store, 'bots.json'), join(workspace, 'tasks', 'bot-2', 'theirs.md'), join(privateDir, 'kept.md')].map(path => writeFile(path, 'x')))
    expect(await decide('Edit', { file_path: join(workspace, 'fixtures', 'meeting-notes.md'), old_string: 'x', new_string: 'y' })).toBe('allow')
    expect(await decide('Write', { file_path: join(workspace, 'fixtures', 'meeting-notes.md'), content: 'y' })).toBe('allow')
    expect(await decide('Edit', { file_path: join(workspace, 'fixtures'), old_string: 'x', new_string: 'y' })).toBe('deny')
    expect(await decide('Edit', { file_path: join(store, 'bots.json'), old_string: 'x', new_string: 'y' })).toBe('deny')
    expect(await decide('Edit', { file_path: join(workspace, 'tasks', 'bot-2', 'theirs.md'), old_string: 'x', new_string: 'y' })).toBe('deny')
    expect(await decide('Edit', { file_path: join(privateDir, 'kept.md'), old_string: 'x', new_string: 'y' })).toBe('deny')
    expect((await nativeDecision({ ...inside, mode: 'plan' }, 'Edit', { file_path: join(workspace, 'fixtures', 'meeting-notes.md'), old_string: 'x', new_string: 'y' })).behavior).toBe('deny')
    expect(await decide('Read', { file_path: join(root, 'outside', 'x.txt') })).toBe('deny')
  })

  it('writes a new file into an in-box folder the person named, and refuses every neighbour', async () => {
    const workspace = join(root, 'ws'), mine = join(workspace, 'tasks', 'bot-1'), store = join(workspace, '.engram'), privateBox = join(workspace, 'private'), outside = join(root, 'elsewhere')
    await Promise.all([join(workspace, '가마일지', '유약'), join(workspace, '납품'), mine, join(workspace, 'tasks', 'bot-2'), store, privateBox, join(outside, '가마일지')].map(path => mkdir(path, { recursive: true })))
    await writeFile(join(workspace, '가마일지', '2월.txt'), 'x')
    const asked = (named?: string): NativePolicy => ({ cwd: mine, roots: [mine], workspace, cacheDir: store, privateDir: privateBox, commands: { allowed: false }, ...(named ? { named } : {}) })
    const write = async (policy: NativePolicy, path: string) => (await nativeDecision(policy, 'Write', { file_path: path, content: '1230도' })).behavior
    const said = '오늘 가마 기록을 가마일지에 3월.txt로 남겨줘'
    expect(await write(asked(said), join(workspace, '가마일지', '3월.txt'))).toBe('allow')
    expect(await write(asked('가마일지 폴더 안에 새 메모 하나 만들어'), join(workspace, '가마일지', '메모.txt'))).toBe('allow')
    expect(await write(asked('오늘 가마 기록 남겨줘'), join(workspace, '가마일지', '3월.txt'))).toBe('deny')
    expect(await write(asked(), join(workspace, '가마일지', '3월.txt'))).toBe('deny')
    expect(await write(asked(said), join(workspace, '납품', '3월.txt'))).toBe('deny')
    expect(await write(asked(said), join(workspace, '가마일지', '2월.txt'))).toBe('deny')
    expect(await write(asked(said), join(workspace, '가마일지', '새폴더', '3월.txt'))).toBe('deny')
    expect(await write(asked(said), join(workspace, '가마일지', '..', '납품', '3월.txt'))).toBe('deny')
    expect(await write(asked(said), join(outside, '가마일지', '3월.txt'))).toBe('deny')
    expect(await write(asked('.engram에 3월.txt 남겨줘'), join(store, '3월.txt'))).toBe('deny')
    expect(await write(asked('private에 3월.txt 남겨줘'), join(privateBox, '3월.txt'))).toBe('deny')
    expect(await write(asked('bot-2에 3월.txt 남겨줘'), join(workspace, 'tasks', 'bot-2', '3월.txt'))).toBe('deny')
    expect(await write(asked('유약 폴더에 3월.txt 남겨줘'), join(workspace, '가마일지', '유약', '3월.txt'))).toBe('allow')
    expect(await write(asked('오늘 정리한 거 아무 데나 둬'), join(mine, '3월.txt'))).toBe('allow')
  })

  it('turns a new file aimed at one of the person\'s folders but resolved inside the task folder into the route that saves it there', async () => {
    const workspace = join(root, 'ws'), mine = join(workspace, 'tasks', 'bot-1'), store = join(workspace, '.engram')
    await Promise.all([join(workspace, '가마일지', '유약'), mine, store, join(mine, '초안')].map(path => mkdir(path, { recursive: true })))
    const asked: NativePolicy = { cwd: mine, roots: [mine], workspace, cacheDir: store, privateDir, commands: { allowed: false }, named: '가마일지 유약 폴더에 오늘 온도 적어둬' }
    const refused = await nativeDecision(asked, 'Write', { file_path: '가마일지/유약/온도.txt', content: '1230도' })
    expect(refused.behavior).toBe('deny')
    expect(refused.message).toContain('file_create_copy, name "가마일지/유약/온도.txt"')
    expect((await nativeDecision(asked, 'Write', { file_path: join(mine, '초안', '온도.txt'), content: 'x' })).behavior).toBe('allow')
    expect((await nativeDecision(asked, 'Write', { file_path: '온도.txt', content: 'x' })).behavior).toBe('allow')
    expect((await nativeDecision(asked, 'Write', { file_path: '.engram/온도.txt', content: 'x' })).behavior).toBe('allow')
    expect((await nativeDecision(asked, 'Write', { file_path: join(workspace, '가마일지', '유약', '온도.txt'), content: 'x' })).behavior).toBe('allow')
  })

  it('answers a sandboxed write it never decided with the route to the person\'s folder, wherever the runtime aimed it', async () => {
    const paths = vaultPaths(join(root, 'box'))
    const tools = async (mode?: 'auto') => botNativeTools({ paths, channel: 'bot-n', home: HOME, commands: 'sandboxed', ...(mode ? { mode } : {}), onStep: vi.fn(), audit: vi.fn() })
    const auto = await tools('auto')
    await mkdir(join(paths.workspace, '납품'), { recursive: true })
    const call = (native: Awaited<ReturnType<typeof tools>>, path: string) => native.onCall?.('Write', { file_path: path })
    expect(call(auto, join(auto.cwd, '납품', '3월.md'))).toContain('name "납품/3월.md"')
    expect(call(auto, `${join(auto.cwd, '메모.md')}, ${join(paths.workspace, '납품', '3월.md')}`)).toContain('name "납품/3월.md"')
    expect(call(auto, join(auto.cwd, '3월.md'))).toBeUndefined()
    expect(call(auto, join(paths.workspace, '3월.md'))).toBeUndefined()
    expect(auto.onCall?.('Bash', { command: 'ls 납품' })).toBeUndefined()
    const asking = await tools()
    expect(call(asking, join(paths.workspace, '납품', '3월.md'))).toBeUndefined()
    expect(call(asking, join(asking.cwd, '납품', '3월.md'))).toContain('name "납품/3월.md"')
  })

  it('changes in place only a workspace file the person named: not one they did not name, not one outside, and never a delete', async () => {
    const workspace = join(root, 'ws'), mine = join(workspace, 'tasks', 'bot-1'), outside = join(root, 'elsewhere')
    await Promise.all([join(workspace, 'fixtures'), mine, outside].map(path => mkdir(path, { recursive: true })))
    await Promise.all([join(workspace, 'fixtures', 'meeting-notes.md'), join(workspace, 'fixtures', '회의록.md'), join(workspace, 'fixtures', 'budget.md'), join(outside, 'meeting-notes.md')].map(path => writeFile(path, 'x')))
    const asked = (named?: string): NativePolicy => ({ cwd: mine, roots: [mine], workspace, privateDir, commands: { allowed: false }, ...(named ? { named } : {}) })
    const edit = async (policy: NativePolicy, path: string) => (await nativeDecision(policy, 'Edit', { file_path: path, old_string: 'x', new_string: 'y' })).behavior
    expect(await edit(asked('fixtures/meeting-notes.md 오타 고쳐줘'), join(workspace, 'fixtures', 'meeting-notes.md'))).toBe('allow')
    expect(await edit(asked('Meeting-Notes.md 좀 봐줘\n거기 3번 항목 고쳐줘'), join(workspace, 'fixtures', 'meeting-notes.md'))).toBe('allow')
    expect(await edit(asked('회의록.md 날짜만 바꿔줘'.normalize('NFD')), join(workspace, 'fixtures', '회의록.md'))).toBe('allow')
    expect((await nativeDecision(asked('fixtures/meeting-notes.md 다시 써줘'), 'Write', { file_path: join(workspace, 'fixtures', 'meeting-notes.md'), content: 'y' })).behavior).toBe('allow')
    expect(await edit(asked('fixtures/meeting-notes.md 오타 고쳐줘'), join(workspace, 'fixtures', 'budget.md'))).toBe('deny')
    expect(await edit(asked(), join(workspace, 'fixtures', 'meeting-notes.md'))).toBe('deny')
    await Promise.all(['a', 'b'].map(folder => mkdir(join(workspace, 'fixtures', folder), { recursive: true })))
    await Promise.all([join(workspace, 'fixtures', 'a', 'report.md'), join(workspace, 'fixtures', 'b', 'report.md'), join(workspace, 'fixtures', 'report.md.bak'), join(workspace, 'fixtures', 'myreport.md')].map(path => writeFile(path, 'x')))
    expect(await edit(asked('fixtures/a/report.md 고쳐줘'), join(workspace, 'fixtures', 'a', 'report.md'))).toBe('allow')
    expect(await edit(asked('fixtures/a/report.md 고쳐줘'), join(workspace, 'fixtures', 'b', 'report.md'))).toBe('deny')
    expect(await edit(asked('"./fixtures/b/report.md"를 고쳐줘'), join(workspace, 'fixtures', 'b', 'report.md'))).toBe('allow')
    expect(await edit(asked('a/report.md랑 b/notes.md 고쳐줘'), join(workspace, 'fixtures', 'b', 'report.md'))).toBe('deny')
    expect(await edit(asked('xa/report.md 고쳐줘'), join(workspace, 'fixtures', 'a', 'report.md'))).toBe('deny')
    expect(await edit(asked('report.md 고쳐줘'), join(workspace, 'fixtures', 'b', 'report.md'))).toBe('allow')
    expect(await edit(asked('report.md 고쳐줘'), join(workspace, 'fixtures', 'myreport.md'))).toBe('deny')
    expect(await edit(asked('report.md.bak은 그대로 둬'), join(workspace, 'fixtures', 'a', 'report.md'))).toBe('deny')
    expect(await edit(asked('myreport.md 고쳐줘'), join(workspace, 'fixtures', 'a', 'report.md'))).toBe('deny')
    await Promise.all(['my folder', 'folder', 'our folder'].map(folder => mkdir(join(workspace, 'fixtures', folder), { recursive: true })))
    await Promise.all(['my folder', 'folder', 'our folder'].map(folder => writeFile(join(workspace, 'fixtures', folder, 'report.md'), 'x')))
    expect(await edit(asked('fixtures/my folder/report.md 고쳐줘'), join(workspace, 'fixtures', 'my folder', 'report.md'))).toBe('allow')
    expect(await edit(asked('fixtures/my folder/report.md 고쳐줘'), join(workspace, 'fixtures', 'our folder', 'report.md'))).toBe('deny')
    expect(await edit(asked('fixtures/my folder/report.md 고쳐줘'), join(workspace, 'fixtures', 'a', 'report.md'))).toBe('deny')
    const member = (named?: string): NativePolicy => ({ ...asked(named), cwd: join(mine, 'team', 'm1'), roots: [join(mine, 'team', 'm1'), mine], member: true })
    await mkdir(join(mine, 'team', 'm1'), { recursive: true })
    expect(await edit(member('fixtures/meeting-notes.md 지민한테 고치라고 해'), join(workspace, 'fixtures', 'meeting-notes.md'))).toBe('allow')
    expect(await edit(member('fixtures/meeting-notes.md 지민한테 고치라고 해'), join(workspace, 'fixtures', 'budget.md'))).toBe('deny')
    expect(await edit(member('meeting-notes.md 지민한테 고치라고 해'), join(outside, 'meeting-notes.md'))).toBe('deny')
    expect(await edit(member(), join(workspace, 'fixtures', 'meeting-notes.md'))).toBe('deny')
    expect((await nativeDecision(member('fixtures/meeting-notes.md 지워줘'), 'Bash', { command: `rm ${join(workspace, 'fixtures', 'meeting-notes.md')}` })).behavior).toBe('deny')
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    expect(ipc).toContain('attachedPaths: attachments.paths, ...(input.named ? { named: input.named } : {}), ask: team.askFor(lane,')
    expect(await edit(asked('meeting-notes.md 고쳐줘'), join(outside, 'meeting-notes.md'))).toBe('deny')
    expect(await edit(asked('meeting-notes.md 고쳐줘'), join(workspace, 'fixtures', '..', '..', 'elsewhere', 'meeting-notes.md'))).toBe('deny')
    expect((await nativeDecision(asked('fixtures/meeting-notes.md 지워줘'), 'Bash', { command: `rm ${join(workspace, 'fixtures', 'meeting-notes.md')}` })).behavior).toBe('deny')
    const ask = vi.fn(async () => 'cancel' as const)
    expect((await nativeDecision({ ...asked('fixtures/meeting-notes.md 지워줘'), ask }, 'Bash', { command: `rm ${join(workspace, 'fixtures', 'meeting-notes.md')}` })).behavior).toBe('deny')
    expect(ask).toHaveBeenCalledOnce()
    expect(readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')).toContain("const named = [request.message, ...savedHistory.filter(one => one.role === 'user').map(one => one.text)].join('\\n')")
  })

  it('writes only in the work folder and points deliverables at the file tools', async () => {
    expect((await nativeDecision(policy(), 'Write', { file_path: 'parse.py', content: '' })).behavior).toBe('allow')
    expect((await nativeDecision(policy(), 'Edit', { file_path: `${cwd}/parse.py` })).behavior).toBe('allow')
    const outside = await nativeDecision(policy(), 'Write', { file_path: join(documents, 'out.md'), content: '' })
    expect(outside.behavior).toBe('deny')
    expect(outside.message).toContain('file_create_copy')
  })

  it('runs commands once the person has said yes for this bot, and waits otherwise', async () => {
    const verdicts: string[] = []
    const ask = vi.fn(async ({ words }: { words: string }) => { verdicts.push(words); return 'later' as const })
    const p = policy(ask)
    expect((await nativeDecision(p, 'Bash', { command: 'python parse.py' })).message).toContain('waits')
    expect(verdicts[0]).toContain('not sandboxed')
    expect(verdicts[0]!.length).toBeLessThanOrEqual(120)
    ask.mockResolvedValueOnce('approve')
    expect((await nativeDecision(p, 'Bash', { command: 'python parse.py' })).behavior).toBe('allow')
    expect((await nativeDecision(p, 'Bash', { command: 'python summarize.py' })).behavior).toBe('allow')
    expect((await nativeDecision(p, 'PowerShell', { command: 'python summarize.py' })).behavior).toBe('allow')
    expect(ask).toHaveBeenCalledTimes(2)
    expect((await nativeDecision(policy(), 'Bash', { command: 'ls' })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'Bash', { command: ' ' })).behavior).toBe('deny')
  })

  it('refuses a team member that waits in a shell, and no one else', async () => {
    const member = { ...policy(), commands: { allowed: true }, member: true }
    for (const command of ['sleep 45', 'for i in 1 2 3; do vm_stat | head -3; sleep 5; done', 'cd x && sleep 10; ls']) expect((await nativeDecision(member, 'Bash', { command })).message).toContain('Do not wait in a shell')
    expect((await nativeDecision(member, 'Bash', { command: 'python parse.py --sleep 3' })).behavior).toBe('allow')
    expect((await nativeDecision({ ...policy(), commands: { allowed: true } }, 'Bash', { command: 'sleep 2 && python serve.py' })).behavior).toBe('allow')
  })

  it('leaves questions to ask_person and refuses unknown tools', async () => {
    expect((await nativeDecision(policy(), 'AskUserQuestion', {})).message).toContain('ask_person')
    expect((await nativeDecision(policy(), 'WebFetch', { url: 'http://127.0.0.1/admin' })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'WebSearch', { query: 'search' })).message).toContain('Openus\'s web tools')
    expect((await nativeDecision(policy(), 'Mystery', {})).behavior).toBe('deny')
    for (const name of ['Agent', 'Task', 'Skill']) expect((await nativeDecision(policy(), name, {})).behavior).toBe('deny')
  })

  it('discovers tool schemas without granting commands or private file access', async () => {
    const ask = vi.fn<NonNullable<NativePolicy['ask']>>(async () => 'cancel')
    const p = policy(ask)
    const discover = () => nativeDecision(p, 'ToolSearch', { query: 'select:mcp__engram__list_windows,mcp__engram__search_memory' })
    expect((await discover()).behavior).toBe('allow')
    expect(ask).not.toHaveBeenCalled()
    expect((await nativeDecision(p, 'Bash', { command: 'git log' })).behavior).toBe('deny')
    expect((await discover()).behavior).toBe('allow')
    expect((await nativeDecision(p, 'Read', { file_path: join(root, 'outside', 'account.db') })).behavior).toBe('deny')
    expect(p.commands.allowed).toBe(false)
    expect(ask).toHaveBeenCalledOnce()
    expect((await nativeDecision({ ...p, mode: 'plan' }, 'ToolSearch', { query: 'memory' })).behavior).toBe('allow')
    expect((await nativeDecision(p, 'ToolSearch', {}, AbortSignal.abort())).behavior).toBe('deny')
  })

  it('summarises a call in one line', () => {
    expect(nativeSummary('Bash', { command: 'python  parse.py\n--all' })).toBe('python parse.py --all')
    expect(nativeSummary('Read', { file_path: 'C:/x.md' })).toBe('C:/x.md')
    expect(nativeSummary('Grep', { pattern: 'tot' })).toBe('tot')
    expect(nativeSummary('TodoWrite', {})).toBe('')
  })

  it('does not let missing paths, conflicting fields or glob patterns widen a read', async () => {
    for (const file_path of [undefined, null, 0, '', 'secret.txt\0', 'secret.txt:stream']) expect((await nativeDecision(policy(), 'Read', { file_path })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'Grep', { file_path: join(cwd, 'safe'), path: join(root, 'outside'), pattern: 'secret' })).behavior).toBe('deny')
    for (const pattern of ['../*', '/etc/*', 'C:/Windows/*', '{ok,../../*}']) expect((await nativeDecision(policy(), 'Glob', { pattern })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'Glob', { pattern: '**/*.txt' })).behavior).toBe('allow')
  })

  it('refuses a linked read or new write whose real parent is outside the work folder', async () => {
    await symlink(join(root, 'outside'), join(cwd, 'linked'), 'junction')
    expect((await nativeDecision(policy(), 'Read', { file_path: 'linked/secret.txt' })).behavior).toBe('deny')
    expect((await nativeDecision(policy(), 'Write', { file_path: 'linked/new/note.txt', content: 'x' })).behavior).toBe('deny')
    await symlink(privateDir, join(documents, 'linked-private'), 'junction')
    expect((await nativeDecision(policy(), 'Read', { file_path: join(documents, 'linked-private', 'secret.txt') })).behavior).toBe('deny')
  })

  it('reads only supplied attachments and refuses broad searches covering private or other chat data', async () => {
    const p = policy()
    p.attachedPaths = [join(cache, 'chat-attachments', 'mine.txt')]
    expect((await nativeDecision(p, 'Read', { file_path: p.attachedPaths[0] })).behavior).toBe('allow')
    expect((await nativeDecision(p, 'Read', { file_path: join(cache, 'chat-attachments', 'other.txt') })).behavior).toBe('deny')
    expect((await nativeDecision(p, 'Read', { file_path: join(cache, 'work', 'other', 'secret.txt') })).behavior).toBe('deny')
    expect((await nativeDecision(p, 'Grep', { path: documents, pattern: 'secret' })).behavior).toBe('deny')
    expect((await nativeDecision(p, 'Grep', { path: cwd, pattern: 'total' })).behavior).toBe('allow')
  })

  it('lets a command clear out an earlier deliverable with no card, so every command mode tells the bot to ask before it removes their file', async () => {
    const ask = vi.fn<NonNullable<NativePolicy['ask']>>(async () => 'approve')
    await writeFile(join(cwd, '주간 정리.docx'), 'x')
    expect((await nativeDecision({ ...policy(ask), sandboxed: true, mode: 'auto' }, 'Bash', { command: `rm "${join(cwd, '주간 정리.docx')}"` })).behavior).toBe('allow')
    const once = { ...policy(ask), commands: { allowed: true } }
    expect((await nativeDecision(once, 'Bash', { command: 'find . -name "*.xlsx" -delete' })).behavior).toBe('allow')
    expect(ask).not.toHaveBeenCalled()
    const tools = [{ name: 'file_read' }, { name: 'file_create_copy' }]
    for (const commands of ['sandboxed', 'sandboxed-ask', 'open'] as const) for (const mode of ['auto', 'once', 'each'] as const) {
      const rules = sessionRules(sessionFlags(tools, { native: { cwd, readRoots: [], commands, mode, decide: async () => ({ behavior: 'allow' }) } }))
      expect(rules).toContain(COMMAND_DELETE_RULE)
    }
    expect(sessionRules(sessionFlags(tools))).not.toContain(COMMAND_DELETE_RULE)
  })

  it('does not store a command approval after the call was canceled', async () => {
    const abort = new AbortController()
    const p = policy(async () => { abort.abort(); return 'approve' })
    expect((await nativeDecision(p, 'Bash', { command: 'python parse.py' }, abort.signal)).behavior).toBe('deny')
    expect(p.commands.allowed).toBe(false)
  })

  it('keeps command consent separate for two workspaces with the same bot identifier', async () => {
    const ask = vi.fn(async () => 'approve' as const)
    const options = { channel: 'same-chat', home: HOME, ask, onStep: vi.fn(), audit: vi.fn() }
    const one = await botNativeTools({ ...options, paths: vaultPaths(join(root, 'one')) })
    const two = await botNativeTools({ ...options, paths: vaultPaths(join(root, 'two')) })
    const signal = new AbortController().signal
    expect((await one.decide('Bash', { command: 'echo one' }, signal)).behavior).toBe('allow')
    expect((await two.decide('Bash', { command: 'echo two' }, signal)).behavior).toBe('allow')
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('does not reuse sandboxed consent for unsandboxed commands in the same bot', async () => {
    const ask = vi.fn<NonNullable<NativePolicy['ask']>>(async () => 'approve')
    const options = { paths: vaultPaths(join(root, 'one')), channel: 'same-chat', home: HOME, ask, onStep: vi.fn(), audit: vi.fn() }
    const bounded = await botNativeTools({ ...options, commands: 'sandboxed-ask' })
    const full = await botNativeTools(options)
    const signal = new AbortController().signal
    await bounded.decide('Bash', { command: 'python report.py' }, signal)
    await full.decide('Bash', { command: 'python report.py' }, signal)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask.mock.calls[0]![0].words).toContain('network access is blocked')
    expect(ask.mock.calls[1]![0].words).toContain('not sandboxed')
  })
})

describe('permission modes', () => {
  it('requires exact approval for every unsandboxed automatic command, even after an earlier grant', async () => {
    const ask = vi.fn<NonNullable<NativePolicy['ask']>>(async () => 'approve')
    const p = { ...policy(ask), mode: 'auto' as const, commands: { allowed: true } }
    const prefix = `echo ${'safe '.repeat(40)}`
    const commands = [`${prefix}\nRemove-Item data.txt`, `${prefix}\nInvoke-WebRequest https://example.test`]
    for (const command of commands) expect((await nativeDecision(p, 'PowerShell', { command })).behavior).toBe('allow')
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask.mock.calls[0]![0].words).toContain(commands[0])
    expect(ask.mock.calls[0]![0].url).not.toBe(ask.mock.calls[1]![0].url)
    ask.mockResolvedValueOnce('cancel')
    expect((await nativeDecision(p, 'Bash', { command: 'rm report.txt' })).behavior).toBe('deny')
    expect((await nativeDecision({ ...policy(), mode: 'auto' }, 'Bash', { command: 'ls' })).behavior).toBe('deny')
    expect((await nativeDecision(p, 'Bash', { command: 'x'.repeat(16_001) })).behavior).toBe('deny')
  })

  it('runs commands without asking in auto, asks for each command in each, and allows nothing in plan', async () => {
    const ask = vi.fn<NonNullable<NativePolicy['ask']>>(async () => 'approve')
    const auto = { ...policy(ask), mode: 'auto' as const, sandboxed: true }
    expect((await nativeDecision(auto, 'Bash', { command: 'python a.py' })).behavior).toBe('allow')
    expect(ask).not.toHaveBeenCalled()
    const each = { ...policy(ask), mode: 'each' as const }
    expect((await nativeDecision(each, 'Bash', { command: 'python  a.py' })).behavior).toBe('allow')
    expect((await nativeDecision(each, 'Bash', { command: 'python b.py' })).behavior).toBe('allow')
    expect(ask.mock.calls.map(([what]) => what.words)).toEqual(['Run this command? python a.py', 'Run this command? python b.py'])
    expect(each.commands.allowed).toBe(false)
    ask.mockResolvedValueOnce('cancel')
    expect((await nativeDecision(each, 'Bash', { command: 'del x' })).message).toContain('this command')
    const plan = { ...policy(ask), mode: 'plan' as const, commands: { allowed: true } }
    expect((await nativeDecision(plan, 'Bash', { command: 'dir' })).message).toContain('Plan mode')
    expect((await nativeDecision(plan, 'Write', { file_path: 'notes.md', content: '' })).message).toContain('Plan mode')
    expect((await nativeDecision(plan, 'Read', { file_path: join(documents, 'report.xlsx') })).behavior).toBe('allow')
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it('asks no more command cards in a turn after a decline, and asks again next turn', async () => {
    type Verdict = Awaited<ReturnType<NonNullable<NativePolicy['ask']>>>
    const live = () => new AbortController().signal
    const deferred = () => { let resolve!: (v: Verdict) => void; const promise = new Promise<Verdict>(r => { resolve = r }); return { promise, resolve } }
    const tools = (name: string, ask: NativePolicy['ask'], mode?: 'each') => botNativeTools({ paths: vaultPaths(join(root, name)), channel: 'bot-d', home: HOME, ...(mode ? { mode } : {}), ask, onStep: vi.fn(), audit: vi.fn() })
    const ask = vi.fn<NonNullable<NativePolicy['ask']>>().mockResolvedValueOnce('cancel').mockResolvedValue('approve')
    const t1 = await tools('decline', ask, 'each')
    expect((await t1.decide('Bash', { command: 'python3 -c "import docx" || pip3 show python-docx' }, live())).message).toContain('this command')
    expect((await t1.decide('Bash', { command: 'pwd && ls' }, live())).behavior).toBe('deny')
    expect((await t1.decide('Bash', { command: 'ls -la' }, live())).message).toContain('declined')
    expect(ask).toHaveBeenCalledTimes(1)
    const t2 = await tools('decline', ask, 'each')
    expect((await t2.decide('Bash', { command: 'pwd' }, live())).behavior).toBe('allow')
    ask.mockResolvedValueOnce('later')
    expect((await t2.decide('Bash', { command: 'ls' }, live())).message).toContain('waits')
    expect((await t2.decide('Bash', { command: 'dir' }, live())).behavior).toBe('allow')
    expect(ask).toHaveBeenCalledTimes(4)

    const late = deferred(), lateAsk = vi.fn<NonNullable<NativePolicy['ask']>>(() => late.promise)
    const aborted = await tools('abort', lateAsk, 'each')
    const c = new AbortController()
    const first = aborted.decide('Bash', { command: 'a' }, c.signal)
    await vi.waitFor(() => expect(lateAsk).toHaveBeenCalledTimes(1))
    c.abort(); late.resolve('cancel')
    expect((await first).behavior).toBe('deny')
    expect((await aborted.decide('Bash', { command: 'b' }, live())).message).toContain('declined')
    expect(lateAsk).toHaveBeenCalledTimes(1)

    const shared = vi.fn<NonNullable<NativePolicy['ask']>>().mockResolvedValueOnce('cancel').mockResolvedValue('approve')
    const turnA = await tools('shared', shared), turnB = await tools('shared', shared)
    expect((await turnA.decide('Bash', { command: 'dir' }, live())).behavior).toBe('deny')
    expect((await turnB.decide('Bash', { command: 'dir' }, live())).behavior).toBe('allow')
    expect(turnB.ready!()).toBe(true)
    expect((await turnA.decide('Bash', { command: 'ls' }, live())).message).toContain('declined')
    expect(shared).toHaveBeenCalledTimes(2)

    for (const [name, mode, verdict, behavior] of [['parallel-each', 'each', 'cancel', 'deny'], ['parallel-once', undefined, 'approve', 'allow']] as const) {
      const card = deferred(), cardAsk = vi.fn<NonNullable<NativePolicy['ask']>>(() => card.promise)
      const t = await tools(name, cardAsk, mode)
      const both = Promise.all([t.decide('Bash', { command: 'a' }, live()), t.decide('Bash', { command: 'b' }, live())])
      await vi.waitFor(() => expect(cardAsk).toHaveBeenCalledTimes(1))
      card.resolve(verdict)
      expect((await both).map(d => d.behavior)).toEqual([behavior, behavior])
      expect(cardAsk).toHaveBeenCalledTimes(1)
    }
  })

  it('keeps host plumbing tools out of the step line but still audits them', async () => {
    const onStep = vi.fn()
    const audit = vi.fn()
    const tools = await botNativeTools({ paths: vaultPaths(join(root, 'one')), channel: 'bot-free', home: HOME, onStep, audit })
    tools.onCall!('ToolSearch', { query: 'select:x' })
    tools.onCall!('TodoWrite', { todos: [{ content: 'a', status: 'pending' }] })
    expect(onStep).not.toHaveBeenCalled()
    expect(audit.mock.calls.map(([name]) => name)).toEqual(['ToolSearch', 'TodoWrite'])
    tools.onCall!('Read', { file_path: '/a/b.txt' })
    expect(onStep).toHaveBeenCalledTimes(1)
    expect(onStep.mock.calls[0]![0]).toMatch(/^Read: /)
  })

  it('carries the mode to the runtime', async () => {
    const tools = await botNativeTools({ paths: vaultPaths(join(root, 'one')), channel: 'bot-1', home: HOME, mode: 'each', onStep: vi.fn(), audit: vi.fn() })
    expect(tools.mode).toBe('each')
    expect(tools.ready!()).toBe(false)
  })

  it('reports commands ready only when chosen or already approved for this bot', async () => {
    const options = { channel: 'bot-2', home: HOME, onStep: vi.fn(), audit: vi.fn(), ask: async () => 'approve' as const }
    expect((await botNativeTools({ ...options, paths: vaultPaths(join(root, 'a')), mode: 'auto', commands: 'sandboxed' })).ready!()).toBe(true)
    expect((await botNativeTools({ ...options, paths: vaultPaths(join(root, 'full')), mode: 'auto' })).ready!()).toBe(false)
    const once = await botNativeTools({ ...options, paths: vaultPaths(join(root, 'b')) })
    expect(once.ready!()).toBe(false)
    await once.decide('Bash', { command: 'dir' }, new AbortController().signal)
    expect(once.ready!()).toBe(true)
    expect((await botNativeTools({ ...options, paths: vaultPaths(join(root, 'b')), mode: 'each' })).ready!()).toBe(false)
  })
})

describe('outputs left in the task folder', () => {
  it('hands in only deliverables built this turn and named in the answer, scripts included, not ones already linked', async () => {
    const since = Date.now() - 1000
    await mkdir(join(cwd, 'out'), { recursive: true })
    for (const name of ['report(2026.10.11.).xlsx', 'parse.py', 'notes.md', 'linked.csv']) await writeFile(join(cwd, name), 'x')
    await writeFile(join(cwd, 'out', 'summary.md'), 'x')
    await writeFile(join(cwd, 'old.csv'), 'x')
    await utimes(join(cwd, 'old.csv'), new Date(since - 60_000), new Date(since - 60_000))
    const answer = 'Built `C:\\work\\report(2026.10.11.).xlsx`, ran parse.py, wrote out/summary.md and old.csv. [linked.csv](engram-artifact:abc-linked.csv)'
    const found = (await mentionedOutputs(cwd, answer, since)).map(path => path.slice(cwd.length + 1).replace(/\\/g, '/')).sort()
    expect(found).toEqual(['out/summary.md', 'parse.py', 'report(2026.10.11.).xlsx'])
    expect(await mentionedOutputs(join(root, 'missing'), answer, since)).toEqual([])
  })

  it('hands in a separately created file whose bytes match a linked receipt of the same name', async () => {
    const { createHash } = await import('node:crypto'), { realpath } = await import('node:fs/promises')
    await mkdir(join(cwd, 'subfolder'), { recursive: true })
    for (const path of ['report.md', join('subfolder', 'report.md')]) await writeFile(join(cwd, path), '# same\n')
    const hash = createHash('sha256').update('# same\n').digest('hex'), names: Record<string, string> = {}
    const made = new Set([hash, `${hash}\0${await realpath(join(cwd, 'report.md'))}`])
    expect(await mentionedOutputs(cwd, 'Wrote report.md. [report.md](engram-artifact:00000000-0000-4000-8000-000000000000-report.md)', 0, [], join(root, 'artifacts'), names, made)).toEqual([join(cwd, 'subfolder', 'report.md')])
    expect(names).toEqual({ 'subfolder/report.md': 'report-2.md' })
  })

  it('hands in a top-level file whose bytes match the linked copy of a subfolder file of the same name', async () => {
    const id = '00000000-0000-4000-8000-000000000000-report.md', artifacts = join(root, 'artifacts')
    await mkdir(join(cwd, 'subfolder'), { recursive: true })
    await mkdir(artifacts, { recursive: true })
    for (const path of [join(cwd, 'report.md'), join(cwd, 'subfolder', 'report.md'), join(artifacts, id)]) await writeFile(path, '# same\n')
    const names: Record<string, string> = { 'subfolder/report.md': 'report.md' }
    expect(await mentionedOutputs(cwd, `Wrote report.md. [report.md](engram-artifact:${id})`, 0, [], artifacts, names)).toEqual([join(cwd, 'report.md')])
    expect(names).toEqual({ 'subfolder/report.md': 'report.md', 'report.md': 'report-2.md' })
  })
})

describe('where a bot works', () => {
  it('preserves concurrent assignments and refuses folders outside its workspace', async () => {
    const paths = vaultPaths(join(root, 'assignments'))
    await Promise.all(['a', 'b'].map(id => rememberWorkFolder(paths, `bot-${id}`, join(paths.cache, 'work', `spare-${id}`))))
    expect(await workFolderFor(paths, 'bot-a')).toBe(join(paths.cache, 'work', 'spare-a'))
    expect(await workFolderFor(paths, 'bot-b')).toBe(join(paths.cache, 'work', 'spare-b'))
    await expect(rememberWorkFolder(paths, 'bot-c', join(paths.cache, 'work', 'spare-a'))).rejects.toThrow('another bot')
    await expect(rememberWorkFolder(paths, 'bot-c', join(root, 'outside'))).rejects.toThrow('inside this workspace')
    await writeFile(join(paths.cache, 'work', 'claims.json'), JSON.stringify({ 'bot-c': join(root, 'outside') }))
    await expect(workFolderFor(paths, 'bot-c')).rejects.toThrow('inside this workspace')
    await expect(botNativeTools({ paths, channel: 'bot-c', home: HOME, cwd: join(root, 'outside'), onStep: vi.fn(), audit: vi.fn() })).rejects.toThrow('inside this workspace')
  })
  it('uses its own folder unless one was assigned to it, which it keeps across restarts', async () => {
    const paths = vaultPaths(join(root, 'one'))
    expect(await workFolderFor(paths, 'bot-1')).toBe(join(paths.workspace, 'tasks', 'bot-1'))
    await rememberWorkFolder(paths, 'bot-1', join(paths.cache, 'work', 'bot-1'))
    expect(existsSync(join(paths.cache, 'work', 'claims.json'))).toBe(false)
    await rememberWorkFolder(paths, 'bot-1', join(paths.cache, 'work', 'spare-x'))
    expect(await workFolderFor(paths, 'bot-1')).toBe(join(paths.cache, 'work', 'spare-x'))
    expect(await workFolderFor(paths, 'bot-2')).toBe(join(paths.workspace, 'tasks', 'bot-2'))
    const tools = await botNativeTools({ paths, channel: 'bot-1', home: HOME, onStep: vi.fn(), audit: vi.fn() })
    expect(tools.cwd).toBe(join(paths.cache, 'work', 'spare-x'))
  })
})
