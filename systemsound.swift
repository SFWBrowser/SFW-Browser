// The browser's own sound, taken from macOS (a CoreAudio process tap, macOS 14.2 and later). WebKit gives a page the sound
// of plain video files only, so on the Mac this is how Video+ player removes noise and finds silent parts on every site.
// Off until the person turns it on in the panel, which says first what it means: macOS asks for permission, and shows a
// recording indicator while it listens. Only the process that plays this browser's pages is heard. Nothing is kept.
import AppKit
import CoreAudio

// MARK: the sound itself

/// The same work as Voice in plugins/video-plus/page.js (see there; plus-test.swift compares the two), written for the sound
/// thread: no allocation, no locks. The settings are single words, set on the main thread and read on the sound thread.
final class Voice {
    private static let n = 1024, hop = 256, bins = 513
    private static let levels: [(over: Float, left: Float)] = [(0, 1), (1.5, 0.4), (2.2, 0.2), (3, 0.08)]
    struct Settings { var noise: Int32 = 0, silence: Int32 = 0, volume: Float = 1 }
    private struct State {
        var noise: Int32 = 0, at = 0, frames = 0, still: Float = 0, silent: Int32 = 0, level: Float = 1, least: Float = 1, seconds: Float = 0, heard: Int32 = 0
    }
    private let settings = UnsafeMutablePointer<Settings>.allocate(capacity: 1), state = UnsafeMutablePointer<State>.allocate(capacity: 1)
    private let memory: UnsafeMutablePointer<Float>, order = UnsafeMutablePointer<Int>.allocate(capacity: Voice.n), rate: Float
    private let window, cosine, sine, re, im, inL, inR, outL, outR, power, low, before, gain, raw: UnsafeMutablePointer<Float>
    private let overs = UnsafeMutablePointer<Float>.allocate(capacity: 4), lefts = UnsafeMutablePointer<Float>.allocate(capacity: 4)

    init(rate r: Double) {
        let n = Voice.n
        rate = Float(r)
        settings.initialize(to: Settings())
        state.initialize(to: State())
        memory = .allocate(capacity: 14 * n)
        memory.initialize(repeating: 0, count: 14 * n)
        let m = memory
        func part(_ i: Int) -> UnsafeMutablePointer<Float> { m + i * n }
        window = part(0); cosine = part(1); sine = part(2); re = part(3); im = part(4); inL = part(5); inR = part(6); outL = part(7); outR = part(8)
        power = part(9); low = part(10); before = part(11); gain = part(12); raw = part(13)
        for i in 0..<n {
            window[i] = Float((0.5 - 0.5 * cos(2 * Double.pi * Double(i) / Double(n))).squareRoot())
            order[i] = (0..<10).reduce(0) { $0 | ((i >> $1 & 1) << (9 - $1)) }
            low[i] = 1e9; before[i] = 1e9; gain[i] = 1
            cosine[i] = Float(cos(2 * Double.pi * Double(i) / Double(n)))
            sine[i] = Float(-sin(2 * Double.pi * Double(i) / Double(n)))
        }
        for i in 0..<4 { overs[i] = Voice.levels[i].over; lefts[i] = Voice.levels[i].left }
    }
    deinit { settings.deallocate(); state.deallocate(); memory.deallocate(); order.deallocate(); overs.deallocate(); lefts.deallocate() }

    func set(noise: Int, silence: Bool, volume: Double) {
        settings.pointee.noise = Int32(min(3, max(0, noise)))
        settings.pointee.silence = silence ? 1 : 0
        settings.pointee.volume = Float(volume)
    }
    /// In a silent part, for 0.35 s or more.
    var silent: Bool { state.pointee.silent != 0 }
    /// Something other than exact zeros came in. Without the permission macOS gives nothing but zeros, and no error.
    var heard: Bool { state.pointee.heard != 0 }

