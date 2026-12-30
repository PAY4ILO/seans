using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Updates
{
    const string Latest = "https://api.github.com/repos/PAY4ILO/seans/releases/latest";
    const string Download = "https://github.com/PAY4ILO/seans/releases/latest/download/Seans-Windows.exe";
    const int MaxSize = 32 * 1024 * 1024;
    public sealed class Release
    {
        public string tag_name { get; set; }
        public bool draft { get; set; }
        public bool prerelease { get; set; }
        public Asset[] assets { get; set; }
    }
    public sealed class Asset
    {
        public string name { get; set; }
        public string digest { get; set; }
        public int size { get; set; }
    }

    internal static string Digest(byte[] bytes)
    {
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }

    // The URL never comes from release notes, from chat or from the web view.
    // Pin the exact release asset and check its digest even after a redirect.
    static async Task<byte[]> Fetch(string url, int limit)
    {
        using (var handler = new HttpClientHandler { AllowAutoRedirect = false })
        using (var client = new HttpClient(handler))
        {
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Seans-Windows/2.0");
            client.Timeout = TimeSpan.FromSeconds(45);
            client.MaxResponseContentBufferSize = limit;
            var uri = new Uri(url);
            for (int redirects = 0; redirects <= 4; redirects++)
            {
                if (uri.Scheme != "https" || !uri.IsDefaultPort || uri.UserInfo != "" ||
                    !(uri.Host == "api.github.com" || uri.Host == "github.com" ||
                      uri.Host == "release-assets.githubusercontent.com" || uri.Host == "objects.githubusercontent.com"))
                    throw new InvalidDataException("Недопустимый адрес обновления.");
                using (var response = await client.GetAsync(uri).ConfigureAwait(false))
                {
                    if ((int)response.StatusCode >= 300 && (int)response.StatusCode < 400)
                    {
                        uri = new Uri(uri, response.Headers.Location);
                        continue;
                    }
                    response.EnsureSuccessStatusCode();
                    return await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                }
            }
            throw new InvalidDataException("Слишком много перенаправлений при проверке обновления.");
        }
    }

    internal static async Task<Version> Check()
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        byte[] json = await Fetch(Latest, 1024 * 1024).ConfigureAwait(false);
        var release = new JavaScriptSerializer().Deserialize<Release>(System.Text.Encoding.UTF8.GetString(json));
        if (release == null || release.draft || release.prerelease || release.assets == null ||
            !Regex.IsMatch(release.tag_name ?? "", @"^v\d+\.\d+\.\d+$")) return null;
        var version = new Version(release.tag_name.Substring(1) + ".0");
        if (version <= Assembly.GetExecutingAssembly().GetName().Version) return null;
        Asset asset = Array.Find(release.assets, a => a.name == "Seans-Windows.exe");
        if (asset == null || asset.size <= 0 || asset.size > MaxSize ||
            !Regex.IsMatch(asset.digest ?? "", "^sha256:[0-9a-f]{64}$")) return null;
        byte[] bytes = await Fetch(Download, asset.size).ConfigureAwait(false);
        if (bytes.Length != asset.size || "sha256:" + Digest(bytes) != asset.digest)
            throw new InvalidDataException("Контрольная сумма обновления не совпала.");
        Install(Application.ExecutablePath, bytes, version, asset.digest);
        return version;
    }

    internal static void Install(string exe, byte[] data, Version version, string expectedDigest)
    {
        string staged = exe + "." + Guid.NewGuid().ToString("N") + ".tmp";
        string backup = exe + "." + Guid.NewGuid().ToString("N") + ".old";
        try
        {
            using (var file = new FileStream(staged, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                file.Write(data, 0, data.Length);
                file.Flush(true);
            }
            if (AssemblyName.GetAssemblyName(staged).Version != version ||
                "sha256:" + Digest(File.ReadAllBytes(staged)) != expectedDigest)
                throw new InvalidDataException("Проверка файла обновления не прошла.");
            // Windows maps the running executable read-only. Rename it, then
            // put the fully verified file in place for the user's next launch.
            if (AssemblyName.GetAssemblyName(exe).Version >= version) return;
            File.Move(exe, backup);
            try { File.Move(staged, exe); }
            catch { File.Move(backup, exe); throw; }
            try { File.Delete(backup); }
            catch (IOException) { /* locked by the running process */ }
            catch (UnauthorizedAccessException) { /* preserve the previous version */ }
        }
        finally
        {
            if (File.Exists(staged)) File.Delete(staged);
        }
    }
}
