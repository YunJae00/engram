import { expect, it, vi } from 'vitest'
import { fetchPlainPage, plainPage, tabOrPlain } from '../src/main/plain-page.js'

const noRoom = () => new Error('not enough free memory for another browser tab right now (0.9GB free).')
const long = '서울 맑음 12도. '.repeat(40)

it('reads a page as text and links without a browser', () => {
  const page = plainPage(`<html><head><title>서울 날씨 &amp; 예보</title><script>var hidden = 1</script></head><body><style>.a{}</style><h1>서울</h1><p>맑음&nbsp;12&#8451;</p><a href="/w/busan">부산 <b>날씨</b></a><a href="javascript:void(0)">x</a></body></html>`, 'https://weather.example/w/seoul')
  expect(page.title).toBe('서울 날씨 & 예보')
  expect(page.text).toBe('서울\n맑음 12℃\n부산 날씨 x')
  expect(page.text).not.toContain('hidden')
  expect(page.links).toEqual([{ text: '부산 날씨', url: 'https://weather.example/w/busan' }])
})

it('exposes GET selector detail addresses when only a plain read is available', () => {
  const page = plainPage('<form method="get" action="/inventory?month=11"><label>품목<select name="item"><option value="A&amp;B">종이</option><option value="C">잉크</option></select></label><button type="submit">보기</button></form>', 'https://stock.example/')
  expect(page.links).toEqual([
    { text: '종이', url: 'https://stock.example/inventory?month=11&item=A%26B' },
    { text: '잉크', url: 'https://stock.example/inventory?month=11&item=C' },
  ])
  expect(plainPage('<form method="post" action="/remove"><select name="item"><option value="A">종이</option></select></form>', 'https://stock.example/').links).toEqual([])
})

it('fetches without cookies and keeps a refusal status', async () => {
  const fetcher = vi.fn(async () => new Response(`<title>없음</title><p>${long}</p>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } }))
  const page = await fetchPlainPage('https://weather.example/x', undefined, fetcher)
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ credentials: 'omit' })
  expect(page).toMatchObject({ title: '없음', status: 404, requestedUrl: 'https://weather.example/x' })
})

function pdfOf(line: string): Buffer {
  const stream = `BT /F1 18 Tf 72 720 Td (${line}) Tj ET`
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, at) => { const offset = body.length; body += `${at + 1} 0 obj\n${object}\nendobj\n`; return offset })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

it('reads a PDF link as its text and names any other file by its kind, both as a read page rather than a failure', async () => {
  const pdf = await fetchPlainPage('https://port.example/timetable.pdf', undefined, async () => new Response(pdfOf('Harbor ferry timetable: first boat 07:10'), { headers: { 'content-type': 'application/pdf' } }))
  expect(pdf.text).toContain('first boat 07:10')
  expect(pdf).toMatchObject({ url: 'https://port.example/timetable.pdf', requestedUrl: 'https://port.example/timetable.pdf', links: [] })
  const picture = await fetchPlainPage('https://weather.example/a.png', undefined, async () => new Response('x', { headers: { 'content-type': 'image/png' } }))
  expect(picture.text).toMatch(/file of type image\/png/)
  expect(picture).not.toHaveProperty('wall')
})

it('answers a read from a plain fetch when there is no room for a tab', async () => {
  const read = { url: 'https://a.example', title: '', text: long }
  expect(await tabOrPlain(async () => { throw noRoom() }, async () => read)).toEqual({ read })
  expect(await tabOrPlain(async () => 'tab', async () => read)).toEqual({ tab: 'tab' })
})

it('waits its turn for a tab, bounded, when the plain read shows nothing', async () => {
  let tries = 0
  const tab = async () => { if (++tries < 3) throw noRoom(); return 'tab' }
  expect(await tabOrPlain(tab, async () => ({ url: 'u', title: '', text: 'Loading…' }), undefined, 1_000, 5)).toEqual({ tab: 'tab' })
  await expect(tabOrPlain(async () => { throw noRoom() }, async () => ({ url: 'u', title: '', text: '' }), undefined, 20, 5)).rejects.toThrow(/not enough free memory/)
  expect(await tabOrPlain(async () => { throw noRoom() }, async () => ({ url: 'u', title: '', text: 'thin' }), undefined, 20, 5)).toMatchObject({ read: { text: 'thin' } })
})

it('passes on every other failure untouched', async () => {
  const plain = vi.fn(async () => ({ url: 'u', title: '', text: long }))
  await expect(tabOrPlain(async () => { throw new Error('profile is locked') }, plain)).rejects.toThrow('profile is locked')
  expect(plain).not.toHaveBeenCalled()
})

it('marks a sign-in or robot-check page as a wall, like a tab read', async () => {
  expect(plainPage('<title>Verify you are human</title><p>captcha required</p>', 'https://example.com/check').wall).toBe('captcha')
  expect(plainPage('<title>Sign in</title><form><input type="password" name="p"></form>', 'https://example.com/account').wall).toBe('login')
  expect(plainPage(`<title>서울 날씨</title><p>${long}</p>`, 'https://weather.example/seoul').wall).toBeUndefined()
  const walled = { url: 'u', title: '', text: long, wall: 'captcha' as const }
  let tries = 0
  expect(await tabOrPlain(async () => { if (++tries < 2) throw noRoom(); return 'tab' }, async () => walled, undefined, 1_000, 5)).toEqual({ tab: 'tab' })
  expect(await tabOrPlain(async () => { throw noRoom() }, async () => ({ ...walled, text: '' }), undefined, 20, 5)).toMatchObject({ read: { wall: 'captcha' } })
})

it('stops reading a page body at the size limit', async () => {
  let pulled = 0
  const chunk = new TextEncoder().encode('가'.repeat(100_000))
  const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled += chunk.length; controller.enqueue(chunk) } }, { highWaterMark: 0 })
  const response = new Response(body, { headers: { 'content-type': 'text/html' } })
  response.arrayBuffer = async () => { throw new Error('the whole body was read') }
  const page = await fetchPlainPage('https://example.com/huge', undefined, async () => response)
  expect(page.text.length).toBeGreaterThan(1_000)
  expect(pulled).toBeLessThan(3_000_000)
})

it('with no browser on the computer a page is read as plain text at once, and an unreadable one says why', async () => {
  const absent = () => new Error('no Chrome-family browser found — install Google Chrome to run web errands')
  const read = { url: 'u', title: 'Guide', text: 'x'.repeat(400) }
  let tries = 0
  expect(await tabOrPlain(async () => { tries++; throw absent() }, async () => read, undefined, 60_000, 5)).toEqual({ read })
  expect(tries).toBe(1)
  await expect(tabOrPlain(async () => { throw absent() }, async () => ({ url: 'u', title: '', text: '' }), undefined, 60_000, 5)).rejects.toThrow(/no Chrome-family browser found/)
})
