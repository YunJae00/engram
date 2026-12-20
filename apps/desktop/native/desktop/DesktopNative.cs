using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;

[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IPropertyStore
{
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out DesktopNative.PropertyKey key);
    [PreserveSig] int GetValue(ref DesktopNative.PropertyKey key, out DesktopNative.PropertyValue value);
    [PreserveSig] int SetValue(ref DesktopNative.PropertyKey key, ref DesktopNative.PropertyValue value);
    [PreserveSig] int Commit();
}

internal static class DesktopNative
{
    [StructLayout(LayoutKind.Sequential)] internal struct Point { internal int X, Y; }
    [StructLayout(LayoutKind.Sequential)] internal struct Rectangle { internal int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] internal struct KeyboardHook { internal uint Key, Scan, Flags, Time; internal UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] internal struct MouseHook { internal Point Point; internal uint Data, Flags, Time; internal UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] internal struct MouseInput { internal int X, Y; internal uint Data, Flags, Time; internal UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] internal struct KeyInput { internal ushort Key, Scan; internal uint Flags, Time; internal UIntPtr Extra; }
    [StructLayout(LayoutKind.Explicit)] internal struct InputUnion
    {
        [FieldOffset(0)] internal MouseInput Mouse;
        [FieldOffset(0)] internal KeyInput Key;
    }
    [StructLayout(LayoutKind.Sequential)] internal struct Input { internal uint Type; internal InputUnion Value; }
    [StructLayout(LayoutKind.Sequential)] internal struct PropertyKey { internal Guid Format; internal uint Id; }
    [StructLayout(LayoutKind.Sequential)] internal struct PropertyValue { internal ushort Type, Reserved1, Reserved2, Reserved3; internal IntPtr Pointer, Extra; }
    internal delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    private delegate bool EnumWindow(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll", SetLastError = true)] internal static extern IntPtr SetWindowsHookEx(int type, Hook callback, IntPtr module, uint thread);
    [DllImport("user32.dll")] internal static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] internal static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", SetLastError = true)] internal static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, UIntPtr wparam, IntPtr lparam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] internal static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] internal static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr hwnd, out Rectangle rect);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rectangle rect, int size);
    [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] internal static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumWindow callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("shell32.dll")] internal static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PropertyValue value);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);
    [DllImport("ntdll.dll")] private static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr buffer, int length, out int needed);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] internal static extern IntPtr GetModuleHandle(string name);

    internal static void Dpi()
    {
        if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) throw new InvalidOperationException("Physical desktop coordinate support is unavailable");
    }
    internal static Rect Bounds(IntPtr window)
    {
        Rectangle rect;
        if (!GetWindowRect(window, out rect) || rect.Right <= rect.Left || rect.Bottom <= rect.Top)
            throw new InvalidOperationException("The selected window has no current visible bounds");
        return new Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
    }
    internal static Rect VisualBounds(IntPtr window)
    {
        Rectangle rect;
        if (DwmGetWindowAttribute(window, 9, out rect, Marshal.SizeOf(typeof(Rectangle))) != 0 || rect.Right <= rect.Left || rect.Bottom <= rect.Top)
            return Bounds(window);
        return new Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
    }
    internal static bool AtTarget(IntPtr window, int x, int y)
    {
        return GetForegroundWindow() == window && GetAncestor(WindowFromPoint(new Point { X = x, Y = y }), 2) == window;
    }
    internal static void Foreground(DesktopTarget target)
    {
        if (GetForegroundWindow() != target.Handle) throw new InvalidOperationException("The selected application is no longer in the foreground");
    }
    internal static void RequireResponsive(DesktopTarget target)
    {
        UIntPtr result;
        if (SendMessageTimeout(target.Handle, 0, UIntPtr.Zero, IntPtr.Zero, 2, 2000, out result) == IntPtr.Zero)
            throw new InvalidOperationException("The app is not responding; no action was sent. Try reading it after it responds.");
    }
    internal static bool RestoreForeground(IntPtr window)
    {
        if (window == IntPtr.Zero || !SetForegroundWindow(window)) return false;
        UIntPtr result;
        if (SendMessageTimeout(window, 0, UIntPtr.Zero, IntPtr.Zero, 2, 250, out result) == IntPtr.Zero) return false;
        var started = unchecked((uint)Environment.TickCount);
        while (GetForegroundWindow() != window && unchecked((uint)Environment.TickCount - started) < 250)
            System.Threading.Thread.Sleep(10);
        return GetForegroundWindow() == window;
    }
    internal static void AwaitForeground(DesktopTarget target)
    {
        UIntPtr result;
        if (SendMessageTimeout(target.Handle, 0, UIntPtr.Zero, IntPtr.Zero, 2, 250, out result) == IntPtr.Zero)
            throw new InvalidOperationException("The app did not acknowledge foreground activation");
        var started = unchecked((uint)Environment.TickCount);
        while (GetForegroundWindow() != target.Handle && unchecked((uint)Environment.TickCount - started) < 250)
            System.Threading.Thread.Sleep(10);
        Foreground(target);
    }
    internal static void IdleKeys()
    {
        for (var key = 1; key < 255; key++)
            if ((GetAsyncKeyState(key) & 0x8000) != 0) throw new InvalidOperationException("Release your keyboard and mouse before allowing control");
    }
    internal static string[] AppAliases(int pid)
    {
        try { using (var process = System.Diagnostics.Process.GetProcessById(pid)) return new[] { process.ProcessName }; }
        catch (System.Exception) { return new string[0]; }
    }
    internal static readonly PropertyKey AppIdKey = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
    private static string WindowAppId(IntPtr window)
    {
        var iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        if (SHGetPropertyStoreForWindow(window, ref iid, out store) != 0 || store == null) return null;
        try
        {
            var key = AppIdKey;
            PropertyValue value;
            if (store.GetValue(ref key, out value) != 0) return null;
            try { return value.Type == 0 ? "" : value.Type == 31 ? Marshal.PtrToStringUni(value.Pointer) : null; }
            finally { PropVariantClear(ref value); }
        }
        finally { Marshal.ReleaseComObject(store); }
    }
    private static string ProcessIdentity(int pid)
    {
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return null;
        var buffer = Marshal.AllocHGlobal(0x10010);
        try
        {
            var path = new StringBuilder(32768);
            var size = path.Capacity;
            int needed;
            if (!QueryFullProcessImageName(process, 0, path, ref size) || NtQueryInformationProcess(process, 60, buffer, 0x10010, out needed) != 0) return null;
            return path + "\n" + Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer, IntPtr.Size), (ushort)Marshal.ReadInt16(buffer) / 2);
        }
        finally { Marshal.FreeHGlobal(buffer); CloseHandle(process); }
    }
    internal static string AppIdentity(IntPtr window, int pid)
    {
        var appId = WindowAppId(window);
        var own = ProcessIdentity(pid);
        if (appId == null || own == null) return "";
        var hosts = new SortedSet<string>(StringComparer.Ordinal) { own };
        var whole = true;
        EnumWindow visit = delegate(IntPtr child, IntPtr unused)
        {
            uint owner;
            if (GetWindowThreadProcessId(child, out owner) == 0 || owner == pid) return true;
            var hosted = ProcessIdentity((int)owner);
            if (hosted == null) whole = false; else hosts.Add(hosted);
            return whole && hosts.Count <= 8;
        };
        EnumChildWindows(window, visit, IntPtr.Zero);
        GC.KeepAlive(visit);
        return whole && hosts.Count <= 8 ? DesktopApps.Id(appId + "\n" + string.Join("\n", hosts)) : "";
    }
    internal static List<object> List(WindowGuard guard)
    {
        var result = new List<object>();
        EnumWindow callback = delegate(IntPtr handle, IntPtr unused)
        {
            try
            {
                if (!guard.ListCandidate(handle)) return true;
                var target = guard.Describe(handle);
                if (!string.IsNullOrWhiteSpace(target.Title))
                    result.Add(new { window = target.Id, pid = target.Pid, title = target.Title, aliases = AppAliases(target.Pid), identity = AppIdentity(handle, target.Pid), minimized = target.Minimized, foreground = handle == GetForegroundWindow() });
            }
            catch (InvalidOperationException) { }
            catch (ArgumentException) { }
            catch (System.ComponentModel.Win32Exception) { }
            catch (System.Windows.Automation.ElementNotAvailableException) { }
            catch (COMException) { }
            return result.Count < 40;
        };
        EnumWindows(callback, IntPtr.Zero);
        GC.KeepAlive(callback);
        return result;
    }
}
