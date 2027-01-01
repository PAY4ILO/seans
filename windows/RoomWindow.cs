using System;
using System.Drawing;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class RoomWindow : Form
{
    const string HostName = "seans.invalid";
    const string Origin = "https://seans.invalid/";
    const int Hotkey = 0x0312, Mic = 1, Share = 2;
    const uint ControlShiftNoRepeat = 0x4006;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd, int id, uint mods, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd, int id);

    readonly WebView2 web = new WebView2();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly ToolStripMenuItem restore = new ToolStripMenuItem("Вернуть обычное окно");
    readonly ToolStripMenuItem update = new ToolStripMenuItem("Проверить обновления");
    readonly Timer timeout = new Timer { Interval = 30000 };
    readonly bool test;
    bool pinned, pip, full, inRoom, checking;
    Rectangle bounds;
    FormWindowState previous;
    internal int Result { get; private set; }

    public RoomWindow(string root, string site, string loader, string argument, bool selfTest)
    {
        test = selfTest;
        Text = "Сеанс";
        BackColor = Color.FromArgb(11, 14, 23);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(340, 230);
        Rectangle area = Screen.FromControl(this).WorkingArea;
        Size = new Size(Math.Min(1320, area.Width), Math.Min(880, area.Height));
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = BackColor;
        Controls.Add(web);
        if (test)
        {
            Result = 2;
            ShowInTaskbar = false;
            Opacity = 0;
            timeout.Tick += delegate { Close(); };
            timeout.Start();
        }
        else
        {
            tray.Icon = Icon;
            tray.Text = "Сеанс";
            tray.DoubleClick += delegate { ShowRoom(); };
            menu.Items.Add("Открыть «Сеанс»", null, delegate { ShowRoom(); });
            restore.Visible = false;
            restore.Click += delegate { Compact(false); ShowRoom(); };
            menu.Items.Add(restore);
            menu.Items.Add("Скопировать приглашение", null, delegate {
                if (!inRoom || web.CoreWebView2 == null || !Trusted(web.CoreWebView2.Source)) return;
                var match = Regex.Match(web.CoreWebView2.Source, @"[?&]room=([A-Za-z0-9_-]{22})(?:[&#]|$)");
                if (!match.Success) return;
                try {
                    Clipboard.SetText("https://pay4ilo.github.io/seans/?room=" + match.Groups[1].Value);
                    tray.ShowBalloonTip(1800, Text, "Приглашение скопировано", ToolTipIcon.Info);
                } catch (ExternalException) { ShowRoom(); }
            });
            var pin = new ToolStripMenuItem("Поверх других окон") { CheckOnClick = true };
            pin.CheckedChanged += delegate { pinned = pin.Checked; TopMost = pinned || pip; };
            menu.Items.Add(pin);
            menu.Items.Add("Микрофон     Ctrl+Shift+M", null, delegate { Dispatch(Mic); });
            menu.Items.Add("Показ экрана     Ctrl+Shift+S", null, delegate { Dispatch(Share); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Добавить ярлык в меню «Пуск»", null, delegate
            {
                try { Shortcut.Create(Application.ExecutablePath, Seans.AppId); }
                catch (Exception e) { MessageBox.Show(e.Message, "Сеанс"); }
            });
            update.Click += delegate { CheckUpdate(true); };
            menu.Items.Add(update);
            menu.Items.Add("Выйти", null, delegate { Close(); });
            tray.ContextMenuStrip = menu;
            tray.Visible = true;
        }
        Shown += async delegate
        {
            try
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(loader);
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "Profile"));
                if (IsDisposed) return;
                await web.EnsureCoreWebView2Async(env);
                if (IsDisposed) return;
                Configure(site, Invitation(argument));
                if (!test) CheckUpdate(false);
            }
            catch (Exception e)
            {
                if (IsDisposed) return;
                if (test) Console.Error.WriteLine(e);
                else MessageBox.Show("Не удалось запустить «Сеанс». Обновите Microsoft Edge WebView2 Runtime.\n\n" +
                    e.Message, "Сеанс", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Result = 1;
                Close();
            }
        };
    }

    static string Invitation(string argument)
    {
        var m = Regex.Match(argument, @"^https://pay4ilo\.github\.io/seans/\?room=([\w-]{22})$");
        return Origin + "index.html" + (m.Success ? "?room=" + m.Groups[1].Value : "");
    }

    static bool Trusted(string value)
    {
        Uri u;
        return Uri.TryCreate(value, UriKind.Absolute, out u) && u.Scheme == "https" && u.IsDefaultPort &&
            u.Host == HostName && u.UserInfo.Length == 0;
    }

    void Configure(string site, string start)
    {
        var core = web.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping(HostName, site, CoreWebView2HostResourceAccessKind.Deny);
        core.Settings.UserAgent += " SeansWindows/2.1";
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsStatusBarEnabled = false;
        core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e)
        {
            if (Trusted(e.Uri))
            {
                var u = new Uri(e.Uri);
                if (u.AbsolutePath == "/")
                {
                    e.Cancel = true;
                    BeginInvoke(new Action(delegate { core.Navigate(Origin + "index.html" + u.Query + u.Fragment); }));
                }
                return;
            }
            e.Cancel = true;
            if (e.IsUserInitiated && e.Uri.StartsWith("https://github.com/PAY4ILO/seans/", StringComparison.Ordinal))
            {
                try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); }
                catch { tray.ShowBalloonTip(3000, Text, "Не удалось открыть ссылку GitHub.", ToolTipIcon.Warning); }
            }
        };
        core.FrameNavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = true; };
        core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e)
        {
            // The optional second monitor view is an empty local popup.
            e.Handled = !e.IsUserInitiated || !Trusted(core.Source) || e.Uri != "about:blank";
        };
        core.PermissionRequested += delegate(object s, CoreWebView2PermissionRequestedEventArgs e)
        {
            if (!Trusted(e.Uri) || (e.PermissionKind != CoreWebView2PermissionKind.Microphone &&
                e.PermissionKind != CoreWebView2PermissionKind.ClipboardRead))
                e.State = CoreWebView2PermissionState.Deny;
            // Microphone requests keep the runtime's user permission prompt.
        };
        core.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!Trusted(e.Source) || !Trusted(core.Source) || !inRoom) return;
            if (e.WebMessageAsJson == "\"pip:video\"") Compact(!pip);
        };
        core.SourceChanged += delegate
        {
            bool active = Trusted(core.Source) && Regex.IsMatch(core.Source, @"[?&]room=[\w-]{22}(?:[&#]|$)");
            if (!active && pip) Compact(false);
            if (!test) Hotkeys(active);
        };
        core.ContainsFullScreenElementChanged += delegate
        {
            if (pip || full == core.ContainsFullScreenElement) return;
            full = core.ContainsFullScreenElement;
            if (full)
            {
                SaveBounds();
                FormBorderStyle = FormBorderStyle.None;
                Bounds = Screen.FromControl(this).Bounds;
            }
            else
            {
                FormBorderStyle = FormBorderStyle.Sizable;
                RestoreBoundsAndState();
            }
        };
        if (test) core.NavigationCompleted += async delegate(object s, CoreWebView2NavigationCompletedEventArgs e)
        {
            try
            {
                if (!e.IsSuccess) throw new Exception("Navigation " + core.Source + " " + e.WebErrorStatus + " " + e.HttpStatusCode);
                const string expression = "location.origin==='https://seans.invalid' && window.isSecureContext && " +
                    "navigator.userAgent.includes('SeansWindows/2.1') && !!navigator.mediaDevices.getDisplayMedia && !!HTMLVideoElement.prototype.captureStream && " +
                    "!!document.querySelector('[data-testid=nickname]')";
                for (var i = 0; i < 30 && !IsDisposed; i++)
                {
                    if (await core.ExecuteScriptAsync(expression) == "true")
                    {
                        await core.ExecuteScriptAsync(
                            "const field=document.querySelector('[data-testid=nickname]'); " +
                            "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'SelfTest'); " +
                            "field.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-testid=enter]').click();");
                        for (var attempt = 0; attempt < 40 && !IsDisposed; attempt++)
                        {
                            if (await core.ExecuteScriptAsync("!!document.querySelector('[data-testid=members]') && !!document.querySelector('[data-testid=show-movie]') && location.search.startsWith('?room=')") == "true")
                            {
                                Result = 0;
                                break;
                            }
                            await Task.Delay(150);
                        }
                        break;
                    }
                    await Task.Delay(150);
                }
            }
            catch (Exception ex) { Console.Error.WriteLine(ex); }
            if (!IsDisposed) Close();
        };
        core.Navigate(start);
    }

    async void CheckUpdate(bool manual)
    {
        if (checking) return;
        checking = true;
        update.Enabled = false;
        try
        {
            var version = await Updates.Check();
            if (IsDisposed) return;
            if (version != null)
            {
                update.Text = "Версия " + version.ToString(3) + " при следующем запуске";
                tray.ShowBalloonTip(5000, "Сеанс", update.Text, ToolTipIcon.Info);
                return;
            }
            if (manual) tray.ShowBalloonTip(3000, "Сеанс", "Новых выпусков нет.", ToolTipIcon.Info);
        }
        catch (Exception)
        {
            if (manual && !IsDisposed) tray.ShowBalloonTip(4000, "Сеанс",
                "Не удалось проверить или сохранить обновление. Проверьте сеть и доступ к папке программы.", ToolTipIcon.Warning);
        }
        checking = false;
        if (!IsDisposed) update.Enabled = true;
    }

    void Hotkeys(bool active)
    {
        if (active == inRoom) return;
        inRoom = active;
        if (active)
        {
            var mic = RegisterHotKey(Handle, Mic, ControlShiftNoRepeat, (uint)Keys.M);
            var share = RegisterHotKey(Handle, Share, ControlShiftNoRepeat, (uint)Keys.S);
            if (!mic || !share) tray.ShowBalloonTip(3000, Text,
                "Часть горячих клавиш занята другими приложениями. Можно использовать меню в трее.", ToolTipIcon.Info);
        }
        else
        {
            UnregisterHotKey(Handle, Mic);
            UnregisterHotKey(Handle, Share);
        }
    }

    void ShowRoom()
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        web.Focus();
    }

    async void Dispatch(int id)
    {
        if (!inRoom || web.CoreWebView2 == null || !Trusted(web.CoreWebView2.Source)) return;
        if (id == Share)
        {
            if (pip) Compact(false);
            ShowRoom();
        }
        try
        {
            await web.CoreWebView2.ExecuteScriptAsync(id == Mic ?
                "window.dispatchEvent(new Event('seans:mic'))" : "window.dispatchEvent(new Event('seans:share'))");
        }
        catch (InvalidOperationException) { }
    }

    void SaveBounds()
    {
        previous = WindowState;
        WindowState = FormWindowState.Normal;
        bounds = Bounds;
    }
    void RestoreBoundsAndState()
    {
        Bounds = bounds;
        WindowState = previous;
    }
    async void Compact(bool enable)
    {
        if (full || enable == pip) return;
        pip = enable;
        TopMost = pinned || pip;
        restore.Visible = pip;
        if (pip)
        {
            SaveBounds();
            var area = Screen.FromControl(this).WorkingArea;
            Size = SizeFromClientSize(new Size(480, 270));
            Location = new Point(area.Right - Width - 16, area.Bottom - Height - 16);
            Text = "Сеанс     ·     Esc — вернуться";
        }
        else
        {
            Text = "Сеанс";
            RestoreBoundsAndState();
        }
        try
        {
            if (web.CoreWebView2 != null && Trusted(web.CoreWebView2.Source))
                await web.CoreWebView2.ExecuteScriptAsync(pip ?
                    "window.dispatchEvent(new CustomEvent('seans:pip',{detail:true}))" :
                    "window.dispatchEvent(new CustomEvent('seans:pip',{detail:false}))");
        }
        catch (InvalidOperationException) { }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Hotkey) { Dispatch(m.WParam.ToInt32()); return; }
        base.WndProc(ref m);
    }
    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (!test && WindowState == FormWindowState.Minimized && tray != null && tray.Visible) Hide();
    }
    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        Hotkeys(false);
        timeout.Dispose();
        tray.Visible = false;
        tray.Dispose();
        menu.Dispose();
        base.OnFormClosed(e);
    }
}
