using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

internal sealed class SpeechSession
{
    private const int Lead = SpeechNative.Rate * 3 / 10;
    private const int PartialEvery = SpeechNative.Rate * 2 / 5;
    private const int ChunkSamples = SpeechNative.Rate / 10;
    private const int Buffers = 8;
    private const int HeaderSize = 48;
    private const int HeaderFlags = 24;
    private const int Done = 1;
    private const uint WaveMapper = 0xFFFFFFFF;
    private const uint CallbackEvent = 0x50000;

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    private struct WaveFormat { public ushort Tag; public ushort Channels; public int Rate; public int Bytes; public ushort Align; public ushort Bits; public ushort Extra; }
    [DllImport("winmm.dll")] private static extern int waveInOpen(out IntPtr device, uint id, ref WaveFormat format, IntPtr callback, IntPtr instance, uint flags);
    [DllImport("winmm.dll")] private static extern int waveInPrepareHeader(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] private static extern int waveInUnprepareHeader(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] private static extern int waveInAddBuffer(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] private static extern int waveInStart(IntPtr device);
    [DllImport("winmm.dll")] private static extern int waveInReset(IntPtr device);
    [DllImport("winmm.dll")] private static extern int waveInClose(IntPtr device);

    private readonly IntPtr recognizer;
    private readonly IntPtr vad;
    private readonly Action<object> send;
    private readonly BlockingCollection<float[]> chunks = new BlockingCollection<float[]>();
    private readonly Thread worker;
    private readonly AutoResetEvent filled = new AutoResetEvent(false);
    private readonly List<IntPtr> headers = new List<IntPtr>();
    private Thread capture;
    private IntPtr device;
    private bool capturing;
    private int finished;
    private float[] heard = new float[SpeechNative.Rate * 4];
    private int count;
    private long offset;
    private bool voiced;
    private int onsetAt;
    private int partialAt;
    private string said = "";

    internal SpeechSession(IntPtr recognizer, string vadModel, Action<object> send)
    {
        this.recognizer = recognizer;
        this.send = send;
        try
        {
            vad = SpeechNative.Vad(vadModel);
            worker = new Thread(Work) { IsBackground = true, Name = "Speech recognition" };
            worker.Start();
        }
        catch { Free(); throw; }
    }

    private void Free()
    {
        if (vad != IntPtr.Zero) SpeechNative.SherpaOnnxDestroyVoiceActivityDetector(vad);
        filled.Dispose();
        chunks.Dispose();
    }

    internal void Feed(float[] chunk) { chunks.Add(chunk); }

    internal void Capture()
    {
        var format = new WaveFormat { Tag = 1, Channels = 1, Rate = SpeechNative.Rate, Bytes = SpeechNative.Rate * 2, Align = 2, Bits = 16, Extra = 0 };
        var opened = waveInOpen(out device, WaveMapper, ref format, filled.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, CallbackEvent);
        if (opened != 0) { device = IntPtr.Zero; throw new InvalidOperationException("speech_no_microphone: The microphone could not be opened (" + opened + ")"); }
        try
        {
            var ready = true;
            for (var index = 0; ready && index < Buffers; index++)
            {
                var header = Marshal.AllocHGlobal(HeaderSize);
                Marshal.Copy(new byte[HeaderSize], 0, header, HeaderSize);
                headers.Add(header);
                Marshal.WriteIntPtr(header, 0, Marshal.AllocHGlobal(ChunkSamples * 2));
                Marshal.WriteInt32(header, 8, ChunkSamples * 2);
                ready = waveInPrepareHeader(device, header, HeaderSize) == 0 && waveInAddBuffer(device, header, HeaderSize) == 0;
            }
            if (!ready || waveInStart(device) != 0) throw new InvalidOperationException("speech_no_microphone: The microphone could not be started");
            capturing = true;
            var recording = new Thread(Record) { IsBackground = true, Name = "Microphone" };
            recording.Start();
            capture = recording;
        }
        catch { CloseDevice(); throw; }
    }

    internal void Play(string folder)
    {
        capturing = true;
        var playing = new Thread(delegate()
        {
            var played = new HashSet<string>();
            float[] clip = null;
            var at = 0;
            var clock = Stopwatch.StartNew();
            long tick = 0;
            while (Volatile.Read(ref capturing))
            {
                if (clip == null)
                {
                    string next = null;
                    try
                    {
                        foreach (var path in Directory.GetFiles(folder))
                        {
                            var name = Path.GetFileName(path);
                            if (!name.StartsWith(".") && !played.Contains(name) && (next == null || string.CompareOrdinal(name, next) < 0)) next = name;
                        }
                        if (next != null) { played.Add(next); at = 0; clip = SpeechInput.Wave(Path.Combine(folder, next)); }
                    }
                    catch (Exception) { clip = null; }
                }
                var chunk = new float[ChunkSamples];
                if (clip != null)
                {
                    Array.Copy(clip, at, chunk, 0, Math.Min(ChunkSamples, clip.Length - at));
                    at += ChunkSamples;
                    if (at >= clip.Length) clip = null;
                }
                chunks.Add(chunk);
                var wait = ++tick * 100 - clock.ElapsedMilliseconds;
                if (wait > 0) Thread.Sleep((int)wait);
            }
        }) { IsBackground = true, Name = "Played speech" };
        playing.Start();
        capture = playing;
    }

