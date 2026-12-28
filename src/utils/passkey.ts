import { randomBytes, toBase64, type Bytes } from '@/crypto/bytes'

/**
 * Empreinte, visage ou code de l'écran, par une clé d'accès (WebAuthn) et son extension PRF. Après
 * vérification, l'appareil rend un secret toujours identique pour un même `salt`. C'est lui qui
 * protège la clé du coffre : sans la vérification, il n'y a rien à déchiffrer.
 */
export interface Passkey {
  id: Bytes
  salt: Bytes
}

/** L'appareil sait vérifier une empreinte, mais pas en tirer un secret. */
export class NoSecretError extends Error {}

export async function canUsePasskey(): Promise<boolean> {
  if (!('PublicKeyCredential' in window)) return false
  try {
    const capabilities = await PublicKeyCredential.getClientCapabilities?.()
    if (capabilities?.['extension:prf'] === false) return false
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch {
    return false
  }
}

const secretOf = (credential: PublicKeyCredential) => {
  const secret = credential.getClientExtensionResults().prf?.results?.first
  return secret && new Uint8Array(secret as ArrayBuffer)
}

export async function createPasskey(): Promise<{ passkey: Passkey; secret: Bytes }> {
  const salt = randomBytes(32)
  const label = `Notes, ${new Date().toLocaleDateString('fr-FR')}`
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Notes' },
      // Nouveau à chaque fois : deux appareils du même compte ne doivent pas écraser leurs clés.
      user: { id: randomBytes(16), name: label, displayName: label },
      // Aucun serveur ne vérifie de signature : seul le secret compte.
      challenge: randomBytes(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        // Android ne donne de secret qu'aux clés d'accès enregistrées dans un gestionnaire.
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
      extensions: { prf: { eval: { first: salt } } },
    },
  })) as PublicKeyCredential
  const passkey = { id: new Uint8Array(credential.rawId), salt }
  try {
    // Certains gestionnaires ne donnent le secret qu'à l'utilisation, d'où une seconde demande.
    return { passkey, secret: secretOf(credential) ?? (await askPasskey(passkey)) }
  } catch (error) {
    forgetPasskey(passkey)
    throw error
  }
}

export async function askPasskey({ id, salt }: Passkey): Promise<Bytes> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{ type: 'public-key', id, transports: ['internal'] }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: salt } } },
    },
  })) as PublicKeyCredential
  const secret = secretOf(credential)
  if (!secret) throw new NoSecretError()
  return secret
}

/** Propose au gestionnaire de retirer la clé d'accès. Tous ne savent pas le faire. */
export function forgetPasskey({ id }: Passkey) {
  const credentialId = toBase64(id).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  void PublicKeyCredential.signalUnknownCredential?.({
    rpId: location.hostname,
    credentialId,
  }).catch(() => {})
}
