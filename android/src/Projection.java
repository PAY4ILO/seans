package ru.seans.watch2;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.hardware.display.*;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import android.util.*;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

// Keep capture local until the room host explicitly starts a broadcast. Frames
// go only to the activity's private channel. No file or recording is created.
public final class Projection extends Service {
    static volatile MainActivity sink;
    private static int requestedWidth=1280, requestedFps=30;
    static void configure(String input) {
        if (!input.matches("quality:(480|720|1080):(30|60)")) return;
        String[] parts=input.split(":");
        requestedWidth=parts[1].equals("480")?854:parts[1].equals("1080")?1920:1280;
        requestedFps=Integer.parseInt(parts[2]);
    }
    private int maxWidth, frameInterval;
    private static volatile long awaiting;
    static void received() { awaiting=0; }
    private final Handler main=new Handler(Looper.getMainLooper());
    private final HandlerThread frames=new HandlerThread("seans-screen");
    private Handler worker;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader images;
    private int density;
    private AudioRecord playback;
    private volatile boolean active;
    private MainActivity owner;
    private long last;
    // Owned by the frame worker. Reuse the large buffers between frames.
    private Bitmap bitmap;
    private ByteBuffer packed;
    private final ByteArrayOutputStream jpeg=new ByteArrayOutputStream();
    private final MediaProjection.Callback callback=new MediaProjection.Callback() {
        @Override public void onStop() { stopSelf(); }
        @Override public void onCapturedContentResize(int w,int h) {
            if (active && w>0 && h>0 && display!=null) resize(w,h);
        }
    };

    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent,int flags,int id) {
        if (intent==null || "stop".equals(intent.getAction()) || sink==null) {
            stopSelf(); return START_NOT_STICKY;
        }
        if (active) return START_NOT_STICKY;
        owner=sink;
        maxWidth=requestedWidth;
        frameInterval=1000/requestedFps;
        NotificationManager notifications=getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("screen","Показ экрана",NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,Projection.class).setAction("stop"),PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open=PendingIntent.getActivity(this,2,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        Notification status=new Notification.Builder(this,"screen")
            .setContentTitle("Сеанс • Идёт показ экрана").setContentText("Участники комнаты видят выбранное содержимое")
            .setSmallIcon(android.R.drawable.ic_menu_slideshow).setContentIntent(open).setOngoing(true)
            .addAction(new Notification.Action.Builder(null,"Завершить показ",stop).build()).build();
        try {
            startForeground(23,status,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            Intent token=intent.getParcelableExtra("token");
            projection=getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK,token);
            if (projection==null) { stopSelf(); return START_NOT_STICKY; }
            projection.registerCallback(callback,main);
            frames.start();
            worker=new Handler(frames.getLooper());
            DisplayMetrics metrics=new DisplayMetrics();
            getSystemService(DisplayManager.class).getDisplay(0).getRealMetrics(metrics);
            density=metrics.densityDpi;
            active=true;
            received();
            resize(metrics.widthPixels,metrics.heightPixels);
            playback=openPlayback();
            owner.send(playback==null?"silent":"audio");
            if(playback!=null) new Thread(()->readSound(playback),"seans-sound").start();
        } catch (RuntimeException error) { stopSelf(); }
        return START_NOT_STICKY;
    }

    private void resize(int width,int height) {
        float scale=Math.min(1f, (float)maxWidth/Math.max(width,height));
        int w=Math.max(2,Math.round(width*scale/2)*2), h=Math.max(2,Math.round(height*scale/2)*2);
        if (images!=null && images.getWidth()==w && images.getHeight()==h) return;
        ImageReader old=images;
        images=ImageReader.newInstance(w,h,PixelFormat.RGBA_8888,3);
        images.setOnImageAvailableListener(this::readImage,worker);
        if(display==null) {
            display=projection.createVirtualDisplay("Seans",w,h,density,DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                images.getSurface(),null,null);
        } else {
            display.resize(w,h,density);
            display.setSurface(images.getSurface());
        }
        if(old!=null)worker.post(old::close);
    }

    private void readImage(ImageReader reader) {
        if (!active) return;
        try (Image image=reader.acquireLatestImage()) {
            long now=SystemClock.elapsedRealtime();
            if (image==null || now-last<frameInterval || (awaiting>0 && now-awaiting<1000)) return;
            last=now;
            Image.Plane plane=image.getPlanes()[0];
            int width=image.getWidth(),height=image.getHeight();
            int stride=plane.getRowStride(),pixel=plane.getPixelStride();
            if (pixel!=4) return;
            ByteBuffer src=plane.getBuffer();
            if(bitmap==null || bitmap.getWidth()!=width || bitmap.getHeight()!=height) {
                if(bitmap!=null)bitmap.recycle();
                bitmap=Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888);
                packed=null;
            }
            if (stride==width*pixel) bitmap.copyPixelsFromBuffer(src);
            else {
                if(packed==null)packed=ByteBuffer.allocate(width*height*pixel);
                packed.clear();
                for(int y=0;y<height;y++) {
                    src.limit(y*stride+width*pixel);
                    src.position(y*stride);
                    packed.put(src);
                }
                packed.flip();
                bitmap.copyPixelsFromBuffer(packed);
            }
            jpeg.reset();
            bitmap.compress(Bitmap.CompressFormat.JPEG,74,jpeg);
            awaiting=now;
            forward("v"+Base64.encodeToString(jpeg.toByteArray(),Base64.NO_WRAP));
        } catch(IllegalStateException ignored) { /* closed while changing orientation */ }
    }

    private AudioRecord openPlayback() {
        AudioRecord record=null;
        try {
            if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=0)return null;
            AudioPlaybackCaptureConfiguration config=new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).excludeUid(android.os.Process.myUid()).build();
            AudioFormat format=new AudioFormat.Builder().setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build();
            int minimum=AudioRecord.getMinBufferSize(48000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            record=new AudioRecord.Builder().setAudioPlaybackCaptureConfig(config).setAudioFormat(format)
                .setBufferSizeInBytes(Math.max(15360,minimum*2)).build();
            record.startRecording();
            if(record.getRecordingState()==AudioRecord.RECORDSTATE_RECORDING)return record;
        } catch(RuntimeException ignored) { /* system audio optional */ }
        if (record!=null)record.release();
        return null;
    }

    private void readSound(AudioRecord record) {
        byte[] buffer=new byte[3840];
        try {
            while(active) {
                int n=record.read(buffer,0,buffer.length,AudioRecord.READ_BLOCKING);
                if(n<=0) break;
                forward("a"+Base64.encodeToString(buffer,0,n,Base64.NO_WRAP));
            }
        } catch(IllegalStateException ignored) {}
        finally { record.release(); }
        if(active)forward("silent");
    }
    private void forward(String value) {
        main.post(()->{ if(active && owner==sink) owner.send(value); });
    }
    @Override public void onDestroy() {
        active=false;
        if(playback!=null)try { playback.stop(); } catch(IllegalStateException ignored) {}
        if(display!=null)display.release();
        if(images!=null)worker.post(images::close);
        if(worker!=null)worker.post(()->{ if(bitmap!=null)bitmap.recycle(); packed=null; });
        if(projection!=null) {
            projection.unregisterCallback(callback);
            projection.stop();
        }
        frames.quitSafely();
        if(owner!=null && owner==sink) owner.ended();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
