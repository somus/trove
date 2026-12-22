// Signs a release's SHA256SUMS for the updater, which installs nothing the key pinned in release-key.ts did not sign.
//   bun sign-release.ts <SHA256SUMS> <version>     writes <SHA256SUMS>.sig with the key in TROVE_RELEASE_SIGNING_KEY
//                                                  (PEM, PKCS #8), and fails if the pinned key does not accept it
//   bun sign-release.ts --new <file>               makes a key pair: the private half into <file>, the public half printed
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { RELEASE_KEY } from '@trove/core/release-key'
import { signedBytes, signedBy } from '@trove/core/update'

const [first, second] = process.argv.slice(2)
if (first === '--new' && second) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(second, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' })
  console.log(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'))
} else if (first && second) {
  const pem = process.env.TROVE_RELEASE_SIGNING_KEY
  if (!pem) throw new Error('TROVE_RELEASE_SIGNING_KEY is not set')
  const sums = readFileSync(first, 'utf8')
  const signature = sign(null, signedBytes(second, sums), createPrivateKey(pem)).toString('base64')
  // A key that is not the pinned one's other half would publish a release no Trove installs.
  if (!signedBy(RELEASE_KEY, second, sums, signature)) throw new Error('the signing key is not the one release-key.ts pins')
  writeFileSync(`${first}.sig`, `${signature}\n`)
  console.log(`signed ${first} for ${second}`)
} else {
  throw new Error('usage: sign-release.ts <SHA256SUMS> <version> | --new <file>')
}
