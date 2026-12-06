import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { vaultPaths, type FileCard, type TurnStep, type VaultPaths } from 'core'

const state = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: (name: string) => `${state.home}/${name}` }, dialog: { showMessageBox: vi.fn() }, ipcMain: { removeHandler: vi.fn(), handle: vi.fn() }, shell: {}, nativeImage: {}, BrowserWindow: class {}, session: {} }))
vi.mock('../src/main/desktop-control.js', () => ({ assertDesktopTurnNotStopped: () => undefined }))
import { artifactDirectory, botFileTools as hostFileTools, latestResultOutputs, linkedOutputs, OUTPUT_BYTES, placeInTask, resolveOutput, saveOutput, taskFile, twinsFile } from '../src/main/file-work.js'
import { appFileHost } from '../src/main/file-host.js'
const botFileTools = (paths: Parameters<typeof hostFileTools>[0], lane: string, attached: string[] = [], handIn: string[] = []) => hostFileTools(paths, lane, attached, handIn, {}, appFileHost)
import { botNativeTools, deliverOutputs, mentionedOutputs, nativeDecision, rememberWorkFolder, withFiles, workFolderFor, type NativePolicy } from '../src/main/native-tools.js'

let root: string, paths: VaultPaths
const quiet = { onStep: vi.fn(), audit: vi.fn(), get home() { return ['documents', 'desktop', 'downloads'].map(name => `${state.home}/${name}`) } }
const context = { task: 'Make a file.' }
type Shown = { answer: string; files?: FileCard[] }
const cards = (result: Shown): FileCard[] => result.files ?? []
const shown = (result: Shown): string => withFiles(result.answer, cards(result))
const saved = (card: FileCard): Promise<string> => readFile(join(artifactDirectory(paths), decodeURIComponent(card.href)), 'utf8')
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await mkdtemp(resolve('tmp/general-'))
  state.home = join(root, 'home')
  paths = vaultPaths(join(root, 'vault'))
  await Promise.all([paths.workspace, paths.privateDir, join(root, 'outside'), state.home].map(path => mkdir(path, { recursive: true })))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('gives each task its own folder under tasks/, kept out of the vault history', async () => {
  expect(await workFolderFor(paths, 'bot-x')).toBe(join(paths.workspace, 'tasks', 'bot-x'))
  const tools = await botNativeTools({ paths, channel: 'bot-x', ...quiet })
  expect(tools.cwd).toBe(join(paths.workspace, 'tasks', 'bot-x'))
  expect(existsSync(tools.cwd)).toBe(true)
  expect(await readFile(join(paths.workspace, 'tasks', '.gitignore'), 'utf8')).toBe('*\n')
})

it('puts a hired member in a subfolder of the lead task folder', async () => {
  const lead = await botNativeTools({ paths, channel: 'bot-x', ...quiet })
  await writeFile(join(lead.cwd, 'brief.md'), 'lead file')
  const member = await botNativeTools({ paths, channel: 'bot-x:m1', member: 'bot-x:m1', cwd: lead.cwd, ...quiet })
  expect(member.cwd).toBe(join(lead.cwd, 'team', 'bot-x-m1'))
  expect(existsSync(member.cwd)).toBe(true)
  expect((await member.decide('Write', { file_path: 'part.md', content: '' })).behavior).toBe('allow')
  expect((await member.decide('Write', { file_path: join(lead.cwd, 'brief.md'), content: '' })).behavior).toBe('deny')
  expect((await member.decide('Read', { file_path: join(lead.cwd, 'brief.md') })).behavior).toBe('allow')
  expect((await lead.decide('Read', { file_path: join(member.cwd, 'part.md') })).behavior).toBe('allow')
})

it.skipIf(process.platform === 'win32')('refuses folders and files that redirect outside through a link', async () => {
  await mkdir(join(paths.workspace, 'tasks'), { recursive: true })
  await symlink(join(root, 'outside'), join(paths.workspace, 'tasks', 'bot-evil'))
  await expect(botNativeTools({ paths, channel: 'bot-evil', ...quiet })).rejects.toThrow('cannot redirect outside')
  const lead = await botNativeTools({ paths, channel: 'bot-y', ...quiet })
  await symlink(join(root, 'outside'), join(lead.cwd, 'team'))
  await expect(botNativeTools({ paths, channel: 'm', member: 'm', cwd: lead.cwd, ...quiet })).rejects.toThrow('member folder must stay inside')
  await writeFile(join(root, 'outside', 'key.txt'), 'secret')
  await symlink(join(root, 'outside', 'key.txt'), join(lead.cwd, 'key.txt'))
  await expect(taskFile(paths, lead.cwd, 'key.txt')).rejects.toThrow('inside the task folder')
  await expect(taskFile(paths, lead.cwd, join(root, 'outside', 'key.txt'))).rejects.toThrow('inside the task folder')
  expect(await mentionedOutputs(lead.cwd, 'See key.txt', 0)).toEqual([])
})

it('keeps folders from before tasks/ existed and clears only empty unowned spares', async () => {
  await rememberWorkFolder(paths, 'bot-old', join(paths.cache, 'work', 'spare-1'))
  expect(await workFolderFor(paths, 'bot-old')).toBe(join(paths.cache, 'work', 'spare-1'))
  await mkdir(join(paths.cache, 'work', 'bot-kept'), { recursive: true })
  expect(await workFolderFor(paths, 'bot-kept')).toBe(join(paths.cache, 'work', 'bot-kept'))
  const tasks = join(paths.workspace, 'tasks')
  await Promise.all(['spare-empty', 'spare-full', 'spare-owned'].map(name => mkdir(join(tasks, name), { recursive: true })))
  await writeFile(join(tasks, 'spare-full', 'a.txt'), 'x')
  await rememberWorkFolder(paths, 'bot-owner', join(tasks, 'spare-owned'))
  await botNativeTools({ paths, channel: 'spare-new', cwd: join(tasks, 'spare-new'), ...quiet })
  expect((await readdir(tasks)).filter(name => name.startsWith('spare-')).sort()).toEqual(['spare-full', 'spare-new', 'spare-owned'])
})

it('detects pdf, png, xlsx, csv and script outputs named in the answer, within the size cap', async () => {
  const cwd = join(root, 'task')
  await mkdir(cwd)
  const since = Date.now() - 1000
  for (const name of ['a.pdf', 'a.png', 'a.xlsx', 'a.csv', 'a.py', 'a.exe', 'old.pdf', 'linked.pdf', 'big.zip', '.hidden.md']) await writeFile(join(cwd, name), 'x')
  await utimes(join(cwd, 'old.pdf'), new Date(since - 60_000), new Date(since - 60_000))
  await truncate(join(cwd, 'big.zip'), OUTPUT_BYTES + 1)
  const oversized: string[] = []
  const found = await mentionedOutputs(cwd, 'a.pdf a.png a.xlsx a.csv a.py a.exe old.pdf big.zip .hidden.md [linked.pdf](engram-artifact:abc-linked.pdf)', since, oversized)
  expect(found.map(path => basename(path)).sort()).toEqual(['a.csv', 'a.pdf', 'a.png', 'a.py', 'a.xlsx'])
  expect(oversized).toEqual(['big.zip'])
})

