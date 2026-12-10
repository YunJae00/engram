import { FRIEND_PORTS, type FriendLinkBridge, type LinkRequest, type SavedPeer, type WireOffer } from '../../shared/friend-link.js'

declare global { interface Window { friendLink: FriendLinkBridge } }

const GATHER_MS = 3_000, ADDRESS_MS = 10_000, CERT_DAYS = 360
const peers = new Map<number, { pc: RTCPeerConnection; dc: RTCDataChannel; local?: WireOffer; remote?: WireOffer; late?: [string, number][] }>()
let lastHandle = 0

const candidate = ([address, port]: [string, number], at: number): string => `candidate:${at + 1} 1 udp ${2122260223 - at} ${address} ${port} typ host`
const friendPorts = (address: string): [string, number][] => Array.from({ length: FRIEND_PORTS.max - FRIEND_PORTS.min + 1 }, (_, at) => [address, FRIEND_PORTS.min + at])
const attribute = (sdp: string, name: string): string => new RegExp(`^a=${name}:(.+)$`, 'm').exec(sdp)?.[1]?.trim() ?? ''

function compact(sdp: string): WireOffer {
  const c = [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)].map(found => [found[1]!, Number(found[2])] as [string, number])
  const bytes = attribute(sdp, 'fingerprint').replace(/^sha-256\s+/i, '').split(':').map(pair => parseInt(pair, 16))
  return { u: attribute(sdp, 'ice-ufrag'), p: attribute(sdp, 'ice-pwd'), f: btoa(String.fromCharCode(...bytes)), s: attribute(sdp, 'setup'), c }
}

const stored = <T>(work: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode): Promise<T> => new Promise((resolve, reject) => {
  const opening = indexedDB.open('friend-link', 1)
  opening.onupgradeneeded = () => opening.result.createObjectStore('own')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const request = work(opening.result.transaction('own', mode).objectStore('own'))
    request.onsuccess = () => { resolve(request.result); opening.result.close() }
    request.onerror = () => { reject(request.error); opening.result.close() }
  }
})
let own: Promise<RTCCertificate> | undefined
const certificate = (): Promise<RTCCertificate> => own ??= (async () => {
  const kept = await stored<RTCCertificate | undefined>(store => store.get('certificate'), 'readonly').catch(() => undefined)
  if (kept && kept.expires > Date.now() + 86_400_000) return kept
  const made = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', expires: CERT_DAYS * 86_400_000 } as EcKeyGenParams)
  await stored(store => store.put(made, 'certificate'), 'readwrite')
  return made
})()
const fingerprintOf = async (): Promise<string> => btoa(String.fromCharCode(...((await certificate()).getFingerprints()[0]?.value ?? '').split(':').map(pair => parseInt(pair, 16))))

async function agreed(mine: string, theirs: string, side: string): Promise<{ u: string; p: string }> {
  const digest = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`engram-friend-again-1 ${[mine, theirs].sort().join(' ')} ${side}`))))).replace(/=/g, '')
  return { u: digest.slice(0, 8), p: digest.slice(8, 32) }
}
const withCredentials = (sdp: string, one: { u: string; p: string }) => sdp.replace(/^a=ice-ufrag:.*$/m, `a=ice-ufrag:${one.u}`).replace(/^a=ice-pwd:.*$/m, `a=ice-pwd:${one.p}`)

