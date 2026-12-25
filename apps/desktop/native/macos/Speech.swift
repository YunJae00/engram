import AVFoundation
import Speech

let speechUnavailable = "speech_unavailable: On-device speech recognition is not available on this computer"
private let speechStopped = "Listening was stopped before it started"
func speechLocale(_ language: String?) -> Locale { Locale(identifier: language == "en" ? "en_US" : "ko_KR") }

final class Waited<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

func waitFor<T>(_ fallback: T, _ body: @escaping @Sendable () async -> T) -> T {
    let box = Waited(fallback), done = DispatchSemaphore(value: 0)
    Task.detached { box.value = await body(); done.signal() }
    done.wait()
    return box.value
}

func speechState(_ speechLocale: Locale = speechLocale(nil)) async -> String {
    guard #available(macOS 26, *), SpeechTranscriber.isAvailable,
          let locale = await SpeechTranscriber.supportedLocale(equivalentTo: speechLocale) else { return "unavailable" }
    let installed = await SpeechTranscriber.installedLocales
    return installed.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) } ? "ready" : "download"
}

@available(macOS 26, *)
final class SpeechListener: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private let send: ([String: Any]) -> Void
    private var feed: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzer: SpeechAnalyzer?
    private var format: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var reading: Task<Void, Never>?
    private var playing: Task<Void, Never>?
    private var voiced = false
    private var tapped = false
    private var ended = false

    init(send: @escaping ([String: Any]) -> Void) { self.send = send }

    func prepare(_ locale: Locale) async throws {
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { throw DesktopFailure(speechUnavailable) }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: format)
        let (stream, feed) = AsyncStream<AnalyzerInput>.makeStream()
        try await analyzer.start(inputSequence: stream)
        let kept = lock.withLock { () -> Bool in
            guard !ended else { return false }
            self.analyzer = analyzer; self.format = format; self.feed = feed
            reading = Task { [weak self, send] in
                do {
                    for try await result in transcriber.results {
                        if result.isFinal { self?.quiet() }
                        send(["type": "speech", "final": result.isFinal, "text": String(result.text.characters)])
                    }
                } catch {}
            }
            return true
        }
        guard kept else {
            await analyzer.cancelAndFinishNow()
            throw DesktopFailure(speechStopped)
        }
    }

    func listen() throws {
        try lock.withLock {
            guard !ended else { throw DesktopFailure(speechStopped) }
            let input = engine.inputNode
            let source = input.outputFormat(forBus: 0)
            input.installTap(onBus: 0, bufferSize: 4096, format: source) { [weak self] buffer, _ in self?.take(buffer) }
            tapped = true
            engine.prepare()
            try engine.start()
        }
    }

    func play(_ folder: String) throws {
        try lock.withLock {
            guard !ended, let format else { throw DesktopFailure(speechStopped) }
            playing = Task.detached { [weak self] in
                var played = Set<String>(), clip: AVAudioFile?, tick = 0
                let began = ContinuousClock.now
                while !Task.isCancelled {
                    if clip == nil, let name = ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter({ !$0.hasPrefix(".") && !played.contains($0) }).sorted().first {
                        played.insert(name)
                        clip = try? AVAudioFile(forReading: URL(fileURLWithPath: folder).appendingPathComponent(name))
                    }
                    let source = clip?.processingFormat ?? format, frames = AVAudioFrameCount(source.sampleRate / 10)
                    if let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: frames) {
                        if let clip, clip.framePosition < clip.length, (try? clip.read(into: buffer, frameCount: frames)) != nil {} else {
                            clip = nil
                            buffer.frameLength = frames
                            for part in UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList) { memset(part.mData, 0, Int(part.mDataByteSize)) }
                        }
                        self?.take(buffer)
                    }
                    tick += 1
                    try? await Task.sleep(until: began + .milliseconds(100 * tick), clock: .continuous)
                }
            }
        }
    }

    func take(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        guard let format, let feed else { return }
        if !voiced && loudness(buffer) > 0.02 { voiced = true; send(["type": "speech", "onset": true]) }
        if converter?.inputFormat != buffer.format { converter = AVAudioConverter(from: buffer.format, to: format) }
        guard let converter, let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 32) else { return }
        var fed = false
        converter.convert(to: out, error: nil) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true; status.pointee = .haveData; return buffer
        }
        if out.frameLength > 0 { feed.yield(AnalyzerInput(buffer: out)) }
    }

    func finish() async {
        let (wasTapped, feed, analyzer, reading, playing) = lock.withLock { () -> (Bool, AsyncStream<AnalyzerInput>.Continuation?, SpeechAnalyzer?, Task<Void, Never>?, Task<Void, Never>?) in
            defer { tapped = false; self.feed = nil; ended = true }
            return (tapped, self.feed, self.analyzer, self.reading, self.playing)
        }
        playing?.cancel()
        await playing?.value
        if wasTapped { engine.inputNode.removeTap(onBus: 0); engine.stop() }
        feed?.finish()
        try? await analyzer?.finalizeAndFinishThroughEndOfInput()
        await reading?.value
    }

    private func quiet() { lock.withLock { voiced = false } }

    private func loudness(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for index in 0..<Int(buffer.frameLength) { sum += samples[index] * samples[index] }
        return (sum / Float(buffer.frameLength)).squareRoot()
    }
}