it('saves outputs once per content, under the cap, and resolves only plain supported ids', async () => {
  const directory = artifactDirectory(paths)
  await expect(saveOutput(directory, 'big.zip', Buffer.alloc(OUTPUT_BYTES + 1))).rejects.toThrow('exceeds 50 MB')
  await expect(saveOutput(directory, 'fake.pdf', Buffer.from('nope'))).rejects.toThrow('not a PDF')
  await expect(saveOutput(directory, 'run.exe', Buffer.from('x'))).rejects.toThrow('supported extension')
  const first = await saveOutput(directory, 'run.py', Buffer.from('print(1)\n'))
  const again = await saveOutput(directory, 'run.py', Buffer.from('print(1)\n'))
  expect(again.artifact).toBe(first.artifact)
  expect(await readdir(directory)).toEqual([first.artifact])
  expect(await resolveOutput(directory, first.artifact)).toBe(first.path)
  await expect(resolveOutput(directory, '../x.py')).rejects.toThrow('Invalid artifact')
  await expect(resolveOutput(directory, first.artifact.replace(/\.py$/, '.exe'))).rejects.toThrow('Invalid artifact')
})

it('never overwrites a file in the task folder', async () => {
  const cwd = join(root, 'task')
  await mkdir(cwd)
  const first = await placeInTask(cwd, 'report.pdf', Buffer.from('one'))
  expect(await placeInTask(cwd, 'report.pdf', Buffer.from('one'))).toBe(first)
  const second = await placeInTask(cwd, 'report.pdf', Buffer.from('two'))
  expect(basename(second)).toBe('report (2).pdf')
  expect(await readFile(first, 'utf8')).toBe('one')
  expect((await readdir(cwd)).sort()).toEqual(['report (2).pdf', 'report.pdf'])
})

it('saves scripts and workbooks as linked outputs with a copy in the task folder', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const tools = botFileTools(paths, 'bot-x', [], [cwd])
  expect(tools.map(tool => tool.name)).toContain('render_file')
  const copy = tools.find(tool => tool.name === 'file_create_copy')!
  const script = JSON.parse(await copy.run({ name: 'rename.py', content: 'import os\n' }, context))
  expect(script.markdownLink).toContain('engram-artifact:')
  expect(await readFile(script.path, 'utf8')).toBe('import os\n')
  expect(await readFile(join(cwd, 'rename.py'), 'utf8')).toBe('import os\n')
  await writeFile(join(root, 'outside', 'x.py'), 'x')
  await expect(copy.run({ name: 'x.py', fromPath: join(root, 'outside', 'x.py') }, context)).rejects.toThrow('inside the task folder')
  await expect(copy.run({ name: 'x.pdf', content: '%PDF-' }, context)).rejects.toThrow('fromPath')
  const book = JSON.parse(await tools.find(tool => tool.name === 'file_create_workbook')!.run({ name: 'spend.xlsx', sheet: 'Spend', rows: [['Item', 'Cost'], ['Rent', 100]] }, context))
  expect((await readFile(book.taskPath)).subarray(0, 2).toString()).toBe('PK')
  const csv = JSON.parse(await copy.run({ name: 'spend.csv', content: 'Item,Cost\nRent,100\n' }, context))
  expect(await readFile(csv.taskPath, 'utf8')).toBe('Item,Cost\nRent,100\n')
})

it('adds a card for every saved output, and hands in raw files only from a finished turn', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const tools = botFileTools(paths, 'bot-x', [], [cwd])
  const args = { name: 'spend.xlsx', sheet: 'Spend', rows: [['Cost'], [1]] }
  const observation = await tools.find(tool => tool.name === 'file_create_workbook')!.run(args, context)
  const steps: TurnStep[] = [{ tool: 'file_create_workbook', args, observation }]
  const cut = { answer: 'Made it.', steps: [...steps], stopped: 'repetition' }
  await writeFile(join(cwd, 'plot.py'), 'print(1)\n')
  cut.answer = 'Made it and plot.py.'
  await deliverOutputs(paths, cwd, cut, 0, 'ask')
  expect(cut.answer).toBe('Made it and plot.py.')
  expect(cards(cut)).toEqual([{ name: 'spend.xlsx', href: expect.stringMatching(/spend\.xlsx$/) }])
  expect(cut.steps).toHaveLength(1)
  const done = { answer: 'Made it and plot.py.', steps: [...steps] }
  await deliverOutputs(paths, cwd, done, 0, 'ask')
  expect(done.answer).toBe('Made it and plot.py.')
  expect(cards(done)).toEqual([{ name: 'spend.xlsx', href: cards(cut)[0]!.href }, { name: 'plot.py', href: expect.stringMatching(/plot\.py$/) }])
  expect(done.steps).toHaveLength(2)
  const asked = { answer: 'Which month? plot.py', steps: [...steps], asked: true }
  await deliverOutputs(paths, cwd, asked, 0, 'ask')
  expect(asked.answer).toBe('Which month? plot.py')
  expect(asked).not.toHaveProperty('files')
  expect(asked.steps).toHaveLength(1)
})

it('does not hand over a file this turn made and then edited', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const made = async (tool: string, args: Record<string, unknown>, bytes: string, taskPath?: string): Promise<TurnStep> => ({ tool, args, observation: JSON.stringify({ ...await saveOutput(artifactDirectory(paths), 'spend.xlsx', Buffer.from(bytes)), completeReadback: true, ...(taskPath ? { taskPath } : {}) }) })
  const book = await made('file_create_workbook', { name: 'spend.xlsx', sheet: 'Spend', rows: [['Cost'], [1]] }, 'PK-first', join(cwd, 'spend.xlsx'))
  const edit = await made('file_edit_package', { name: 'spend.xlsx', sourcePath: join(cwd, 'spend.xlsx'), edits: [] }, 'PK-fixed')
  const link = (JSON.parse(edit.observation) as { markdownLink: string }).markdownLink
  const result = { answer: `고쳤어요. ${link}`, steps: [book, edit] }
  await deliverOutputs(paths, cwd, result, 0, 'ask')
  expect(result.answer).toBe(`고쳤어요. ${link}`)
})

it('keeps the write, command and web gates', async () => {
  const cwd = join(root, 'task')
  await mkdir(cwd)
  const ask = vi.fn(async () => 'approve' as const)
  const policy = (extra: Partial<NativePolicy>): NativePolicy => ({ cwd, roots: [cwd], privateDir: paths.privateDir, commands: { allowed: false }, ask, ...extra })
  const outside = await nativeDecision(policy({}), 'Write', { file_path: '../outside.txt', content: '' })
  expect(outside.behavior).toBe('deny')
  expect(outside.message).toContain('render_file')
  expect((await nativeDecision(policy({ sandboxed: true, mode: 'auto' }), 'Bash', { command: 'python3 rename.py' })).behavior).toBe('allow')
  expect(ask).not.toHaveBeenCalled()
  await nativeDecision(policy({ sandboxed: false, mode: 'auto' }), 'Bash', { command: 'ls' })
  expect(ask).toHaveBeenCalledTimes(1)
  await nativeDecision(policy({ sandboxed: true, mode: 'auto' }), 'Bash', { command: 'curl x', dangerouslyDisableSandbox: true })
  expect(ask).toHaveBeenCalledTimes(2)
  const web = await nativeDecision(policy({}), 'WebFetch', { url: 'https://example.com' })
  expect(web).toEqual({ behavior: 'deny', message: 'Use Engram\'s web tools so its connection and approval checks still apply.' })
})