    private func transform(_ sign: Float) {
        let n = Voice.n, re = re, im = im, order = order, cosine = cosine, sine = sine
        for i in 0..<n { let j = order[i]; if j > i { let a = re[i], b = im[i]; re[i] = re[j]; re[j] = a; im[i] = im[j]; im[j] = b } }
        var size = 2
        while size <= n {
            let half = size / 2, step = n / size
            var i = 0
            while i < n {
                for k in 0..<half {
                    let c = cosine[k * step], s = sign * sine[k * step], a = i + k, b = a + half
                    let x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c
                    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y
                }
                i += size
            }
            size *= 2
        }
    }
    private func clean(_ s: inout State) {
        let n = Voice.n, h = Voice.bins, at = s.at, re = re, im = im, over = overs[Int(s.noise)], left = lefts[Int(s.noise)]
        for i in 0..<n { let j = (at + i) % n; re[i] = inL[j] * window[i]; im[i] = inR[j] * window[i] }
        transform(1)
        s.frames += 1
        let swap = s.frames % Int((0.75 * rate / Float(Voice.hop)).rounded()) == 0
        for k in 0..<h {
            let m = (n - k) % n, p = (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]) / 2
            power[k] = s.frames == 1 ? p : 0.7 * power[k] + 0.3 * p
            if power[k] < low[k] { low[k] = power[k] }
            let under = 5 * min(low[k], before[k])
            if swap { before[k] = low[k]; low[k] = power[k] }
            raw[k] = s.frames < 40 ? 1 : max(left, max(0, 1 - over * under / (power[k] + 1e-12)).squareRoot())
        }
        for k in 0..<h {
            let g = (raw[max(0, k - 1)] + raw[k] + raw[min(h - 1, k + 1)]) / 3, m = (n - k) % n
            gain[k] += (g > gain[k] ? 0.7 : 0.25) * (g - gain[k])
            re[k] *= gain[k]; im[k] *= gain[k]
            if m != k { re[m] *= gain[k]; im[m] *= gain[k] }
        }
        transform(-1)
        for i in 0..<n { let j = (at + i) % n, w = window[i] / Float(n) / 2; outL[j] += re[i] * w; outR[j] += im[i] * w }
    }
    /// `count` samples, `step` apart in memory; without an output it only listens.
    func run(_ l: UnsafePointer<Float>, _ r: UnsafePointer<Float>, _ step: Int, _ L: UnsafeMutablePointer<Float>?, _ R: UnsafeMutablePointer<Float>?, _ outStep: Int, _ count: Int) {
        let now = settings.pointee
        var s = state.pointee
        if now.noise != 0 && s.noise == 0 { for i in 0..<Voice.n { outL[i] = 0; outR[i] = 0 } }
        s.noise = now.noise
        var sum: Float = 0
        for i in 0..<count { let a = l[i * step], b = r[i * step]; sum += a * a + b * b }
        if sum > 0 { s.heard = 1 }
        if now.silence != 0 && now.volume > 0 {
            let level = (sum / Float(count) / 2).squareRoot() / now.volume, t = Float(count) / rate
            if level > 0 { s.least = min(s.least, level) }
            s.seconds += t
            if s.seconds > 3 { s.level = s.least; s.least = 1; s.seconds = 0 }
            s.still = level < max(0.004, min(0.015, min(s.level, s.least) * 2)) ? s.still + t : 0
            s.silent = s.still > 0.35 ? 1 : 0
        } else { s.still = 0; s.silent = 0 }
        if let L, let R {
            let n = Voice.n
            for i in 0..<count {
                let a = l[i * step], b = r[i * step], at = s.at
                inL[at] = a; inR[at] = b
                L[i * outStep] = s.noise != 0 ? outL[at] : a
                R[i * outStep] = s.noise != 0 ? outR[at] : b
                outL[at] = 0; outR[at] = 0
                s.at = (at + 1) % n
                if s.noise != 0 && s.at % Voice.hop == 0 { clean(&s) }
            }
        }
        state.pointee = s
    }
}

// MARK: the tap

/// Where the sound comes from; the tests have one of their own.
protocol SoundSource: AnyObject {
    var heard: Bool { get }
    var silent: Bool { get }
    func set(noise: Int, silence: Bool, volume: Double)
    func stop()
}

/// The sound of one process. `replace`: it goes to the speakers through here instead of straight, so it can be changed;
/// without it the sound is only listened to, and stays as it is.
@available(macOS 14.2, *)
final class SoundTap: SoundSource {
    private static let queue = DispatchQueue(label: "sfwb.sound")   // starting can wait for macOS's question: never on the main thread
    private let lock = NSLock()
    private var voice: Voice?, wanted = (noise: 0, silence: false, volume: 1.0), stopped = false
    private var tap = AudioObjectID(kAudioObjectUnknown), device = AudioObjectID(kAudioObjectUnknown), proc: AudioDeviceIOProcID?

    init(pid: pid_t, replace: Bool) { SoundTap.queue.async { self.start(pid, replace) } }

