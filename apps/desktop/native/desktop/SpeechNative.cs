using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

internal static class SpeechNative
{
    internal const string Library = "sherpa-onnx-c-api.dll";
    internal const int Rate = 16000;
    private const int RecognizerSize = 640;
    private const int FeatureRate = 0;
    private const int FeatureDim = 4;
    private const int Tokens = 104;
    private const int Threads = 112;
    private const int Provider = 120;
    private const int SenseVoiceModel = 160;
    private const int SenseVoiceLanguage = 168;
    private const int SenseVoiceItn = 176;
    private const int DecodingMethod = 544;
    private const int VadSize = 88;
    private const int SileroModel = 0;
    private const int SileroThreshold = 8;
    private const int SileroSilence = 12;
    private const int SileroSpeech = 16;
    private const int SileroWindow = 20;
    private const int SileroLongest = 24;
    private const int VadRate = 32;
    private const int VadThreads = 36;
    private const int VadProvider = 40;
    internal const int SegmentStart = 0;
    internal const int SegmentCount = 16;

    [DllImport(Library)] private static extern IntPtr SherpaOnnxCreateOfflineRecognizer(IntPtr config);
    [DllImport(Library)] internal static extern void SherpaOnnxDestroyOfflineRecognizer(IntPtr recognizer);
    [DllImport(Library)] private static extern IntPtr SherpaOnnxCreateOfflineStream(IntPtr recognizer);
    [DllImport(Library)] private static extern void SherpaOnnxDestroyOfflineStream(IntPtr stream);
    [DllImport(Library)] private static extern void SherpaOnnxAcceptWaveformOffline(IntPtr stream, int rate, IntPtr samples, int count);
    [DllImport(Library)] private static extern void SherpaOnnxDecodeOfflineStream(IntPtr recognizer, IntPtr stream);
    [DllImport(Library)] private static extern IntPtr SherpaOnnxGetOfflineStreamResult(IntPtr stream);
    [DllImport(Library)] private static extern void SherpaOnnxDestroyOfflineRecognizerResult(IntPtr result);
    [DllImport(Library)] private static extern IntPtr SherpaOnnxCreateVoiceActivityDetector(IntPtr config, float seconds);
    [DllImport(Library)] internal static extern void SherpaOnnxDestroyVoiceActivityDetector(IntPtr vad);
    [DllImport(Library)] internal static extern void SherpaOnnxVoiceActivityDetectorAcceptWaveform(IntPtr vad, float[] samples, int count);
    [DllImport(Library)] internal static extern int SherpaOnnxVoiceActivityDetectorEmpty(IntPtr vad);
    [DllImport(Library)] internal static extern int SherpaOnnxVoiceActivityDetectorDetected(IntPtr vad);
    [DllImport(Library)] internal static extern void SherpaOnnxVoiceActivityDetectorPop(IntPtr vad);
    [DllImport(Library)] internal static extern IntPtr SherpaOnnxVoiceActivityDetectorFront(IntPtr vad);
    [DllImport(Library)] internal static extern void SherpaOnnxDestroySpeechSegment(IntPtr segment);
    [DllImport(Library)] internal static extern void SherpaOnnxVoiceActivityDetectorFlush(IntPtr vad);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern int GetShortPathNameW(string path, StringBuilder buffer, int size);

    private sealed class Block : IDisposable
    {
        private readonly List<IntPtr> held = new List<IntPtr>();
        internal IntPtr Zeroed(int size)
        {
            var block = Marshal.AllocHGlobal(size);
            held.Add(block);
            Marshal.Copy(new byte[size], 0, block, size);
            return block;
        }
        internal IntPtr Text(string value)
        {
            var bytes = Encoding.Default.GetBytes(value + "\0");
            var text = Marshal.AllocHGlobal(bytes.Length);
            held.Add(text);
            Marshal.Copy(bytes, 0, text, bytes.Length);
            return text;
        }
        public void Dispose() { foreach (var block in held) Marshal.FreeHGlobal(block); }
    }

    private static string Short(string path)
    {
        var buffer = new StringBuilder(1024);
        var length = GetShortPathNameW(path, buffer, buffer.Capacity);
        return length > 0 && length < buffer.Capacity ? buffer.ToString() : path;
    }

    private static void Float(IntPtr block, int offset, float value)
    { Marshal.WriteInt32(block, offset, BitConverter.ToInt32(BitConverter.GetBytes(value), 0)); }

    internal static IntPtr Recognizer(string model, string tokens, string language)
    {
        using (var block = new Block())
        {
            var config = block.Zeroed(RecognizerSize);
            Marshal.WriteInt32(config, FeatureRate, Rate);
            Marshal.WriteInt32(config, FeatureDim, 80);
            Marshal.WriteIntPtr(config, Tokens, block.Text(Short(tokens)));
            Marshal.WriteInt32(config, Threads, 2);
            Marshal.WriteIntPtr(config, Provider, block.Text("cpu"));
            Marshal.WriteIntPtr(config, SenseVoiceModel, block.Text(Short(model)));
            Marshal.WriteIntPtr(config, SenseVoiceLanguage, block.Text(language));
            Marshal.WriteInt32(config, SenseVoiceItn, 1);
            Marshal.WriteIntPtr(config, DecodingMethod, block.Text("greedy_search"));
            var recognizer = SherpaOnnxCreateOfflineRecognizer(config);
            if (recognizer == IntPtr.Zero) throw new InvalidOperationException(SpeechInput.Unavailable);
            return recognizer;
        }
    }

    internal static IntPtr Vad(string model)
    {
        using (var block = new Block())
        {
            var config = block.Zeroed(VadSize);
            Marshal.WriteIntPtr(config, SileroModel, block.Text(Short(model)));
            Float(config, SileroThreshold, 0.5f);
            Float(config, SileroSilence, 0.5f);
            Float(config, SileroSpeech, 0.25f);
            Marshal.WriteInt32(config, SileroWindow, 512);
            Float(config, SileroLongest, 20f);
            Marshal.WriteInt32(config, VadRate, Rate);
            Marshal.WriteInt32(config, VadThreads, 1);
            Marshal.WriteIntPtr(config, VadProvider, block.Text("cpu"));
            var vad = SherpaOnnxCreateVoiceActivityDetector(config, 30f);
            if (vad == IntPtr.Zero) throw new InvalidOperationException(SpeechInput.Unavailable);
            return vad;
        }
    }

    internal static string Decode(IntPtr recognizer, float[] samples, int from, int count)
    {
        if (count <= 0) return "";
        var stream = SherpaOnnxCreateOfflineStream(recognizer);
        var pinned = GCHandle.Alloc(samples, GCHandleType.Pinned);
        try
        {
            SherpaOnnxAcceptWaveformOffline(stream, Rate, IntPtr.Add(pinned.AddrOfPinnedObject(), from * sizeof(float)), count);
            SherpaOnnxDecodeOfflineStream(recognizer, stream);
            var result = SherpaOnnxGetOfflineStreamResult(stream);
            try { return Utf8(Marshal.ReadIntPtr(result)).Trim(); }
            finally { SherpaOnnxDestroyOfflineRecognizerResult(result); }
        }
        finally
        {
            pinned.Free();
            SherpaOnnxDestroyOfflineStream(stream);
        }
    }

    private static string Utf8(IntPtr text)
    {
        if (text == IntPtr.Zero) return "";
        var length = 0;
        while (Marshal.ReadByte(text, length) != 0) length++;
        var bytes = new byte[length];
        Marshal.Copy(text, bytes, 0, length);
        return Encoding.UTF8.GetString(bytes);
    }
}