it('counts a rendered file as an output', () => {
  const receipt = JSON.stringify({ path: '/a/id-report.pdf', sha256: 'a'.repeat(64), completeReadback: true })
  const render: TurnStep = { tool: 'render_file', args: { name: 'report.pdf', html: '<p>x</p>' }, observation: receipt }
  expect(latestResultOutputs([render])).toEqual([{ name: 'report.pdf', path: '/a/id-report.pdf', after: 0 }])
  expect(latestResultOutputs([{ ...render, seeded: true }])).toEqual([])
})

it.skipIf(process.platform === 'win32')('writes nothing through a tasks folder that links outside the workspace', async () => {
  await symlink(join(root, 'outside'), join(paths.workspace, 'tasks'))
  await expect(botNativeTools({ paths, channel: 'bot-z', ...quiet })).rejects.toThrow('cannot redirect outside')
  expect(await readdir(join(root, 'outside'))).toEqual([])
})

it('hands in a revised task file again and points the answer at the new copy', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const draft = JSON.parse(await copy.run({ name: 'report.py', content: 'print(1)\n' }, context))
  const answer = `Here it is: ${draft.markdownLink}`
  const made: TurnStep = { tool: 'file_create_copy', args: { name: 'report.py', content: 'print(1)\n' }, observation: JSON.stringify(draft) }
  const same = { answer, steps: [made] }
  await deliverOutputs(paths, cwd, same, 0, 'ask')
  expect(same.answer).toBe(answer)
  expect(cards(same)).toEqual([])
  expect(same.steps).toEqual([made])
  await writeFile(join(cwd, 'report.py'), 'print(2)\n')
  const revised = { answer, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, revised, 0, 'ask')
  expect(revised.steps).toHaveLength(1)
  expect(revised.answer).toBe(answer)
  expect(cards(revised).map(card => card.name)).toEqual(['report.py'])
  expect(draft.markdownLink).not.toContain(cards(revised)[0]!.href)
  expect(await saved(cards(revised)[0]!)).toBe('print(2)\n')
  await truncate(join(cwd, 'report.py'), OUTPUT_BYTES + 1)
  const huge = { answer, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, huge, 0, 'ask')
  expect(huge.answer).toBe(answer)
  expect(cards(huge)).toEqual([])
  expect(huge.steps).toEqual([])
})

const noted = (what: string): TurnStep => ({ tool: 'keep_in_mind', args: {}, observation: what })
const judged = async (result: Shown & { steps: TurnStep[] }) => {
  const linked = await linkedOutputs(artifactDirectory(paths), [{ role: 'assistant', text: shown(result) }])
  return { outputs: [...new Set([...linked, ...latestResultOutputs(result.steps)].map(output => output.name))].sort() }
}

it('a comparison script made in the task folder is handed in beside the file it compared, and a later turn that reads them hands in nothing new', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(cwd, { recursive: true })
  const tools = botFileTools(paths, 'bot-x', [], [cwd])
  const first = JSON.parse(await tools.find(tool => tool.name === 'file_create_copy')!.run({ name: 'merged.md', content: '# merged\n' }, context)) as { markdownLink: string; path: string }
  const link = first.markdownLink, artifact = first.path
  const read: TurnStep = { tool: 'file_read', args: { path: artifact }, observation: await tools.find(tool => tool.name === 'file_read')!.run({ path: artifact }, context) }
  await writeFile(join(cwd, 'check_merge.py'), 'print(0)\n')
  const ran: TurnStep = { tool: 'Bash', args: { command: 'python3 check_merge.py' }, observation: '0 mismatches' }
  const made: TurnStep = { tool: 'Bash', args: { command: "printf 'print(0)\\n' > check_merge.py" }, observation: '' }
  const byCommand = { answer: `Compared with check_merge.py: 0 mismatches.\n\n${link}`, steps: [read, made, ran, noted('Leads merged')] }
  await deliverOutputs(paths, cwd, byCommand, 0, 'ask')
  expect(byCommand.answer).toBe(`Compared with check_merge.py: 0 mismatches.\n\n${link}`)
  expect(cards(byCommand).map(card => card.name)).toEqual(['check_merge.py'])
  const linked = shown(byCommand)
  expect(byCommand.steps.at(-1)).toMatchObject({ tool: 'file_create_copy', args: { name: 'check_merge.py' } })
  expect((await judged(byCommand)).outputs).toEqual(['check_merge.py', 'merged.md'])
  const handedIn = JSON.parse(byCommand.steps.at(-1)!.observation).path as string
  const later = botFileTools(paths, 'bot-x', (await linkedOutputs(artifactDirectory(paths), [{ role: 'assistant', text: linked }])).map(output => output.path), [cwd])
  const reopen = async (path: string): Promise<TurnStep> => ({ tool: 'file_read', args: { path }, observation: await later.find(tool => tool.name === 'file_read')!.run({ path }, context) })
  const followUp = { answer: linked, steps: [await reopen(artifact), await reopen(handedIn), noted('Leads merged')] }
  await deliverOutputs(paths, cwd, followUp, Date.now() + 60_000, 'ask')
  expect(followUp.steps).toHaveLength(3)
  expect(followUp.answer).toBe(linked)
  expect(cards(followUp)).toEqual([])
  expect((await judged(followUp)).outputs).toEqual(['check_merge.py', 'merged.md'])
  const wrote: TurnStep = { tool: 'Write', args: { file_path: join(cwd, 'check_merge.py'), content: 'print(0)\n' }, observation: 'Native action completed.' }
  const checked = { answer: `Compared with check_merge.py: 0 mismatches.\n\n${link}`, steps: [read, wrote, ran, noted('Leads merged')] }
  await deliverOutputs(paths, cwd, checked, 0, 'ask')
  expect(checked.answer).toBe(`Compared with check_merge.py: 0 mismatches.\n\n${link}`)
  expect(cards(checked).map(card => card.name)).toEqual(['check_merge.py'])
  expect(checked.steps.at(-1)).toMatchObject({ tool: 'file_create_copy', args: { name: 'check_merge.py' } })
  expect((await judged(checked)).outputs).toEqual(['check_merge.py', 'merged.md'])
})

