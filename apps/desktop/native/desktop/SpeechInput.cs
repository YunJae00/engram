using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32;

internal static class SpeechInput
{
    internal const string Unavailable = "speech_unavailable: On-device speech recognition is not available on this computer";
    internal const string MicrophoneOff = "Allow Openus in Windows Settings → Privacy & security → Microphone";
    private const string Cancelled = "Listening was stopped before it started";
    private const string Consent = @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
    private const int IdleMs = 60000;
    private const string Model = "model.int8.onnx";
    private const string Tokens = "tokens.txt";
    private const string Vad = "silero_vad.onnx";
    internal static string ModelDirectory;
    private static readonly object Gate = new object();
    private static IntPtr recognizer;
    private static string spoken = "ko";
    private static Timer idle;
    private static SpeechSession live;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr LoadLibraryExW(string path, IntPtr file, uint flags);
    [DllImport("kernel32.dll")] private static extern bool FreeLibrary(IntPtr module);

    private static string ModelFile(string name) { return Path.Combine(ModelDirectory, name); }

    internal static string State()
    {
        if (ModelDirectory == null) return "unavailable";
        var runtime = LoadLibraryExW(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, SpeechNative.Library), IntPtr.Zero, 8);
        if (runtime == IntPtr.Zero) return "unavailable";
        FreeLibrary(runtime);
        return File.Exists(ModelFile(Model)) && File.Exists(ModelFile(Tokens)) && File.Exists(ModelFile(Vad)) ? "ready" : "download";
    }

    internal static bool MicrophoneAllowed()
    {
        foreach (var root in new[] { Registry.CurrentUser, Registry.LocalMachine })
            foreach (var path in new[] { Consent, Consent + @"\NonPackaged" })
                using (var key = root.OpenSubKey(path))
                    if (key != null && string.Equals(key.GetValue("Value") as string, "Deny", StringComparison.OrdinalIgnoreCase)) return false;
        return true;
    }

    internal static object Listen(string action, string language, Action<object> send, Func<bool> permitted, string clips)
    {
        lock (Gate)
        {
            if (action == "stop") { Stop(); return new { listening = false }; }
            if (action != "start") throw new ArgumentException("Invalid do");
            if (!permitted()) throw new InvalidOperationException(Cancelled);
            if (live != null) return new { listening = true };
            if (State() != "ready") throw new InvalidOperationException(Unavailable);
            if (clips == null && !MicrophoneAllowed()) throw new InvalidOperationException(MicrophoneOff);
            if (language != spoken) { Unload(); spoken = language; }
            var session = Open(ModelFile(Vad), send);
            try
            {
                if (!permitted()) throw new InvalidOperationException(Cancelled);
                if (clips == null) session.Capture(); else session.Play(clips);
            }
            catch
            {
                session.Finish();
                Release(IdleMs);
                throw;
            }
            live = session;
            return new { listening = true };
        }
    }

    internal static void Stop()
    {
        lock (Gate)
        {
            if (live == null) return;
            live.Finish();
            live = null;
            Release(IdleMs);
        }
    }

    private static SpeechSession Open(string vad, Action<object> send)
    {
        try { return new SpeechSession(Acquire(), vad, send); }
        catch { Release(IdleMs); throw; }
    }

    private static IntPtr Acquire()
    {
        lock (Gate)
        {
            if (idle != null) { idle.Dispose(); idle = null; }
            if (recognizer == IntPtr.Zero) recognizer = SpeechNative.Recognizer(ModelFile(Model), ModelFile(Tokens), spoken);
            return recognizer;
        }
    }

    private static void Release(int delay)
    {
        lock (Gate)
        {
            if (idle != null) idle.Dispose();
            idle = new Timer(delegate { Unload(); }, null, delay, Timeout.Infinite);
        }
    }

    private static void Unload()
    {
        lock (Gate)
        {
            if (live != null || recognizer == IntPtr.Zero) return;
            SpeechNative.SherpaOnnxDestroyOfflineRecognizer(recognizer);
            recognizer = IntPtr.Zero;
        }
    }

    internal static float[] Wave(string path)
    {
        var bytes = File.ReadAllBytes(path);
        for (var at = 12; at + 8 <= bytes.Length; at += 8 + BitConverter.ToInt32(bytes, at + 4) + (BitConverter.ToInt32(bytes, at + 4) & 1))
        {
            if (bytes[at] != 'd' || bytes[at + 1] != 'a' || bytes[at + 2] != 't' || bytes[at + 3] != 'a') continue;
            var samples = new float[Math.Min(BitConverter.ToInt32(bytes, at + 4), bytes.Length - at - 8) / 2];
            for (var index = 0; index < samples.Length; index++) samples[index] = BitConverter.ToInt16(bytes, at + 8 + index * 2) / 32768f;
            return samples;
        }
        throw new InvalidDataException("The clip has no audio");
    }

    private static void Refused(Action start, string reason, string label)
    {
        try { start(); }
        catch (InvalidOperationException error)
        {
            if (error.Message != reason || live != null) throw new InvalidOperationException(label + ": " + error.Message);
            return;
        }
        throw new InvalidOperationException(label);
    }

    internal static int SelfTest(string clip, string directory)
    {
        try
        {
            ModelDirectory = directory;
            if (State() != "ready") throw new InvalidOperationException("Speech is " + State() + " with the model in " + directory);
            var heard = new List<Dictionary<string, object>>();
            Action<object> hear = delegate(object message) { lock (heard) heard.Add((Dictionary<string, object>)message); };
            Refused(delegate { Listen("start", "ko", hear, delegate { return false; }, null); }, Cancelled, "A start queued before a stop listened");
            if (recognizer != IntPtr.Zero) throw new InvalidOperationException("A stopped start loaded the recognizer");
            Refused(delegate { Open(ModelFile("missing.onnx"), hear); }, Unavailable, "Speech opened without voice detection");
            if (recognizer == IntPtr.Zero || idle == null) throw new InvalidOperationException("A failed start left the recognizer loaded for good");
            var checks = 0;
            Refused(delegate { Listen("start", "ko", hear, delegate { return ++checks == 1; }, null); }, MicrophoneAllowed() ? Cancelled : MicrophoneOff, "A stop while the recognizer loaded did not keep the microphone off");
            var session = Open(ModelFile(Vad), hear);
            var silence = new float[SpeechNative.Rate];
            var audio = new List<float>(silence);
            audio.AddRange(Wave(clip));
            audio.AddRange(silence);
            for (var at = 0; at < audio.Count; at += SpeechNative.Rate / 10)
                session.Feed(audio.GetRange(at, Math.Min(SpeechNative.Rate / 10, audio.Count - at)).ToArray());
            session.Finish();
            var folder = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            var played = new List<Dictionary<string, object>>();
            Action<object> play = delegate(object message) { lock (played) played.Add((Dictionary<string, object>)message); };
            Func<int> finals = delegate { lock (played) return played.FindAll(message => message.ContainsKey("final") && (bool)message["final"]).Count; };
            var pump = Open(ModelFile(Vad), play);
            try
            {
                pump.Play(folder);
                foreach (var name in new[] { "1.wav", "2.wav" })
                {
                    Thread.Sleep(1000);
                    var before = finals();
                    File.Copy(clip, Path.Combine(folder, name));
                    var limit = DateTime.UtcNow.AddSeconds(15);
                    while (finals() == before && DateTime.UtcNow < limit) Thread.Sleep(100);
                }
            }
            finally { pump.Finish(); Directory.Delete(folder, true); }
            var marks = new List<string>();
            foreach (var message in played)
            {
                if (message.ContainsKey("onset")) marks.Add("onset");
                else if (message.ContainsKey("final") && (bool)message["final"]) marks.Add(((string)message["text"]).Contains("멈춰") ? "final" : (string)message["text"]);
            }
            if (string.Join(",", marks) != "onset,final,onset,final") throw new InvalidOperationException("Played clips were heard as " + string.Join(",", marks));
            Release(0);
            var deadline = DateTime.UtcNow.AddSeconds(5);
            while (true) { lock (Gate) if (recognizer == IntPtr.Zero) break; if (DateTime.UtcNow > deadline) throw new InvalidOperationException("The recognizer stayed loaded after it went idle"); Thread.Sleep(20); }
            var onset = heard.FindIndex(message => message.ContainsKey("onset"));
            var partial = heard.FindIndex(message => message.ContainsKey("final") && !(bool)message["final"]);
            var final = heard.FindLastIndex(message => message.ContainsKey("final") && (bool)message["final"]);
            if (onset < 0 || partial <= onset || final <= partial) throw new InvalidOperationException("Speech events were out of order: " + heard.Count);
            var text = (string)heard[final]["text"];
            Console.WriteLine("Speech self-test heard: " + text);
            if (!text.Contains("멈춰")) throw new InvalidOperationException("Speech self-test heard " + text);
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine("Speech self-test failed: " + error.Message); return 1; }
    }
}
