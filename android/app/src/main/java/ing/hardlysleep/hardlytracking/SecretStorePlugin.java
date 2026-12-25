package ing.hardlysleep.hardlytracking;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The reader's own AI provider key, encrypted with a key the Android Keystore holds.
 *
 * The app's data directory is already private to the app, so a plain preference file is not
 * readable by another app. What it is not protected against is the device being read offline,
 * backed up, or opened by root. A Keystore key lives in hardware-backed storage and cannot be
 * extracted, so the ciphertext beside it is worth nothing on its own — the same guarantee the iOS
 * Keychain gives.
 *
 * Same shape as HardlyReader's `SecureStore.kt`, written in Java because this shell's plugins are
 * Java and registered by hand in `MainActivity`: AES/GCM with a Keystore key, iv || ciphertext in a
 * private prefs file, one entry per key name. No dependency: `EncryptedSharedPreferences` would be
 * another androidx artifact for the same two ciphers.
 *
 * The contract the web app reads (`src/lib/ai/secrets.ts`):
 *   get({key})    -> { value: "..." } when saved, {} when not
 *   set({key, value}) -> {}
 *   remove({key}) -> {}
 * Nothing here ever puts the value in a log line or an error message.
 */
@CapacitorPlugin(name = "SecretStore")
public class SecretStorePlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "hardlytracking.secrets.v1";
    private static final String PREFS = "hardlytracking-secrets";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int TAG_BITS = 128;
    private static final int IV_BYTES = 12;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        KeyStore.Entry entry = store.getEntry(KEY_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(
                new KeyGenParameterSpec.Builder(
                        KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        // No user-authentication requirement: this is a speed bump over a plain
                        // file, not a second password, and the key is read without a prompt.
                        .build());
        return generator.generateKey();
    }

    @PluginMethod
    public void get(PluginCall call) {
        String name = call.getString("key");
        if (name == null || name.isEmpty()) {
            call.reject("A key name is required.");
            return;
        }
        String packed = prefs().getString(name, null);
        if (packed == null) {
            call.resolve(new JSObject());
            return;
        }
        try {
            byte[] raw = Base64.decode(packed, Base64.NO_WRAP);
            if (raw.length <= IV_BYTES) throw new IOException("packed secret is too short");
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(TAG_BITS, raw, 0, IV_BYTES));
            String value = new String(
                    cipher.doFinal(raw, IV_BYTES, raw.length - IV_BYTES), StandardCharsets.UTF_8);
            JSObject answer = new JSObject();
            answer.put("value", value);
            call.resolve(answer);
        } catch (Exception error) {
            // A ciphertext the Keystore can no longer open (key wiped, restored backup, restored
            // data) reads as "no key saved" rather than an error on every Settings visit.
            prefs().edit().remove(name).apply();
            call.resolve(new JSObject());
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String name = call.getString("key");
        if (name == null || name.isEmpty()) {
            call.reject("A key name is required.");
            return;
        }
        String value = call.getString("value");
        if (value == null) {
            call.reject("A value is required.");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = cipher.getIV();
            byte[] body = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] packed = new byte[iv.length + body.length];
            System.arraycopy(iv, 0, packed, 0, iv.length);
            System.arraycopy(body, 0, packed, iv.length, body.length);
            prefs().edit().putString(name, Base64.encodeToString(packed, Base64.NO_WRAP)).apply();
            call.resolve(new JSObject());
        } catch (Exception error) {
            // The message is ours, never the value: the page answers "could not be saved".
            call.reject("The Android Keystore refused to save the key.");
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String name = call.getString("key");
        if (name == null || name.isEmpty()) {
            call.reject("A key name is required.");
            return;
        }
        prefs().edit().remove(name).apply();
        call.resolve(new JSObject());
    }
}