function expand(one: WireOffer, setup: string): string {
  return ['v=0', `o=- ${Date.now()} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${one.u}`, `a=ice-pwd:${one.p}`, `a=fingerprint:sha-256 ${[...atob(one.f)].map(char => char.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':')}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144',
    ...one.c.map((pair, at) => `a=${candidate(pair, at)}`), ...one.c.length ? ['a=end-of-candidates'] : [], ''].join('\r\n')
}

const gathered = (pc: RTCPeerConnection): Promise<void> => new Promise(done => {
  if (pc.iceGatheringState === 'complete') return done()
  const timer = setTimeout(done, GATHER_MS)
  pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); done() } })
})

async function remoteAddress(pc: RTCPeerConnection): Promise<string> {
  for (const until = Date.now() + ADDRESS_MS; ;) {
    const stats = await pc.getStats()
    let address = '', pending = false
    stats.forEach((one: { type: string; state?: string; remoteCandidateId?: string }) => {
      if (one.type !== 'candidate-pair' || !one.remoteCandidateId) return
      if (['frozen', 'waiting', 'in-progress'].includes(one.state ?? '')) pending = true
      if (!address && one.state === 'succeeded') address = (stats.get(one.remoteCandidateId) as { address?: string } | undefined)?.address ?? ''
    })
    if (address || !pending || Date.now() > until) return address
    await new Promise(done => setTimeout(done, 100))
  }
}

async function start(): Promise<number> {
  const handle = ++lastHandle, pc = new RTCPeerConnection({ iceServers: [], certificates: [await certificate()] }), dc = pc.createDataChannel('friend', { negotiated: true, id: 0 })
  const closed = () => { if (!peers.delete(handle)) return; pc.close(); window.friendLink.post({ event: 'closed', handle }) }
  const open = new Promise<void>(done => dc.addEventListener('open', () => void (async () => {
    const peer = peers.get(handle)
    if (!peer?.local || !peer.remote) return closed()
    for (const [at, pair] of (peer.late ?? []).entries()) await pc.addIceCandidate({ candidate: candidate(pair, at), sdpMid: '0' })
    window.friendLink.post({ event: 'open', handle, binding: [peer.local.f, peer.remote.f].sort().join(' '), remote: await remoteAddress(pc), peer: peer.remote.f })
  })().finally(done)))
  dc.addEventListener('message', event => { if (typeof event.data === 'string') { const frame = event.data; void open.then(() => window.friendLink.post({ event: 'frame', handle, frame })) } })
  dc.addEventListener('close', closed)
  pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closed() })
  peers.set(handle, { pc, dc })
  return handle
}

async function local(handle: number): Promise<WireOffer> {
  const peer = peers.get(handle)!
  await gathered(peer.pc)
  peer.local = compact(peer.pc.localDescription!.sdp)
  return peer.local
}

async function again(peer: SavedPeer): Promise<{ handle: number; waits: boolean }> {
  const handle = await start(), one = peers.get(handle)!, mine = await fingerprintOf(), offers = mine < peer.f
  const local = await agreed(mine, peer.f, mine), remote = { ...await agreed(mine, peer.f, peer.f), f: peer.f, s: offers ? 'active' : 'actpass', c: offers ? friendPorts(peer.a) : [] }
  one.local = { ...local, f: mine, s: '', c: [] }
  one.remote = remote
  one.late = offers ? [] : friendPorts(peer.a)
  if (offers) {
    const offer = await one.pc.createOffer()
    await one.pc.setLocalDescription({ type: 'offer', sdp: withCredentials(offer.sdp!, local) })
    await one.pc.setRemoteDescription({ type: 'answer', sdp: expand(remote, 'active') })
  } else {
    await one.pc.setRemoteDescription({ type: 'offer', sdp: expand(remote, 'actpass') })
    const answer = await one.pc.createAnswer()
    await one.pc.setLocalDescription({ type: 'answer', sdp: withCredentials(answer.sdp!, local) })
  }
  return { handle, waits: !offers }
}

async function run(call: LinkRequest): Promise<{ handle: number; local?: WireOffer; waits?: boolean }> {
  if (call.op === 'again') return again(call.peer)
  if (call.op === 'offer') {
    const handle = await start(), { pc } = peers.get(handle)!
    await pc.setLocalDescription(await pc.createOffer())
    return { handle, local: await local(handle) }
  }
  if (call.op === 'answer') {
    const handle = await start(), peer = peers.get(handle)!
    peer.remote = call.offer
    await peer.pc.setRemoteDescription({ type: 'offer', sdp: expand(call.offer, 'actpass') })
    await peer.pc.setLocalDescription(await peer.pc.createAnswer())
    return { handle, local: await local(handle) }
  }
  const peer = peers.get(call.handle)
  if (!peer) throw new Error('gone')
  peer.remote = call.answer
  await peer.pc.setRemoteDescription({ type: 'answer', sdp: expand(call.answer, call.answer.s === 'passive' ? 'passive' : 'active') })
  return { handle: call.handle }
}

window.friendLink.listen(call => {
  if (!('id' in call)) {
    const peer = peers.get(call.handle)
    if (call.op === 'send' && peer?.dc.readyState === 'open') peer.dc.send(call.frame)
    if (call.op === 'close' && peer) { peer.dc.close(); peer.pc.close(); peers.delete(call.handle); window.friendLink.post({ event: 'closed', handle: call.handle }) }
    return
  }
  run(call).then(result => window.friendLink.post({ id: call.id, result }), (error: unknown) => window.friendLink.post({ id: call.id, error: String(error) }))
})
