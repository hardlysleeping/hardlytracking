package ing.hardlysleep.hardlytracking;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.database.Cursor;
import android.provider.DocumentsContract.Document;
import java.util.ArrayList;
import java.util.List;
import android.provider.DocumentsContract;
import android.util.Base64;

import androidx.documentfile.provider.DocumentFile;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.InputStream;
import java.util.Locale;

/**
 * Another app's download folder, read where it lies.
 *
 * `FolderPickerPlugin` answers "add these comics to *my* library" and copies every file into the
 * app's cache, because a copy is what our own library needs. This plugin answers a different
 * question — "what is already in Mihon's download folder?" — and therefore copies nothing:
 * `DocumentFile` handles are all it hands back, and bytes are read one chapter or one page at a
 * time on demand.
 *
 * The tree is the layout Mihon writes: `<root>/<manga title>/<chapter>/001.jpg…` (or a
 * `<chapter>.cbz` file when the user turned on "save as CBZ"). This plugin does not interpret those
 * names; it lists what is there and leaves naming to `src/lib/files/mihon-downloads.ts`, where it can
 * be tested without a device.
 *
 * The picked tree is remembered with a persisted URI grant, so the choice survives a relaunch.
 * The separate export action needs a write grant when the provider offers one.
 */
@CapacitorPlugin(name = "DownloadsFolder")
public class DownloadsFolderPlugin extends Plugin {

    private static final String PREFS = "hardlytracking.downloads";
    private static final String KEY_URI = "tree";

