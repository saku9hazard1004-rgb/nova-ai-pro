package app.nova.ai;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

@CapacitorPlugin(name = "NovaSave")
public class NovaSavePlugin extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        String path = call.getString("path");
        String name = call.getString("name");
        String mime = call.getString("mime", "application/octet-stream");
        if (path == null || name == null) { call.reject("bad args"); return; }
        if (Build.VERSION.SDK_INT < 29) { call.reject("old android"); return; }
        try {
            File src = new File(Uri.parse(path).getPath());
            ContentResolver cr = getContext().getContentResolver();
            Uri col;
            String rel;
            if (mime.startsWith("image/")) { col = MediaStore.Images.Media.EXTERNAL_CONTENT_URI; rel = Environment.DIRECTORY_PICTURES + "/NOVA"; }
            else if (mime.startsWith("video/")) { col = MediaStore.Video.Media.EXTERNAL_CONTENT_URI; rel = Environment.DIRECTORY_MOVIES + "/NOVA"; }
            else { col = MediaStore.Downloads.EXTERNAL_CONTENT_URI; rel = Environment.DIRECTORY_DOWNLOADS + "/NOVA"; }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, rel);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = cr.insert(col, v);
            if (uri == null) { call.reject("insert failed"); return; }
            try (InputStream in = new FileInputStream(src); OutputStream out = cr.openOutputStream(uri)) {
                byte[] buf = new byte[262144];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            v.clear();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, v, null, null);
            JSObject r = new JSObject();
            r.put("uri", uri.toString());
            call.resolve(r);
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }
}