it('a later turn that links no file hands in none of the files an earlier answer linked', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(cwd, { recursive: true })
  const make = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const report = JSON.parse(await make.run({ name: 'report.md', content: '# report\n' }, context)) as { markdownLink: string; path: string }
  const tools = botFileTools(paths, 'bot-x', [report.path], [cwd])
  const reread: TurnStep = { tool: 'file_read', args: { path: report.path }, observation: await tools.find(tool => tool.name === 'file_read')!.run({ path: report.path }, context) }
  const later = { answer: 'Read it again; nothing to change.', steps: [reread] }
  await deliverOutputs(paths, cwd, later, Date.now() + 60_000, 'ask')
  expect(later.answer).toBe('Read it again; nothing to change.')
  expect(cards(later)).toEqual([])
  expect((await judged(later)).outputs).toEqual([])
})

it('scratch in a work subfolder the answer does not name stays out, and a file there the answer names is handed in', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(join(cwd, 'scratch', 'deep'), { recursive: true })
  await writeFile(join(cwd, 'merged.md'), '# merged\n')
  const first = { answer: 'Saved merged.md.', steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, first, 0, 'ask')
  expect(first.answer).toBe('Saved merged.md.')
  expect(cards(first).map(card => card.name)).toEqual(['merged.md'])
  const link = withFiles('', cards(first)).trim()
  for (const name of ['check_merge.py', 'diff.md', join('deep', 'counts.csv')]) await writeFile(join(cwd, 'scratch', name), 'x\n')
  const ran: TurnStep = { tool: 'Bash', args: { command: 'python3 scratch/check_merge.py' }, observation: '0 mismatches' }
  const steps = [ran, noted('Leads merged')]
  const checked = { answer: `Compared the merged file with the sources: 0 mismatches.\n\n${link}`, steps: [...steps] }
  await deliverOutputs(paths, cwd, checked, 0, 'ask')
  expect(checked.steps).toEqual(steps)
  expect(checked.answer).toBe(`Compared the merged file with the sources: 0 mismatches.\n\n${link}`)
  expect(cards(checked)).toEqual([])
  expect((await judged(checked)).outputs).toEqual(['merged.md'])
  expect(await mentionedOutputs(cwd, checked.answer, 0, [], artifactDirectory(paths), { 'merged.md': 'merged.md' })).toEqual([])
  await writeFile(join(cwd, 'scratch', 'report.md'), '# audit\n')
  const named = { answer: `Wrote scratch/report.md.\n\n${link}`, steps: [noted('Report written')] }
  await deliverOutputs(paths, cwd, named, 0, 'ask')
  expect(named.answer).toBe(`Wrote scratch/report.md.\n\n${link}`)
  expect(cards(named).map(card => card.name)).toEqual(['report.md'])
  expect(named.steps.at(-1)).toMatchObject({ tool: 'file_create_copy', args: { name: 'report.md' } })
  expect((await judged(named)).outputs).toEqual(['merged.md', 'report.md'])
})

it('two named files with the same name in different folders are both handed in, and linked', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  for (const folder of ['one', 'two']) {
    await mkdir(join(cwd, folder), { recursive: true })
    await writeFile(join(cwd, folder, 'report.md'), `# ${folder}\n`)
  }
  const result = { answer: 'Wrote one/report.md and two/report.md.', steps: [noted('Reports written')] }
  await deliverOutputs(paths, cwd, result, 0, 'ask')
  expect(result.answer).toBe('Wrote one/report.md and two/report.md.')
  expect(cards(result).map(card => card.name)).toEqual(['report.md', 'report-2.md'])
  expect(await Promise.all(cards(result).map(saved))).toEqual(['# one\n', '# two\n'])
  const { outputs } = await judged(result)
  expect(outputs).toEqual(['report-2.md', 'report.md'])
})

it('a hand-in is known by its source path: same-name files with the same bytes each keep their own name and link across turns', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  for (const folder of ['one', 'two']) {
    await mkdir(join(cwd, folder), { recursive: true })
    await writeFile(join(cwd, folder, 'report.md'), '# same\n')
  }
  const content = async (answer: string, name: string) => readFile(join(artifactDirectory(paths), decodeURIComponent(new RegExp(`\\[${name.replace('.', '\\.')}\\]\\(engram-artifact:([^)]+)\\)`).exec(answer)![1]!)), 'utf8')
  const linkOf = (answer: string, name: string) => new RegExp(`\\[${name.replace('.', '\\.')}\\]\\(engram-artifact:[^)]+\\)`).exec(answer)![0]
  const first = { answer: 'Wrote one/report.md and two/report.md.', steps: [noted('Reports written')] }
  await deliverOutputs(paths, cwd, first, 0, 'ask')
  expect(first.steps.filter(step => step.tool === 'file_create_copy').map(step => [step.args.name, step.args.fromPath])).toEqual([['report.md', join(cwd, 'one', 'report.md')], ['report-2.md', join(cwd, 'two', 'report.md')]])
  const both = await judged(first)
  expect(both.outputs).toEqual(['report-2.md', 'report.md'])
  expect(first.answer).toBe('Wrote one/report.md and two/report.md.')
  expect(cards(first).map(card => card.name)).toEqual(['report.md', 'report-2.md'])
  const one = linkOf(shown(first), 'report.md'), two = linkOf(shown(first), 'report-2.md')
  const later = Date.now() + 5_000, since = later - 1_000, touch = (folder: string) => utimes(join(cwd, folder, 'report.md'), later / 1000, later / 1000)
  await touch('two')
  const quoted = { answer: `Both reports stand: one/report.md and two/report.md.\n\n${one}`, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, quoted, since, 'ask')
  expect(quoted.steps.map(step => [step.args.name, step.args.fromPath])).toEqual([['report-2.md', join(cwd, 'two', 'report.md')]])
  expect(quoted.answer).toBe(`Both reports stand: one/report.md and two/report.md.\n\n${one}`)
  expect(withFiles('', cards(quoted)).trim()).toBe(two)
  await writeFile(join(cwd, 'two', 'report.md'), '# two v2\n')
  await touch('two')
  const revised = { answer: `Corrected two/report.md; one/report.md is unchanged.\n\n${one}\n\n${two}`, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, revised, since, 'ask')
  expect(revised.steps.map(step => [step.args.name, step.args.fromPath])).toEqual([['report-2.md', join(cwd, 'two', 'report.md')]])
  expect(revised.answer).toBe(`Corrected two/report.md; one/report.md is unchanged.\n\n${one}\n\n${two}`)
  expect(await content(revised.answer, 'report.md')).toBe('# same\n')
  expect(cards(revised).map(card => card.name)).toEqual(['report-2.md'])
  expect(two).not.toContain(cards(revised)[0]!.href)
  expect(await saved(cards(revised)[0]!)).toBe('# two v2\n')
  await writeFile(join(cwd, 'two', 'report.md'), '# two v3\n')
  await touch('two')
  const other = { answer: `Corrected two/report.md again.\n\n${one}`, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, other, since, 'ask')
  expect(other.answer).toBe(`Corrected two/report.md again.\n\n${one}`)
  expect(cards(other).map(card => card.name)).toEqual(['report-2.md'])
  expect(await saved(cards(other)[0]!)).toBe('# two v3\n')
})

