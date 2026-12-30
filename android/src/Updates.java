package ru.seans.watch2;

import android.app.*;
import android.content.*;
import android.content.pm.*;
import android.net.Uri;
import android.provider.Settings;
import android.widget.Toast;
import java.io.*;
import java.net.URL;
import java.util.Arrays;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;

// No external intent or page can choose the package URL. Android also verifies
// the signing key when the user confirms installation.
final class Updates {
    static final int ALLOW=5;
    private static final String API="https://api.github.com/repos/PAY4ILO/seans/releases/latest";
    private static final String RELEASE="https://github.com/PAY4ILO/seans/releases/download/";
    private static final int MAX_APK=64*1024*1024;
    private final Activity activity;
    private boolean ready;
    Updates(Activity activity) { this.activity=activity; }

    private static void download(String address,OutputStream output,int limit) throws IOException {
        URL url=new URL(address);
        for(int redirects=0;redirects<=4;redirects++) {
            String host=url.getHost();
            if (!"https".equals(url.getProtocol()) || url.getUserInfo()!=null ||
                !("github.com".equals(host) || "api.github.com".equals(host) || host.endsWith(".githubusercontent.com")))
                throw new IOException("Unexpected host");
            HttpsURLConnection conn=(HttpsURLConnection)url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("User-Agent","Seans-Android");
            try {
                int code=conn.getResponseCode();
                if (code>=300 && code<400) {
                    url=new URL(url,conn.getHeaderField("Location"));
                    continue;
                }
                if (code!=200 || conn.getContentLengthLong()>limit) throw new IOException("Unexpected release response");
                try(InputStream in=conn.getInputStream()) {
                    byte[] block=new byte[32768];
                    int n;
                    while((n=in.read(block))!=-1) {
                        limit-=n;
                        if (limit<0) throw new IOException("Release too large");
                        output.write(block,0,n);
                    }
                }
                return;
            } finally { conn.disconnect(); }
        }
        throw new IOException("Redirect limit");
    }

    private static boolean newer(String tag,String installed) {
        if (!tag.matches("v?[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}")) return false;
        String[] latest=tag.replaceFirst("^v","").split("\\.");
        String[] local=installed.split("\\.");
        for(int i=0;i<3;i++) {
            int n=Integer.parseInt(latest[i])-Integer.parseInt(local[i]);
            if (n!=0) return n>0;
        }
        return false;
    }

    void check() {
        SharedPreferences prefs=activity.getPreferences(Context.MODE_PRIVATE);
        long now=System.currentTimeMillis();
        if (now-prefs.getLong("last-check",0)<6*60*60*1000L) return;
        new Thread(()->{
            try {
                PackageManager manager=activity.getPackageManager();
                PackageInfo current=manager.getPackageInfo(activity.getPackageName(),PackageManager.GET_SIGNING_CERTIFICATES);
                ByteArrayOutputStream json=new ByteArrayOutputStream();
                download(API,json,512*1024);
                JSONObject release=new JSONObject(json.toString("UTF-8"));
                String tag=release.getString("tag_name");
                if (!newer(tag,current.versionName)) {
                    prefs.edit().putLong("last-check",now).apply();
                    return;
                }
                String address=RELEASE+tag+"/Seans.apk";
                JSONArray assets=release.getJSONArray("assets");
                long size=-1;
                for(int i=0;i<assets.length();i++) {
                    JSONObject entry=assets.getJSONObject(i);
                    if (address.equals(entry.optString("browser_download_url"))) size=entry.getLong("size");
                }
                if (size<=0 || size>MAX_APK) return;
                File apk=UpdateFile.apk(activity);
                File part=File.createTempFile("seans-",".apk",activity.getCacheDir());
                try {
                    try(OutputStream out=new FileOutputStream(part)) { download(address,out,MAX_APK); }
                    if (part.length()!=size) return;
                    PackageInfo next=manager.getPackageArchiveInfo(part.getAbsolutePath(),PackageManager.GET_SIGNING_CERTIFICATES);
                    if (next==null || !current.packageName.equals(next.packageName) || next.signingInfo==null ||
                        !tag.replaceFirst("^v","").equals(next.versionName) || next.getLongVersionCode()<=current.getLongVersionCode() ||
                        !Arrays.equals(current.signingInfo.getApkContentsSigners(),next.signingInfo.getApkContentsSigners())) return;
                    if (!part.renameTo(apk)) return;
                } finally { part.delete(); }
                activity.runOnUiThread(()->{
                    if (activity.isDestroyed() || activity.isFinishing() || activity.isInPictureInPictureMode()) return;
                    ready=true;
                    prefs.edit().putLong("last-check",now).apply();
                    new AlertDialog.Builder(activity).setTitle("Обновление «Сеанса»")
                        .setMessage("Загружена версия "+tag+". При установке текущая комната закроется.")
                        .setNegativeButton("Позже",null).setPositiveButton("Установить",(d,i)->{
                            if (manager.canRequestPackageInstalls()) install();
                            else try {
                                activity.startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:"+current.packageName)),ALLOW);
                            } catch (RuntimeException e) { unavailable(); }
                        }).show();
                });
            } catch (Exception ignored) { /* A failed check must never block the bundled client. */ }
        },"seans-updates").start();
    }

    void install() {
        if (!ready || !activity.getPackageManager().canRequestPackageInstalls() || !UpdateFile.apk(activity).isFile()) {
            unavailable();
            return;
        }
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(UpdateFile.URI,UpdateFile.TYPE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (RuntimeException e) { unavailable(); }
    }

    private void unavailable() {
        Toast.makeText(activity,"Установка недоступна. Обновите «Сеанс» через GitHub Releases.",Toast.LENGTH_LONG).show();
    }
}