    private static func address(_ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: s, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }
    static var output: AudioObjectID {
        var a = address(kAudioHardwarePropertyDefaultOutputDevice), o = AudioObjectID(kAudioObjectUnknown), size = UInt32(MemoryLayout<AudioObjectID>.size)
        return AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size, &o) == noErr ? o : AudioObjectID(kAudioObjectUnknown)
    }
    private static func process(_ pid: pid_t) -> AudioObjectID? {
        var a = address(kAudioHardwarePropertyTranslatePIDToProcessObject), p = pid, o = AudioObjectID(kAudioObjectUnknown), size = UInt32(MemoryLayout<AudioObjectID>.size)
        let r = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, UInt32(MemoryLayout<pid_t>.size), &p, &size, &o)
        return r == noErr && o != kAudioObjectUnknown ? o : nil
    }
    private func start(_ pid: pid_t, _ replace: Bool) {
        lock.lock(); let late = stopped; lock.unlock()
        guard !late, let process = SoundTap.process(pid) else { return }
        let output = SoundTap.output
        var a = SoundTap.address(kAudioDevicePropertyDeviceUID), size = UInt32(MemoryLayout<CFString?>.size), name: Unmanaged<CFString>?
        guard AudioObjectGetPropertyData(output, &a, 0, nil, &size, &name) == noErr, let uid = name?.takeRetainedValue() as String? else { return }
        let d = CATapDescription(stereoMixdownOfProcesses: [process])
        d.uuid = UUID()
        d.name = "SFW Browser"
        d.isPrivate = true
        d.muteBehavior = replace ? .mutedWhenTapped : .unmuted
        guard AudioHardwareCreateProcessTap(d, &tap) == noErr else { return }
        let parts: [String: Any] = [
            kAudioAggregateDeviceNameKey: "SFW Browser", kAudioAggregateDeviceUIDKey: UUID().uuidString, kAudioAggregateDeviceMainSubDeviceKey: uid,
            kAudioAggregateDeviceIsPrivateKey: true, kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: uid]],
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: d.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]],
        ]
        guard AudioHardwareCreateAggregateDevice(parts as CFDictionary, &device) == noErr else { return finish() }
        var rate = 48000.0
        a = SoundTap.address(kAudioDevicePropertyNominalSampleRate); size = UInt32(MemoryLayout<Double>.size)
        AudioObjectGetPropertyData(device, &a, 0, nil, &size, &rate)
        let voice = Voice(rate: rate > 0 ? rate : 48000)
        lock.lock(); self.voice = voice; let w = wanted, over = stopped; lock.unlock()
        guard !over else { return finish() }
        voice.set(noise: w.noise, silence: w.silence, volume: w.volume)
        let made = AudioDeviceCreateIOProcIDWithBlock(&proc, device, nil) { _, input, _, out, _ in
            let outs = UnsafeMutableAudioBufferListPointer(out)
            for b in outs { if let p = b.mData { memset(p, 0, Int(b.mDataByteSize)) } }
            // The tap's stream comes after those of the device itself (a headset's microphone, which is never opened: see onlyTap).
            let ins = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
            guard let last = ins.last, let data = last.mData?.assumingMemoryBound(to: Float.self), last.mNumberChannels > 0 else { return }
            let step = Int(last.mNumberChannels), count = Int(last.mDataByteSize) / 4 / step
            guard count > 0 else { return }
            let right = step > 1 ? data + 1 : data
            guard replace, let first = outs.first, let L = first.mData?.assumingMemoryBound(to: Float.self), first.mNumberChannels > 0 else {
                return voice.run(data, right, step, nil, nil, 1, count)
            }
            let wide = Int(first.mNumberChannels), room = min(count, Int(first.mDataByteSize) / 4 / wide)
            if wide > 1 { voice.run(data, right, step, L, L + 1, wide, room) }
            else if outs.count > 1, let R = outs[1].mData?.assumingMemoryBound(to: Float.self) { voice.run(data, right, step, L, R, 1, room) }
            else { voice.run(data, right, step, L, L, 1, room) }
        }
        guard made == noErr, let proc else { return finish() }
        onlyTap(proc)
        if AudioDeviceStart(device, proc) != noErr { finish() }
    }
    /// The output device may have a microphone of its own (a USB headset): of the inputs, only the tap is used, so no microphone opens.
    private func onlyTap(_ proc: @escaping AudioDeviceIOProcID) {
        var a = SoundTap.address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput), size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(device, &a, 0, nil, &size) == noErr else { return }
        let count = Int(size) / MemoryLayout<AudioObjectID>.size
        guard count > 1 else { return }
        // AudioHardwareIOProcStreamUsage: the IOProc, the number of streams, then a word for each.
        let words = 16 + count * 4, m = UnsafeMutableRawPointer.allocate(byteCount: words, alignment: 8)
        defer { m.deallocate() }
        m.storeBytes(of: unsafeBitCast(proc, to: UnsafeMutableRawPointer.self), as: UnsafeMutableRawPointer.self)
        m.storeBytes(of: UInt32(count), toByteOffset: 8, as: UInt32.self)
        for i in 0..<count { m.storeBytes(of: i == count - 1 ? 1 : 0, toByteOffset: 12 + i * 4, as: UInt32.self) }
        a = SoundTap.address(kAudioDevicePropertyIOProcStreamUsage, kAudioObjectPropertyScopeInput)
        AudioObjectSetPropertyData(device, &a, 0, nil, UInt32(12 + count * 4), m)
    }
    private func finish() {
        if let p = proc { AudioDeviceStop(device, p); AudioDeviceDestroyIOProcID(device, p); proc = nil }
        if device != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(device); device = AudioObjectID(kAudioObjectUnknown) }
        if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap); tap = AudioObjectID(kAudioObjectUnknown) }
    }

    private var now: Voice? { lock.lock(); defer { lock.unlock() }; return voice }
    var heard: Bool { now?.heard ?? false }
    var silent: Bool { now?.silent ?? false }
    func set(noise: Int, silence: Bool, volume: Double) {
        lock.lock(); wanted = (noise, silence, volume); let v = voice; lock.unlock()
        v?.set(noise: noise, silence: silence, volume: volume)
    }
    func stop() {
        lock.lock(); stopped = true; lock.unlock()
        SoundTap.queue.async { self.finish() }
    }
}

