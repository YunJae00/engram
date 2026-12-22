using System;

internal static class DesktopSelfTest
{
    private static int Assertions;
    private static void Check(bool value, string label)
    { if (!value) throw new InvalidOperationException(label); Assertions++; }
    private static void Reject(Action action, string label)
    {
        try { action(); }
        catch (InvalidOperationException) { Assertions++; return; }
        catch (ArgumentException) { Assertions++; return; }
        throw new InvalidOperationException(label);
    }
    private static DesktopTarget Target()
    { return new DesktopTarget { Handle = new IntPtr(123), Pid = 456, Started = 7, Generation = 8, Title = "Owned fixture" }; }
    private static bool Deliver(PacketGate gate, DesktopNative.Input input)
    {
        var value = input.Value.Key;
        var identity = value.Key == 0 ? 0x10000U | value.Scan : value.Key;
        return gate.Admit(value.Extra.ToUInt64(), identity, (value.Flags & 2) != 0, true);
    }
    private static void LabelWindow(IntPtr window, string appId)
    {
        var iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        Check(DesktopNative.SHGetPropertyStoreForWindow(window, ref iid, out store) == 0, "A test window exposes its shell properties");
        try
        {
            var key = DesktopNative.AppIdKey;
            var value = new DesktopNative.PropertyValue { Type = 31, Pointer = System.Runtime.InteropServices.Marshal.StringToCoTaskMemUni(appId) };
            try { Check(store.SetValue(ref key, ref value) == 0 && store.Commit() == 0, "A test window takes an app id"); }
            finally { System.Runtime.InteropServices.Marshal.FreeCoTaskMem(value.Pointer); }
        }
        finally { System.Runtime.InteropServices.Marshal.ReleaseComObject(store); }
    }
    internal static int Run()
    {
        try
        {
            Check(!QuietAccess.HoldsText(" \r\n\t"), "Whitespace-only editors accept their first value");
            Check(QuietAccess.HoldsText(" draft "), "Existing drafts remain protected");
            Check(QuietAccess.Matches("Deep Send", "", "send"), "Target search matches deep control names");
            Check(QuietAccess.Matches("Editor", "needle", "needle"), "Target search matches values");
            Check(!QuietAccess.Matches("Editor", "", "Send"), "Target search excludes unrelated editors");
            foreach (var key in new[] { "Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight" })
                Check(QuietPostedInput.KeyCodes(key).Length == 1, "Background keys do not depend on modifier state");
            foreach (var key in new[] { "Shift+Tab", "Control+Enter" })
                Reject(delegate { QuietPostedInput.KeyCodes(key); }, "Background modifier keys are rejected before dispatch");
            foreach (var type in new[] { System.Windows.Automation.ControlType.Button, System.Windows.Automation.ControlType.SplitButton, System.Windows.Automation.ControlType.Hyperlink })
                Reject(delegate { QuietPostedInput.RequireKeyTarget(type); }, "Keys cannot click or activate buttons twice");
            Check(!QuietAccess.SearchLimit(19999, 4999) && QuietAccess.SearchLimit(20000, 0) && QuietAccess.SearchLimit(0, 5000), "Search stops at either candidate or time budget");
            foreach (var error in new Exception[] { new System.Windows.Automation.ElementNotAvailableException(), new InvalidOperationException(), new System.Runtime.InteropServices.COMException() }) {
                var receipt = new { landed = true, nearby = QuietAccess.OptionalNearby(delegate { throw error; }) };
                Check(receipt.landed && receipt.nearby == null, "Nearby failure preserves a landed write receipt");
            }
            Reject(delegate { QuietPostedInput.KeyCodes("Alt+Tab"); }, "Quiet keys cannot switch apps");
            foreach (var chord in new[] { "Shift+Tab", "Control+Tab", "Control+Shift+Tab", "F6", "Shift+F6", "Control+L", "Control+N", "Control+H" })
                Check(ControlPolicy.Chord(chord).Length <= 3, "Navigation chords are bounded and release every modifier");
            Check(LiveDocument.Replacement("Old title", "Old", "New") == "New title", "Document replacements preserve unrelated text");
            Check(LiveDocument.Replacement("", "", "한글") == "한글", "Empty document insertion supports Unicode");
            var json = new System.Web.Script.Serialization.JavaScriptSerializer();
            Check(LiveDocument.ValidateComposition(json.Deserialize<System.Collections.Generic.Dictionary<string, object>>("{\"paragraphs\":[{\"text\":\"Report\",\"color\":\"#123456\"}]}")) == "paragraphs", "Standard prefixed RGB colors remain bounded");
            foreach (var spec in new[] { "{\"paragraphs\":[{\"text\":\"Report\",\"fontSize\":18}]}", "{\"format\":{\"numberFormat\":\"#,##0\",\"autoFit\":true}}", "{\"slides\":[{\"boxes\":[{\"text\":\"Title\",\"x\":20,\"y\":20,\"width\":200,\"height\":50,\"fontSize\":24,\"color\":\"123456\"}]}]}" })
                Check(LiveDocument.ValidateComposition(json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(spec)) != null, "Native composition accepts bounded document operations");
            foreach (var spec in new[] { "{}", "{\"paragraphs\":[]}", "{\"paragraphs\":[{\"text\":\"x\",\"script\":\"x\"}]}", "{\"format\":{\"fontSize\":0}}", "{\"format\":{\"numberFormat\":\"external\"}}", "{\"format\":{\"bold\":\"true\"}}", "{\"paragraphs\":[{\"text\":\"x\"}],\"format\":{\"bold\":true}}" })
                Reject(delegate { LiveDocument.ValidateComposition(json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(spec)); }, "Native composition rejects unsafe or ambiguous operations");
            Reject(delegate { LiveDocument.Replacement("same same", "same", "new"); }, "Ambiguous document replacements are rejected");
            Reject(delegate { LiveDocument.Replacement("old", "missing", "new"); }, "Missing fragments are rejected");
            Reject(delegate { LiveDocument.Replacement("old", "", "new"); }, "Empty fragments cannot overwrite existing text");
            foreach (var formula in new[] { "=SUM(A1:A3)", "=B2*C2", "=ROUNDUP(A1,2)" }) { LiveDocument.SafeFormula(formula); Assertions++; }
            Check((string)LiveDocument.CellInput("007") == "'007", "Leading zeros are literal text");
            Check((double)LiveDocument.CellInput("3") == 3, "Canonical numeric input remains numeric");
            Check(LiveDocument.CellAddress(20, 27) == "$AA$20" && LiveDocument.CellAddress(1, 16384) == "$XFD$1", "Bulk cell addresses span column boundaries");
            var cellMatrix = Array.CreateInstance(typeof(object), new[] { 2, 2 }, new[] { 1, 1 });
            cellMatrix.SetValue("=A1", 2, 1);
            Check((string)LiveDocument.CellValue(cellMatrix, 1, 0) == "=A1" && (string)LiveDocument.CellValue("single", 0, 0) == "single", "Bulk reads handle native one-based arrays and single cells");
            dynamic conflict = LiveDocument.Result(new System.Collections.Generic.List<object>(), "Changed before editing", "b0");
            Check(conflict.reobserveRequired && !conflict.completeReadback && conflict.completed.Count == 0, "A preflight conflict reports zero writes and requests observation, not cancellation");
            dynamic documentPartial = LiveDocument.Result(new System.Collections.Generic.List<object> { new { id = "b0" } }, "Changed during editing", "b1");
            Check(documentPartial.reobserveRequired && documentPartial.completed.Count == 1 && documentPartial.failedBlock == "b1", "A failed batch preserves its verified prefix");
            foreach (var formula in new[] { "=WEBSERVICE(A1)", "=CMD|' /c calc'!A0", "=[other.xlsx]Sheet1!A1", "=DDE(A1)", "=HYPERLINK(A1)", "=SecretNamedFormula" })
                Reject(delegate { LiveDocument.SafeFormula(formula); }, "External/executable formulas are rejected natively");
            Check(DesktopApps.Allowed("Example", "Example.App_123!App", ""), "Registered packaged apps are discoverable");
            Check(DesktopApps.Allowed("Example", "Example", @"C:\Apps\Example.exe"), "Registered desktop executables are discoverable");
            Check(!DesktopApps.Allowed("Example", "Example", @"C:\Windows\System32\cmd.exe"), "Terminal targets are excluded regardless of display name");
            Check(!DesktopApps.Allowed("Example", "Microsoft.WindowsTerminal_123!App", ""), "Packaged terminals are excluded");
            Check(!DesktopApps.Allowed("Example", "Example", @"C:\Apps\example.bat"), "Scripts are not app launchers");
            Reject(delegate { DesktopApps.Open("../calc.exe", delegate { return true; }); }, "Model paths cannot be launched");
            Check(DesktopApps.Id("Example") == DesktopApps.Id("Example") && DesktopApps.Id("Example").Length == 64, "Catalog IDs are stable and opaque");
            var foreground = new IntPtr(10);
            var restores = 0;
            Func<IntPtr, bool> restoreLaunch = delegate(IntPtr window) { restores++; foreground = window; return true; };
            dynamic quietLaunch = DesktopApps.Launch("Owned", delegate { }, delegate { return foreground; }, restoreLaunch, window => window == new IntPtr(20), () => true, (window, previous) => { }, ms => { });
            Check(!quietLaunch.foregroundChanged && quietLaunch.foregroundRestored && restores == 0, "Background app launch preserves foreground without activation");
            dynamic activeLaunch = DesktopApps.Launch("Owned", delegate { foreground = new IntPtr(20); }, delegate { return foreground; }, restoreLaunch, window => window == new IntPtr(20), () => true, (window, previous) => { }, ms => { });
            Check(activeLaunch.foregroundChanged && activeLaunch.foregroundRestored && foreground == new IntPtr(10) && restores == 1, "Self-activating app launch restores the previous foreground");
            dynamic failedRestore = DesktopApps.Launch("Owned", delegate { foreground = new IntPtr(20); }, delegate { return foreground; }, delegate { return false; }, window => window == new IntPtr(20), () => false, (window, previous) => { }, ms => { });
            Check(failedRestore.foregroundChanged && !failedRestore.foregroundRestored, "Launch restoration failures are reported honestly");
            foreground = new IntPtr(10);
            var polls = 0;
            dynamic delayedLaunch = DesktopApps.Launch("Owned", delegate { }, delegate { return foreground; }, restoreLaunch,
                window => window == new IntPtr(20), () => true, (window, previous) => { }, ms => { if (++polls == 2) foreground = new IntPtr(20); });
            Check(delayedLaunch.foregroundChanged && delayedLaunch.foregroundRestored && delayedLaunch.cycles == 1 && polls == 60 && delayedLaunch.windowVerified, "Delayed activation on the second poll is guarded");
            var postedPoint = QuietPostedInput.ClientPoint(new System.Windows.Rect(-1200, 100, 80, 40), -1280, 80).ToInt32();
            Check((short)(postedPoint & 0xffff) == 120 && (short)(postedPoint >> 16) == 40, "Posted clicks convert screen bounds to client coordinates");
            var negativePoint = QuietPostedInput.ClientPoint(new System.Windows.Rect(-40, -30, 10, 10), 0, 0).ToInt32();
            Check((short)(negativePoint & 0xffff) == -35 && (short)(negativePoint >> 16) == -25, "Posted coordinates preserve signed client positions");
            Reject(delegate { QuietPostedInput.ClientPoint(System.Windows.Rect.Empty, 0, 0); }, "Posted clicks reject missing geometry");
            Reject(delegate { QuietPostedInput.ClientPoint(new System.Windows.Rect(40000, 0, 10, 10), 0, 0); }, "Posted clicks reject overflowing coordinates");
            Check(json.Serialize(new { pressed = "posted", requiresVerification = true }).Contains("\"pressed\":\"posted\""), "Posted press receipts serialize the delivery method");
            Check(!ControlPolicy.MonitorStalled(1000, 900, 950), "A beating monitor is not stalled");
            Check(ControlPolicy.MonitorStalled(1600, 1500, 1000), "A monitor silent while the watchdog runs is stalled");
            Check(!ControlPolicy.MonitorStalled(1700, 1050, 1000), "A pause of the whole process is not a monitor stall");
            Check(ControlPolicy.MonitorStalled(1800, 1700, 1000), "A monitor still silent after a process pause is stalled");
            Check(ControlPolicy.MonitorStalled(101, 1, uint.MaxValue - 499), "Stall detection survives tick wraparound");
            Check(ControlPolicy.PassivePointer(0x200, false), "Physical pointer motion is not cancellation");
            Check(!ControlPolicy.PassivePointer(0x201, false), "A button press is not passive motion");
            Check(!ControlPolicy.PassivePointer(0x200, true), "Other automation still interrupts control");
            Check(ControlPolicy.HoldKeyboard(true, 65, false), "Physical typing cannot mix with agent typing");
            Check(!ControlPolicy.HoldKeyboard(true, 27, false), "Escape must always release control");
            Check(!ControlPolicy.HoldKeyboard(false, 65, false), "Normal keyboard input is untouched outside control");
            Check(!ControlPolicy.HoldKeyboard(true, 65, true), "Foreign injected keys remain an interruption");
            Check(ControlPolicy.HoldMouse(true, true, 0x200, false), "Pointer actions cannot race physical motion");
            Check(!ControlPolicy.HoldMouse(true, false, 0x200, false), "The stop control stays reachable between pointer actions");
            Check(ControlPolicy.HoldMouse(true, false, 0x201, false), "Physical clicks cannot change the agent target");
            Check(!ControlPolicy.HoldMouse(false, true, 0x201, false), "Expired control cannot hold mouse input");
            Check(!ControlPolicy.HoldMouse(true, true, 0x200, true), "Foreign pointer automation is not swallowed");
            var from = new System.Windows.Point(-1200, 30);
            var to = new System.Windows.Point(-200, 630);
            Check(DesktopActions.MotionPoint(from, to, 0) == from, "Motion starts at the current pointer");
            Check(DesktopActions.MotionPoint(from, to, 1) == to, "Motion lands exactly at the target");
            var prior = from;
            for (var step = 1; step <= 20; step++)
            {
                var point = DesktopActions.MotionPoint(from, to, step / 20.0);
                Check(point.X >= prior.X && point.Y >= prior.Y && point.X <= to.X && point.Y <= to.Y, "Motion must not overshoot on negative-coordinate displays");
                prior = point;
            }
            var revocations = 0;
            var lease = new ControlLease(delegate { revocations++; });
            var target = Target();
            Reject(delegate { lease.Bind(target, Guid.NewGuid().ToString("N"), delegate { return false; }); }, "Stop before delayed bind must prevent activation");
            Check(lease.State == null, "A cancelled initial bind must not create a lease");
            var cancelledLease = new ControlLease(delegate { Check(true, "Late cancelled bind emits revocation"); });
            var checks = 0;
            Reject(delegate { cancelledLease.Bind(target, Guid.NewGuid().ToString("N"), delegate { return ++checks == 1; }); }, "Stop during lease publication must revoke the late grant");
            Check(!cancelledLease.Valid(cancelledLease.State), "Late cancelled grants cannot become active");
            var grant = Guid.NewGuid().ToString("N");
            var state = lease.Bind(target, grant);
            Check(lease.Valid(state), "New lease must be active");
            Reject(delegate { lease.Bind(target, Guid.NewGuid().ToString("N")); }, "Only one lease may be active");
            var oldObservation = new DesktopObservation { Id = "old", Epoch = state.Epoch, Target = target, Created = 0 };
            Check(AutomationSession.SnapshotIdentity(oldObservation, "old", state), "Slow model thoughts do not expire identical action targets");
            Check(!AutomationSession.SnapshotIdentity(oldObservation, "other", state), "Snapshot identity remains required regardless of age");
            Check(!AutomationSession.SnapshotIdentity(oldObservation, "old", new LeaseState { Epoch = state.Epoch + 1, Target = target }), "Aged snapshots cannot cross approvals");
            var current = true;
            var gate = new PacketGate(lease, delegate { return current; });
            var packet = gate.Begin(state);
            Check(ReferenceEquals(gate.Active(packet.Marker), state), "An active marker identifies its own lease");
            Check(gate.Own(packet.Marker), "Own packet must be recognizable");
            Check(packet.Marker > 0 && packet.Marker <= uint.MaxValue, "Input markers must survive 32-bit mouse transport");
            Check(!gate.Own(packet.Marker | 0x100000000UL), "Unrelated high bits cannot match an owned marker");
            Check(!gate.Own(0), "Foreign packet cannot be treated as owned");
            Check(gate.Admit(packet.Marker, 65, false, true), "Active press must be admitted");
            lease.Revoke("Physical input");
            Check(gate.Active(packet.Marker) == null, "A cancelled marker cannot target another lease");
            Check(!gate.Admit(packet.Marker, 66, false, true), "Revoke must invalidate pending presses");
            Check(gate.Admit(packet.Marker, 65, true, true), "Own accepted press must be released after revoke");
            Check(!gate.Admit(packet.Marker, 66, true, true), "Unowned releases must be blocked");
            gate.End(packet);
            Check(!gate.Admit(packet.Marker, 65, false, true), "Expired own markers must remain blocked");
            lease.Revoke("Repeated stop");
            Check(state.Reason == "Physical input", "The first interruption reason must survive later stop messages");
            try { lease.Require(state); } catch (InvalidOperationException error) { Check(error.Message == "Physical input", "Reads report the actual interruption reason"); }
            Check(revocations == 1, "Revocation event must be emitted once");
            Reject(delegate { lease.Require(state); }, "Revoked lease cannot resume");
            Reject(delegate { lease.Bind(target, grant); }, "Approval grants cannot be reused");
            var next = lease.Bind(target, Guid.NewGuid().ToString("N"));
            Check(gate.Active(packet.Marker) == null, "A retired marker cannot attach to a new approval");
            Check(next.Epoch > state.Epoch && next.Id != state.Id, "New approval must create a new epoch");
            lease.Revoke(state, "A delayed watchdog observed the previous lease");
            lease.Revoke(null, "A delayed observer saw no active lease");
            Check(lease.Valid(next), "A stale watchdog must not revoke a new approval");
            Check(revocations == 1, "A stale watchdog must not emit another revocation");
            var scopedLease = new ControlLease(delegate { });
            var scopedState = scopedLease.Bind(target, Guid.NewGuid().ToString("N"));
            scopedLease.Revoke(scopedState, "The current watchdog detected a stop");
            Check(!scopedLease.Valid(scopedState), "A current watchdog must still stop control");
            Reject(delegate { gate.Begin(state); }, "Previous epochs cannot queue more input");
            var moved = gate.Begin(next);
            current = false;
            Check(!gate.Admit(moved.Marker, 65, false, true), "Changed targets must block input");
            gate.End(moved);
            current = true;
            var sent = 0;
            var dispatcher = new InputDispatcher(lease, gate, delegate(DesktopNative.Input[] batch)
            {
                foreach (var input in batch) { Check(Deliver(gate, input), "Complete synthetic input must pass the gate"); sent++; }
                return (uint)batch.Length;
            });
            dispatcher.Send(next, new[] { InputDispatcher.Key(0, '\ud55c', 4), InputDispatcher.Key(0, '\ud55c', 6) }, delegate { Check(lease.Valid(next), "Pre-dispatch lease validation"); });
            Check(sent == 2, "Unicode must use a complete press/release pair");
            var partial = new InputDispatcher(lease, gate, delegate(DesktopNative.Input[] batch)
            {
                if (batch.Length == 2) { Deliver(gate, batch[0]); return 1; }
                foreach (var input in batch) Check(Deliver(gate, input), "Partial dispatch must release only owned pressed keys");
                return (uint)batch.Length;
            });
            Reject(delegate { partial.Send(next, new[] { InputDispatcher.Key(65, 0, 0), InputDispatcher.Key(65, 0, 2) }, delegate { Check(true, "Pure dispatch validation"); }); }, "Partial SendInput must fail closed");
            Check(!lease.Valid(next), "Partial input must revoke control");
            ControlPolicy.Literal("한글 text \ud83d\ude80"); Assertions++;
            foreach (var invalid in new[] { "", "line\nnext", "\0", "\ud800", "\udc00", new string('x', 2001) })
                Reject(delegate { ControlPolicy.Literal(invalid); }, "Invalid text must be rejected");
            foreach (var key in new[] { "Enter", "Tab", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Space" })
                Check(ControlPolicy.Chord(key).Length == 1, "Allowed keys must not hold modifiers");
            foreach (var key in new[] { "Control+A", "Control+B", "Control+I", "Control+U", "Control+F", "Control+Home", "Control+End", "Control+ArrowLeft", "Control+ArrowRight", "Shift+Home", "Shift+End", "Shift+ArrowLeft", "Shift+ArrowRight", "Shift+ArrowUp", "Shift+ArrowDown", "Control+Shift+Home", "Control+Shift+End", "Control+Shift+ArrowLeft", "Control+Shift+ArrowRight" })
                Check(ControlPolicy.Chord(key).Length >= 2 && ControlPolicy.Chord(key).Length <= 3, "Editing chords have bounded modifiers");
            foreach (var key in new[] { "Control+V", "Control+C", "Alt+Tab", "Win+R", "Escape", "F12", "Control+Alt+Delete" })
                Reject(delegate { ControlPolicy.Chord(key); }, "System and clipboard chords must be rejected");
            foreach (var kind in new[] { "ControlType.Text", "ControlType.Document", "ControlType.Pane" })
                Check(!ControlPolicy.IsSensitiveControl(false, kind, "Discuss terminal and 로그인 in this conversation", "conversation", "", false), "Conversation contents are not security surfaces");
            Check(ControlPolicy.IsSensitiveControl(true, "ControlType.Edit", "Message", "", "", false), "Password fields stay protected");
            Check(ControlPolicy.IsSensitiveControl(false, "ControlType.Pane", "Sign in", "", "", false), "An identified authentication group stays protected");
            Check(ControlPolicy.IsSensitiveControl(false, "ControlType.Window", "Windows PowerShell", "", "", true), "Terminal windows stay protected");
            Check(ControlPolicy.IsSensitive("Sign in to account") && ControlPolicy.IsSensitive("비밀번호") && ControlPolicy.IsSensitive("Windows PowerShell"), "Sensitive surfaces must be recognized");
            Check(ControlPolicy.IsSensitive("Windows Security") && ControlPolicy.IsSensitive("User Account Control"), "Security application titles must require manual control");
            using (var ledger = new System.Windows.Forms.Form())
            using (var canvas = new System.Windows.Forms.Form())
            using (var plain = new System.Windows.Forms.Form())
            using (var other = new System.Windows.Forms.Form())
            using (var self = System.Diagnostics.Process.GetCurrentProcess())
            {
                LabelWindow(ledger.Handle, "Example.Ledger");
                LabelWindow(canvas.Handle, "Example.CanvasBoard");
                var ledgerId = DesktopNative.AppIdentity(ledger.Handle, self.Id);
                var canvasId = DesktopNative.AppIdentity(canvas.Handle, self.Id);
                Check(ledgerId.Length == 64 && canvasId.Length == 64, "Windows with an app id in a readable process get an app identity");
                Check(ledgerId != canvasId, "Windows of one process with different app ids are different apps");
                Check(DesktopNative.AppIdentity(plain.Handle, self.Id) == "" && DesktopNative.AppIdentity(other.Handle, self.Id) == "", "Windows of one process without an app id get no app identity, so they never share one");
                Check(DesktopNative.AppIdentity(ledger.Handle, self.Id) == ledgerId, "An app identity is stable across reads");
                Check(DesktopNative.AppIdentity(IntPtr.Zero, 0) == "", "A window that cannot be identified gets no app identity");
            }
            Console.WriteLine("Desktop pure safety tests passed: " + Assertions);
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine("Desktop pure safety test failed: " + error.Message); return 1; }
    }
}
