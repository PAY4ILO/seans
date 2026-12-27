import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import com.android.apksig.KeyConfig;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;

/** Signing helper used on the build machine, never included in the application. */
public final class Sign {
    public static void main(String[] args) throws Exception {
        var storage = Path.of(args[0]);
        var input = new File(args[1]);
        var output = new File(args[2]);
        var store = KeyStore.getInstance("PKCS12");
        char[] password = Files.readString(storage.resolve("keystore.pass")).trim().toCharArray();
        PrivateKey key;
        try (var stream = Files.newInputStream(storage.resolve("seans.p12"))) {
            store.load(stream, password);
            key = (PrivateKey) store.getKey("seans", password);
        } finally {
            Arrays.fill(password, '\0');
        }
        var certificate = (X509Certificate) store.getCertificate("seans");
        var signer = new ApkSigner.SignerConfig.Builder("seans", new KeyConfig.Jca(key), List.of(certificate)).build();
        new ApkSigner.Builder(List.of(signer))
            .setInputApk(input)
            .setOutputApk(output)
            .setMinSdkVersion(29)
            .setAlignmentPreserved(false)
            .setV1SigningEnabled(false)
            .setV2SigningEnabled(true)
            .setV3SigningEnabled(true)
            .setV4SigningEnabled(false)
            .build().sign();
        var result = new ApkVerifier.Builder(output).setMinCheckedPlatformVersion(29)
            .build().verify();
        if (!result.isVerified() || !result.isVerifiedUsingV3Scheme()
                || !result.getSignerCertificates().equals(List.of(certificate))) {
            throw new IllegalStateException("APK verification failed " + result.getAllErrors());
        }
        byte[] fingerprint = MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded());
        System.out.println("Verified APK signature. Certificate SHA-256 " + HexFormat.of().formatHex(fingerprint));
    }
}
