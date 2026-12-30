package ru.seans.watch2;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.*;

// The WebRTC track belongs to the WebView. This service keeps its microphone
// session in the foreground only while that activity is actually in a call.
public final class VoiceService extends Service {
    static MainActivity sink;
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent,int flags,int id) {
        if (intent==null || sink==null) { stopSelf(); return START_NOT_STICKY; }
        if ("leave".equals(intent.getAction())) {
            sink.leaveVoice();
            stopSelf();
            return START_NOT_STICKY;
        }
        NotificationManager manager=getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("voice","Голосовой чат",NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop=PendingIntent.getService(this,3,new Intent(this,VoiceService.class).setAction("leave"),PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open=PendingIntent.getActivity(this,4,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        Notification status=new Notification.Builder(this,"voice")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Сеанс • Голосовой чат")
            .setContentText("Связь активна. Нажмите, чтобы вернуться в комнату.")
            .setContentIntent(open).setOngoing(true).setCategory(Notification.CATEGORY_CALL)
            .addAction(new Notification.Action.Builder(null,"Выйти из голоса",stop).build()).build();
        try {
            if (Build.VERSION.SDK_INT>=30) startForeground(24,status,ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(24,status);
        } catch (RuntimeException e) {
            sink.voiceFailed();
            stopSelf();
        }
        return START_NOT_STICKY;
    }
}