it('a link the answer already carries is not replaced by a same-name file from another folder', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const own = JSON.parse(await copy.run({ name: 'report.md', content: '# same\n' }, context)) as { markdownLink: string }
  for (const folder of ['one', 'two']) {
    await mkdir(join(cwd, folder), { recursive: true })
    await writeFile(join(cwd, folder, 'report.md'), '# same\n')
  }
  const result = { answer: `Also wrote one/report.md and two/report.md.\n\n${own.markdownLink}`, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, result, 0, 'ask')
  expect(result.answer).toContain(own.markdownLink)
  expect(result.steps.map(step => [step.args.name, step.args.fromPath])).toEqual([['report-2.md', join(cwd, 'one', 'report.md')], ['report-3.md', join(cwd, 'two', 'report.md')]])
  expect((await judged(result)).outputs).toEqual(['report-2.md', 'report-3.md', 'report.md'])
})

it('a top-level file made on its own is handed in beside the same-byte copy of a subfolder file linked under its name', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  await mkdir(join(cwd, 'subfolder'), { recursive: true })
  for (const path of ['report.md', join('subfolder', 'report.md')]) await writeFile(join(cwd, path), '# same\n')
  const args = { name: 'report.md', fromPath: join(cwd, 'subfolder', 'report.md') }
  const step: TurnStep = { tool: 'file_create_copy', args, observation: await copy.run(args, context) }
  const own = JSON.parse(step.observation) as { markdownLink: string; taskPath: string }
  expect(own.taskPath).toBe(join(await realpath(cwd), 'report.md'))
  const result = { answer: `Wrote report.md and subfolder/report.md.\n\n${own.markdownLink}`, steps: [step, noted('Report written')] }
  await deliverOutputs(paths, cwd, result, 0, 'ask')
  expect(result.answer).toBe(`Wrote report.md and subfolder/report.md.\n\n${own.markdownLink}`)
  expect(cards(result).map(card => card.name)).toEqual(['report-2.md'])
  expect(result.steps.slice(2).map(step => [step.args.name, step.args.fromPath])).toEqual([['report-2.md', join(cwd, 'report.md')]])
  const after = await judged(result)
  expect(after.outputs).toEqual(['report-2.md', 'report.md'])
  await writeFile(join(cwd, 'subfolder', 'notes.md'), '# notes\n')
  const from = { name: 'notes.md', fromPath: join(cwd, 'subfolder', 'notes.md') }
  const placed: TurnStep = { tool: 'file_create_copy', args: from, observation: await copy.run(from, context) }
  const twin = { answer: `Wrote notes.md.\n\n${(JSON.parse(placed.observation) as { markdownLink: string }).markdownLink}`, steps: [placed] }
  await deliverOutputs(paths, cwd, twin, 0, 'ask')
  expect(twin.steps).toEqual([placed])
  expect(twin.answer).toBe(`Wrote notes.md.\n\n${(JSON.parse(placed.observation) as { markdownLink: string }).markdownLink}`)
  expect(cards(twin)).toEqual([])
})

it('a new copy under a name the answer still links from an older artifact gets its own link, and both are handed over', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(join(cwd, 'a'), { recursive: true })
  await writeFile(join(cwd, 'a', 'x.md'), '# from a/x\n')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const older = JSON.parse(await copy.run({ name: 'report.md', content: '# older report\n' }, context)) as { markdownLink: string }
  const args = { name: 'report.md', fromPath: join(cwd, 'a', 'x.md') }
  const result = { answer: `Saved the report.\n\n${older.markdownLink}`, steps: [{ tool: 'file_create_copy', args, observation: await copy.run(args, context) }, noted('Report saved')] as TurnStep[] }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe(`Saved the report.\n\n${older.markdownLink}`)
  expect(cards(result).map(card => card.name)).toEqual(['report-2.md'])
  const links = [...shown(result).matchAll(/\[(report(?:-2)?\.md)\]\(engram-artifact:([^)]+)\)/g)]
  expect(links.map(match => match[1])).toEqual(['report.md', 'report-2.md'])
  expect(await Promise.all(links.map(match => readFile(join(artifactDirectory(paths), decodeURIComponent(match[2]!)), 'utf8')))).toEqual(['# older report\n', '# from a/x\n'])
  expect(result.steps[0]).toMatchObject({ tool: 'file_create_copy', args: { name: 'report-2.md', fromPath: join(cwd, 'a', 'x.md') } })
  const { outputs } = await judged(result)
  expect(outputs).toEqual(['report-2.md', 'report.md'])
  const own = { answer: shown(result), steps: [...result.steps] }
  await deliverOutputs(paths, cwd, own, Date.now() + 60_000, 'ask')
  expect(own.answer).toBe(shown(result))
  expect(cards(own)).toEqual([])
})

