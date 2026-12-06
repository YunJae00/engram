import type { FriendLinkBridge, LinkRequest, WireOffer } from '../../shared/friend-link.js'

declare global { interface Window { friendLink: FriendLinkBridge } }

const GATHER_MS = 3_000
const peers = new Map<number, { pc: RTCPeerConnection; dc: RTCDataChannel; local?: WireOffer; remote?: WireOffer }>()
let lastHandle = 0

const attribute = (sdp: string, name: string): string => new RegExp(`^a=${name}:(.+)$`, 'm').exec(sdp)?.[1]?.trim() ?? ''

function compact(sdp: string): WireOffer {
  const c = [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)].map(found => [found[1]!, Number(found[2])] as [string, number])
  const bytes = attribute(sdp, 'fingerprint').replace(/^sha-256\s+/i, '').split(':').map(pair => parseInt(pair, 16))
  return { u: attribute(sdp, 'ice-ufrag'), p: attribute(sdp, 'ice-pwd'), f: btoa(String.fromCharCode(...bytes)), s: attribute(sdp, 'setup'), c }
}

function expand(one: WireOffer, setup: string): string {
  return ['v=0', `o=- ${Date.now()} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${one.u}`, `a=ice-pwd:${one.p}`, `a=fingerprint:sha-256 ${[...atob(one.f)].map(char => char.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':')}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144',
    ...one.c.map(([address, port], at) => `a=candidate:${at + 1} 1 udp ${2122260223 - at} ${address} ${port} typ host`), 'a=end-of-candidates', ''].join('\r\n')
}

const gathered = (pc: RTCPeerConnection): Promise<void> => new Promise(done => {
  if (pc.iceGatheringState === 'complete') return done()
  const timer = setTimeout(done, GATHER_MS)
  pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); done() } })
})

async function remoteAddress(pc: RTCPeerConnection): Promise<string> {
  const stats = await pc.getStats()
  let address = ''
  stats.forEach((one: { type: string; selectedCandidatePairId?: string }) => {
    if (one.type !== 'transport' || !one.selectedCandidatePairId) return
    const pair = stats.get(one.selectedCandidatePairId) as { remoteCandidateId?: string } | undefined
    const remote = pair?.remoteCandidateId ? stats.get(pair.remoteCandidateId) as { address?: string } | undefined : undefined
    address = remote?.address ?? ''
  })
  return address
}

function start(): number {
  const handle = ++lastHandle, pc = new RTCPeerConnection({ iceServers: [] }), dc = pc.createDataChannel('friend', { negotiated: true, id: 0 })
  const closed = () => { if (!peers.delete(handle)) return; pc.close(); window.friendLink.post({ event: 'closed', handle }) }
  dc.addEventListener('open', () => void (async () => {
    const peer = peers.get(handle)
    if (!peer?.local || !peer.remote) return closed()
    window.friendLink.post({ event: 'open', handle, binding: [peer.local.f, peer.remote.f].sort().join(' '), remote: await remoteAddress(pc) })
  })())
  dc.addEventListener('message', event => { if (typeof event.data === 'string') window.friendLink.post({ event: 'frame', handle, frame: event.data }) })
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

async function run(call: LinkRequest): Promise<{ handle: number; local?: WireOffer }> {
  if (call.op === 'offer') {
    const handle = start(), { pc } = peers.get(handle)!
    await pc.setLocalDescription(await pc.createOffer())
    return { handle, local: await local(handle) }
  }
  if (call.op === 'answer') {
    const handle = start(), peer = peers.get(handle)!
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
