package cn.cyclestop.cyclekit.auth

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Storage contract for encrypted OAuth session records.
 */
interface TokenVault {
    fun read(): OAuthSessionRecord?
    fun write(record: OAuthSessionRecord)
    fun clear()
}

data class EncryptedEnvelope(
    val iv: ByteArray,
    val ciphertext: ByteArray,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is EncryptedEnvelope) return false
        return iv.contentEquals(other.iv) && ciphertext.contentEquals(other.ciphertext)
    }

    override fun hashCode(): Int = 31 * iv.contentHashCode() + ciphertext.contentHashCode()
}

interface VaultCipher {
    fun encrypt(plaintext: ByteArray): EncryptedEnvelope
    fun decrypt(envelope: EncryptedEnvelope): ByteArray
}

interface EncryptedStorageBackend {
    fun readBytes(): ByteArray?
    fun writeBytes(bytes: ByteArray)
    fun delete()
}

/**
 * AES-256-GCM cipher wrapper compatible with both AndroidKeyStore and JVM SunJCE keys.
 *
 * Importantly, `Cipher.init(ENCRYPT_MODE, key)` is invoked without a caller-supplied IV
 * so Android Keystore generates a fresh 12-byte random IV (`setRandomizedEncryptionRequired(true)`).
 */
class AesGcmVaultCipher(
    private val keyProvider: () -> SecretKey,
) : VaultCipher {

    override fun encrypt(plaintext: ByteArray): EncryptedEnvelope {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
        val iv = cipher.iv
        require(iv != null && iv.size == GCM_IV_LENGTH_BYTES) {
            "Expected $GCM_IV_LENGTH_BYTES-byte GCM IV"
        }
        val ciphertext = cipher.doFinal(plaintext)
        return EncryptedEnvelope(iv = iv.copyOf(), ciphertext = ciphertext)
    }

    override fun decrypt(envelope: EncryptedEnvelope): ByteArray {
        require(envelope.iv.size == GCM_IV_LENGTH_BYTES) {
            "Invalid GCM IV length"
        }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        val spec = GCMParameterSpec(GCM_TAG_LENGTH_BITS, envelope.iv)
        cipher.init(Cipher.DECRYPT_MODE, keyProvider(), spec)
        return cipher.doFinal(envelope.ciphertext)
    }

    companion object {
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_IV_LENGTH_BYTES = 12
        const val GCM_TAG_LENGTH_BITS = 128
    }
}

/**
 * Android Keystore AES-256-GCM key provider.
 *
 * Security & reliability requirement:
 * - Explicitly sets `setUserAuthenticationRequired(false)` so background single-flight
 *   token refresh never breaks if the user locks the screen or changes biometrics/PIN.
 */
class AndroidKeystoreKeyProvider(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) {
    fun getOrCreateSecretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE_PROVIDER).apply { load(null) }
        val existing = (keyStore.getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry)?.secretKey
        if (existing != null) {
            return existing
        }

        val keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE_PROVIDER,
        )
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(AES_KEY_SIZE_BITS)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(USER_AUTHENTICATION_REQUIRED)
            .build()
        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }

    companion object {
        const val ANDROID_KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val DEFAULT_KEY_ALIAS = Distribution.KEY
        const val AES_KEY_SIZE_BITS = 256

        /** Explicitly false: never bind OAuth token wrapping key to lock screen / biometrics. */
        const val USER_AUTHENTICATION_REQUIRED = false
    }
}

/**
 * Atomic file backend stored inside app-private `filesDir/${Distribution.DATA}/auth/`.
 */
class AtomicFileStorageBackend(
    private val targetFile: File,
) : EncryptedStorageBackend {
    override fun readBytes(): ByteArray? {
        if (!targetFile.exists() || !targetFile.isFile) return null
        return targetFile.readBytes()
    }

    override fun writeBytes(bytes: ByteArray) {
        val parent = targetFile.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val tmpFile = File(targetFile.parentFile, "${targetFile.name}.tmp")
        writeAndSync(tmpFile, bytes)
        tmpFile.setReadable(false, false)
        tmpFile.setReadable(true, true)
        tmpFile.setWritable(false, false)
        tmpFile.setWritable(true, true)
        if (!tmpFile.renameTo(targetFile)) {
            writeAndSync(targetFile, bytes)
            tmpFile.delete()
        }
        targetFile.setReadable(false, false)
        targetFile.setReadable(true, true)
        targetFile.setWritable(false, false)
        targetFile.setWritable(true, true)
    }

    private fun writeAndSync(file: File, bytes: ByteArray) {
        FileOutputStream(file).use { fos ->
            fos.write(bytes)
            fos.flush()
            fos.fd.sync()
        }
    }

    override fun delete() {
        val tmpFile = File(targetFile.parentFile, "${targetFile.name}.tmp")
        if (tmpFile.exists()) tmpFile.delete()
        if (targetFile.exists()) targetFile.delete()
    }
}