    @PluginMethod
    public void saved(PluginCall call) {
        String uri = prefs().getString(KEY_URI, null);
        JSObject answer = new JSObject();
        if (uri == null) {
            answer.put("folder", org.json.JSONObject.NULL);
            call.resolve(answer);
            return;
        }
        DocumentFile root = DocumentFile.fromTreeUri(getContext(), Uri.parse(uri));
        if (root == null || !root.exists() || !root.canRead()) {
            prefs().edit().remove(KEY_URI).apply();
            answer.put("folder", org.json.JSONObject.NULL);
            call.resolve(answer);
            return;
        }
        answer.put("folder", describe(root));
        call.resolve(answer);
    }

    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        // Write as well as read: reading is the import, writing is a chapter exported back so Mihon
        // sees it. Both are inside the folder the user picks here and nowhere else.
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject answer = new JSObject();
            answer.put("folder", org.json.JSONObject.NULL);
            call.resolve(answer);
            return;
        }
        Uri uri = result.getData().getData();
        DocumentFile root = DocumentFile.fromTreeUri(getContext(), uri);
        if (root == null || !root.canRead()) {
            call.reject("that folder cannot be read");
            return;
        }
        int flags = result.getData().getFlags() &
            (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try {
            getContext().getContentResolver().takePersistableUriPermission(uri, flags);
        } catch (SecurityException error) {
            call.reject("Android could not keep access to that folder. Choose a folder on device or SD card storage.");
            return;
        }
        prefs().edit().putString(KEY_URI, uri.toString()).apply();
        JSObject answer = new JSObject();
        answer.put("folder", describe(root));
        call.resolve(answer);
    }

    @PluginMethod
    public void forget(PluginCall call) {
        prefs().edit().remove(KEY_URI).apply();
        call.resolve();
    }

    /** Check the chosen folder and the two common automatic backup directories. */
    @PluginMethod
    public void latestBackup(PluginCall call) {
        try {
            DocumentFile root = root();
            if (root == null || !root.getUri().toString().equals(call.getString("path"))) {
                call.reject("The selected folder changed. Choose it again.");
                return;
            }
            List<Entry> files = children(root.getUri());
            for (Entry entry : new ArrayList<>(files)) {
                if (entry.directory && (entry.name.equalsIgnoreCase("backup") || entry.name.equalsIgnoreCase("backups"))) {
                    files.addAll(children(entry.uri));
                }
            }
            Entry best = null;
            for (Entry file : files) {
                if (file.directory || !extensionOf(file.name).equals("tachibk") || file.size == 0) continue;
                if (best == null || file.modified > best.modified ||
                    (file.modified == best.modified && file.name.compareTo(best.name) > 0)) best = file;
            }
            JSObject answer = new JSObject();
            if (best != null) {
                answer.put("name", best.name);
                answer.put("path", best.uri.toString());
            }
            call.resolve(answer);
        } catch (Exception error) {
            call.reject("Cannot read backups. Choose the folder again.", error);
        }
    }

    // Query all metadata in one provider call per directory. DocumentFile getters each
    // make a separate round trip, which can stall a scan of thousands of chapters.
    private record Entry(Uri uri, String name, String mimeType, boolean directory, long size, long modified) {}

    private List<Entry> children(Uri parent) {
        Uri listing = DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent));
        String[] columns = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED };
        List<Entry> entries = new ArrayList<>();
        try (Cursor cursor = getContext().getContentResolver().query(listing, columns, null, null, null)) {
            if (cursor == null) throw new IllegalStateException("Folder listing unavailable");
            while (cursor.moveToNext()) {
                String name = cursor.getString(1);
                if (isIgnored(name)) continue;
                Uri uri = DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0));
                entries.add(new Entry(uri, name, cursor.getString(2), Document.MIME_TYPE_DIR.equals(cursor.getString(2)),
                    cursor.isNull(3) ? -1 : cursor.getLong(3), cursor.getLong(4)));
            }
        }
        return entries;
    }

    @PluginMethod
    public void scan(PluginCall call) {
        // Keep the Capacitor plugin queue free for reading and navigation during a scan.
        new Thread(() -> {
            try {
                DocumentFile root = root();
                String expected = call.getString("path");
                if (root == null || (expected != null && !expected.equals(root.getUri().toString()))) {
                    call.reject("Download folder unavailable. Choose it again.");
                    return;
                }
                DocumentFile downloads = downloadsRoot(root);
                JSArray series = new JSArray();
                scanFolder(new Entry(downloads.getUri(), downloads.getName(), Document.MIME_TYPE_DIR, true, 0, 0), null, 0, series);
                JSObject answer = new JSObject();
                answer.put("folder", describe(downloads));
                answer.put("series", series);
                call.resolve(answer);
            } catch (Exception error) {
                call.reject("Cannot scan downloads. Check folder access and try again.", error);
            }
        }, "DownloadsFolderScan").start();
    }

    // Accept downloads, source, or title as the chosen root. Reuse each directory
    // listing to distinguish a chapter of images from another level of titles.
    private void scanFolder(Entry folder, String source, int depth, JSArray series) {
        scanFolder(folder, source, depth, series, children(folder.uri));
    }

    private void scanFolder(Entry folder, String source, int depth, JSArray series, List<Entry> entries) {
        JSArray chapters = new JSArray();
        for (Entry child : entries) {
            int pages = 0;
            if (child.directory) {
                List<Entry> contents = children(child.uri);
                for (Entry page : contents) {
                    if (!page.directory && isImage(extensionOf(page.name), page.mimeType)) pages++;
                }
                // Covers beside archives or chapter folders do not turn a title into a chapter.
                boolean nested = contents.stream().anyMatch(e -> e.directory || isChapterFile(extensionOf(e.name), e.mimeType));
                if (pages == 0 || nested) {
                    if (depth < 2) scanFolder(child, "downloads".equalsIgnoreCase(folder.name) ? null : folder.name,
                        depth + 1, series, contents);
                    continue;
                }
            } else if (!isChapterFile(extensionOf(child.name), child.mimeType)) continue;
            JSObject chapter = new JSObject();
            chapter.put("name", child.directory ? child.name : stripExtension(child.name));
            chapter.put("path", child.uri.toString());
            chapter.put("kind", child.directory ? "folder" : "file");
            if (child.directory) chapter.put("pageCount", pages);
            else {
                String ext = chapterExtension(extensionOf(child.name), child.mimeType);
                chapter.put("ext", ext);
                chapter.put("mimeType", child.mimeType);
                chapter.put("bytes", child.size);
            }
            chapters.put(chapter);
        }
        if (chapters.length() == 0) return;
        JSObject row = new JSObject();
        row.put("title", folder.name);
        row.put("path", folder.uri.toString());
        if (source != null) row.put("source", source);
        row.put("chapters", chapters);
        series.put(row);
    }

    @PluginMethod
    public void chapter(PluginCall call) {
        try {
            // fromTreeUri would reopen the grant root and discard this chapter's document ID.
            Uri folder = Uri.parse(call.getString("path", ""));
            JSArray pages = new JSArray();
            for (Entry page : children(folder)) {
                if (page.directory || !isImage(extensionOf(page.name), page.mimeType)) continue;
                JSObject row = new JSObject();
                row.put("name", page.name);
                row.put("path", page.uri.toString());
                row.put("mediaType", page.mimeType);
                pages.put(row);
            }
            JSObject answer = new JSObject();
            answer.put("pages", pages);
            call.resolve(answer);
        } catch (Exception error) {
            call.reject("Cannot open this chapter. Reconnect its downloads folder.", error);
        }
    }

    /**
     * Write one chapter's CBZ into the tree, making the folders Mihon expects on the way.
     *
     * `segments` is the path below the chosen folder (`[source, manga, chapter.cbz]`), already
     * named by the caller with Mihon's own rules. Creating a directory that exists is not an error —
     * a second export of the same title must not fail on the folder it made the first time.
     *
     * This is the only method here that writes, and it writes *inside the folder the user granted*.
     * Nothing outside it, and nothing deleted.
     */
    @PluginMethod
    public void write(PluginCall call) {
        DocumentFile root = root();
        if (root == null) {
            call.reject("no download folder has been chosen");
            return;
        }
        JSArray segments = call.getArray("segments");
        String base64 = call.getString("base64");
        if (segments == null || segments.length() == 0 || base64 == null) {
            call.reject("nothing to write");
            return;
        }
        try {
            DocumentFile folder = downloadsRoot(root);
            int last = segments.length() - 1;
            for (int index = 0; index < last; index += 1) {
                String name = segments.getString(index);
                DocumentFile next = folder.findFile(name);
                if (next == null) next = folder.createDirectory(name);
                if (next == null || !next.isDirectory()) {
                    call.reject("could not create " + name + " in " + folder.getName());
                    return;
                }
                folder = next;
            }
            String fileName = segments.getString(last);
            DocumentFile existing = folder.findFile(fileName);
            if (existing != null) existing.delete();
            DocumentFile target = folder.createFile(mimeOfName(fileName), fileName);
            if (target == null) {
                call.reject("could not create " + fileName);
                return;
            }
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            try (java.io.OutputStream out = getContext().getContentResolver().openOutputStream(target.getUri(), "wt")) {
                if (out == null) {
                    call.reject("could not open " + fileName + " for writing");
                    return;
                }
                out.write(bytes);
                out.flush();
            }
            JSObject answer = new JSObject();
            answer.put("path", target.getUri().toString());
            answer.put("bytes", bytes.length);
            call.resolve(answer);
        } catch (Exception error) {
            call.reject("could not write " + segments + ": " + error.getMessage());
        }
    }

    /** The MIME type a DownloadsProvider entry needs before it will create the document. */
    private static String mimeOfName(String name) {
        String ext = extensionOf(name);
        if (ext.equals("cbz") || ext.equals("zip")) return "application/zip";
        if (ext.equals("cbr")) return "application/x-cbr";
        if (ext.equals("pdf")) return "application/pdf";
        return "application/octet-stream";
    }

    /** One document's bytes, base64 — a page, or a chapter's CBZ. */
    @PluginMethod
    public void file(PluginCall call) {
        DocumentFile document = document(call);
        if (document == null || !document.isFile()) {
            call.reject("that file is not readable");
            return;
        }
        try (InputStream in = getContext().getContentResolver().openInputStream(document.getUri())) {
            if (in == null) {
                call.reject("could not open " + document.getName());
                return;
            }
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            JSObject answer = new JSObject();
            answer.put("base64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            call.resolve(answer);
        } catch (Exception error) {
            call.reject("could not read " + document.getName() + ": " + error.getMessage());
        }
    }

    // ---- plumbing ----------------------------------------------------------------

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private DocumentFile root() {
        String uri = prefs().getString(KEY_URI, null);
        if (uri == null) return null;
        DocumentFile root = DocumentFile.fromTreeUri(getContext(), Uri.parse(uri));
        if (root == null || !root.canRead()) return null;
        return root;
    }

    private static DocumentFile downloadsRoot(DocumentFile root) {
        DocumentFile downloads = root.findFile("downloads");
        return downloads != null && downloads.isDirectory() ? downloads : root;
    }

    private DocumentFile document(PluginCall call) {
        String path = call.getString("path");
        if (path == null || path.isEmpty()) return null;
        return DocumentFile.fromSingleUri(getContext(), Uri.parse(path));
    }

    private static JSObject describe(DocumentFile folder) {
        JSObject row = new JSObject();
        row.put("path", folder.getUri().toString());
        row.put("name", folder.getName() == null ? "" : folder.getName());
        return row;
    }

    /** A folder Mihon leaves behind for its own bookkeeping: never a chapter. */
    private static boolean isIgnored(String name) {
        if (name == null) return true;
        String lower = name.toLowerCase(Locale.US);
        return name.startsWith(".") || lower.endsWith("_tmp") || lower.equals("covers");
    }

    private static String extensionOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.US);
    }

    private static String stripExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot <= 0 ? name : name.substring(0, dot);
    }

    private static String chapterExtension(String ext, String mimeType) {
        if (isChapterFile(ext)) return ext;
        if ("application/zip".equalsIgnoreCase(mimeType) || "application/x-cbz".equalsIgnoreCase(mimeType)) return "cbz";
        if ("application/x-rar-compressed".equalsIgnoreCase(mimeType)) return "cbr";
        if ("application/pdf".equalsIgnoreCase(mimeType)) return "pdf";
        return "";
    }

    private static boolean isChapterFile(String ext, String mimeType) {
        return isChapterFile(ext) || !chapterExtension(ext, mimeType).isEmpty();
    }

    private static boolean isChapterFile(String ext) {
        return ext.equals("cbz") || ext.equals("cbr") || ext.equals("zip") || ext.equals("pdf");
    }

    private static boolean isImage(String ext, String mimeType) {
        if (ext.isEmpty() && mimeType != null && mimeType.toLowerCase(Locale.US).startsWith("image/")) return true;
        switch (ext) {
            case "jpg":
            case "jpeg":
            case "png":
            case "webp":
            case "gif":
            case "avif":
            case "heic":
            case "bmp":
                return true;
            default:
                return false;
        }
    }
}