it('two sources copied under one name in one turn, neither linked, each get their own name and link, and both are handed over', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(join(cwd, 'a'), { recursive: true }); await mkdir(join(cwd, 'b'), { recursive: true })
  await writeFile(join(cwd, 'a', 'x.md'), '# from a/x\n'); await writeFile(join(cwd, 'b', 'y.md'), '# from b/y\n')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const made = async (args: Record<string, unknown>): Promise<TurnStep> => ({ tool: 'file_create_copy', args, observation: await copy.run(args, context) })
  const result = { answer: 'Saved both reports.', steps: [await made({ name: 'report.md', fromPath: join(cwd, 'a', 'x.md') }), await made({ name: 'report.md', fromPath: join(cwd, 'b', 'y.md') }), await made({ name: 'report.md', fromPath: join(cwd, 'b', 'y.md') }), noted('Reports saved')] }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe('Saved both reports.')
  const links = [...shown(result).matchAll(/\[([^\]]+)\]\(engram-artifact:([^)]+)\)/g)]
  expect(links.map(match => match[1])).toEqual(['report.md', 'report-2.md'])
  expect(await Promise.all(cards(result).map(saved))).toEqual(['# from a/x\n', '# from b/y\n'])
  expect(result.steps.map(step => step.args['name'])).toEqual(['report.md', 'report-2.md', 'report-2.md', undefined])
  const { outputs } = await judged(result)
  expect(outputs).toEqual(['report-2.md', 'report.md'])
  const again = { answer: shown(result), steps: [...result.steps] }
  await deliverOutputs(paths, cwd, again, Date.now() + 60_000, 'ask')
  expect(again.answer).toBe(shown(result))
  expect(cards(again)).toEqual([])
})
it('two inputs under one name that core attached are named apart, and both are handed over at their own bytes', async () => {
  const { outputCards } = await import('../../../packages/core/src/agent-session-result.js')
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(join(cwd, 'a'), { recursive: true }); await mkdir(join(cwd, 'b'), { recursive: true })
  await writeFile(join(cwd, 'a', 'x.md'), '# from a/x\n'); await writeFile(join(cwd, 'b', 'y.md'), '# from b/y\n')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const made = async (args: Record<string, unknown>): Promise<TurnStep> => ({ tool: 'file_create_copy', args, observation: await copy.run(args, context) })
  const pathOf = (step: TurnStep) => (JSON.parse(step.observation) as { path: string }).path
  const draft = await made({ name: 'report.md', fromPath: join(cwd, 'a', 'x.md') })
  await writeFile(join(cwd, 'a', 'x.md'), '# from a/x, fixed\n')
  const first = await made({ name: 'report.md', fromPath: join(cwd, 'a', 'x.md') }), second = await made({ name: 'report.md', fromPath: join(cwd, 'b', 'y.md') })
  const reader = botFileTools(paths, 'bot-x', [pathOf(first), pathOf(second)], [cwd]).find(tool => tool.name === 'file_read')!
  const reopen = async (path: string): Promise<TurnStep> => ({ tool: 'file_read', args: { path }, observation: await reader.run({ path }, context) })
  const creates = [draft, first, second]
  const seeded = outputCards(creates as unknown as Parameters<typeof outputCards>[0], 'Saved both reports.', cwd)
  expect(seeded.map(card => card.name)).toEqual(['report.md', 'report.md'])
  const attached = withFiles('Saved both reports.', seeded)
  expect((await linkedOutputs(artifactDirectory(paths), [{ role: 'assistant', text: attached }], true)).map(output => output.path)).toEqual([pathOf(first), pathOf(second)])
  const result = { answer: 'Saved both reports.', files: [...seeded], steps: [...creates, await reopen(pathOf(second)), noted('Reports saved')] }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe('Saved both reports.')
  expect(await Promise.all(cards(result).map(saved))).toEqual(['# from a/x, fixed\n', '# from b/y\n'])
  expect(cards(result).map(card => card.name)).toEqual(['report.md', 'report-2.md'])
  expect(result.steps.slice(0, 3).map(step => step.args['name'])).toEqual(['report.md', 'report.md', 'report-2.md'])
  const again = { answer: shown(result), steps: [...result.steps] }
  await deliverOutputs(paths, cwd, again, Date.now() + 60_000, 'ask')
  expect(again.answer).toBe(shown(result))
  expect(cards(again)).toEqual([])
})
it('two price lists that core carded under one name leave delivery under names of their own, and the answer keeps its words', async () => {
  const { outputCards } = await import('../../../packages/core/src/agent-session-result.js')
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(join(cwd, 'spring'), { recursive: true }); await mkdir(join(cwd, 'autumn'), { recursive: true })
  await writeFile(join(cwd, 'spring', 'list.txt'), 'tulips 4\n'); await writeFile(join(cwd, 'autumn', 'list.txt'), 'dahlias 7\n')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const made = async (fromPath: string): Promise<TurnStep> => ({ tool: 'file_create_copy', args: { name: 'prices.txt', fromPath }, observation: await copy.run({ name: 'prices.txt', fromPath }, context) })
  const steps = [await made(join(cwd, 'spring', 'list.txt')), await made(join(cwd, 'autumn', 'list.txt'))]
  const seeded = outputCards(steps as unknown as Parameters<typeof outputCards>[0], 'Both price lists are ready.', cwd)
  expect(seeded.map(card => card.name)).toEqual(['prices.txt', 'prices.txt'])
  const result = { answer: 'Both price lists are ready.', files: [...seeded], steps }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe('Both price lists are ready.')
  expect(cards(result).map(card => card.name)).toEqual(['prices.txt', 'prices-2.txt'])
  expect(await Promise.all(cards(result).map(saved))).toEqual(['tulips 4\n', 'dahlias 7\n'])
  expect(result.steps.map(step => step.args['name'])).toEqual(['prices.txt', 'prices-2.txt'])
})
it('two files rendered under one name in one turn each get their own name and link, and both are handed over', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const rendered = async (text: string): Promise<TurnStep> => ({ tool: 'render_file', args: { name: 'report.pdf', source: `${text}.md` }, observation: JSON.stringify({ ...await saveOutput(artifactDirectory(paths), 'report.pdf', Buffer.from(`%PDF-${text}`)), completeReadback: true }) })
  const result = { answer: 'Rendered both reports.', steps: [await rendered('first'), await rendered('second'), noted('Reports rendered')] }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe('Rendered both reports.')
  const links = [...shown(result).matchAll(/\[([^\]]+)\]\(engram-artifact:([^)]+)\)/g)]
  expect(links.map(match => match[1])).toEqual(['report.pdf', 'report-2.pdf'])
  expect(await Promise.all(cards(result).map(saved))).toEqual(['%PDF-first', '%PDF-second'])
  expect(result.steps.map(step => step.args['name'])).toEqual(['report.pdf', 'report-2.pdf', undefined])
  const steps = result.steps
  const outputs = latestResultOutputs(steps)
  expect(outputs.map(output => [output.name, output.path]).sort()).toEqual(links.map(match => [match[1], join(artifactDirectory(paths), decodeURIComponent(match[2]!))]).sort())
  const again = { answer: shown(result), steps: [...result.steps] }
  await deliverOutputs(paths, cwd, again, Date.now() + 60_000, 'ask')
  expect(again.answer).toBe(shown(result))
  expect(cards(again)).toEqual([])
  const twice = { answer: 'Rendered.', steps: [await rendered('same'), await rendered('same')] }
  await deliverOutputs(paths, cwd, twice, Date.now() + 60_000, 'ask')
  expect(twice.answer).toBe('Rendered.')
  expect(cards(twice).map(card => card.name)).toEqual(['report.pdf'])
})
it('two packages edited under one name in one turn each get their own name and link, and both are handed over', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const edited = async (text: string): Promise<TurnStep> => ({ tool: 'file_edit_package', args: { name: 'report.docx', path: `${text}.docx` }, observation: JSON.stringify({ ...await saveOutput(artifactDirectory(paths), 'report.docx', Buffer.from(`PK-${text}`)), completeReadback: true }) })
  const result = { answer: 'Edited both reports.', steps: [await edited('first'), await edited('second'), noted('Reports edited')] }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe('Edited both reports.')
  const links = [...shown(result).matchAll(/\[([^\]]+)\]\(engram-artifact:([^)]+)\)/g)]
  expect(links.map(match => match[1])).toEqual(['report.docx', 'report-2.docx'])
  expect(await Promise.all(cards(result).map(saved))).toEqual(['PK-first', 'PK-second'])
  expect(result.steps.map(step => step.args['name'])).toEqual(['report.docx', 'report-2.docx', undefined])
  const steps = result.steps
  const outputs = latestResultOutputs(steps)
  expect(outputs.map(output => [output.name, output.path]).sort()).toEqual(links.map(match => [match[1], join(artifactDirectory(paths), decodeURIComponent(match[2]!))]).sort())
  const again = { answer: shown(result), steps: [...result.steps] }
  await deliverOutputs(paths, cwd, again, Date.now() + 60_000, 'ask')
  expect(again.answer).toBe(shown(result))
  expect(cards(again)).toEqual([])
  const twice = { answer: 'Edited.', steps: [await edited('same'), await edited('same')] }
  await deliverOutputs(paths, cwd, twice, Date.now() + 60_000, 'ask')
  expect(twice.answer).toBe('Edited.')
  expect(cards(twice).map(card => card.name)).toEqual(['report.docx'])
})
it('a report re-rendered and re-copied in one turn is handed over once per name, at the version the answer quotes', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const rendered = async (text: string): Promise<TurnStep> => {
    const saved = await saveOutput(artifactDirectory(paths), 'report.pdf', Buffer.from(`%PDF-${text}`))
    return { tool: 'render_file', args: { name: 'report.pdf', source: 'report.md' }, observation: JSON.stringify({ ...saved, completeReadback: true }) }
  }
  const copied = async (text: string, fromPath: string): Promise<TurnStep> => { await writeFile(join(cwd, fromPath), text); const args = { name: 'report.md', fromPath: join(cwd, fromPath) }; return { tool: 'file_create_copy', args, observation: await copy.run(args, context) } }
  await mkdir(cwd, { recursive: true })
  const steps = [await rendered('v1'), await copied('# v1\n', 'report.md'), await rendered('v2'), await rendered('v3'), await copied('# v3\n', 'report.md')]
  const real = await realpath(cwd)
  steps[0]!.observation = JSON.stringify({ ...JSON.parse(steps[0]!.observation) as object, taskPath: await placeInTask(real, 'report.pdf', Buffer.from('%PDF-v1'), twinsFile(paths, real)) })
  const link = (step: TurnStep) => (JSON.parse(step.observation) as { markdownLink: string }).markdownLink
  const result = { answer: `Done: report.pdf and report.md.\n\n${link(steps[3]!)}\n\n${link(steps[4]!)}`, steps: [...steps, noted('Report made')] }
  const quoted = result.answer
  await deliverOutputs(paths, cwd, result, 0, 'ask')
  expect(result.answer).toBe(quoted)
  expect(cards(result)).toEqual([])
  expect(result.steps).toHaveLength(steps.length + 1)
  const bare = { answer: 'Done.', steps: [await rendered('w1'), await rendered('w2'), noted('Report made')] }
  await deliverOutputs(paths, cwd, bare, Date.now() + 60_000, 'ask')
  expect(bare.answer).toBe('Done.')
  expect(cards(bare).map(card => card.name)).toEqual(['report.pdf'])
  expect(await saved(cards(bare)[0]!)).toBe('%PDF-w2')
  const earlier = [await rendered('x1'), await rendered('x2')]
  const kept = { answer: `Done.\n\n${link(earlier[0]!)}`, steps: [...earlier, noted('Report made')] }
  const asQuoted = kept.answer
  await deliverOutputs(paths, cwd, kept, Date.now() + 60_000, 'ask')
  expect(kept.answer).toBe(asQuoted)
  expect(cards(kept)).toEqual([])
})
it('a second file made from another input under a linked name is still handed over', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const rendered = async (text: string, input: Record<string, string>): Promise<TurnStep> => ({ tool: 'render_file', args: { name: 'report.pdf', ...input }, observation: JSON.stringify({ ...await saveOutput(artifactDirectory(paths), 'report.pdf', Buffer.from(`%PDF-${text}`)), completeReadback: true }) })
  const link = (step: TurnStep) => (JSON.parse(step.observation) as { markdownLink: string }).markdownLink
  const named = (answer: string) => [...answer.matchAll(/\[([^\]]+)\]\(engram-artifact:([^)]+)\)/g)]
  const bytes = async (answer: string) => Promise.all(named(answer).map(match => readFile(join(artifactDirectory(paths), decodeURIComponent(match[2]!)), 'utf8')))
  for (const [first, second] of [[{ source: 'sales.md' }, { source: 'costs.md' }], [{ markdown: '# Sales' }, { markdown: '# Costs' }], [{ html: '<p>Sales</p>' }, { html: '<p>Costs</p>' }]]) {
    const steps = [await rendered('sales', first!), await rendered('costs', second!)]
    const result = { answer: `Both reports are ready.\n\n${link(steps[1]!)}`, steps: [...steps, noted('Reports rendered')] }
    await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
    expect(result.answer).toBe(`Both reports are ready.\n\n${link(steps[1]!)}`)
    expect(cards(result).map(card => card.name)).toEqual(['report-2.pdf'])
    expect(named(shown(result)).map(match => match[1])).toEqual(['report.pdf', 'report-2.pdf'])
    expect(await bytes(shown(result))).toEqual(['%PDF-costs', '%PDF-sales'])
    const bare = { answer: 'Both reports are ready.', steps: [await rendered('sales', first!), await rendered('costs', second!), noted('Reports rendered')] }
    await deliverOutputs(paths, cwd, bare, Date.now() + 60_000, 'ask')
    expect(bare.answer).toBe('Both reports are ready.')
    expect(cards(bare).map(card => card.name)).toEqual(['report.pdf', 'report-2.pdf'])
    expect(await Promise.all(cards(bare).map(saved))).toEqual(['%PDF-sales', '%PDF-costs'])
  }
  const again = { answer: 'Done.', steps: [await rendered('a1', { markdown: '# Sales' }), await rendered('a2', { markdown: '# Sales' }), noted('Report made')] }
  await deliverOutputs(paths, cwd, again, Date.now() + 60_000, 'ask')
  expect(again.answer).toBe('Done.')
  expect(cards(again).map(card => card.name)).toEqual(['report.pdf'])
  expect(await Promise.all(cards(again).map(saved))).toEqual(['%PDF-a2'])
})
it('a content copy revised in the same turn is linked once, at its last revision', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const made = async (args: Record<string, unknown>): Promise<TurnStep> => ({ tool: 'file_create_copy', args, observation: await copy.run(args, context) })
  const result = { answer: 'Saved.', steps: [await made({ name: 'notes.md', content: '# draft\n' }), await made({ name: 'notes.md', content: '# final\n' })] }
  await deliverOutputs(paths, cwd, result, Date.now() + 60_000, 'ask')
  expect(result.answer).toBe('Saved.')
  expect(cards(result).map(card => card.name)).toEqual(['notes.md'])
  expect(await saved(cards(result)[0]!)).toBe('# final\n')
})

