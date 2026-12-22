/**
 * The public half of the key releases are signed with, as base64 of its DER form (SPKI, Ed25519). The private half
 * is a secret of the `release` environment of the repository, which the Release workflow reads once its publishing
 * is approved. An update is installed only if the release's SHA256SUMS.sig was made with it: see update.ts.
 */
export const RELEASE_KEY = 'MCowBQYDK2VwAyEAdd6QTvQeST/lVmzTjolNhACEKN0uPibqxwTUxbH+PH0='
