package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import android.os.Process
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructStat
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.direct.DirectCliTrustStore
import com.healthmd.direct.protocol.AuthenticatedListener
import com.healthmd.direct.protocol.DIRECT_PORT
import java.io.File
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.LinkOption
import java.nio.file.StandardOpenOption
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DirectTrustStoreCustodyTest {
    @Test
    fun sealSyntheticTrustInIsolatedKeyStore() {
        val scope = privateScope()
        check(stat(scope.root) == null && stat(scope.seal) == null) { "Synthetic paths are occupied" }
        check(!keyStore().containsAlias(KEY_ALIAS)) { "Synthetic alias is occupied" }

        val store = DirectCliTrustStore(scope.context)
        check(store.rootDirectory() == scope.root)
        checkPrivateDirectory(scope.root, scope.uid)
        check(store.load() == null)
        val installationId = store.installationId()
        val listener = AuthenticatedListener(LISTENER_ID, LISTENER_NAME, syntheticSecret())
        store.save(listener, LISTENER_HOST, DIRECT_PORT)
        checkKeyCustody()

        val (identityBytes, cipherBytes) = storedBytes(scope)
        check(installationId == checkedIdentity(identityBytes))
        val encodedSecret = Base64.encode(listener.reconnectSecret, Base64.NO_WRAP)
        for (value in listOf(listener.reconnectSecret, encodedSecret, LISTENER_NAME.toByteArray())) {
            check(cipherBytes.asList().windowed(value.size).none { it == value.asList() }) {
                "Encrypted trust contains a synthetic plaintext marker"
            }
        }
        val seal = sealBytes(scope, Process.myPid(), identityBytes, cipherBytes)
        FileChannel.open(scope.seal.toPath(), StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS).use {
            val buffer = ByteBuffer.wrap(seal)
            while (buffer.hasRemaining()) check(it.write(buffer) > 0)
            it.force(true)
        }
        check(MessageDigest.isEqual(readPrivateFile(scope.seal, scope.uid, MAX_SEAL_BYTES), seal))
    }

    @Test
    fun reopenSyntheticTrustThenForgetOwnedState() {
        val scope = privateScope()
        val seal = readPrivateFile(scope.seal, scope.uid, MAX_SEAL_BYTES)
        val fields = seal.toString(Charsets.US_ASCII).split('\n')
        check(fields.size == 7 && fields[0] == SEAL_VERSION && fields[1] == scope.trial && fields[6].isEmpty())
        val seedPid = fields[2].toIntOrNull()
        check(seedPid != null && seedPid > 0 && seedPid != Process.myPid()) { "A separate process is required" }
        val (identityBytes, cipherBytes) = storedBytes(scope)
        check(MessageDigest.isEqual(seal, sealBytes(scope, seedPid, identityBytes, cipherBytes))) {
            "Synthetic file custody proof differs"
        }
        val installationId = checkedIdentity(identityBytes)
        checkKeyCustody()
        val store = DirectCliTrustStore(scope.context)
        check(store.rootDirectory() == scope.root)
        val loaded = checkNotNull(store.load()) { "Native encrypted trust did not reopen" }
        check(loaded.installationId == LISTENER_ID && loaded.displayName == LISTENER_NAME)
        check(loaded.host == LISTENER_HOST && loaded.port == DIRECT_PORT)
        check(MessageDigest.isEqual(loaded.reconnectSecret, syntheticSecret())) { "Synthetic trust differs" }
        check(store.installationId() == installationId)
        val (identityAfterLoad, cipherAfterLoad) = storedBytes(scope)
        check(MessageDigest.isEqual(identityAfterLoad, identityBytes) && MessageDigest.isEqual(cipherAfterLoad, cipherBytes))

        store.forget()
        check(!keyStore().containsAlias(KEY_ALIAS) && stat(scope.trust) == null && store.load() == null)
        check(checkedIdentity(readPrivateFile(scope.identity, scope.uid, 36)) == installationId)
        check(scope.root.list()?.toSet() == setOf("installation-id"))
        check(MessageDigest.isEqual(readPrivateFile(scope.seal, scope.uid, MAX_SEAL_BYTES), seal))
        check(scope.identity.delete() && scope.root.delete() && scope.seal.delete()) { "Owned synthetic cleanup failed" }
        check(stat(scope.root) == null && stat(scope.seal) == null)
    }

    @Suppress("DEPRECATION")
    private fun privateScope(): PrivateScope {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        check(instrumentation is StrictSyntheticRunner)
        val context = instrumentation.targetContext
        val expectedPackage = StrictSyntheticRunner.PACKAGE
        check(context.packageName == expectedPackage && instrumentation.context.packageName == expectedPackage)
        check(context.applicationContext.javaClass == Application::class.java)
        val info = context.packageManager.getPackageInfo(expectedPackage, 0)
        val app = checkNotNull(info.applicationInfo)
        val uid = Process.myUid()
        check(uid == Os.getuid() && uid == Os.geteuid() && uid == app.uid && info.sharedUserId == null)
        check(context.packageManager.getPackagesForUid(uid)?.toList() == listOf(expectedPackage))
        val trial = InstrumentationRegistry.getArguments().getString("trustTrial")
        check(trial != null && TRUST_TRIAL.matches(trial)) { "An explicit synthetic trial identifier is required" }
        val parent = context.noBackupFilesDir
        check(parent.name == "no_backup" && parent.parentFile?.canonicalFile == File(app.dataDir).canonicalFile)
        // Android creates no_backup with group write for the app's own group. The
        // package and UID checks above establish that group's ownership for this probe.
        val parentEntry = checkNotNull(stat(parent))
        check(OsConstants.S_ISDIR(parentEntry.st_mode) && parentEntry.st_uid == uid &&
            parentEntry.st_gid == uid && parentEntry.st_gid == Os.getegid() &&
            (parentEntry.st_mode and 0b000_000_110) == 0)
        return PrivateScope(context, uid, trial, parent)
    }

    private fun storedBytes(scope: PrivateScope): Pair<ByteArray, ByteArray> {
        checkPrivateDirectory(scope.root, scope.uid)
        check(scope.root.list()?.toSet() == setOf("installation-id", "trust.enc")) { "Unexpected native trust contents" }
        val identity = readPrivateFile(scope.identity, scope.uid, 36)
        val trust = readPrivateFile(scope.trust, scope.uid, MAX_CIPHER_BYTES)
        check(trust.size > 28 && identity.size == 36)
        return identity to trust
    }

    private fun checkPrivateDirectory(file: File, uid: Int) {
        val entry = checkNotNull(stat(file))
        check(OsConstants.S_ISDIR(entry.st_mode) && entry.st_uid == uid && (entry.st_mode and 0b000_010_010) == 0)
    }

    private fun readPrivateFile(file: File, uid: Int, maxBytes: Int): ByteArray {
        val entry = checkNotNull(stat(file))
        check(OsConstants.S_ISREG(entry.st_mode) && entry.st_uid == uid && entry.st_nlink == 1L)
        check((entry.st_mode and 0b000_010_010) == 0 && entry.st_size in 1L..maxBytes.toLong())
        return FileChannel.open(file.toPath(), StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS).use {
            val buffer = ByteBuffer.allocate(entry.st_size.toInt())
            while (buffer.hasRemaining()) check(it.read(buffer) > 0)
            check(it.read(ByteBuffer.allocate(1)) == -1)
            buffer.array()
        }
    }

    private fun stat(file: File): StructStat? {
        return try {
            Os.lstat(file.path)
        } catch (error: ErrnoException) {
            if (error.errno != OsConstants.ENOENT) throw error
            null
        }
    }

    private fun checkedIdentity(bytes: ByteArray): String {
        val identity = bytes.toString(Charsets.US_ASCII)
        check(IDENTITY.matches(identity)) { "Native installation identity is malformed" }
        check(UUID.fromString(identity).toString() == identity)
        return identity
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

    private fun checkKeyCustody() {
        val key = keyStore().getKey(KEY_ALIAS, null) as? SecretKey
        check(key != null && key.algorithm == KeyProperties.KEY_ALGORITHM_AES && key.encoded == null)
        val factory = SecretKeyFactory.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        val info = factory.getKeySpec(key, KeyInfo::class.java) as KeyInfo
        check(info.keystoreAlias == KEY_ALIAS && info.keySize == 256)
        check(info.purposes == (KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT))
        check(info.blockModes.toSet() == setOf(KeyProperties.BLOCK_MODE_GCM))
        check(info.encryptionPaddings.toSet() == setOf(KeyProperties.ENCRYPTION_PADDING_NONE))
    }

    private fun sealBytes(scope: PrivateScope, pid: Int, identity: ByteArray, trust: ByteArray): ByteArray {
        return listOf(SEAL_VERSION, scope.trial, pid.toString(), scope.uid.toString(), fingerprint(identity), fingerprint(trust), "")
            .joinToString("\n").toByteArray(Charsets.US_ASCII)
    }

    private fun fingerprint(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
        return "${bytes.size}:$digest"
    }

    private fun syntheticSecret(): ByteArray = ByteArray(32) { (211 - 29 * it).toByte() }

    private class PrivateScope(val context: Context, val uid: Int, val trial: String, parent: File) {
        val root = File(parent, "direct-cli")
        val seal = File(parent, "healthmd-direct-trust-conformance-v1")
        val identity = File(root, "installation-id")
        val trust = File(root, "trust.enc")
    }

    companion object {
        val TRUST_TRIAL = Regex("[a-f0-9]{32}")
        private val IDENTITY = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
        private const val PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "healthmd-direct-cli-trust-v1"
        private const val SEAL_VERSION = "healthmd-direct-trust-conformance-v1"
        private const val MAX_SEAL_BYTES = 256
        private const val MAX_CIPHER_BYTES = 1024
        private const val LISTENER_ID = "8c577e72-e32a-4031-aa8e-6338dc82c09a"
        private const val LISTENER_NAME = "Synthetic Direct custody listener"
        private const val LISTENER_HOST = "synthetic-direct-listener.invalid"
    }
}