it('a new top-level file never takes over a link the bot made from another source: it gets its own name and link, and both are handed over', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(join(cwd, 'a'), { recursive: true })
  await writeFile(join(cwd, 'a', 'x.md'), '# from a/x\n')
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const args = { name: 'report.md', fromPath: join(cwd, 'a', 'x.md') }
  const own = JSON.parse(await copy.run(args, context)) as { markdownLink: string }
  const first = { answer: `Saved a/x.md as the report.\n\n${own.markdownLink}`, steps: [{ tool: 'file_create_copy', args, observation: JSON.stringify(own) }] as TurnStep[] }
  await deliverOutputs(paths, cwd, first, 0, 'ask')
  expect(first.steps).toHaveLength(1)
  expect(first.answer).toBe(`Saved a/x.md as the report.\n\n${own.markdownLink}`)
  expect(cards(first)).toEqual([])
  await writeFile(join(cwd, 'report.md'), '# another report\n')
  const later = { answer: `Wrote report.md.\n\n${own.markdownLink}`, steps: [noted('Report written')] }
  await deliverOutputs(paths, cwd, later, 0, 'ask')
  expect(later.steps.at(-1)).toMatchObject({ tool: 'file_create_copy', args: { name: 'report-2.md', fromPath: join(cwd, 'report.md') } })
  expect(later.answer).toBe(`Wrote report.md.\n\n${own.markdownLink}`)
  expect(cards(later).map(card => card.name)).toEqual(['report-2.md'])
  const links = [...shown(later).matchAll(/\[(report(?:-2)?\.md)\]\(engram-artifact:([^)]+)\)/g)]
  expect(links.map(match => match[1])).toEqual(['report.md', 'report-2.md'])
  expect(await Promise.all(links.map(match => readFile(join(artifactDirectory(paths), decodeURIComponent(match[2]!)), 'utf8')))).toEqual(['# from a/x\n', '# another report\n'])
  const { outputs } = await judged(later)
  expect(outputs).toEqual(['report-2.md', 'report.md'])
  await writeFile(join(cwd, 'a', 'x.md'), '# from a/x, v2\n')
  const revised = { answer: `Corrected a/x.md.\n\n${own.markdownLink}\n\n${links[1]![0]}`, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, revised, 0, 'ask')
  expect(revised.steps.map(step => [step.args.name, step.args.fromPath])).toEqual([['report.md', join(cwd, 'a', 'x.md')]])
  expect(revised.answer).toBe(`Corrected a/x.md.\n\n${own.markdownLink}\n\n${links[1]![0]}`)
  expect(cards(revised).map(card => card.name)).toEqual(['report.md'])
  expect(own.markdownLink).not.toContain(cards(revised)[0]!.href)
  expect(await saved(cards(revised)[0]!)).toBe('# from a/x, v2\n')
  const loose = JSON.parse(await copy.run({ name: 'notes.md', content: '# notes\n' }, context)) as { markdownLink: string }
  await writeFile(join(cwd, 'notes.md'), '# other notes\n')
  const unknown = { answer: `Wrote notes.md.\n\n${loose.markdownLink}`, steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, unknown, 0, 'ask')
  expect(unknown.answer).toBe(`Wrote notes.md.\n\n${loose.markdownLink}`)
  expect(unknown.steps.map(step => step.args.name)).toEqual(['notes-2.md'])
  expect(cards(unknown).map(card => card.name)).toEqual(['notes-2.md'])
})

