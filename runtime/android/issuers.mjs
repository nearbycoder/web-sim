import tls from 'node:tls'
import { X509Certificate } from 'node:crypto'

// The gateway uses node:https with its default CA list. Never export a
// local, enterprise or user-supplied CA to a guest. Even the bytes returned
// on an exact match come from Node's read-only public bundle.
let cached
export function publicIssuers(current=tls.getCACertificates?.('default')) {
  const bundled=tls.rootCertificates
  if(!current?.length || current.length!==bundled.length || current.length>256)return
  const expected=new Set(bundled.map(pem=>pem.trim()))
  for(const pem of current)if(!expected.delete(pem.trim()))return
  if(expected.size)return
  if(cached)return cached
  const names=new Set()
  const encoded=[]
  for(const pem of bundled) {
    const cert=new X509Certificate(pem)
    // The current guest adapter interns one subject and issuer per root.
    // Withhold the optional API for other store shapes.
    if(!cert.ca || cert.subject!==cert.issuer || names.has(cert.subject) || cert.raw.length>16384)return
    names.add(cert.subject)
    encoded.push(cert.raw.toString('base64'))
  }
  return cached=Object.freeze(encoded)
}