// MARK: when it listens

/// Listens only while a video plays that needs it, and stops soon after, so the recording indicator doesn't stay.
final class SystemSound {
    static var supported: Bool { systemSoundSupported }
    static var open: (_ pid: pid_t, _ replace: Bool) -> SoundSource? = { pid, replace in
        if #available(macOS 14.2, *) { return SoundTap(pid: pid, replace: replace) } else { return nil }
    }
    static var output: () -> AudioObjectID = { if #available(macOS 14.2, *) { return SoundTap.output } else { return 0 } }
    static var patience = 5.0, linger = 1.5
    struct Want: Equatable { var pid: pid_t, noise: Int, silence: Bool, volume: Double }

    /// A silent part began or ended; something about `blocked` changed.
    var onQuiet: (Bool) -> Void = { _ in }, onChange: () -> Void = {}
    /// Nothing but exact zeros for a while with a video playing: macOS doesn't let the browser hear itself.
    private(set) var blocked = false
    private var source: SoundSource?, want: Want?, opened: (pid: pid_t, replace: Bool, at: Date, output: AudioObjectID)?
    private var proven = false, quiet = false, timer: Timer?, ending: DispatchWorkItem?, ticks = 0

    func update(_ w: Want?) {
        guard w != want else { return }
        want = w
        ending?.cancel()
        ending = nil
        guard let w else {
            hush(false)
            guard source != nil else { return }
            let e = DispatchWorkItem { [weak self] in self?.close() }
            ending = e
            DispatchQueue.main.asyncAfter(deadline: .now() + SystemSound.linger, execute: e)
            return
        }
        if source == nil || opened?.pid != w.pid || opened?.replace != (proven && w.noise > 0) { reopen() }
        source?.set(noise: w.noise, silence: w.silence, volume: w.volume)
    }
    /// Turned off, or the app quits: at once.
    func close() {
        source?.stop()
        source = nil
        opened = nil
        timer?.invalidate()
        timer = nil
        hush(false)
    }
    /// Turned off in the panel: whatever macOS said counts no more.
    func reset() { want = nil; ending?.cancel(); close(); proven = false; blocked = false }

    /// The sound is taken over only once it has been heard: without the permission macOS hands over silence, and the
    /// video would play without a sound.
    private func reopen() {
        guard let w = want else { return }
        source?.stop()
        let replace = proven && w.noise > 0
        source = SystemSound.open(w.pid, replace)
        opened = (w.pid, replace, Date(), SystemSound.output())
        source?.set(noise: w.noise, silence: w.silence, volume: w.volume)
        if timer == nil {
            let t = Timer(timeInterval: 0.02, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(t, forMode: .common)
            timer = t
        }
    }
    private func tick() {
        guard let s = source, let w = want, let o = opened else { return }
        ticks += 1
        if s.heard {
            if !proven || blocked { proven = true; blocked = false; onChange() }
            if w.noise > 0 && !o.replace { return reopen() }
        } else if !proven && Date().timeIntervalSince(o.at) > SystemSound.patience {
            if !blocked { blocked = true; onChange() }
            return reopen()   // allowed in the meantime, it is heard this time
        }
        if ticks % 25 == 0 && SystemSound.output() != o.output { return reopen() }   // the sound goes to another device now
        hush(w.silence && s.silent)
    }
    private func hush(_ q: Bool) { if q != quiet { quiet = q; onQuiet(q) } }

    static func openSettings() { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!) }
}