it('a turn hands in a requested script it first wrote next to a linked workbook', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(cwd, { recursive: true })
  const copy = botFileTools(paths, 'bot-x', [], [cwd]).find(tool => tool.name === 'file_create_copy')!
  const book = JSON.parse(await copy.run({ name: 'audit.csv', content: 'a,b\n1,2\n' }, context)) as { markdownLink: string }
  await writeFile(join(cwd, 'audit.py'), 'print("audited")\n')
  const ran: TurnStep = { tool: 'Bash', args: { command: 'python3 audit.py' }, observation: 'audited' }
  const result = { answer: `Wrote audit.py, the automation you asked for, and ran it.\n\n${book.markdownLink}`, steps: [ran, noted('Automation script written')] }
  await deliverOutputs(paths, cwd, result, 0, 'Check the result.\n\nThe delegated task, verbatim:\nAudit the workbook and give me a script that repeats it.')
  expect(result.answer).toBe(`Wrote audit.py, the automation you asked for, and ran it.\n\n${book.markdownLink}`)
  expect(cards(result).map(card => card.name)).toEqual(['audit.py'])
  expect((await judged(result)).outputs).toEqual(['audit.csv', 'audit.py'])
})

it('a command that only mentions a script changes nothing: handed in when the answer names it, left alone when it does not', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(cwd, { recursive: true })
  await writeFile(join(cwd, 'audit.py'), 'print("audited")\n')
  await writeFile(join(cwd, 'summary.md'), '# new\n')
  const echo: TurnStep = { tool: 'Bash', args: { command: 'echo audit.py' }, observation: 'audit.py' }
  for (const steps of [[noted('Script written')], [echo, noted('Script written')]]) {
    const named = { answer: 'Wrote summary.md and audit.py.', steps: [...steps] }
    await deliverOutputs(paths, cwd, named, 0, 'ask')
    expect(named.answer).toBe('Wrote summary.md and audit.py.')
    expect(cards(named).map(card => card.name).sort()).toEqual(['audit.py', 'summary.md'])
    expect((await judged(named)).outputs).toEqual(['audit.py', 'summary.md'])
    const unnamed = { answer: 'Wrote summary.md.', steps: [...steps] }
    await deliverOutputs(paths, cwd, unnamed, 0, 'ask')
    expect(unnamed.answer).toBe('Wrote summary.md.')
    expect(cards(unnamed).map(card => card.name)).toEqual(['summary.md'])
    expect((await judged(unnamed)).outputs).toEqual(['summary.md'])
  }
})

it('the host hands in a linked file revised on disk at its new bytes, under the link the answer already carries', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(cwd, { recursive: true })
  await writeFile(join(cwd, 'report.md'), '# v1\n')
  const first = { answer: 'Saved report.md.', steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, first, 0, 'ask')
  expect(first.answer).toBe('Saved report.md.')
  expect(cards(first).map(card => card.name)).toEqual(['report.md'])
  const link = withFiles('', cards(first)).trim()
  await writeFile(join(cwd, 'report.md'), '# v2\n')
  const tools = botFileTools(paths, 'bot-x', [], [cwd])
  const read: TurnStep = { tool: 'file_read', args: { path: join(cwd, 'report.md') }, observation: await tools.find(tool => tool.name === 'file_read')!.run({ path: join(cwd, 'report.md') }, context) }
  const revised = { answer: `Corrected report.md.\n\n${link}`, steps: [read, noted('Report corrected')] }
  await deliverOutputs(paths, cwd, revised, 0, 'ask')
  expect(revised.steps.at(-1)!.tool).toBe('file_create_copy')
  expect(revised.answer).toBe(`Corrected report.md.\n\n${link}`)
  expect(cards(revised).map(card => card.name)).toEqual(['report.md'])
  expect(await saved(cards(revised)[0]!)).toBe('# v2\n')
  expect((await judged(revised)).outputs).toEqual(['report.md'])
})

it('attaches a named file core will not read back, and says so when nothing can be attached', async () => {
  const cwd = await workFolderFor(paths, 'bot-x')
  await mkdir(cwd, { recursive: true })
  await writeFile(join(cwd, 'sales.csv'), `a,b\n${'1,2\n'.repeat(2_200_000)}`)
  const result = { answer: 'Saved sales.csv.', steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, result, 0, 'ask')
  expect(result.answer).toBe('Saved sales.csv.')
  expect(cards(result)).toEqual([{ name: 'sales.csv', href: expect.stringMatching(/sales\.csv$/) }])
  await writeFile(join(cwd, 'bad.png'), 'not a picture')
  const broken = { answer: 'Saved bad.png.', steps: [] as TurnStep[] }
  await deliverOutputs(paths, cwd, broken, 0, 'ask')
  expect(broken.answer).toBe('Saved bad.png.')
  expect(cards(broken)).toEqual([])
  expect(broken.steps).toEqual([])
})