@available(macOS 26, *)
func installSpeech(_ locale: Locale, send: @escaping ([String: Any]) -> Void) async throws {
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
    guard let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) else { return }
    let watch = request.progress.observe(\.fractionCompleted) { progress, _ in send(["type": "speech", "asset": progress.fractionCompleted]) }
    defer { watch.invalidate() }
    try await request.downloadAndInstall()
}

extension DesktopHost {
    func speechAsset(_ request: [String: Any], completion: @escaping (Result<Any, Error>) -> Void) {
        let locale = speechLocale(request["language"] as? String), install = request["install"] as? Bool != false
        let reply = Waited(completion), send = Waited(speaker)
        Task.detached {
            do {
                var state = await speechState(locale)
                if install, state == "download", #available(macOS 26, *) {
                    try await installSpeech(locale, send: send.value)
                    state = await speechState(locale)
                }
                let now = state
                DispatchQueue.main.async { reply.value(.success(["state": now])) }
            } catch {
                DispatchQueue.main.async { reply.value(.failure(error)) }
            }
        }
    }

    func listen(_ request: [String: Any], completion: @escaping (Result<Any, Error>) -> Void) throws {
        let action = try text(request, "do", limit: 8)
        if action == "stop" { endListening { completion(.success(["listening": false])) }; return }
        guard action == "start" else { throw DesktopFailure("Invalid do") }
        guard #available(macOS 26, *) else { throw DesktopFailure(speechUnavailable) }
        if listening != nil { completion(.success(["listening": true])); return }
        let clips = request["clips"] as? String
        guard clips != nil || AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { throw DesktopFailure("Allow Openus in System Settings → Privacy & Security → Microphone") }
        let listener = SpeechListener(send: speaker), locale = speechLocale(request["language"] as? String)
        listening = listener
        let host = Waited(self), reply = Waited(completion)
        Task.detached {
            do {
                guard await speechState(locale) == "ready" else { throw DesktopFailure(speechUnavailable) }
                try await listener.prepare(locale)
                if let clips { try listener.play(clips) } else { try listener.listen() }
                DispatchQueue.main.async { reply.value(.success(["listening": true])) }
            } catch {
                await listener.finish()
                DispatchQueue.main.async {
                    if host.value.listening === listener { host.value.listening = nil }
                    reply.value(.failure(error))
                }
            }
        }
    }

    func endListening(_ done: @escaping () -> Void) {
        if #available(macOS 26, *), let listener = listening as? SpeechListener {
            listening = nil
            let group = Waited(ending)
            group.value.enter()
            Task.detached { await listener.finish(); group.value.leave() }
        }
        ending.notify(queue: .main, execute: done)
    }
}

func speechSelfTest(_ clip: String?) {
    let state = waitFor("unavailable") { await speechState() }
    precondition(["ready", "download", "unavailable"].contains(state))
    guard #available(macOS 26, *), state == "ready", let clip else { return }
    let heard = Waited<[[String: Any]]>([])
    let lock = NSLock()
    let failure = waitFor(String?.none) {
        do {
            let listener = SpeechListener { event in lock.lock(); heard.value.append(event); lock.unlock() }
            try await listener.prepare(speechLocale(nil))
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: clip))
            let chunk = AVAudioFrameCount(file.processingFormat.sampleRate / 10)
            let silence = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk * 10)!
            silence.frameLength = chunk * 10
            listener.take(silence)
            while file.framePosition < file.length {
                let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk)!
                try file.read(into: buffer, frameCount: chunk)
                listener.take(buffer)
            }
            listener.take(silence)
            await listener.finish()
            return nil
        } catch { return String(describing: error) }
    }
    precondition(failure == nil, failure ?? "")
    lock.lock(); let events = heard.value; lock.unlock()
    let onset = events.firstIndex { $0["onset"] as? Bool == true }
    let final = events.lastIndex { $0["final"] as? Bool == true }
    precondition(onset != nil && final != nil && onset! < final!, "Speech events were out of order")
    let text = events.compactMap { $0["final"] as? Bool == true ? $0["text"] as? String : nil }.joined()
    precondition(text.contains("멈춰"), "Speech self-test heard \(text)")
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let played = Waited<[[String: Any]]>([])
    let finals = { () -> Int in lock.lock(); defer { lock.unlock() }; return played.value.filter { $0["final"] as? Bool == true && !(($0["text"] as? String) ?? "").isEmpty }.count }
    let stalled = waitFor(String?.none) {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let listener = SpeechListener { event in lock.lock(); played.value.append(event); lock.unlock() }
            try await listener.prepare(speechLocale(nil))
            try listener.play(folder.path)
            for name in ["1.wav", "2.wav"] {
                try await Task.sleep(for: .seconds(1))
                let before = finals()
                try FileManager.default.copyItem(atPath: clip, toPath: folder.appendingPathComponent(name).path)
                let limit = ContinuousClock.now + .seconds(15)
                while finals() == before && ContinuousClock.now < limit { try await Task.sleep(for: .milliseconds(100)) }
            }
            await listener.finish()
            return nil
        } catch { return String(describing: error) }
    }
    try? FileManager.default.removeItem(at: folder)
    precondition(stalled == nil, stalled ?? "")
    lock.lock(); let live = played.value; lock.unlock()
    let marks = live.compactMap { event -> String? in
        if event["onset"] as? Bool == true { return "onset" }
        guard event["final"] as? Bool == true, let said = event["text"] as? String, !said.isEmpty else { return nil }
        return said.contains("멈춰") ? "final" : said
    }
    precondition(marks == ["onset", "final", "onset", "final"], "Played clips were heard as \(marks)")
}