    private void Record()
    {
        var next = 0;
        for (;;)
        {
            filled.WaitOne(100);
            var stopping = !Volatile.Read(ref capturing);
            if (stopping) waveInReset(device);
            for (var header = headers[next]; (Marshal.ReadInt32(header, HeaderFlags) & Done) != 0; header = headers[next])
            {
                var bytes = new byte[Marshal.ReadInt32(header, 12)];
                Marshal.Copy(Marshal.ReadIntPtr(header, 0), bytes, 0, bytes.Length);
                var chunk = new float[bytes.Length / 2];
                for (var index = 0; index < chunk.Length; index++) chunk[index] = BitConverter.ToInt16(bytes, index * 2) / 32768f;
                if (chunk.Length > 0) chunks.Add(chunk);
                Marshal.WriteInt32(header, HeaderFlags, Marshal.ReadInt32(header, HeaderFlags) & ~Done);
                if (!stopping) waveInAddBuffer(device, header, HeaderSize);
                next = (next + 1) % headers.Count;
            }
            if (stopping) break;
        }
        CloseDevice();
    }

    private void CloseDevice()
    {
        waveInReset(device);
        foreach (var header in headers)
        {
            waveInUnprepareHeader(device, header, HeaderSize);
            Marshal.FreeHGlobal(Marshal.ReadIntPtr(header, 0));
            Marshal.FreeHGlobal(header);
        }
        headers.Clear();
        waveInClose(device);
        device = IntPtr.Zero;
    }

    internal void Finish()
    {
        if (Interlocked.Exchange(ref finished, 1) != 0) return;
        if (capture != null)
        {
            Volatile.Write(ref capturing, false);
            filled.Set();
            capture.Join();
        }
        chunks.CompleteAdding();
        worker.Join();
        Free();
    }

    private void Work()
    {
        foreach (var chunk in chunks.GetConsumingEnumerable()) Hear(chunk);
        SpeechNative.SherpaOnnxVoiceActivityDetectorFlush(vad);
        if (!Segments() && voiced) Final(SpeechNative.Decode(recognizer, heard, onsetAt, count - onsetAt));
    }

    private void Hear(float[] chunk)
    {
        if (count + chunk.Length > heard.Length) Array.Resize(ref heard, Math.Max(heard.Length * 2, count + chunk.Length));
        Array.Copy(chunk, 0, heard, count, chunk.Length);
        count += chunk.Length;
        SpeechNative.SherpaOnnxVoiceActivityDetectorAcceptWaveform(vad, chunk, chunk.Length);
        if (!voiced && SpeechNative.SherpaOnnxVoiceActivityDetectorDetected(vad) != 0)
        {
            voiced = true;
            onsetAt = Math.Max(0, count - chunk.Length - Lead);
            partialAt = count;
            send(new Dictionary<string, object> { { "type", "speech" }, { "onset", true } });
        }
        if (Segments()) return;
        if (voiced && count - partialAt >= PartialEvery)
        {
            partialAt = count;
            var text = SpeechNative.Decode(recognizer, heard, onsetAt, count - onsetAt);
            if (text.Length > 0 && text != said)
            {
                said = text;
                send(new Dictionary<string, object> { { "type", "speech" }, { "final", false }, { "text", text } });
            }
        }
        else if (!voiced && count > SpeechNative.Rate * 2) Drop(count - SpeechNative.Rate);
    }

    private bool Segments()
    {
        var any = false;
        while (SpeechNative.SherpaOnnxVoiceActivityDetectorEmpty(vad) == 0)
        {
            var segment = SpeechNative.SherpaOnnxVoiceActivityDetectorFront(vad);
            var start = (int)Math.Max(0, Marshal.ReadInt64(segment, SpeechNative.SegmentStart) - offset);
            var end = Math.Min(count, start + Marshal.ReadInt32(segment, SpeechNative.SegmentCount));
            SpeechNative.SherpaOnnxDestroySpeechSegment(segment);
            SpeechNative.SherpaOnnxVoiceActivityDetectorPop(vad);
            var from = Math.Max(0, start - Lead);
            Final(SpeechNative.Decode(recognizer, heard, from, end - from));
            Drop(end);
            any = true;
        }
        return any;
    }

    private void Final(string text)
    {
        voiced = false;
        said = "";
        send(new Dictionary<string, object> { { "type", "speech" }, { "final", true }, { "text", text } });
    }

    private void Drop(int samples)
    {
        Array.Copy(heard, samples, heard, 0, count - samples);
        count -= samples;
        offset += samples;
    }
}
