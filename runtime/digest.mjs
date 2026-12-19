// Web Crypto is shared by the install worker, device runtimes and CLI.
export async function digest(bytes) {
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return [...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')
}