/**
 * Hardware-backed encrypted OAuth session vault.
 *
 * Encrypts the full `OAuthSessionRecord` JSON (including `cs_oat_*` and refresh token)
 * with AES-256-GCM before persisting to disk. Any tampering or corruption results in a
 * clean `null` read without leaking sensitive values.
 */
class KeystoreTokenVault(
    private val cipher: VaultCipher,
    private val storage: EncryptedStorageBackend,
) : TokenVault {
    private val lock = Any()

    override fun read(): OAuthSessionRecord? = synchronized(lock) {
        val rawBytes = try {
            storage.readBytes()
        } catch (_: Exception) {
            return null
        } ?: return null

        return try {
            val envelopeJson = JSONObject(String(rawBytes, StandardCharsets.UTF_8))
            if (envelopeJson.optInt("v", -1) != ENVELOPE_VERSION) {
                return null
            }
            val iv = Base64.getDecoder().decode(envelopeJson.getString("iv"))
            val ciphertext = Base64.getDecoder().decode(envelopeJson.getString("ct"))
            val plaintext = cipher.decrypt(EncryptedEnvelope(iv = iv, ciphertext = ciphertext))
            deserializeRecord(String(plaintext, StandardCharsets.UTF_8))
        } catch (_: Exception) {
            // Corrupted ciphertext, GCM tag mismatch, or key invalidation: fail closed.
            null
        }
    }

    override fun write(record: OAuthSessionRecord) = synchronized(lock) {
        require(TokenRedactor.isSafeHeaderToken(record.accessToken)) {
            "Invalid access token format"
        }
        require(TokenRedactor.isSafeHeaderToken(record.refreshToken)) {
            "Invalid refresh token format"
        }
        val plaintext = serializeRecord(record).toByteArray(StandardCharsets.UTF_8)
        val encrypted = cipher.encrypt(plaintext)
        val envelope = JSONObject().apply {
            put("v", ENVELOPE_VERSION)
            put("alg", "AES-256-GCM")
            put("iv", Base64.getEncoder().encodeToString(encrypted.iv))
            put("ct", Base64.getEncoder().encodeToString(encrypted.ciphertext))
        }
        storage.writeBytes(envelope.toString().toByteArray(StandardCharsets.UTF_8))
    }

    override fun clear() = synchronized(lock) {
        storage.delete()
    }

    private fun serializeRecord(record: OAuthSessionRecord): String {
        val scopesArray = JSONArray()
        for (scope in record.scopes) {
            scopesArray.put(scope)
        }
        return JSONObject().apply {
            put("clientId", record.clientId)
            put("redirectUri", record.redirectUri)
            put("accessToken", record.accessToken)
            put("refreshToken", record.refreshToken)
            put("expiresAtEpochMs", record.expiresAtEpochMs)
            put("scopes", scopesArray)
            put("issuer", record.issuer)
            if (!record.userSubject.isNullOrBlank()) {
                put("userSubject", record.userSubject)
            }
        }.toString()
    }

    private fun deserializeRecord(jsonString: String): OAuthSessionRecord? {
        val obj = JSONObject(jsonString)
        val clientId = obj.optString("clientId", "").trim()
        val redirectUri = obj.optString("redirectUri", "").trim()
        val accessToken = obj.optString("accessToken", "")
        val refreshToken = obj.optString("refreshToken", "")
        val expiresAtEpochMs = obj.optLong("expiresAtEpochMs", 0L)
        val issuer = obj.optString("issuer", "").trim()
        if (
            clientId.isEmpty() ||
            redirectUri.isEmpty() ||
            !TokenRedactor.isSafeHeaderToken(accessToken) ||
            !TokenRedactor.isSafeHeaderToken(refreshToken) ||
            expiresAtEpochMs <= 0L ||
            issuer.isEmpty()
        ) {
            return null
        }
        val scopesJson = obj.optJSONArray("scopes")
        val scopes = buildList {
            if (scopesJson != null) {
                for (i in 0 until scopesJson.length()) {
                    val value = scopesJson.optString(i, "").trim()
                    if (value.isNotEmpty()) add(value)
                }
            }
        }
        val userSubject = obj.optString("userSubject", "").trim().takeIf { it.isNotEmpty() }
        return OAuthSessionRecord(
            clientId = clientId,
            redirectUri = redirectUri,
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresAtEpochMs = expiresAtEpochMs,
            scopes = scopes,
            issuer = issuer,
            userSubject = userSubject,
        )
    }

    companion object {
        private const val ENVELOPE_VERSION = 1
        internal const val VAULT_RELATIVE_PATH = "${Distribution.DATA}/auth/oauth_session.enc"

        fun createAndroidDefault(
            context: Context,
            keyAlias: String = AndroidKeystoreKeyProvider.DEFAULT_KEY_ALIAS,
        ): KeystoreTokenVault {
            val keyProvider = AndroidKeystoreKeyProvider(keyAlias)
            val cipher = AesGcmVaultCipher { keyProvider.getOrCreateSecretKey() }
            val file = File(context.applicationContext.filesDir, VAULT_RELATIVE_PATH)
            return KeystoreTokenVault(cipher = cipher, storage = AtomicFileStorageBackend(file))
        }
    }
}
