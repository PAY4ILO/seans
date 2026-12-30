using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[assembly: AssemblyTitle("Сеанс")]
[assembly: AssemblyProduct("Сеанс")]
[assembly: AssemblyDescription("Совместный просмотр, демонстрация и голосовой чат")]
[assembly: AssemblyVersion("2.0.0.0")]
[assembly: AssemblyFileVersion("2.0.0.0")]

internal static class Seans
{
    internal const string AppId = "PAY4ILO.Seans.Windows";
    internal static readonly string Data = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PAY4ILO", "Seans");

    [DllImport("shell32.dll")]
    static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string id);

    static byte[] Bytes(string resource)
    {
        using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
        using (var target = new MemoryStream())
        {
            if (source == null) throw new FileNotFoundException("Нет ресурса " + resource);
            source.CopyTo(target);
            return target.ToArray();
        }
    }

    static string PrepareLoader(string root)
    {
        byte[] file = Bytes("WebView2Loader.dll");
        string folder = Path.Combine(root, "Runtime", Updates.Digest(file).Substring(0,16));
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "WebView2Loader.dll");
        if (!File.Exists(path))
        {
            var tmp = Path.Combine(folder, Path.GetRandomFileName());
            File.WriteAllBytes(tmp, file);
            try { File.Move(tmp, path); }
            catch (IOException) { File.Delete(tmp); if (!File.Exists(path)) throw; }
        }
        if (Updates.Digest(File.ReadAllBytes(path)) != Updates.Digest(file))
            throw new InvalidDataException("Повреждён загрузчик WebView2 в " + folder);
        return folder;
    }

    [STAThread]
    static int Main(string[] args)
    {
        bool test = args.Length == 1 && args[0] == "--self-test";
        string root = test ? Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "self-test") : Data;
        string site = Path.Combine(root, "UI", Guid.NewGuid().ToString("N"));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        SetCurrentProcessExplicitAppUserModelID(AppId);
        try
        {
            Directory.CreateDirectory(site);
            var libraries = new Dictionary<string, Assembly>();
            AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs e)
            {
                Assembly value;
                return libraries.TryGetValue(e.Name, out value) ? value : null;
            };
            foreach (var library in new[] {"Core", "WinForms"})
            {
                var assembly = Assembly.Load(Bytes("Microsoft.Web.WebView2." + library + ".dll"));
                libraries[assembly.FullName] = assembly;
            }

            using (var data = new MemoryStream(Bytes("app.zip")))
            using (var zip = new ZipArchive(data, ZipArchiveMode.Read)) zip.ExtractToDirectory(site);
            return Run(root, site, PrepareLoader(root), args.Length == 1 ? args[0] : "", test);
        }
        catch (Exception ex)
        {
            if (test) Console.Error.WriteLine(ex);
            else MessageBox.Show(ex.Message, "Сеанс", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            // Only the fresh private folder just used for this instance.
            try { if (Directory.Exists(site)) Directory.Delete(site, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    // Do not resolve WebView2 types before the embedded library resolver is ready.
    [MethodImpl(MethodImplOptions.NoInlining)]
    static int Run(string root, string site, string loader, string argument, bool test)
    {
        using (var form = new RoomWindow(root, site, loader, argument, test))
        {
            Application.Run(form);
            return form.Result;
        }
    }
}
