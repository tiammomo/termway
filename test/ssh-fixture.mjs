import ssh2 from 'ssh2'

// Validate the temporary test key against the same library used by the loopback
// fixture. Never retry a connection, client authentication or a host-key check.
export function temporaryKey() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const key = ssh2.utils.generateKeyPairSync('ed25519')
    const parsed = ssh2.utils.parseKey(key.private)
    if (!(parsed instanceof Error) && parsed.isPrivateKey()) return key
  }
  throw Error('无法生成用于回环测试的临时密钥')
}
