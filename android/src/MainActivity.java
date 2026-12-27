package ru.seans.watch;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.*;
import android.util.Rational;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.util.ArrayList;

public final class MainActivity extends Activity {
    static final String SITE = "https://seans-cwcr.onrender.com";
    private static final int CAPTURE=1, AUDIO=2, MIC=3, PICK=4;
    private WebView web;
    private WebMessagePort port;
    private PermissionRequest mic;
    private ValueCallback<Uri[]> file;
    private boolean starting, sharing;
    private TextView pip;

    static boolean trusted(Uri uri) {
        return uri!=null && "https".equals(uri.getScheme()) && "seans-cwcr.onrender.com".equals(uri.getEncodedAuthority());
    }

    private static String page(Intent intent) {
        Uri uri = intent.getData();
        if (uri!=null && "https".equals(uri.getScheme())) {
            String id = null;
            if (trusted(uri) && uri.getPath()!=null && uri.getPath().matches("/room/[a-zA-Z0-9_-]{22}")) id=uri.getLastPathSegment();
            if ("pay4ilo.github.io".equals(uri.getEncodedAuthority()) && "/seans/".equals(uri.getPath())) id=uri.getQueryParameter("room");
            if (id!=null && id.matches("[a-zA-Z0-9_-]{22}")) return SITE+"/room/"+id;
        }
        return SITE+"/";
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root=new FrameLayout(this);
        root.setBackgroundColor(0xff0b101b);
        root.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        web=new WebView(this);
        web.setBackgroundColor(0xff0b101b);
        root.addView(web);
        pip=new TextView(this);
        pip.setBackgroundColor(0xff0b101b);
        pip.setGravity(Gravity.CENTER);
        pip.setTextColor(0xff65f1d1);
        pip.setTextSize(25);
        pip.setVisibility(View.GONE);
        pip.setText("Сеанс  •  Идёт показ");
        root.addView(pip, -1, -1);
        setContentView(root);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString()+" SeansAndroid/1.2");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r) {
                if (!r.isForMainFrame()) return true;
                return !trusted(r.getUrl());
            }
            @Override public void onPageStarted(WebView v,String url, Bitmap icon) {
                closePort();
            }
            @Override public void onPageFinished(WebView v,String url) {
                if (!trusted(Uri.parse(url)) || port!=null) return;
                // Only the app's first-party top level frame receives the private channel.
                WebMessagePort[] channel=v.createWebMessageChannel();
                port=channel[0];
                port.setWebMessageCallback(new WebMessagePort.WebMessageCallback(){
                    @Override public void onMessage(WebMessagePort origin,WebMessage msg) {
                        if (origin!=port || !trusted(Uri.parse(web.getUrl()))) return;
                        if ("start".equals(msg.getData()) && !sharing && !starting) askCapture();
                        if ("stop".equals(msg.getData())) stopCapture();
                        if ("frameDone".equals(msg.getData())) Projection.received();
                    }
                });
                v.postWebMessage(new WebMessage("seans:native",new WebMessagePort[]{channel[1]}),Uri.parse(SITE));
            }
            @Override public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError e) {
                if (!r.isForMainFrame() || isFinishing()) return;
                new AlertDialog.Builder(MainActivity.this).setTitle("Нет связи с сервером")
                    .setMessage("Проверьте интернет и повторите подключение.")
                    .setPositiveButton("Повторить",(d,i)->v.reload()).setNegativeButton("Закрыть",(d,i)->finish()).show();
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onPermissionRequest(PermissionRequest r) {
                if (!trusted(r.getOrigin()) || mic!=null || starting || r.getResources().length!=1 ||
                    !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r.getResources()[0])) { r.deny(); return; }
                mic=r;
                if (audioAllowed()) finishMic();
                else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},MIC);
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (mic==r) mic=null; }
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> cb,FileChooserParams params) {
                if (file!=null) file.onReceiveValue(null);
                file=cb;
                Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try { startActivityForResult(picker,PICK); } catch (ActivityNotFoundException e) { file=null; cb.onReceiveValue(null); }
                return true;
            }
        });
        web.loadUrl(page(getIntent()));
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String target=page(intent);
        if (target.contains("/room/") && !target.equals(web.getUrl())) web.loadUrl(target);
    }
    private boolean audioAllowed() { return checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED; }
    private void finishMic() {
        if (mic==null) return;
        if (audioAllowed()) mic.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        else mic.deny();
        mic=null;
    }
    private void askCapture() {
        if (mic!=null) { send("end"); return; }
        starting=true;
        ArrayList<String> permissions=new ArrayList<>();
        if (!audioAllowed()) permissions.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        if (permissions.isEmpty()) prompt();
        else requestPermissions(permissions.toArray(new String[0]),AUDIO);
    }
    @Override public void onRequestPermissionsResult(int code,String[] names,int[] results) {
        super.onRequestPermissionsResult(code,names,results);
        if (code==AUDIO && starting) prompt();
        if (code==MIC) finishMic();
    }
    private void prompt() {
        MediaProjectionManager manager=getSystemService(MediaProjectionManager.class);
        startActivityForResult(manager.createScreenCaptureIntent(),CAPTURE);
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request==PICK && file!=null) {
            Uri uri=data==null?null:data.getData();
            file.onReceiveValue(result==RESULT_OK && uri!=null && "content".equals(uri.getScheme()) ? new Uri[]{uri}:null);
            file=null;
        }
        if (request!=CAPTURE || !starting) return;
        starting=false;
        if (result!=RESULT_OK || data==null || port==null) { send("end"); return; }
        sharing=true;
        Projection.sink=this;
        try { startForegroundService(new Intent(this,Projection.class).putExtra("token",data)); }
        catch (RuntimeException e) { stopCapture(); send("end"); }
    }
    void send(String msg) {
        if (port!=null) port.postMessage(new WebMessage(msg));
    }
    void ended() {
        if (Projection.sink==this) {
            Projection.sink=null;
            sharing=false;
            send("end");
        }
    }
    private void stopCapture() {
        starting=false;
        if (Projection.sink==this) Projection.sink=null;
        if (sharing) stopService(new Intent(this,Projection.class));
        sharing=false;
    }
    private void closePort() {
        stopCapture();
        if (port!=null) port.close();
        port=null;
    }
    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (sharing && !isInPictureInPictureMode() && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            try { enterPictureInPictureMode(new PictureInPictureParams.Builder().setAspectRatio(new Rational(16,9)).build()); }
            catch (RuntimeException ignored) {}
        }
    }
    @Override public void onPictureInPictureModeChanged(boolean mode,Configuration config) {
        super.onPictureInPictureModeChanged(mode,config);
        pip.setVisibility(mode?View.VISIBLE:View.GONE);
    }
    @Override protected void onDestroy() {
        closePort();
        web.destroy();
        super.onDestroy();
    }
}
