using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("Сеанс")]
[assembly: AssemblyProduct("Сеанс")]
[assembly: AssemblyDescription("Совместный просмотр в отдельном окне Microsoft Edge")]
[assembly: AssemblyVersion("1.2.0.0")]

internal static class Seans
{
    const string Site = "https://seans-cwcr.onrender.com/";
    const string AppId = "PAY4ILO.Seans.Windows";

    [DllImport("shell32.dll")]
    static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string id);

    // Keep the installed Edge profile and the normal browser permission dialogs.
    // Never pass user input, an invitation or an arbitrary URL as a command line.
    internal static ProcessStartInfo EdgeWindow()
    {
        var roots = new[] { Environment.SpecialFolder.ProgramFilesX86,
            Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.LocalApplicationData };
        foreach (var root in roots)
        {
            string directory = Environment.GetFolderPath(root);
            if (String.IsNullOrEmpty(directory)) continue;
            string edge = Path.Combine(directory, @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(edge))
                return new ProcessStartInfo(edge, "--app=" + Site) { UseShellExecute = false };
        }
        throw new FileNotFoundException("Для «Сеанса» нужен Microsoft Edge. Установите его или откройте " + Site + " в браузере.");
    }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        SetCurrentProcessExplicitAppUserModelID(AppId);
        try
        {
            var launch = EdgeWindow();
            if (args.Length != 1 || args[0] != "--open")
            {
                using (var form = new Welcome())
                {
                    if (form.ShowDialog() != DialogResult.OK) return;
                    if (form.AddShortcut)
                    {
                        try { Shortcut.Create(Application.ExecutablePath, AppId); }
                        catch (Exception e)
                        {
                            MessageBox.Show("Не удалось добавить ярлык. «Сеанс» всё равно откроется.\n\n" + e.Message,
                                "Сеанс", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        }
                    }
                }
            }
            using (Process.Start(launch)) { }
        }
        catch (Exception e)
        {
            MessageBox.Show(e.Message, "Сеанс", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}

internal sealed class Welcome : Form
{
    readonly CheckBox shortcut;
    public bool AddShortcut { get { return shortcut.Checked; } }

    public Welcome()
    {
        Text = "Сеанс";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Segoe UI", 10);
        BackColor = Color.FromArgb(11, 20, 42);
        ForeColor = Color.White;
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MinimizeBox = MaximizeBox = false;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(440, 252);
        Controls.Add(new PictureBox { Image = Icon.ToBitmap(), Left = 25, Top = 25,
            Size = new Size(38, 38), SizeMode = PictureBoxSizeMode.Zoom });
        Controls.Add(new Label { Text = "Сеанс", Left = 72, Top = 20, AutoSize = true,
            Font = new Font("Segoe UI", 21, FontStyle.Bold) });
        Controls.Add(new Label { Text = "Совместный просмотр в отдельном окне Microsoft Edge. Вы сами выбираете, какой экран и звук передать друзьям.",
            Left = 26, Top = 78, Size = new Size(393, 64) });
        shortcut = new CheckBox { Text = "Добавить ярлык в меню «Пуск»", AutoSize = true,
            Left = 26, Top = 150, TabIndex = 1 };
        Controls.Add(shortcut);
        var open = new Button { Text = "Открыть «Сеанс»", BackColor = Color.FromArgb(101, 241, 209),
            ForeColor = BackColor, FlatStyle = FlatStyle.Flat, Left = 26, Top = 190,
            Size = new Size(212, 40), DialogResult = DialogResult.OK, TabIndex = 0 };
        open.FlatAppearance.BorderSize = 0;
        Controls.Add(open);
        AcceptButton = open;
        var close = new Button { Text = "Отмена", FlatStyle = FlatStyle.Flat, Left = 254, Top = 190,
            Size = new Size(160, 40), DialogResult = DialogResult.Cancel, TabIndex = 2 };
        close.FlatAppearance.BorderColor = Color.FromArgb(68, 86, 118);
        Controls.Add(close);
        CancelButton = close;
    }
}

// Use a real shell link with an AppUserModelID so Windows can identify the
// launcher independently of the default browser's own Start menu entry.
internal static class Shortcut
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink { }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr find, int flags);
        void GetIDList(out IntPtr list);
        void SetIDList(IntPtr list);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int command);
        void SetShowCmd(int command);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
        void Resolve(IntPtr window, int flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct Key { public Guid Group; public uint Id; }
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct Value { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public IntPtr Text; }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out Key key);
        void GetValue(ref Key key, out Value value);
        void SetValue(ref Key key, ref Value value);
        void Commit();
    }

    public static void Create(string exe, string appId)
    {
        var folder = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        if (String.IsNullOrEmpty(folder)) throw new DirectoryNotFoundException("Нет папки меню «Пуск».");
        var path = Path.Combine(folder, "Сеанс.lnk");
        if (File.Exists(path) && MessageBox.Show("Ярлык «Сеанс» уже есть в меню «Пуск». Заменить его?",
            "Сеанс", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        Save(path, exe, appId);
    }

    internal static void Save(string path, string exe, string appId)
    {
        var link = (IShellLinkW)new ShellLink();
        link.SetPath(exe);
        link.SetArguments("--open");
        link.SetIconLocation(exe, 0);
        link.SetDescription("Сеанс — совместный просмотр");
        var store = (IPropertyStore)link;
        var key = new Key { Group = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
        var value = new Value { Type = (ushort)VarEnum.VT_LPWSTR, Text = Marshal.StringToCoTaskMemUni(appId) };
        try
        {
            store.SetValue(ref key, ref value);
            store.Commit();
            ((IPersistFile)link).Save(path, true);
        }
        finally { Marshal.FreeCoTaskMem(value.Text); }
    }
}
